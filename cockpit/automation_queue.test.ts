import { afterEach, describe, expect, test, spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  autonomousEligibleOffers, autonomousSpontaneousTargets, isAutonomousEligible, isAutonomousStrong,
} from "./automation_queue.ts";
import { loadRadarOffers } from "./scanner.ts";
import * as queueModule from "./automation_queue.ts";

test("enqueue writes only actionable fresh identities and reports pending separately from manual backlog", async () => {
  const fresh = { ...reportOffer("https://fresh.example/job"), company: "Fresh" };
  const blocked = reportOffer("https://acme.example/job");
  const rows = [{ company: "ACME", role: blocked.title, source: blocked.url, status: "à postuler", minutes: "64", fit_rating: "Fort", notes: "" }];
  const history = [{ ...blocked, status: "QUESTION" }];
  const snapshot = { offers: [blocked, fresh, { ...fresh, url: "https://crossboard.example/job" }], rows, history,
    radar: [blocked, fresh].map(o => ({ ...o, langue: "fr", verdict: "fort" })), spontaneous: [] };
  const original = JSON.stringify(rows);
  const writes: any[] = [];
  const result = await queueModule.enqueueAutonomousSnapshot(snapshot, async (offers: any[], status: string) => {
    expect(status).toBe("à postuler"); writes.push(...offers);
    return { ajoutees: offers, deja: [] };
  });
  expect(writes.map(o => o.url)).toEqual([fresh.url]);
  expect(result.pending).toBe(1);
  expect(result.manualPending).toBe(1);
  expect(result.totalPending).toBe(2);
  expect(JSON.stringify(rows)).toBe(original);
});

test("a blocked-only snapshot never calls the tracker writer", async () => {
  const offer = reportOffer("https://acme.example/job");
  const result = await queueModule.enqueueAutonomousSnapshot({ offers: [offer], rows: [],
    history: [{ ...offer, status: "ABANDON" }], radar: [{ ...offer, langue: "fr", verdict: "fort" }], spontaneous: [] },
    async () => { throw new Error("must not write"); });
  expect(result.added).toBe(0);
  expect(result.pending).toBe(0);
});

test("LinkedIn preflight state is stable and includes the ready mode", () => {
  queueModule.resetLinkedinSessionProbeCacheForTests();
  expect(queueModule.linkedinProbeState('{"status":"login_required","mode":"none"}')).toBe("login_required");
  expect(queueModule.linkedinProbeState('{"status":"login_required","mode":"external"}')).toBe("login_required:external");
  expect(queueModule.linkedinProbeState('{"status":"ready","mode":"easy_apply"}')).toBe("ready:easy_apply");
  expect(queueModule.linkedinProbeState("not-json")).toBe("unavailable");
  expect(queueModule.linkedinSessionFromStates(["closed", "login_required:easy_apply"])).toBe("login_required:easy_apply");
  expect(queueModule.linkedinSessionFromStates(["closed", "ready:external"])).toBe("ready:external");
  expect(queueModule.linkedinSessionFromStates(["closed", "closed"])).toBe("closed");
});

test("LinkedIn queue probes the persistent session once and caches the decisive state", async () => {
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => ({
    stdout: new Response('{"status":"ready","mode":"easy_apply"}').body!,
    exited: Promise.resolve(0),
  }) as any);
  try {
    queueModule.resetLinkedinSessionProbeCacheForTests();
    expect(await queueModule.probeLinkedinSession(["https://fr.linkedin.com/jobs/view/1000000001"])).toBe("ready:easy_apply");
    expect(await queueModule.probeLinkedinSession(["https://fr.linkedin.com/jobs/view/1000000002"])).toBe("ready:easy_apply");
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toEqual(["node", expect.stringContaining("linkedin_apply.cjs"), "--session"]);
    expect(await queueModule.probeLinkedinSession(["https://jobs.example/ready"])).toBe("not_applicable");
  } finally { spawn.mockRestore(); }
});

test("LinkedIn-only jobs wait for login and become actionable when the persistent session is ready", () => {
  const linkedin = "https://fr.linkedin.com/jobs/view/software-engineer-at-acme-1000000003";
  const other = "https://jobs.example/ready";
  const queued = {
    pendingKeys: [linkedin, other], pending: 2, totalPending: 2, manualPending: 0,
    blockedReasons: [] as Array<Record<string, unknown>>,
  };

  expect(queueModule.gateLinkedinQueue(queued, "login_required:easy_apply")).toMatchObject({
    pendingKeys: [other], pending: 1, totalPending: 2, manualPending: 1,
    linkedinSession: "login_required:easy_apply",
    blockedReasons: [{ url: linkedin, reason: "linkedin-login-required" }],
  });
  expect(queueModule.gateLinkedinQueue(queued, "ready:easy_apply")).toMatchObject({
    pendingKeys: [linkedin, other], pending: 2, manualPending: 0,
    linkedinSession: "ready:easy_apply",
    blockedReasons: [],
  });
});

test("server gate keeps employer routes and allows LinkedIn only with a ready persistent session", async () => {
  const source = await Bun.file(new URL("./server.ts", import.meta.url)).text();
  const start = source.indexOf("      try {\n        const history = await readApplicationHistory();");
  const end = source.indexOf("      // Ordre de passage", start);
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(`async function route(d, lignes, url, readApplicationHistory, analyzeAutonomousQueue, getRadarOffers, probeLinkedinSession, isLinkedinJobUrl) { ${source.slice(start, end)} return Response.json(d); }`);
  const route = new Function(`${js}; return route;`)();
  const linkedin = "https://fr.linkedin.com/jobs/view/1000000001";
  const official = { offreUrl: linkedin, employerApplicationUrl: "https://jobs.example/vacancy/17" };
  const onlyLinkedin = { offreUrl: "https://fr.linkedin.com/jobs/view/1000000005" };
  for (const session of ["login_required", "unavailable", "ready:easy_apply"]) {
    const response = await route({ aFaire: [official, onlyLinkedin] }, [], new URL("http://test/?autonomous=1"),
      async () => [], (offers: any[]) => ({ actionable: offers, blocked: [] }), () => [],
      async () => session, queueModule.isLinkedinJobUrl);
    const data = await response.json();
    if (session === "ready:easy_apply") {
      expect(data.aFaire).toEqual([official, onlyLinkedin]);
      expect(data.autonomous.blocked).toEqual([]);
    } else {
      expect(data.aFaire).toEqual([official]);
      expect(data.autonomous.blocked).toEqual([{ offer: onlyLinkedin, reason: session === "login_required" ? "linkedin-login-required" : "linkedin-unavailable" }]);
    }
  }
});

test("pending keys use the projected verified employer route without losing listing identity", async () => {
  const listing = "https://fr.linkedin.com/jobs/view/1000000001";
  const employer = "https://jobs.example/vacancy/17";
  const offer = { ...reportOffer(listing), employerApplicationUrl: employer };
  for (const existing of [false, true]) {
    const result = await queueModule.enqueueAutonomousSnapshot({
      offers: [offer], history: [], spontaneous: [],
      rows: existing ? [{ company: offer.company, role: offer.title, source: listing, employerApplicationUrl: employer, status: "à postuler", minutes: "64", fit_rating: "Fort" }] : [],
      radar: [{ ...offer, verdict: "fort", langue: "fr" }],
    }, async (offers) => {
      expect(offers[0].url).toBe(listing);
      return existing ? { ajoutees: [], deja: offers } : { ajoutees: offers, deja: [] };
    });
    expect(result.pendingKeys).toEqual([employer]);
    expect(queueModule.gateLinkedinQueue(result, "ready:easy_apply").pending).toBe(1);
  }
});

test("a republished live URL refreshes a pending identity instead of being discarded", async () => {
  const fresh = { ...reportOffer("https://fr.linkedin.com/jobs/view/developpeur-at-acme-1000000001") };
  const old = {
    company: fresh.company, role: fresh.title,
    source: "https://fr.linkedin.com/jobs/view/developpeur-at-acme-1000000004",
    status: "à postuler", minutes: "64", fit_rating: "Moyen", notes: "ancien blocage",
  };
  const calls: any[] = [];
  const result = await queueModule.enqueueAutonomousSnapshot({
    offers: [fresh], rows: [old], history: [],
    radar: [{ ...fresh, langue: "fr", verdict: "moyen" }], spontaneous: [],
  }, async (offers) => {
    calls.push(...offers);
    return { ajoutees: [], deja: offers };
  });

  expect(calls.map((offer) => offer.url)).toEqual([fresh.url]);
  expect(result).toMatchObject({ added: 0, alreadyTracked: 1, refreshedCandidates: 1, pending: 1 });
});

const reportOffer = (url: string, title = "Développeur Symfony") => ({
  n: 1, id: url, title, company: "ACME", location: "Paris", url,
  isNew: true, uncertainLoc: false, recommendation: "Bon fit", age: 1, minutes: 64,
});

const tempDirs: string[] = [];
afterEach(async () => { while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true }); });

test("a standalone queue loads the persisted radar before selecting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "radar-test-"));
  tempDirs.push(dir);
  const path = join(dir, "radar.json");
  await Bun.write(path, JSON.stringify({
    x: { id: "x", title: "Dev Symfony", company: "ACME", location: "Paris", url: "https://jobs.example/x", date: "2030-01-29", verdict: "fort", score: 3, report: "ok", evaluatedAt: 1 },
  }));
  const offers = await loadRadarOffers(path);
  expect(offers.map((offer) => offer.url)).toEqual(["https://jobs.example/x"]);
});

describe("autonomous minimum-fit queue", () => {
  test("never re-enqueues a cross-board submission after a later downgrade", () => {
    const offer = reportOffer("https://new-board.example/jobs/php");
    const history = [
      { company: "ACME SAS", title: "Développeur Symfony H/F (CDI)", url: "https://old-board.example/jobs/1", status: "POSTULE", dryRun: false },
      { company: "ACME", title: "Développeur Symfony", url: "https://old-board.example/jobs/1", status: "MANUEL", dryRun: false },
    ];
    expect(autonomousEligibleOffers([{ url: offer.url, verdict: "fort", langue: "fr" }], [offer], history)).toEqual([]);
  });
  test("accepts Strong and Medium, but not Weak", () => {
    expect(isAutonomousEligible("fort")).toBe(true);
    expect(isAutonomousEligible(" Fort ")).toBe(true);
    expect(isAutonomousEligible("moyen")).toBe(true);
    expect(isAutonomousEligible("faible")).toBe(false);
    expect(isAutonomousEligible("")).toBe(false);
  });

  test("keeps report offers whose live radar verdict is Strong or Medium", () => {
    const strong = reportOffer("https://jobs.example/strong");
    const medium = reportOffer("https://jobs.example/medium");
    const stale = reportOffer("https://jobs.example/stale");
    const selected = autonomousEligibleOffers([
      { url: strong.url, verdict: "fort", langue: "fr" },
      { url: medium.url, verdict: "moyen", langue: "fr" },
      { url: "https://jobs.example/not-in-report", verdict: "fort", langue: "fr" },
    ], [strong, medium, stale]);
    expect(selected.map((o) => o.url)).toEqual([strong.url, medium.url]);
  });

  test("refuses English and unknown-language offers regardless of fit", () => {
    const french = reportOffer("https://jobs.example/fr");
    const english = reportOffer("https://jobs.example/en");
    const unknown = reportOffer("https://jobs.example/unknown");
    const selected = autonomousEligibleOffers([
      { url: french.url, verdict: "moyen", langue: "fr" },
      { url: english.url, verdict: "fort", langue: "en" },
      { url: unknown.url, verdict: "fort" },
    ], [french, english, unknown]);
    expect(selected.map((o) => o.url)).toEqual([french.url]);
  });

  test("refuses lead roles and unverified or excessive commutes regardless of fit, accepts Senior", () => {
    const eligible = { ...reportOffer("https://jobs.example/eligible"), minutes: 64 };
    const lead = { ...reportOffer("https://jobs.example/lead", "Tech Lead PHP"), minutes: 64 };
    // « Senior » seul reste recevable ; seuls les rôles de lead sont refusés.
    const senior = { ...reportOffer("https://jobs.example/senior", "Senior Développeur PHP"), minutes: 64 };
    const far = { ...reportOffer("https://jobs.example/far"), location: "Commune lointaine - 92", minutes: 104 };
    const unknown = { ...reportOffer("https://jobs.example/unknown-commute"), location: "Commune inconnue - 77", minutes: undefined };
    const report = [eligible, lead, senior, far, unknown];
    const radar = report.map((offer) => ({ url: offer.url, verdict: "fort", langue: "fr" }));

    expect(autonomousEligibleOffers(radar, report).map((offer) => offer.url)).toEqual([eligible.url, senior.url]);
  });

  test("accepts Paris intra-muros without a route but not an unknown non-Paris commute", () => {
    const paris = { ...reportOffer("https://jobs.example/paris"), location: "75 - Paris 13e Arrondissement", minutes: undefined };
    const unknown = { ...reportOffer("https://jobs.example/unknown-route"), location: "77 - Commune inconnue", minutes: undefined };
    const report = [paris, unknown];
    const radar = report.map((offer) => ({ url: offer.url, verdict: "fort", langue: "fr" }));

    expect(autonomousEligibleOffers(radar, report).map((offer) => offer.url)).toEqual([paris.url]);
  });

  test("refuses an excessive experience requirement found in the fit evidence", () => {
    const eligible = reportOffer("https://jobs.example/eligible-experience");
    const excessive = {
      ...reportOffer("https://jobs.example/excessive-experience", "Back-End Software Engineer"),
      recommendation: "L’offre demande environ 8 ans de backend.",
    };
    const report = [eligible, excessive];
    const radar = report.map((offer) => ({ url: offer.url, verdict: "fort", langue: "fr" }));

    expect(autonomousEligibleOffers(radar, report).map((offer) => offer.url)).toEqual([eligible.url]);
  });

  test("uses the complete persisted fit report, not only the short recommendation", () => {
    const indispensable = {
      // Sans axe du CV dans l'intitulé : « Node.js » dans le titre suffirait.
      ...reportOffer("https://jobs.example/indispensable", "Développeur Full Stack"),
      recommendation: "Postuler en restant honnête sur la stack.",
    };
    const experienceGap = {
      ...reportOffer("https://jobs.example/node-gap", "Développeur Node.js TypeScript"),
      recommendation: "Postuler en mettant en avant les API.",
    };
    const radar = [
      { url: indispensable.url, verdict: "fort", langue: "fr", report: "TypeScript et NestJS, présentés comme indispensables, ne sont pas démontrés dans le CV." },
      { url: experienceGap.url, verdict: "moyen", langue: "fr", report: "8 ans d'expérience Node.js requis, 6 ans établis dans le profil." },
    ];

    expect(autonomousEligibleOffers(radar, [indispensable, experienceGap])).toEqual([]);
    // Un écart d'années sur une seule techno ne bloque pas.
    const techGap = [{ url: experienceGap.url, verdict: "moyen", langue: "fr", report: "3 ans d'expérience Node.js requis, 2 ans établis dans le profil." }];
    expect(autonomousEligibleOffers(techGap, [experienceGap]).map((offer) => offer.url)).toEqual([experienceGap.url]);
  });
});

describe("guarded spontaneous queue", () => {
  test("accepts only recent Strong targets with an official HTTPS channel", () => {
    const targets: any[] = [
      { company: "Exemple Public", url: "https://gov.example/carrieres/spontanee", fit: "Fort", verifiedAt: "2030-01-20", reason: "Symfony et DSFR" },
      { company: "Medium", url: "https://medium.example/jobs", fit: "Moyen", verifiedAt: "2030-01-20" },
      { company: "Stale", url: "https://stale.example/jobs", fit: "Fort", verifiedAt: "2029-11-01" },
      { company: "Unsafe", url: "http://unsafe.example/jobs", fit: "Fort", verifiedAt: "2030-01-20" },
    ];
    const selected = autonomousSpontaneousTargets(targets, "2030-01-29");
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ company: "Exemple Public", url: "https://gov.example/carrieres/spontanee" });
    expect(selected[0].recommendation).toContain("[SPONTANÉE]");
  });
});
