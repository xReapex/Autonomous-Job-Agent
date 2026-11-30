import { test, expect, setSystemTime } from "bun:test";
import * as routes from "./career_routes.ts";
import * as scanner from "./scanner.ts";
import { aPostuler } from "./apostuler.ts";
import { Registre } from "./identite.ts";
import { readFileSync } from "node:fs";

test("scanner cycle wires bounded enrichment before fit and persists its evidence", () => {
  const code = readFileSync(new URL("./scanner.ts", import.meta.url), "utf8");
  const cycle = code.slice(code.indexOf("async function cycle("), code.indexOf("async function comblerDates()"));
  expect(cycle).toContain("const card = await prepareCareerFit(originalCard)");
  expect(cycle.indexOf("const card = await prepareCareerFit(originalCard)")).toBeLessThan(cycle.indexOf("await runFit(card, description)"));
  expect(cycle).toContain("...careerRouteFields(card)");
  expect(cycle).toContain("const titleRefusal = discoveryTitleRefusal(title)");
  expect(cycle.indexOf("const titleRefusal = discoveryTitleRefusal(title)")).toBeLessThan(cycle.indexOf("await describe(c)"));
  expect(cycle).toContain("if (!inline && details >= DETAIL_CAP)");
  expect(cycle).toContain("if (!inline) details++");
  expect(cycle).toContain("discoveryRichness(b) - discoveryRichness(a)");
  expect(cycle).toContain("decider(originalCard)");
  expect(cycle).toContain("decider(card)");
  expect(cycle).toContain("newAutonomousFits++");
  expect(cycle).toContain("wakeApplicationWorker()");
  expect(cycle.indexOf("await mirrorFit(offer)")).toBeLessThan(cycle.indexOf("newAutonomousFits++"));
});

test("scanner registers both original URL and verified route aliases", async () => {
  await withNow(async () => {
    expect(typeof scanner.registerCareerIdentity).toBe("function");
    const io = fixtures({ [card.url]: page(source()), [target]: page(html(posting(), '<a href="#apply">Postuler</a>')) });
    const enriched = await routes.enrichCareerRoute(card, { request: io.request, now });
    const reg = new Registre();
    scanner.registerCareerIdentity(reg, enriched);
    expect(reg.connait({ url: card.url })).toBe(true);
    expect(reg.connait({ url: target })).toBe(true);
  });
});


// This exercises queue projection without reading/writing the live journal or tracker.
test("verified route reaches aPostuler API row while offreUrl remains listing identity", async () => {
  await withNow(async () => {
    const io = fixtures({ [card.url]: page(source()), [target]: page(html(posting(), '<a href="#apply">Postuler</a>')) });
    const enriched = await routes.enrichCareerRoute(card, { request: io.request, now });
    const queue = aPostuler(undefined, [{ status: "à postuler", company: card.company, role: card.title, source: card.url }], { journal: [], radar: { [card.id]: enriched } });
    expect(queue.aFaire[0].offreUrl).toBe(card.url);
    expect(queue.aFaire[0].applicationUrl).toBe(target);
    expect(queue.aFaire[0].applicationRoute?.status).toBe("verified");
  });
});

test("a cross-board refresh uses current tracker evidence and drops the stale listing route", () => {
  const oldUrl = "https://fr.linkedin.com/jobs/view/developpeur-web-at-acme-4000000001";
  const liveUrl = "https://www.hellowork.com/fr-fr/emplois/10000002.html";
  const radar = {
    old: {
      id: "4000000001", company: "ACME", title: "Développeur Web F/H", url: oldUrl,
      location: "Paris", applicationRoute: {
        status: "blocked", sourceUrl: oldUrl, verifiedAt: new Date().toISOString(), reason: "old listing blocked",
      },
    },
  };
  const queue = aPostuler(undefined, [{
    status: "à postuler", company: "ACME", role: "Développeur Web H/F", source: liveUrl,
    notes: "Publication vivante vérifiée sur HelloWork.",
  }], { journal: [{
    at: Date.now(), url: oldUrl, title: "Développeur Web F/H", company: "ACME",
    status: "BLOQUE", dryRun: false, report: "Ancienne publication LinkedIn bloquée.",
  }], radar });
  expect(queue.aFaire[0].offreUrl).toBe(liveUrl);
  expect(queue.aFaire[0].recit).toBe("Publication vivante vérifiée sur HelloWork.");
  expect(queue.aFaire[0].lien).toBe(liveUrl);
  expect(queue.aFaire[0].lienDirect).toBe(false);
  expect(queue.aFaire[0].applicationRoute).toBeUndefined();
});

test("scanner prepares enriched card before building the fit prompt", async () => {
  await withNow(async () => {
    expect(typeof scanner.prepareCareerFit).toBe("function");
    const io = fixtures({ [card.url]: page(source()), [target]: page(html(posting(), '<a href="#apply">Postuler</a>')) });
    const enriched = await scanner.prepareCareerFit(card, (c) => routes.enrichCareerRoute(c, { request: io.request, now }));
    const prompt = scanner.fitPrompt(enriched, "Nous recrutons un développeur confirmé avec des collègues senior.");
    expect(prompt).toContain(card.url);
    expect(prompt).toContain(target);
    expect(scanner.discoveryTitleRefusal(enriched.title)).toBe("");
  });
});

test("route projection expires stale proofs and never promotes unverified targets", () => {
  expect(typeof routes.careerRouteFields).toBe("function");
  const stale = { ...card, applicationUrl: target, applicationAliases: [target], applicationRoute: { status: "verified", canonicalUrl: target, sourceUrl: card.url, verifiedAt: "2020-01-01T00:00:00Z", reason: "old" } };
  expect(routes.careerRouteFields(stale).applicationUrl).toBeUndefined();
  expect(routes.careerRouteFields({ ...stale, applicationRoute: { ...stale.applicationRoute, status: "blocked", verifiedAt: new Date().toISOString() } }).applicationUrl).toBeUndefined();
});


test("scanner query matrix does not target prohibited titles", () => {
  const forbidden = /ingenieur|engineer|\blead\b|\bexpert\b|\bsenior\b/;
  expect(scanner.SEARCH_QUERIES.filter((q) => forbidden.test(q.normalize("NFD").replace(/[\u0300-\u036f]/g, "")))).toEqual([]);
});

test("express discovery uses a compact high-recall developer matrix", () => {
  expect(scanner.FAST_SEARCH_QUERIES).toEqual([
    "développeur PHP", "développeur Symfony", "développeur full stack", "développeur React", "développeur Node.js",
  ]);
  expect(scanner.FAST_QUERIES_PER_CYCLE).toBe(4);
  expect(scanner.EXPRESS_CYCLE_MS).toBe(10 * 60 * 1000);
});

test("express cadence catches up immediately after a cycle longer than ten minutes", () => {
  const started = Date.parse("2030-11-18T10:00:00Z");
  expect(scanner.nextExpressDelay(null, started)).toBe(scanner.expressCycleMs(started));
  expect(scanner.nextExpressDelay(started, started + 30_000)).toBe(570_000); // 11 h Paris : cycle de 10 min
  expect(scanner.nextExpressDelay(started, started + 601_000)).toBe(0);
  expect(scanner.expressCycleMs(Date.parse("2030-11-18T02:00:00Z"))).toBe(scanner.NIGHT_EXPRESS_CYCLE_MS); // 3 h Paris
});

test("scanner cheaply vetoes hard titles but preserves confirmed developers", () => {
  expect(typeof scanner.discoveryTitleRefusal).toBe("function");
  for (const title of ["Lead Symfony", "Expert PHP", "Développeur référent", "Tech Lead PHP"]) expect(scanner.discoveryTitleRefusal(title)).not.toBe("");
  // « Senior » seul ne déclenche pas le veto (maxRequiredYears tranche sur la fiche).
  for (const title of ["Senior PHP Developer", "Développeur Senior PHP", "Développeur Sénior Symfony"]) expect(scanner.discoveryTitleRefusal(title)).toBe("");
  for (const title of [
    "Éducateur spécialisé (H/F)",
    "Opticien(ne) diplômé(e) H/F",
    "MAGASINIER-GESTIONNAIRE DE STOCKS (F/H)",
    "Chargé d'affaires bâtiment H/F",
    "AI Architect - CDI Paris - Exemple SA",
    "Conseiller de vente (H/F)",
  ]) expect(scanner.discoveryTitleRefusal(title)).toBe("poste non developpeur");
  // « Ingénieur » / « Engineer » : jugé au cas par cas par l'agent.
  for (const title of [
    "Développeur PHP confirmé",
    "Développeuse Symfony",
    "Développeur Full Stack",
    "Ingénieur PHP",
    "Ingénieur logiciel",
    "Backend Engineer",
    "Software Engineer Fullstack",
    "Conceptrice/Développeuse fullstack",
    "",
  ]) expect(scanner.discoveryTitleRefusal(title)).toBe("");
});

test("full inline public descriptions outrank teasers and do not consume remote fetch budget", () => {
  expect(typeof scanner.hasInlineDescription).toBe("function");
  expect(typeof scanner.discoveryRichness).toBe("function");
  const inline = { ...card, source: "lever", description: "Full verified public description ".repeat(25) };
  expect(scanner.hasInlineDescription(inline)).toBe(true);
  expect(scanner.hasInlineDescription({ ...card, description: "teaser" })).toBe(false);
  expect(scanner.discoveryRichness(inline)).toBeGreaterThan(scanner.discoveryRichness({ ...card, source: "linkedin" }));
});

const card = { id: "hw:1", title: "Développeur PHP Symfony H/F", company: "Acme", url: "https://www.hellowork.com/fr-fr/emplois/1.html", source: "hellowork" };
const target = "https://acme.teamtailor.com/jobs/123-developpeur-php";
const now = new Date("2030-09-12T12:00:00Z");
const withNow = async <T>(action: () => Promise<T>): Promise<T> => {
  setSystemTime(now);
  try { return await action(); }
  finally { setSystemTime(); }
};
const posting = (extra = {}) => ({ "@type": "JobPosting", title: card.title, hiringOrganization: { name: "Acme", url: "https://acme.fr" }, datePosted: "2030-09-05", validThrough: new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10), ...extra });
const html = (job = posting(), rest = "") => `<script type="application/ld+json">${JSON.stringify(job)}</script>${rest}`;
const source = () => html(posting(), `<a href="${target}">Postuler sur le site de l'entreprise</a>`);
const page = (body: string, status = 200, headers = {}) => ({ body, status, headers: { "content-type": "text/html", ...headers } });
const fixtures = (pages: Record<string, ReturnType<typeof page>>) => {
  const visited: string[] = [];
  return { visited, request: async (url: string) => { visited.push(url); if (!pages[url]) throw new Error(`Unexpected URL ${url}`); return pages[url]; } };
};

test.each([
  "http://acme.teamtailor.com/jobs/123", "https://user:pass@acme.teamtailor.com/jobs/123",
  "https://127.0.0.1/jobs/123", "https://2130706433/jobs/123", "https://[::1]/jobs/123",
  "https://localhost/jobs/123", "https://acme.teamtailor.com.evil.test/jobs/123",
  "https://evil.test/jobs/123", "https://acme.teamtailor.com:8443/jobs/123",
  "https://acme.teamtailor.com/redirect?url=https://evil.test", "https://acme.teamtailor.com/jobs/123?next=%2Fadmin",
])("unsafe declared destination is never requested: %s", async (unsafe) => {
  const io = fixtures({ [card.url]: page(html(posting(), `<a href="${unsafe}">Postuler</a>`)) });
  const result = await routes.enrichCareerRoute(card, { request: io.request, now });
  expect(io.visited).toEqual([card.url]);
  expect(result.applicationRoute?.status).toBe("unsafe");
  expect(result.applicationUrl).toBeUndefined();
});

test.each(["127.0.0.1", "10.0.0.1", "169.254.169.254", "100.64.0.1", "192.0.2.3", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "2001:db8::1", "2002:7f00:1::"])("public transport rejects non-public DNS: %s", async (address) => {
  expect(typeof routes.safePublicRequest).toBe("function");
  let sent = false;
  await expect(routes.safePublicRequest(target, { lookup: async () => ["93.184.216.34", address], send: async () => { sent = true; return page(""); } })).rejects.toThrow("non-public DNS");
  expect(sent).toBe(false);
});

test("public transport passes only the validated pinned IP to HTTPS sender", async () => {
  let calls = 0;
  const result = await routes.safePublicRequest(target, {
    lookup: async () => { calls++; return ["93.184.216.34"]; },
    send: async (url, address) => { expect(url).toBe(target); expect(address).toBe("93.184.216.34"); return page("ok"); },
  });
  expect(calls).toBe(1);
  expect(result.body).toBe("ok");
});

test.each([
  [page("Access denied", 403), "blocked"],
  [page("Login required", 401), "blocked"],
  [page("Too many requests", 429), "blocked"],
  [page("<title>Just a moment</title>"), "blocked"],
  [page("Gone", 410), "closed"],
  [page("Missing", 404), "closed"],
  [page(html(posting({ validThrough: "2020-01-01" }), '<a href="#apply">Postuler</a>')), "closed"],
  [page(html(posting(), '<p>This job is no longer available</p><a href="#apply">Postuler</a>')), "closed"],
  [page(html(posting({ title: "Autre poste" }), '<a href="#apply">Postuler</a>')), "unverified"],
  [page(html(posting({ hiringOrganization: { name: "Other" } }), '<a href="#apply">Postuler</a>')), "unverified"],
  [page(html(posting({ validThrough: undefined, datePosted: "2019-01-01" }), '<a href="#apply">Postuler</a>')), "unverified"],
  [page('<h1>Acme careers</h1><a href="#apply">Postuler</a>'), "unverified"],
  [page(html(posting()) + html(posting({ title: "Other" })) + '<a href="#apply">Postuler</a>'), "unverified"],
  [page("", 302, { location: "https://127.0.0.1/" }), "unverified"],
])("target verification fails closed without erasing the listing: %j", async (response, expectedStatus) => {
  const io = fixtures({ [card.url]: page(source()), [target]: response as ReturnType<typeof page> });
  const result = await routes.enrichCareerRoute({ ...card, applicationUrl: "https://old.acme.fr/jobs/old", applicationAliases: ["old"] }, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe(expectedStatus as string);
  expect(result.url).toBe(card.url);
  expect(result.applicationUrl).toBeUndefined();
  expect(result.applicationAliases).toEqual([]);
  expect(io.visited).toEqual([card.url, target]);
});

test("untrusted listing host is not fetched", async () => {
  const io = fixtures({});
  const result = await routes.enrichCareerRoute({ ...card, url: "https://attacker.example/jobs/1" }, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("unverified");
  expect(io.visited).toEqual([]);
});

test("blocked source never declares a closed job or follows its links", async () => {
  const io = fixtures({ [card.url]: page(source(), 403) });
  const result = await routes.enrichCareerRoute(card, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("blocked");
  expect(io.visited).toEqual([card.url]);
});

const wttjCard = { ...card, url: "https://www.welcometothejungle.com/fr/companies/acme/jobs/developpeur-php_paris", source: "wttj" };
const detailUrl = "https://api.welcometothejungle.com/api/v1/organizations/acme/jobs/developpeur-php_paris";
const wttjPage = (extra = {}) => page(JSON.stringify({ job: { name: card.title, status: "published", apply_url: target, archived_at: "2020-01-01", organization: { name: card.company, media_website_url: "https://acme.fr" }, ...extra } }), 200, { "content-type": "application/json" });

test("WTTJ public detail supplies declared employer route; prior archive date is not current status", async () => {
  const io = fixtures({ [detailUrl]: wttjPage(), [target]: page(html(posting(), '<a href="#apply">Postuler</a>')) });
  const result = await routes.enrichCareerRoute(wttjCard, { request: io.request, now });
  expect(result.applicationUrl).toBe(target);
  expect(result.applicationRoute?.sourceUrl).toBe(detailUrl);
  expect(io.visited).toEqual([detailUrl, target]);
});

test("WTTJ current archived status stops before employer fetch", async () => {
  const io = fixtures({ [detailUrl]: wttjPage({ status: "archived" }) });
  const result = await routes.enrichCareerRoute(wttjCard, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("closed");
  expect(io.visited).toEqual([detailUrl]);
});

test("WTTJ native application is not fabricated into an external employer route", async () => {
  const io = fixtures({ [detailUrl]: wttjPage({ apply_url: null }) });
  const result = await routes.enrichCareerRoute(wttjCard, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("not_found");
  expect(result.applicationUrl).toBeUndefined();
});

test("France Travail verifies the exact public detail then exposes its declared partner route", async () => {
  const ftCard = { ...card, url: "https://candidat.francetravail.fr/offres/recherche/detail/1000002", source: "francetravail" };
  const detail = "https://candidat.francetravail.fr/api-descriptifoffre/offre/1000002";
  const apply = "https://candidat.francetravail.fr/offres/recherche/detail.detailstandalone.postuler.contact:chargercontact?t:ac=1000002";
  const partner = "https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/100000002W?xtor=AL-406";
  const response = JSON.stringify({ _tapestry: { content: [["contactZone", `<a id='idLienPartenaire' href='${partner.replace("&", "&amp;")}'>APEC</a>`]] } });
  const io = fixtures({
    [detail]: page(JSON.stringify({ numeroOffre: "Offre n° 1000002", intituleOffre: card.title }), 200, { "content-type": "application/json" }),
    [apply]: page(response, 200, { "content-type": "application/json" }),
  });

  const result = await routes.enrichCareerRoute(ftCard, { request: io.request, now });

  expect(result.applicationUrl).toBe(partner);
  expect(result.applicationRoute).toMatchObject({ status: "verified", evidence: "public-ats-metadata", sourceUrl: detail, verificationUrl: apply });
  expect(io.visited).toEqual([detail, apply]);
});

test("France Travail rejects mismatched identity and never requests the application route", async () => {
  const ftCard = { ...card, url: "https://candidat.francetravail.fr/offres/recherche/detail/1000002", source: "francetravail" };
  const detail = "https://candidat.francetravail.fr/api-descriptifoffre/offre/1000002";
  const io = fixtures({
    [detail]: page(JSON.stringify({ numeroOffre: "Offre n° 1000002", intituleOffre: "Autre poste" }), 200, { "content-type": "application/json" }),
  });

  const result = await routes.enrichCareerRoute(ftCard, { request: io.request, now });

  expect(result.applicationRoute?.status).toBe("unverified");
  expect(result.applicationUrl).toBeUndefined();
  expect(io.visited).toEqual([detail]);
});

test("France Travail uses its exact native application route when no partner is declared", () => {
  const apply = "https://candidat.francetravail.fr/candidature/postulerenligne/216MNFX";
  const body = JSON.stringify({ _tapestry: { content: [], inits: ["offre/contact:init", ["offre/postulerEnLigne:init", apply]] } });
  expect(routes.franceTravailDeclaredApplication(body, "216MNFX")).toEqual([apply]);
});

const meteojobUrl = "https://www.meteojob.com/jobs/10000002";
const meteojobTarget = "https://acme.teamtailor.com/jobs/123-developpeur-php";
const meteojobState = (extra = {}) => `<script id="candidate-front-state" type="application/json">${JSON.stringify({
  "app:job-opening:10000002": { jobOffer: {
    id: "10000002", status: "PUBLISHED", title: card.title, company: { name: card.company },
    url: { jobOffer: "/jobs/10000002", redirect: meteojobTarget }, ...extra,
  } },
})}</script>`;

test("France Travail follows an exact Meteojob declaration to its verified employer form", async () => {
  await withNow(async () => {
    const ftCard = { ...card, url: "https://candidat.francetravail.fr/offres/recherche/detail/1000002", source: "francetravail" };
    const detail = "https://candidat.francetravail.fr/api-descriptifoffre/offre/1000002";
    const apply = "https://candidat.francetravail.fr/offres/recherche/detail.detailstandalone.postuler.contact:chargercontact?t:ac=1000002";
    const response = JSON.stringify({ _tapestry: { content: [["contactZone", `<a id='idLienPartenaire' href='${meteojobUrl}'>Meteojob</a>`]] } });
    const io = fixtures({
      [detail]: page(JSON.stringify({ numeroOffre: "Offre n° 1000002", intituleOffre: card.title })),
      [apply]: page(response),
      [meteojobUrl]: page(meteojobState()),
      [meteojobTarget]: page(html(posting(), '<a href="#postuler">Postuler</a>')),
    });

    const result = await routes.enrichCareerRoute(ftCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(meteojobTarget);
    expect(result.applicationRoute).toMatchObject({
      status: "verified", declaredUrl: meteojobUrl, verificationUrl: meteojobTarget,
      sourceUrl: detail, evidence: "public-ats-metadata",
    });
    expect(io.visited).toEqual([detail, apply, meteojobUrl, meteojobTarget]);
  });
});

test("a malformed Meteojob hop never replaces the exact partner route declared by France Travail", async () => {
  await withNow(async () => {
    const ftCard = { ...card, url: "https://candidat.francetravail.fr/offres/recherche/detail/1000002", source: "francetravail" };
    const detail = "https://candidat.francetravail.fr/api-descriptifoffre/offre/1000002";
    const apply = "https://candidat.francetravail.fr/offres/recherche/detail.detailstandalone.postuler.contact:chargercontact?t:ac=1000002";
    const response = JSON.stringify({ _tapestry: { content: [["contactZone", `<a id='idLienPartenaire' href='${meteojobUrl}'>Meteojob</a>`]] } });
    const io = fixtures({
      [detail]: page(JSON.stringify({ numeroOffre: "Offre n° 1000002", intituleOffre: card.title })),
      [apply]: page(response),
      [meteojobUrl]: page(meteojobState({ id: "other" })),
    });

    const result = await routes.enrichCareerRoute(ftCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(meteojobUrl);
    expect(result.applicationRoute?.status).toBe("verified");
    expect(io.visited).toEqual([detail, apply, meteojobUrl]);
  });
});

test("a direct Meteojob card requires matching published metadata before following its redirect", async () => {
  await withNow(async () => {
    const io = fixtures({
      [meteojobUrl]: page(meteojobState()),
      [meteojobTarget]: page(html(posting(), '<a href="#postuler">Postuler</a>')),
    });
    const result = await routes.enrichCareerRoute({ ...card, url: meteojobUrl }, { request: io.request, now });
    expect(result.applicationUrl).toBe(meteojobTarget);
    expect(io.visited).toEqual([meteojobUrl, meteojobTarget]);
  });
});

test("a direct native Meteojob application is actionable on its exact published page", async () => {
  await withNow(async () => {
    const state = meteojobState({ url: { jobOffer: "/jobs/10000002" } });
    const io = fixtures({
      [meteojobUrl]: page(`${state}<button type="button">Postuler à cette offre</button>`),
    });

    const result = await routes.enrichCareerRoute({ ...card, url: meteojobUrl }, { request: io.request, now });

    expect(result.applicationUrl).toBe(meteojobUrl);
    expect(result.applicationRoute).toMatchObject({
      status: "verified",
      canonicalUrl: meteojobUrl,
      verificationUrl: meteojobUrl,
      sourceUrl: meteojobUrl,
      evidence: "public-ats-metadata",
    });
    expect(io.visited).toEqual([meteojobUrl]);
  });
});

test("a direct Talent card verifies its current native page without following an opaque redirect", async () => {
  await withNow(async () => {
    const talentUrl = "https://fr.talent.com/view?id=1000000000000001";
    const talentCard = { ...card, id: "talent:1000000000000001", url: talentUrl };
    const body = html(posting({
      identifier: { "@type": "PropertyValue", value: "1000000000000001" },
    }), '<a href="/redirect?id=1000000000000001&amp;action=f-link"><span>Postuler</span></a>');
    const io = fixtures({ [talentUrl]: page(body) });
    const result = await routes.enrichCareerRoute(talentCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(talentUrl);
    expect(result.applicationRoute).toMatchObject({
      status: "verified", canonicalUrl: talentUrl, verificationUrl: talentUrl,
      sourceUrl: talentUrl, evidence: "public-job-page",
    });
    expect(io.visited).toEqual([talentUrl]);
  });
});

test("a current Free-Work native job verifies its exact public application page", async () => {
  await withNow(async () => {
    const listing = "https://www.free-work.com/fr/tech-it/job-mission/developpeur-front-end-javascript-node-react-angular-vue/developpeur-node-js-vue";
    const api = "https://www.free-work.com/api/job_postings/developpeur-node-js-vue?jobSlug=developpeur-front-end-javascript-node-react-angular-vue";
    const freeworkCard = { ...card, title: "Développeur Node.JS & Vue", company: "Acme Tech", url: listing, source: "freework" };
    const detail = {
      published: true, status: "published", title: freeworkCard.title,
      slug: "developpeur-node-js-vue", job: { slug: "developpeur-front-end-javascript-node-react-angular-vue" },
      company: { name: freeworkCard.company }, publishedAt: "2030-09-10T08:00:00+02:00",
      expiredAt: "2030-10-10T08:00:00+02:00", applicationType: "turnover", applicationUrl: null,
    };
    const io = fixtures({
      [api]: page(JSON.stringify(detail), 200, { "content-type": "application/ld+json" }),
      [listing]: page("<h1>Développeur Node.JS &amp; Vue</h1><button type='button'>Postuler</button>"),
    });
    const result = await routes.enrichCareerRoute(freeworkCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(listing);
    expect(result.applicationRoute).toMatchObject({
      status: "verified", canonicalUrl: listing, verificationUrl: listing,
      sourceUrl: api, evidence: "public-ats-metadata",
    });
    expect(io.visited).toEqual([api, listing]);
  });
});

test("Free-Work external metadata exposes its exact safe application URL", async () => {
  await withNow(async () => {
    const listing = "https://www.free-work.com/fr/tech-it/job-mission/developpeur-php-symfony-laravel-drupal/developpeur-php-symfony-h-f";
    const api = "https://www.free-work.com/api/job_postings/developpeur-php-symfony-h-f?jobSlug=developpeur-php-symfony-laravel-drupal";
    const apply = "https://fr.linkedin.com/jobs/view/developpeur-php-symfony-at-acme-4488839108";
    const freeworkCard = { ...card, url: listing, source: "freework" };
    const detail = {
      published: true, status: "published", title: card.title,
      slug: "developpeur-php-symfony-h-f", job: { slug: "developpeur-php-symfony-laravel-drupal" },
      company: { name: card.company }, publishedAt: "2030-09-10T08:00:00+02:00",
      expiredAt: "2030-10-10T08:00:00+02:00", applicationType: "url", applicationUrl: apply,
    };
    const io = fixtures({ [api]: page(JSON.stringify(detail), 200, { "content-type": "application/ld+json" }) });
    const result = await routes.enrichCareerRoute(freeworkCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(apply);
    expect(result.applicationRoute).toMatchObject({ status: "verified", sourceUrl: api, declaredUrl: apply });
    expect(io.visited).toEqual([api]);
  });
});

test("Dogfinance exposes the exact external route declared by an active matching listing", async () => {
  await withNow(async () => {
    const listing = "https://dogfinance.com/offre/acme/developpeur-php-symfony-hf";
    const apply = "https://careers.acme.example/jobs/developpeur-php-symfony";
    const dogCard = { ...card, url: listing, source: "dogfinance" };
    const next = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { initialProps: { pageProps: { offreSSR: {
        status: 1, titre: card.title, auteur: { nom: card.company },
        urlSexy: "/offre/acme/developpeur-php-symfony-hf",
        datePub: Math.floor(Date.parse("2030-09-10T08:00:00Z") / 1000),
        typeCandid: "EXTERNE", urlCandid: apply,
      } } } },
    })}</script>`;
    const io = fixtures({ [listing]: page(next) });
    const result = await routes.enrichCareerRoute(dogCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(apply);
    expect(result.applicationRoute).toMatchObject({
      status: "verified", canonicalUrl: apply, declaredUrl: apply,
      sourceUrl: listing, verificationUrl: listing, evidence: "public-ats-metadata",
    });
    expect(io.visited).toEqual([listing]);
  });
});

test("Les Joies du Code exposes the exact applicationContact from a current matching JobPosting", async () => {
  await withNow(async () => {
    const listing = "https://lesjoiesducode.fr/emploi/developpeur-php-symfony-acme-paris-1301";
    const apply = "https://acme.teamtailor.com/jobs/123-developpeur-php/applications/new?utm_source=lesjoiesducode";
    const ljdcCard = { ...card, id: "lesjoiesducode:49160", url: listing, source: "lesjoiesducode" };
    const body = html(posting({
      applicationContact: { "@type": "ContactPoint", url: apply },
    }));
    const io = fixtures({ [listing]: page(body) });
    const result = await routes.enrichCareerRoute(ljdcCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(apply);
    expect(result.applicationRoute).toMatchObject({
      status: "verified", canonicalUrl: apply, declaredUrl: apply,
      sourceUrl: listing, verificationUrl: listing, evidence: "public-job-page",
    });
    expect(io.visited).toEqual([listing]);
  });
});

test("WeLoveDevs verifies the exact current native Candidature express route", async () => {
  await withNow(async () => {
    const listing = "https://welovedevs.com/fr/app/job/developpeur-php-symfony-acme";
    const wldCard = { ...card, id: "welovedevs:-WldPublicJob_123", url: listing, source: "welovedevs" };
    const io = fixtures({ [listing]: page(html(posting(), '<button type="button">Candidature express</button>')) });
    const result = await routes.enrichCareerRoute(wldCard, { request: io.request, now });

    expect(result.applicationUrl).toBe(listing);
    expect(result.applicationRoute).toMatchObject({
      status: "verified", canonicalUrl: listing, declaredUrl: listing,
      sourceUrl: listing, verificationUrl: listing, evidence: "public-job-page",
    });
    expect(io.visited).toEqual([listing]);
  });
});

const leverId = "310c14e0-7923-4c5a-9f02-73f0b63e134c";
const leverJob = `https://jobs.lever.co/acme/${leverId}`;
const leverApply = `${leverJob}/apply`;
const leverApi = `https://api.lever.co/v0/postings/acme/${leverId}?mode=json`;
const leverPage = (extra = {}) => page(JSON.stringify({ id: leverId, text: card.title, hostedUrl: leverJob, applyUrl: leverApply, ...extra }), 200, { "content-type": "application/json" });

test("declared Lever route verifies against published API exact tenant and id without claiming form access", async () => {
  const io = fixtures({ [detailUrl]: wttjPage({ apply_url: leverApply + "?lever-source=wttj" }), [leverApi]: leverPage() });
  const result = await routes.enrichCareerRoute(wttjCard, { request: io.request, now });
  expect(result.applicationUrl).toBe(leverApply);
  expect(result.applicationRoute).toMatchObject({ status: "verified", sourceUrl: detailUrl, verificationUrl: leverApi, evidence: "public-ats-metadata" });
  expect(io.visited).toEqual([detailUrl, leverApi]);
});

test("direct Lever discovered card retains listing and verifies its declared applyUrl", async () => {
  const io = fixtures({ [leverApi]: leverPage() });
  const result = await routes.enrichCareerRoute({ ...card, url: leverJob, source: "lever" }, { request: io.request, now });
  expect(result.url).toBe(leverJob);
  expect(result.applicationUrl).toBe(leverApply);
  expect(result.applicationRoute?.sourceUrl).toBe(leverApi);
});

test.each([{ id: "different" }, { hostedUrl: "https://jobs.lever.co/other/" + leverId }, { applyUrl: "https://jobs.lever.co/other/" + leverId + "/apply" }, { text: "Other role" }])("Lever rejects mismatched published identity: %j", async (extra) => {
  const io = fixtures({ [leverApi]: leverPage(extra) });
  const result = await routes.enrichCareerRoute({ ...card, url: leverJob }, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("unverified");
  expect(result.applicationUrl).toBeUndefined();
});

const smartJob = "https://jobs.smartrecruiters.com/ExempleSA/100000000000001-developpeur-web-react-h-f";
const smartApi = "https://api.smartrecruiters.com/v1/companies/ExempleSA/postings/100000000000001";
const smartCard = { ...card, title: "Développeur Web React H/F", company: "Exemple SA", url: smartJob };
const smartData = JSON.parse(readFileSync(new URL("./ats_discovery_source_fixtures/smart-detail.json", import.meta.url), "utf8"));
test("SmartRecruiters public metadata fixture verifies native application without scraping protected form", async () => {
  const io = fixtures({ [smartApi]: page(JSON.stringify(smartData), 200, { "content-type": "application/json" }) });
  const result = await routes.enrichCareerRoute(smartCard, { request: io.request, now });
  expect(result.applicationUrl).toBe(smartData.applyUrl);
  expect(result.applicationRoute).toMatchObject({ status: "verified", sourceUrl: smartApi, evidence: "public-ats-metadata" });
  expect(io.visited).toEqual([smartApi]);
});
test.each([
  [{ active: false }, "closed"], [{ visibility: "INTERNAL" }, "unverified"],
  [{ id: "123456789" }, "unverified"], [{ company: { name: "Exemple SA", identifier: "Other" } }, "unverified"],
  [{ applyUrl: "https://jobs.smartrecruiters.com/Other/100000000000001" }, "unverified"],
])("SmartRecruiters rejects inactive/private or mismatched metadata: %j", async (extra, status) => {
  const io = fixtures({ [smartApi]: page(JSON.stringify({ ...smartData, ...(extra as object) }), 200, { "content-type": "application/json" }) });
  const result = await routes.enrichCareerRoute(smartCard, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe(status as string);
  expect(result.applicationUrl).toBeUndefined();
});

test("an email-only target cannot be promoted to a verified form route", async () => {
  const io = fixtures({ [card.url]: page(source()), [target]: page(html(posting(), '<a href="mailto:jobs@acme.fr">Postuler</a>')) });
  const result = await routes.enrichCareerRoute(card, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("unverified");
  expect(result.applicationUrl).toBeUndefined();
});

test("multiple distinct declared routes require manual identity resolution", async () => {
  const io = fixtures({ [card.url]: page(source() + '<a href="https://acme.teamtailor.com/jobs/456-other">Postuler</a>') });
  const result = await routes.enrichCareerRoute(card, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("unverified");
  expect(io.visited).toEqual([card.url]);
});

test("an arbitrary board apply anchor cannot establish employer ownership of a different Lever tenant", async () => {
  const betaJob = leverJob.replace("/acme/", "/beta/");
  const betaApi = leverApi.replace("/acme/", "/beta/");
  const io = fixtures({
    [card.url]: page(`<h1>Acme ${card.title}</h1><a href="${betaJob}/apply">Postuler</a>`),
    [betaApi]: leverPage({ hostedUrl: betaJob, applyUrl: betaJob + "/apply" }),
  });
  const result = await routes.enrichCareerRoute(card, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("unverified");
  expect(result.applicationUrl).toBeUndefined();
  expect(io.visited).toEqual([card.url]);
});

test("a matching source JobPosting does not assign another Lever tenant to that employer", async () => {
  const betaJob = leverJob.replace("/acme/", "/beta/");
  const betaApi = leverApi.replace("/acme/", "/beta/");
  const io = fixtures({ [card.url]: page(html(posting(), `<a href="${betaJob}/apply">Postuler</a>`)), [betaApi]: leverPage({ hostedUrl: betaJob, applyUrl: betaJob + "/apply" }) });
  const result = await routes.enrichCareerRoute(card, { request: io.request, now });
  expect(result.applicationRoute?.status).toBe("unverified");
  expect(result.applicationUrl).toBeUndefined();
});

test("declared current ATS route is verified without replacing listing identity", async () => {
  expect(typeof routes.enrichCareerRoute).toBe("function");
  const io = fixtures({ [card.url]: page(source()), [target]: page(html(posting(), '<a href="#application">Postuler</a>')) });
  const enriched = await routes.enrichCareerRoute(card, { request: io.request, now });
  expect(enriched.url).toBe(card.url);
  expect(enriched.listingUrl).toBe(card.url);
  expect(enriched.applicationUrl).toBe(target);
  expect(enriched.applicationRoute).toMatchObject({ status: "verified", canonicalUrl: target, sourceUrl: card.url, verifiedAt: now.toISOString() });
  expect(enriched.applicationAliases).toEqual([target]);
  expect(io.visited).toEqual([card.url, target]);
});
