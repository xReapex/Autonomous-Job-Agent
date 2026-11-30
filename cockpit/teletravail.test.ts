// Télétravail complet France (search.fullRemoteAnywhereInFrance) : helper partagé,
// garde-fou autonome, file, rapport, recherches nationales et prompt d'évaluation.
import { describe, expect, test } from "bun:test";
import { isFullRemote, lieuEnFrance, lieuHorsZone, texteTeletravailComplet } from "./teletravail.ts";
import { autonomousBlockReason } from "./autonomous_guard.ts";
import { analyzeAutonomousQueue } from "./application_history.ts";
import { buildReport, recommendationOf, verdictProposable } from "./report.ts";
import { Registre, clefOffre } from "./identite.ts";
import { ageJours, evaluationReplayBlocked, fitPrompt, horsZoneSansTeletravail } from "./scanner.ts";
import { ApplicationHistory } from "./application_history.ts";
import { communeOf, isAlwaysAcceptedCity, minutesOf, MAX_MINUTES } from "./trajet.ts";
import { autonomousEligibleOffers } from "./automation_queue.ts";
import { priorite } from "./priorite.ts";
import {
  buildFreeWorkSearchUrl, buildHelloworkSearchUrl, buildWeLoveDevsSearchUrl, buildWttjFreshSearchRequest,
  cardInZone, harvestRemoteFrance, linkedinSearchArgs, parseHelloworkSearch, parseLesJoiesDuCodeSearch,
  parseWeLoveDevsSearch, searchWttjFreshJobs,
} from "./sources.ts";

describe("isFullRemote : preuve explicite, contradiction gagnante", () => {
  test.each([
    "Poste en 100 % télétravail",
    "100% télétravail",
    "Télétravail complet",
    "Télétravail total",
    "Full remote",
    "full-remote",
    "100% remote",
    "Remote-first, sans présence obligatoire",
    "Entièrement à distance",
    "Full remote, séminaire 2 jours par trimestre à Lyon",
    "Full remote. Déplacements ponctuels à Nantes.",
    "Full remote, pas de présence sur site",
    "Nous vendons des services digitaux hybrides. Poste en full remote.",
  ])("positif : %s", (texte) => {
    expect(texteTeletravailComplet(texte)).toBe(true);
  });

  test.each([
    "Hybride",
    "Full remote ou hybride au choix",
    "Full remote, 2 jours sur site par semaine",
    "Télétravail partiel",
    "Télétravail possible",
    "3 jours de télétravail par semaine",
    "Télétravail : 2 jours",
    "Jours de présence : lundi et jeudi",
    "100 % télétravail, présentiel obligatoire le lundi",
    "Full remote, présence 1 jour par mois au bureau",
    "Le poste n'est pas en full remote",
    "Écarts : pas de télétravail complet",
    "Remote-first",
    "Télétravail",
    "Remote",
    "Télétravail ponctuel",
  ])("négatif ou non prouvé : %s", (texte) => {
    expect(texteTeletravailComplet(texte)).toBe(false);
  });

  test("libellés de board : valeurs brutes et libellés normalisés", () => {
    expect(isFullRemote({ remote: "fulltime" })).toBe(true);          // WTTJ brut
    expect(isFullRemote({ remote: "fullTime" })).toBe(true);          // WeLoveDevs brut
    expect(isFullRemote({ remote: "Télétravail complet" })).toBe(true);
    expect(isFullRemote({ remote: "Hybride · 3 j/sem." })).toBe(false);
    expect(isFullRemote({ remote: "Télétravail partiel" })).toBe(false);
    expect(isFullRemote({ remote: "" })).toBe(false);
    expect(isFullRemote(null)).toBe(false);
  });

  test("une contradiction dans la fiche ou le rapport l'emporte sur le libellé", () => {
    expect(isFullRemote({ remote: "Télétravail complet", description: "2 jours sur site par semaine." })).toBe(false);
    expect(isFullRemote({ teletravailComplet: true, evidenceText: "Écarts : hybride, 2 jours à Lyon." })).toBe(false);
    expect(isFullRemote({ teletravailComplet: true, evidenceText: "Forces : Symfony." })).toBe(true);
    // Le filtre « remote » de LinkedIn n'est pas une preuve : il faut la fiche.
    expect(isFullRemote({ remote: "Remote", description: "Bureaux à Lyon avec 2 jours de télétravail" })).toBe(false);
  });

  test("lieux : France, étranger, hors Île-de-France", () => {
    expect(lieuEnFrance("Lyon, Auvergne-Rhône-Alpes, France")).toBe(true);
    expect(lieuEnFrance("Bruxelles, Belgique")).toBe(false);
    expect(lieuEnFrance("")).toBe(false);
    expect(lieuHorsZone("Lyon, Auvergne-Rhône-Alpes, France")).toBe(true);
    expect(lieuHorsZone("Lyon 5e - 69")).toBe(true);
    expect(lieuHorsZone("Torcy (77)")).toBe(false);
    expect(lieuHorsZone("Paris, Île-de-France, France")).toBe(false);
    expect(lieuHorsZone("Torcy")).toBe(false); // inconnu : rien n'est prouvé
  });
});

describe("garde-fou autonome", () => {
  const base = { title: "Développeur PHP Symfony", evidenceText: "Forces : Symfony." };

  test("full remote à Lyon : accepté sans trajet", () => {
    expect(autonomousBlockReason({ ...base, location: "Lyon, Auvergne-Rhône-Alpes, France", remote: "Télétravail complet", minutes: null })).toBe("");
    expect(autonomousBlockReason({ ...base, location: "Nantes - 44", teletravailComplet: true, minutes: null })).toBe("");
  });

  test("hybride hors Île-de-France : écarté", () => {
    expect(autonomousBlockReason({ ...base, location: "Lyon, Auvergne-Rhône-Alpes, France", remote: "Hybride", minutes: null }))
      .toBe("hors Île-de-France sans télétravail complet");
    expect(autonomousBlockReason({ ...base, location: "Lyon, Auvergne-Rhône-Alpes, France", remote: "Télétravail complet",
      evidenceText: "L'annonce impose 2 jours sur site par semaine à Lyon.", minutes: null }))
      .toBe("hors Île-de-France sans télétravail complet");
  });

  test("full remote hors de France : écarté", () => {
    expect(autonomousBlockReason({ ...base, location: "Genève, Suisse", remote: "Télétravail complet", minutes: null }))
      .toBe("télétravail complet hors de France");
  });

  test("Île-de-France inchangée", () => {
    expect(autonomousBlockReason({ ...base, location: "Paris 15e - 75", minutes: null })).toBe("");
    expect(autonomousBlockReason({ ...base, location: "Torcy", minutes: 80 })).toBe("");
    expect(autonomousBlockReason({ ...base, location: "Torcy", minutes: 91 })).toBe("trajet supérieur à 90 min");
    expect(autonomousBlockReason({ ...base, location: "Torcy", minutes: null })).toBe("trajet non vérifié");
    expect(autonomousBlockReason({ ...base, location: "Torcy", remote: "Hybride", minutes: null })).toBe("trajet non vérifié");
    // Les autres garde-fous restent prioritaires sur le télétravail complet.
    expect(autonomousBlockReason({ ...base, title: "Tech Lead PHP", location: "Lyon", remote: "Télétravail complet" }))
      .toBe("niveau lead/expert exclu");
  });

  test("file autonome : une ligne du suivi hérite de la preuve du radar", () => {
    const row = { company: "Acme", title: "Développeur Symfony", url: "https://example.org/jobs/lyon",
      lieu: "Lyon, Auvergne-Rhône-Alpes, France", minutes: null, verdict: "fort", langue: "fr" };
    const radar = { ...row, location: row.lieu, remote: "Télétravail complet", teletravailComplet: true, report: "Forces : Symfony." };
    expect(analyzeAutonomousQueue([row], [], [radar]).actionable).toHaveLength(1);
    const hybride = { ...radar, remote: "Hybride", teletravailComplet: false };
    const blocked = analyzeAutonomousQueue([row], [], [hybride]);
    expect(blocked.actionable).toHaveLength(0);
    expect(blocked.blocked[0].reason).toBe("hors Île-de-France sans télétravail complet");
  });

  test("priorité : le télétravail complet vaut le meilleur trajet, jamais « loin »", () => {
    const p = priorite({ remote: "Télétravail complet", km: 460 });
    expect(p.raisons).toContain("100 % télétravail");
    expect(p.frein).toBe("");
  });
});

describe("rapport quotidien", () => {
  const advice = "## Recommandation\nPostuler dès maintenant.";
  const offer = (id: string, extra: any = {}) => ({ id, title: "Développeur Symfony", company: id,
    url: `https://example.org/${id}`, location: "Lyon, Auvergne-Rhône-Alpes, France", verdict: "fort",
    langue: "fr", report: advice, ...extra });
  async function selection(offers: any[], cache: Record<string, number | null>) {
    let refreshed: string[] = [];
    const bindings = {
      state: { reported: [], dismissed: [], dismissedKeys: [] }, registreEngage: async () => new Registre(), getRadarOffers: () => offers,
      verdictProposable, REPORT_MAX_AGE_DAYS: 30, MAX_AGE_ANNONCE: 45, Registre, clefOffre, ageJours,
      refreshMany: async (locations: string[]) => { refreshed = locations; return cache; },
      minutesOf, communeOf, isAlwaysAcceptedCity, MAX_MINUTES, REMOTE_ANYWHERE: true, recommendationOf, isFullRemote,
      parisParts: () => ({ ymd: "2030-01-15" }), reportHealthText: () => "",
    };
    const report = await new Function(...Object.keys(bindings), `return (${buildReport.toString()})(state)`)(...Object.values(bindings));
    return { report, refreshed };
  }

  test("full remote Lyon : proposé, actionnable, sans calcul de trajet", async () => {
    const radar = [offer("Distant", { remote: "Télétravail complet", teletravailComplet: true })];
    const { report, refreshed } = await selection(radar, {});
    expect(refreshed).toEqual([]);
    expect(report.offers).toHaveLength(1);
    expect(report.offers[0].teletravailComplet).toBe(true);
    expect(report.offers[0].minutes).toBeUndefined();
    expect(report.offers[0].recommendation).toContain("Actionnable");
    expect(autonomousEligibleOffers(radar, report.offers)).toHaveLength(1);
  });

  test("hybride Lyon : visible mais bloqué, jamais enfilé", async () => {
    const radar = [offer("Hybride", { remote: "Hybride" })];
    const { report } = await selection(radar, {});
    expect(report.offers[0].recommendation).toContain("hors Île-de-France sans télétravail complet");
    expect(autonomousEligibleOffers(radar, report.offers)).toHaveLength(0);
  });
});

describe("scanner", () => {
  test("hors IdF : seule une fiche qui prouve le 100 % distant continue", () => {
    const lyon = { title: "Développeur PHP", location: "Lyon, Auvergne-Rhône-Alpes, France", source: "linkedin", remote: "" };
    expect(horsZoneSansTeletravail(lyon, "Bureaux à Lyon, 2 jours de télétravail.")).toBe(true);
    expect(horsZoneSansTeletravail(lyon, "Poste en full remote, séminaire annuel.")).toBe(false);
    expect(horsZoneSansTeletravail({ ...lyon, location: "Paris, Île-de-France, France" }, "Hybride")).toBe(false);
    const history = new ApplicationHistory();
    const candidate = { card: { ...lyon, id: "linkedin:1", url: "https://example.org/1", company: "Acme" }, description: "Développement PHP Symfony, hybride", score: 3 };
    expect(evaluationReplayBlocked(candidate as any, new Set(), new Registre(), history)).toBe(true);
  });

  test("le prompt d'évaluation ne déclasse pas un full remote pour sa localisation", () => {
    const read = (path: string) => path.endsWith("profile_facts.md") ? "## Expérience — total\n5 ans\n## Formation\n" : "Critères";
    const prompt = fitPrompt({ id: "x", url: "https://example.org/x", title: "Développeur PHP",
      location: "Lyon, Auvergne-Rhône-Alpes, France", remote: "Télétravail complet" } as any, "Poste en full remote.", read);
    expect(prompt).toContain("Télétravail complet : OUI");
    expect(prompt).toContain("ne le déclasse jamais pour sa localisation");
    const hybride = fitPrompt({ id: "y", url: "https://example.org/y", title: "Développeur PHP", location: "Lyon", remote: "Hybride" } as any, "2 jours sur site.", read);
    expect(hybride).not.toContain("Télétravail complet : OUI");
  });
});

describe("recherches France entière en télétravail complet", () => {
  test("paramètres vérifiés par board", () => {
    const li = linkedinSearchArgs("développeur PHP", 1, { remoteFrance: true });
    expect(li.slice(li.indexOf("--geoid"), li.indexOf("--geoid") + 2)).toEqual(["--geoid", "105015875"]);
    expect(li.slice(li.indexOf("--remote"), li.indexOf("--remote") + 2)).toEqual(["--remote", "remote"]);
    expect(linkedinSearchArgs("développeur PHP")).toContain("104246759"); // IdF inchangée
    expect(linkedinSearchArgs("développeur PHP")).not.toContain("--remote");
    const fw = new URL(buildFreeWorkSearchUrl("PHP", 1, 30, true));
    expect(fw.searchParams.get("locationKeys")).toBe("fr~~~");
    expect(fw.searchParams.get("remoteMode")).toBe("full");
    expect(new URL(buildFreeWorkSearchUrl("PHP", 1, 30)).searchParams.has("remoteMode")).toBe(false);
    expect(new URL(buildWeLoveDevsSearchUrl("PHP", 1, true)).searchParams.get("refinementList[details.remotePolicy.frequency][0]")).toBe("fullTime");
    const hw = new URL(buildHelloworkSearchUrl("PHP", 1, { remoteFrance: true }));
    expect(hw.searchParams.get("l")).toBe("France");
    expect(hw.searchParams.get("t")).toBe("Complet");
    expect(new URL(buildHelloworkSearchUrl("PHP")).searchParams.get("l")).toBe("Ile-de-France");
    const wttj = new URLSearchParams(JSON.parse(String(buildWttjFreshSearchRequest("PHP", true).init.body)).requests[0].params);
    expect(JSON.parse(wttj.get("facetFilters")!)).toEqual([["remote:fulltime"], ["offices.country_code:FR"], ["language:fr"]]);
  });

  test("WTTJ : une offre lyonnaise n'est pas étiquetée Île-de-France", async () => {
    const now = new Date("2030-01-15T12:00:00Z");
    const hit = (reference: string, remote: string) => ({ reference, name: "Développeur PHP", slug: `dev-${reference}`,
      organization: { name: "Acme", slug: "acme" }, published_at: "2030-01-15T08:00:00Z", remote,
      offices: [{ city: "Lyon", state: "Auvergne-Rhône-Alpes", country_code: "FR" }] });
    const cards = await searchWttjFreshJobs("PHP", { remoteFrance: true, now,
      load: async () => ({ results: [{ hits: [hit("A1", "fulltime"), hit("B2", "partial")] }] }) });
    expect(cards.map((card) => card.id)).toEqual(["wttj:A1"]);
    expect(cards[0].location).toBe("Lyon, France");
    expect(cards[0].teletravailRecherche).toBe(true);
    expect(cardInZone(cards[0])).toBe(true);
  });

  test("filet : hors IdF seulement depuis une recherche télétravail, en France, sans libellé contraire", () => {
    const lyon = { title: "Dev", location: "Lyon, France", source: "linkedin" };
    expect(cardInZone(lyon)).toBe(false);
    expect(cardInZone({ ...lyon, teletravailRecherche: true })).toBe(true);
    expect(cardInZone({ ...lyon, teletravailRecherche: true, remote: "Hybride" })).toBe(false);
    expect(cardInZone({ ...lyon, location: "Genève, Suisse", teletravailRecherche: true })).toBe(false);
    expect(cardInZone({ ...lyon, location: "Paris, Île-de-France" })).toBe(true);
  });

  test("WeLoveDevs : lieu français hors IdF gardé seulement si la politique est fullTime", () => {
    const row = (id: string, frequency: string) => ({ id, objectID: id, title: "Développeur Symfony", seoAlias: `dev-${id.toLowerCase().replace("_", "-")}`,
      status: "JOB_PUBLISHED", publishDate: Date.parse("2030-01-15T08:00:00Z"), smallCompany: { companyName: "Acme" },
      formattedPlaces: ["Bègles, France"], contractTypes: ["permanent"], details: { remotePolicy: { frequency } } });
    const html = `<script>window[Symbol.for("InstantSearchInitialResults")] = ${JSON.stringify({ public_jobs: { results: [{ hits: [row("Remote_123", "fullTime"), row("Hybrid_123", "hybrid")] }] } })};</script>`;
    const cards = parseWeLoveDevsSearch(html, true);
    expect(cards.map((card) => card.id)).toEqual(["welovedevs:Remote_123"]);
    expect(cards[0].remote).toBe("Télétravail complet");
    expect(parseWeLoveDevsSearch(html)).toEqual([]); // recherche IdF inchangée
  });

  test("HelloWork : le télétravail se lit en fin d'aria-label", () => {
    const html = `<li data-id-storage-target="item"><a href="/fr-fr/emplois/123.html" title="Développeur PHP - Acme" data-cy="offerTitle" aria-label="Voir offre de Développeur PHP à Lyon 5e - 69, chez Acme, pour un CDI, en temps plein, T&#xE9;l&#xE9;travail complet">x</a><span>il y a 2 jours</span></li>`;
    const [card] = parseHelloworkSearch(html);
    expect(card.location).toBe("Lyon 5e - 69");
    expect(card.remote).toBe("Télétravail complet");
  });

  test("harvestRemoteFrance : cartes marquées, fusion par board, hellowork seulement en récolte complète", async () => {
    const lyon = { id: "linkedin:9", url: "https://example.org/9", title: "Développeur PHP", location: "Lyon, Auvergne-Rhône-Alpes, France" };
    const deps = {
      linkedin: async () => [lyon, { ...lyon, id: "linkedin:10", location: "Bruxelles, Belgique" }],
      wttj: async () => [], freework: async () => [], welovedevs: async () => [],
      hellowork: async () => [{ ...lyon, id: "hw:1", remote: "Télétravail complet" }],
    };
    const fresh = await harvestRemoteFrance("PHP", { fresh: true }, deps);
    expect(fresh.linkedin.cards.map((card) => card.id)).toEqual(["linkedin:9"]);
    expect(fresh.linkedin.cards[0].teletravailRecherche).toBe(true);
    expect(fresh.hellowork).toBeUndefined();
    const full = await harvestRemoteFrance("PHP", {}, deps);
    expect(full.hellowork.count).toBe(1);
  });
});

describe("Les Joies du Code : communes du catalogue régional", () => {
  test("une commune francilienne sans marqueur n'est plus jetée ; Lyon reste hors zone", () => {
    const card = (id: string, lieu: string, ctx = "region") => `<div data-jx="${id}" data-jx-ctx="${ctx}" class="job-card block">
      <a href="https://lesjoiesducode.fr/entreprises/cnd">CND</a>
      <a href="https://lesjoiesducode.fr/emploi/ingenieur-logiciel-${id}" class="job-card__link">Ingénieur logiciel F/H</a>
      <div class="text-sm font-inter font-medium"><span>${lieu}</span><span>CDD (3 ans)</span></div>
      <span>il y a 1 jour</span></div>`;
    const cards = parseLesJoiesDuCodeSearch(card("1", "Le Kremlin-Bicêtre") + card("2", "Velizy-villacoublay")
      + card("3", "Lyon") + card("4", "Arcueil", "native"), new Date("2030-01-15T09:00:00Z"));
    expect(cards.map((c) => c.location)).toEqual(["Le Kremlin-Bicêtre, Île-de-France", "Velizy-villacoublay, Île-de-France"]);
  });
});
