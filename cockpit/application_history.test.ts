import { describe, expect, setSystemTime, test } from "bun:test";
import { ApplicationHistory } from "./application_history.ts";
import * as historyModule from "./application_history.ts";

const apiOffer = (company = "ACME") => ({ company, title: "Développeur Symfony", offreUrl: `https://board.example/${company}`, statut: "AU_SUIVI", minutes: 64, langue: "fr", verdict: "fort" });

test("the API selector removes historical blockers without mutating manual pending records", () => {
  const pending = [apiOffer(), apiOffer("NEW")];
  const before = JSON.stringify(pending);
  const result = historyModule.analyzeAutonomousQueue(pending, [{ ...apiOffer(), status: "QUESTION" }]);
  expect(result.actionable).toEqual([pending[1]]);
  expect(result.blocked[0].reason).toBe("question-unresolved");
  expect(JSON.stringify(pending)).toBe(before);
});

test("an explicit correction reopens an older mistaken abandonment but not a submission", () => {
  const offer = apiOffer("Exemple SA");
  const abandoned = { ...offer, at: "2030-01-01T10:02:00Z", status: "ABANDON" };
  const reopened = { ...offer, at: "2030-01-01T10:05:00Z", status: "REOUVERT" };
  expect(historyModule.analyzeAutonomousQueue([offer], [abandoned, reopened]).actionable).toEqual([offer]);
  expect(historyModule.analyzeAutonomousQueue([offer], [
    { ...offer, at: "2030-01-01T10:03:00Z", status: "BLOQUE" }, reopened,
  ]).actionable).toEqual([offer]);
  const manual = { ...offer, at: "2030-01-01T10:04:00Z", status: "MANUEL", report: "[MANUEL] Exemple de blocage levé ensuite." };
  expect(historyModule.analyzeAutonomousQueue([offer], [manual]).blocked[0]?.reason).toBe("manual-required");
  expect(historyModule.analyzeAutonomousQueue([offer], [manual, reopened]).actionable).toEqual([offer]);
  // A newer MANUEL after the reopening blocks again.
  expect(historyModule.analyzeAutonomousQueue([offer], [manual, reopened, { ...manual, at: "2030-01-01T11:00:00Z" }]).blocked[0]?.reason).toBe("manual-required");
  expect(historyModule.analyzeAutonomousQueue([offer], [
    { ...offer, at: "2030-01-01T10:01:00Z", status: "POSTULE" }, reopened,
  ]).blocked[0]?.reason).toBe("already-submitted");
});

test("French application evidence from radar metadata replaces a missing language field", () => {
  const offer = { ...apiOffer("Exemple SA"), langue: "" };
  const fact = (report: string) => [{ company: offer.company, title: offer.title, url: "https://jobs.example/1", report }];
  expect(historyModule.analyzeAutonomousQueue([offer], [], fact("Description et questions obligatoires en français.")).actionable).toEqual([offer]);
  expect(historyModule.analyzeAutonomousQueue([offer], [], fact("Description en français, mais question obligatoire et formulaire en anglais.")).blocked[0]?.reason).toBe("french-not-verified");
});

test("a QUESTION record keeps the offer out of the autonomous queue", () => {
  const offer = apiOffer("Exemple SA");
  const question = { ...offer, at: "2030-01-01T10:00:00Z", status: "QUESTION", submissionAttempted: false, report: "Question obligatoire hors de la liste des faits connus." };
  expect(historyModule.analyzeAutonomousQueue([offer], [question]).blocked[0]?.reason).toBe("question-unresolved");
});

test("an unchanged Passerelles account wall stays out of the autonomous retry loop", () => {
  const offer = {
    ...apiOffer("Administration Exemple"),
    offreUrl: "https://choisirleservicepublic.gouv.fr/offre-emploi/developpeur-exemple-reference-1234/",
  };
  const blocked = {
    ...offer,
    at: "2030-01-01T10:00:00Z",
    status: "BLOQUE",
    appliedUrl: "https://passerelles.economie.gouv.fr/Pages/Offre/DetailOffre.aspx?idOffre=1234&action=jobapplication",
    report: "[BLOQUÉ-SITE] Passerelles exige la création d'un compte, aucune session ouverte.",
  };
  expect(historyModule.analyzeAutonomousQueue([offer], [blocked]).blocked[0]?.reason).toBe("blocked");
});

test("the shared selector blocks an explicit do-not-apply instruction without radar evidence", () => {
  const pending = {
    ...apiOffer("Exemple SA"),
    offreUrl: "https://jobs.example/offre/42",
    notes: "Ne pas postuler en l'état : attendre la réponse du recruteur.",
    recit: "Exemple de consigne laissée par l'utilisateur.",
  };

  const result = historyModule.analyzeAutonomousQueue([pending], []);

  expect(result.actionable).toEqual([]);
  expect(result.blocked).toEqual([{ offer: pending, reason: "consigne explicite de ne pas postuler" }]);
});

test("the shared selector deduplicates same-batch cross-board roles and retains hard constraints", () => {
  const good = apiOffer();
  const offers = [good, { ...good, offreUrl: "https://other.example/1" },
    ...["Senior Développeur", "Sénior Développeur", "Lead Développeur", "Ingénieur PHP", "Engineer PHP"].map(title => ({ ...good, title })),
    { ...apiOffer("English"), langue: "en" }, { ...apiOffer("Unknown"), langue: "" },
    { ...apiOffer("Far"), minutes: 91 }, { ...apiOffer("Unverified"), minutes: null },
    { ...apiOffer("NonDev"), title: "Ingénieur Déploiement et Administration d’applications" },
    { ...apiOffer("Java"), title: "Développeur Java Spring" },
    { ...apiOffer("Closed"), morte: true }, { ...apiOffer("Weak"), verdict: "faible" },
  ];
  expect(historyModule.analyzeAutonomousQueue(offers, []).actionable).toEqual([good]);
});

test("journal parsing rejects malformed or non-object records instead of failing open", () => {
  expect(historyModule.parseApplicationHistory('{"status":"POSTULE","at":123,"company":"ACME"}\n\n{"status":"MANUEL","at":"2030-01-01"}')).toHaveLength(2);
  for (const input of ['{"status":"POSTULE"}\n{bad}', 'null', '[]']) {
    expect(() => historyModule.parseApplicationHistory(input)).toThrow();
  }
});

test("history file reads fail closed and ATS apply aliases work without employer/title", async () => {
  const dir = await (await import("node:fs/promises")).mkdtemp("/tmp/application-history-");
  try {
    const path = `${dir}/journal.jsonl`;
    await Bun.write(path, JSON.stringify({ status: "POSTULE", url: "https://jobs.lever.co/acme/abcd-1234" }));
    const records = await historyModule.readApplicationHistory(path);
    expect(new ApplicationHistory(records).blockReason({ url: "https://jobs.lever.co/acme/abcd-1234/apply?utm_source=x" })).toBe("already-submitted");
    await expect(historyModule.readApplicationHistory(`${dir}/missing`)).rejects.toThrow();
    await Bun.write(path, '{bad}');
    await expect(historyModule.readApplicationHistory(path)).rejects.toThrow();
  } finally { await (await import("node:fs/promises")).rm(dir, { recursive: true, force: true }); }
});

test("the API exposes actionable and blocked offers separately while autonomy remains guarded", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("./server.ts", import.meta.url), "utf8");
  const start = source.indexOf("      try {\n        const history = await readApplicationHistory();");
  const end = source.indexOf("      // Ordre de passage", start);
  expect(start).toBeGreaterThan(0);
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(`async function route(d, lignes, url, readApplicationHistory, analyzeAutonomousQueue, getRadarOffers, probeLinkedinSession, isLinkedinJobUrl) { ${source.slice(start, end)} return Response.json(d); }`);
  const route = new Function(`${js}; return route;`)();
  const item = apiOffer();
  const call = (query: string, reader = async () => [{ ...item, status: "QUESTION" }], offered = item, session = "not_applicable") => route(
    { aFaire: [offered] }, [], new URL(`http://test/api/postuler${query}`), reader,
    historyModule.analyzeAutonomousQueue, () => [], async () => session,
    (value: string) => /linkedin\.com\/jobs\/view\//.test(value),
  );
  expect((await (await call("?autonomous=1")).json()).aFaire).toEqual([]);
  const manual = await (await call("")).json();
  expect(manual.aFaire).toEqual([]);
  expect(manual.bloquees).toEqual([{ ...item, blocage: "question-unresolved" }]);
  const failure = await call("?autonomous=1", async () => { throw new Error("unreadable"); });
  expect(failure.status).toBe(503);
  expect((await failure.json()).aFaire).toEqual([]);
  const linkedin = { ...apiOffer("LinkedIn Direct"), offreUrl: "https://fr.linkedin.com/jobs/view/software-engineer-1234567890" };
  expect((await (await call("?autonomous=1", async () => [], linkedin, "login_required:easy_apply")).json()).aFaire).toEqual([]);
  expect((await (await call("?autonomous=1", async () => [], linkedin, "ready:easy_apply")).json()).aFaire).toEqual([linkedin]);
});

test("durable manual submission proof survives a later tracker status downgrade", () => {
  for (const [proof, reason] of [[{ applied_at: "2030-01-01" }, "confirmation-required"], [{ application_proof: "confirmation-manuelle" }, "already-submitted"]] as const) {
    const h = new ApplicationHistory([{ company: "ACME", role: "Développeur Symfony", source: "https://old.example/job", status: "à postuler", ...proof }]);
    expect(h.blockReason({ company: "ACME", title: "Développeur Symfony", url: "https://new.example/job" })).toBe(reason);
  }
});

describe("review regressions: route aliases and employer identity", () => {
  const applied = 'https://jobs.lever.co/acme/310c14e0-7923-4c5a-9f02-73f0b63e134c';
  test.each([
    { applicationUrl: `${applied}/apply` },
    { applicationAliases: [`${applied}/apply`] },
    { applicationRoute: { status: 'verified', canonicalUrl: `${applied}/apply` } },
  ])('official route aliases preserve historical submission protection: %j', alias => {
    expect(new ApplicationHistory([{ url: applied, status: 'POSTULE' }]).blockReason({ url: 'https://board.example/new', ...alias })).toBe('already-submitted');
  });
  test('enqueue selector sees verified route aliases from persisted radar metadata', () => {
    const pending = apiOffer();
    const result = historyModule.analyzeAutonomousQueue([pending], [{ url: applied, status: 'POSTULE' }], [{ ...pending, url: pending.offreUrl, applicationUrl: `${applied}/apply`, applicationRoute: { status: 'verified', canonicalUrl: `${applied}/apply` } }]);
    expect(result.actionable).toHaveLength(0);
    expect(result.blocked[0].reason).toBe('already-submitted');
  });
  test('known actual employer takes precedence over recruiter labels and keys', () => {
    const h = new ApplicationHistory([{ company: 'Recruiter', actualEmployer: 'ACME', title: 'Développeur Symfony', url: 'https://board.example/one', status: 'POSTULE' }]);
    expect(h.blockReason({ company: 'Recruiter', actualEmployer: 'Beta', companyAliases: ['Recruiter'], job_key: 'recruiter|developpeur symfony', title: 'Développeur Symfony', url: 'https://board.example/two' })).toBe('');
    expect(h.blockReason({ company: 'ACME', title: 'Développeur Symfony', url: 'https://board.example/three' })).toBe('already-submitted');
  });
  test('parent brand and named subsidiary deduplicate the same exact cross-board role', () => {
    const h = new ApplicationHistory([{
      company: 'Exemplia Services Numériques',
      title: 'Développeur Python H/F',
      url: 'https://old-board.example/exemplia-python',
      status: 'POSTULE',
    }]);
    expect(h.blockReason({
      company: 'Exemplia',
      title: 'Développeur Python H/F',
      url: 'https://new-board.example/exemplia-python',
    })).toBe('already-submitted');
  });
  test('generic single-word agency labels never merge unrelated employers', () => {
    const h = new ApplicationHistory([{
      company: 'Digital Solutions', title: 'Développeur PHP', url: 'https://old.example/1', status: 'POSTULE',
    }]);
    expect(h.blockReason({ company: 'Digital', title: 'Développeur PHP', url: 'https://new.example/2' })).toBe('');
  });
  test('numeric company suffixes remain distinct when significant-word filtering drops the number', () => {
    const h = new ApplicationHistory([{
      company: 'Entreprise 1', title: 'Développeur PHP', url: 'https://old.example/1', status: 'POSTULE',
    }]);
    expect(h.blockReason({ company: 'Entreprise 2', title: 'Développeur PHP', url: 'https://new.example/2' })).toBe('');
  });
  test.each(['/carrieres', '/fr/carrières/', '/carrieres?lang=fr', '/emplois', '/candidatures'])('shared French career path %s is never a vacancy bridge', path => {
    const officialUrl = `https://recruiter.example${path}`;
    expect(new ApplicationHistory([{ company: 'ACME', title: 'Développeur PHP', officialUrl, status: 'POSTULE' }]).blockReason({ company: 'Beta', title: 'Développeur Java', officialUrl })).toBe('');
  });
});

const offer = { company: "ACME", title: "Développeur Symfony", url: "https://new.example/job/2" };

describe("historical autonomy decisions", () => {
  test("a shared recruiter signup page never bridges two different vacancies", () => {
    const h = new ApplicationHistory([
      { company: "Exemple Talents", title: "Fullstack Developer", url: "https://board.example/fullstack", appliedUrl: "https://app.recruteur.example/subscribe?utm_source=x", status: "QUESTION" },
      { company: "Exemple Talents", title: "Backend Engineer", url: "https://board.example/backend", appliedUrl: "https://app.recruteur.example/subscribe?utm_source=x", status: "ABANDON" },
    ]);
    expect(h.blockReason({ company: "Exemple Talents", title: "Fullstack Developer", url: "https://board.example/fullstack" })).toBe("question-unresolved");
  });
  test("retains persisted source URLs, IDs, job keys and actual-employer aliases through neutral records", () => {
    const records = [
      { company: "Recruiter", actualEmployer: "ACME", title: "Développeur PHP Symfony", url: "https://board.example/old", appliedUrl: "https://ats.example/apply/17", status: "POSTULE", dryRun: false },
      { company: "ACME", role: "Développeur PHP Symfony", source: "https://board.example/new", job_key: "acme|developpeur php symfony", sources: ["https://board.example/third"], aliasIds: ["linkedin:12345678"], status: "à postuler" },
    ];
    const h = new ApplicationHistory(records);
    for (const probe of [
      { url: "https://ats.example/apply/17" }, { url: "https://board.example/third" },
      { id: "linkedin:12345678" }, { job_key: "acme|developpeur php symfony" },
      { company: "ACME", title: "Dev Symfony / PHP H/F", url: "https://fourth.example/job" },
    ]) expect(h.blockReason(probe)).toBe("already-submitted");
    expect(new ApplicationHistory(JSON.parse(JSON.stringify(records))).blockReason({ id: "linkedin:12345678" })).toBe("already-submitted");
  });
  test("anonymous employers and shared generic career pages cannot merge unrelated roles", () => {
    const h = new ApplicationHistory([
      { company: "ZZ_Confidentiel", title: offer.title, url: "https://board.example/one", status: "POSTULE" },
      { company: "Recruiter", title: "Développeur PHP", url: "https://board.example/php", officialUrl: "https://recruiter.example/careers", status: "POSTULE" },
    ]);
    expect(h.blockReason({ company: "ZZ_Confidentiel", title: offer.title, url: "https://board.example/two" })).toBe("");
    expect(h.blockReason({ company: "Recruiter", title: "Développeur Java", url: "https://board.example/java", officialUrl: "https://recruiter.example/careers" })).toBe("");
  });
  test("does not collapse distinct ATS query job IDs or APEC suffix IDs", () => {
    const h = new ApplicationHistory([
      { url: "https://ats.example/apply?jobId=12", status: "POSTULE" },
      { url: "https://www.apec.fr/detail-offre/123456A", status: "POSTULE" },
    ]);
    expect(h.blockReason({ url: "https://ats.example/apply?jobId=13" })).toBe("");
    expect(h.blockReason({ url: "https://www.apec.fr/detail-offre/123456B" })).toBe("");
  });
  test.each([
    ["QUESTION", "question-unresolved"], ["MANUEL", "manual-required"],
    ["MANUAL_REQUIRED", "manual-required"], ["ABANDON", "abandoned"],
    ["ABANDONNE", "abandoned"], ["BLOQUE", "blocked"],
    ["ECHEC", "confirmation-required"], ["EN_COURS", "active-attempt"],
  ])("%s cannot be cycled by a later pending/no-op event", (status, reason) => {
    const h = new ApplicationHistory([
      { ...offer, url: "https://old.example/job/1", status, dryRun: false },
      { ...offer, status: "AUCUN", dryRun: false },
      { company: offer.company, role: offer.title, source: offer.url, status: "à postuler" },
    ]);
    expect(h.blockReason(offer)).toBe(reason);
  });
  test("an old site block expires so a republished job can be tried again", () => {
    const recent = new Date().toISOString();
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    expect(new ApplicationHistory([{ ...offer, status: "BLOQUE", at: recent }]).blockReason(offer)).toBe("blocked");
    expect(new ApplicationHistory([{ ...offer, status: "BLOQUE", at: old }]).blockReason(offer)).toBe("");
  });
  test("a browser-control outage cools off quickly while a real site wall keeps the seven-day delay", () => {
    const oneHourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    const browserFailure = "[BLOQUÉ-SITE] Connexion au navigateur expirée et pilotage graphique non autorisé, aucun envoi.";
    const legalWall = "[BLOQUÉ-SITE] Les CGU obligatoires sont inaccessibles, aucun envoi.";
    expect(new ApplicationHistory([{ ...offer, status: "BLOQUE", at: oneHourAgo, report: browserFailure }]).blockReason(offer)).toBe("blocked");
    expect(new ApplicationHistory([{ ...offer, status: "BLOQUE", at: threeHoursAgo, report: browserFailure }]).blockReason(offer)).toBe("");
    expect(new ApplicationHistory([{ ...offer, status: "BLOQUE", at: threeHoursAgo, report: legalWall }]).blockReason(offer)).toBe("blocked");
  });
  test("POSTULE dominates every later downgrade, while unrelated recruiter roles remain open", () => {
    const h = new ApplicationHistory([
      { ...offer, status: "POSTULE", dryRun: false },
      { ...offer, status: "ABANDON", dryRun: false },
      { ...offer, status: "MANUEL", dryRun: false },
    ]);
    expect(h.blockReason(offer)).toBe("already-submitted");
    expect(h.blockReason({ ...offer, title: "Développeur Java", url: "https://new.example/job/3" })).toBe("");
  });
  test("ambiguous submission requires confirmation rather than an automatic retry", () => {
    const h = new ApplicationHistory([{ ...offer, status: "MANUEL", report: "Échec ambigu après soumission : confirmation nécessaire, ne pas retenter." }]);
    expect(h.blockReason(offer)).toBe("confirmation-required");
  });
  test("an attempted submission without confirmation never expires as a site block", () => {
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const h = new ApplicationHistory([{
      ...offer, status: "BLOQUE", at: old,
      submissionAttempted: true, submissionConfirmed: false,
      report: "Après le clic, vérification de l’adresse e-mail. Candidature NON confirmée.",
    }]);
    expect(h.blockReason(offer)).toBe("confirmation-required");
  });
  test("dry runs and global empty-queue summaries are not submissions", () => {
    const h = new ApplicationHistory([
      { ...offer, status: "POSTULE", dryRun: true },
      { ...offer, status: "POSTULE", dryRun: "true" },
      { ...offer, status: "AUCUN", report: "2 QUESTION, 1 MANUEL, 3 ABANDON" },
    ]);
    expect(h.blockReason(offer)).toBe("");
  });
});


test("an AUCUN record that carries a per-offer verdict is a decision, not a queue summary", () => {
  const offer = { url: "https://board.example/x", company: "Exemple SA", title: "Développeur Python H/F" };
  const recent = new Date().toISOString();
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const history = (report: string, at = recent) => new historyModule.ApplicationHistory([{ ...offer, status: "AUCUN", dryRun: false, report, at }]);
  expect(history("[BLOQUÉ-SITE] création de compte obligatoire").blockReason(offer)).toBe("blocked");
  expect(history("[BLOQUÉ-SITE] création de compte obligatoire", old).blockReason(offer)).toBe("");
  expect(history("[ANTI-DOUBLON] même route qu'une autre annonce").blockReason(offer)).toBe("abandoned");
  expect(history("[MANUEL] e-mail prêt à envoyer").blockReason(offer)).toBe("manual-required");
  expect(history("File relue : 20 offres, toutes déjà traitées").blockReason(offer)).toBe("");
});

test("an unchanged HelloWork account wall sleeps until the vacancy route actually changes", () => {
  const blocked = {
    company: "Exemple SA",
    role: "Développeur Python",
    source: "https://www.hellowork.com/fr-fr/emplois/12345678.html",
    status: "à postuler",
    updated_at: "2030-01-01",
    notes: "[BLOQUÉ-SITE] HelloWork exige la création d'un compte et aucune session candidat n'est ouverte.",
  };
  const history = new ApplicationHistory([blocked]);

  expect(history.blockReason({ ...blocked, title: blocked.role, url: blocked.source })).toBe("blocked");
  expect(history.blockReason({
    company: blocked.company,
    title: blocked.role,
    url: "https://jobs.example/offres/developpeur-python",
  })).toBe("");
});

describe("closed-offer exige une preuve plus récente que la réouverture", () => {
  const url = "https://jobs.example/annonce/42";
  const radarAt = Date.parse("2030-01-01T10:00:00Z");
  // Forme d'une ligne de la file : apostuler.ts recopie `morte` et `lienVuLe` du radar ;
  // les offres du radar passées en métadonnées excluent les mortes (radarOffersFrom).
  const offer = { company: "Exemple SA", title: "Développeur Symfony", offreUrl: url, lien: url, lieu: "Paris", minutes: 30, langue: "fr", verdict: "fort", morte: true, motifMort: "annonce clôturée", lienVuLe: radarAt };
  const manuel = { at: "2030-01-01T10:30:00Z", url, title: "Développeur Symfony", company: "Exemple SA", status: "MANUEL", report: "[MANUEL] compte candidat requis." };
  const reouvert = { at: "2030-01-01T11:00:00Z", url, title: "Développeur Symfony", company: "Exemple SA", status: "REOUVERT", report: "[RÉOUVERT] page relue ouverte" };

  test("sans réouverture, la clôture du radar bloque", () => {
    expect(historyModule.analyzeAutonomousQueue([offer], []).blocked[0]?.reason).toBe("closed-offer");
  });
  test("un REOUVERT postérieur à la vérification du radar lève closed-offer et MANUEL", () => {
    expect(historyModule.analyzeAutonomousQueue([offer], [manuel, reouvert]).actionable).toEqual([offer]);
  });
  test("une revérification du radar postérieure au REOUVERT qui conclut encore à la clôture bloque", () => {
    const reverifiee = { ...offer, motifMort: "page supprimée", lienVuLe: Date.parse("2030-01-01T12:00:00Z") };
    expect(historyModule.analyzeAutonomousQueue([reverifiee], [manuel, reouvert]).blocked[0]?.reason).toBe("closed-offer");
  });
  test("closedOfferEvidence : aucune preuve, aucun blocage ; une clôture non datée cède à un REOUVERT daté", () => {
    expect(historyModule.closedOfferEvidence({ morte: false }, [], -Infinity)).toBe(false);
    expect(historyModule.closedOfferEvidence({ morte: true }, [], -Infinity)).toBe(true);
    expect(historyModule.closedOfferEvidence({ morte: true }, [], radarAt)).toBe(false);
    expect(historyModule.closedOfferEvidence({ morte: false }, [{ morte: true, lienVuLe: radarAt + 1 }], radarAt)).toBe(true);
  });
});

// La file doit porter la date de la vérification de clôture : sans elle, un REOUVERT ne pourrait
// jamais être comparé à une revérification du radar plus récente.
test("aPostuler recopie morte et lienVuLe du radar sur la ligne de la file", async () => {
  const { aPostuler } = await import("./apostuler.ts");
  const url = "https://jobs.example/annonce/77";
  const at = Date.parse("2030-01-02T10:00:00Z");
  const queue = aPostuler(undefined, [{ status: "à postuler", company: "Exemple SA", role: "Développeur Node.js", source: url, location: "Paris" }],
    { journal: [], radar: { "example:77": { id: "example:77", url, company: "Exemple SA", title: "Développeur Node.js", verdict: "fort", morte: true, motifMort: "page supprimée", lienVuLe: at } } });
  expect(queue.aFaire[0].morte).toBe(true);
  expect(queue.aFaire[0].lienVuLe).toBe(at);
  const reouvert = { at: "2030-01-01T10:00:00Z", url, company: "Exemple SA", title: "Développeur Node.js", status: "REOUVERT" };
  expect(historyModule.analyzeAutonomousQueue([{ ...queue.aFaire[0], langue: "fr" }], [reouvert]).blocked[0]?.reason).toBe("closed-offer");
});
