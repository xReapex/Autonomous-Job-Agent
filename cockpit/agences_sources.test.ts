// Sources d'agences d'intérim et d'ESN : intérim accepté UNIQUEMENT pour le métier visé
// (persona de test : développeur web, sources.options.agencies). Fixtures synthétiques
// écrites à la main, de même forme que les réponses publiques (voir fixtures/README.md).
import { test, expect, describe } from "bun:test";
import { join } from "node:path";
import {
  parseRandstadSearch, buildRandstadSearchUrl, searchRandstad, RANDSTAD_ZONES,
  parseAdeccoGroupSearch, buildAdeccoGroupSearchRequest, searchAdeccoGroup, ADECCO_GROUP_SITES,
  fetchAdeccoGroupDescription, titreDeveloppeurAgence, extractAssignedJson, cardInRegion, SOURCES,
} from "./sources.ts";
import { contratRefuse, discoveryTitleRefusal, stackCandidate } from "./scanner.ts";

const fixture = (name: string) => Bun.file(join(import.meta.dir, "fixtures", name));

describe("Randstad (randstad.fr, Randstad Professional compris)", () => {
  test("lit le JSON __ROUTE_DATA__ et ne garde que les métiers de développeur", async () => {
    const cards = parseRandstadSearch(await fixture("randstad_search.html").text())!;
    // Sur 3 résultats : un commercial « business developer » et une infirmière sont jetés.
    expect(cards).toHaveLength(1);
    const [card] = cards;
    expect(card.id).toBe("randstad:001-EX-R000002_01R");
    expect(card.title).toBe("DÉVELOPPEUR PHP SYMFONY (F/H)");
    expect(card.company).toBe("Randstad Professional");
    expect(card.location).toBe("Paris (75)");
    expect(cardInRegion(card)).toBe(true);
    expect(card.contract).toBe("CDD");
    expect(card.date).toBe("2030-01-12");
    expect(card.url).toBe("https://www.randstad.fr/emploi/developpeur-php-symfony-fh_paris_001-ex-r000002_01r/");
    expect(card.source).toBe("randstad");
  });

  test("une page sans JSON de résultats est un échec de lecture, pas une liste vide", () => {
    expect(parseRandstadSearch("<html><body>Just a moment...</body></html>")).toBeNull();
  });

  test("le JSON imbriqué est lu jusqu'à sa vraie fin, accolades dans les chaînes comprises", () => {
    expect(extractAssignedJson('x = {"a":"} { \\"","b":{"c":[1]}};\nwindow.y = 1;', "x =")).toEqual({ a: '} { "', b: { c: [1] } });
  });

  test("surface fixe : une page par zone francilienne, dédoublonnée, rien au-delà de la page 1", async () => {
    const html = await fixture("randstad_search.html").text();
    const urls: string[] = [];
    const cards = await searchRandstad("développeur PHP", 1, async (url) => { urls.push(url); return html; });
    expect(urls).toEqual(RANDSTAD_ZONES.map((zone) => buildRandstadSearchUrl(zone)));
    expect(urls[0]).toBe("https://www.randstad.fr/emploi/q-developpeur/paris/");
    expect(cards).toHaveLength(1);
    expect(await searchRandstad("x", 2, async () => html)).toEqual([]);
  });
});

describe("groupe Adecco (Adecco, Akkodis)", () => {
  test("Adecco : requête rubrique informatique + 8 départements franciliens + mot-clé développeur", () => {
    const { url, init } = buildAdeccoGroupSearchRequest(ADECCO_GROUP_SITES.adecco, 10);
    expect(url).toBe("https://www.adecco.com/api/data/jobs/summarized");
    const body = JSON.parse(String(init.body));
    expect(body.queryString).toContain("&q=developpeur");
    expect(body.queryString).toContain("&fq=ParentIndustryId:(L)");
    expect(body.queryString).toContain("Val-D'Oise OR Seine-Et-Marne");
    expect(body).toMatchObject({ siteName: "AdeccoFR", brand: "adecco", langCookie: "fr-FR", countryCookie: "FR", range: 10 });
  });

  test("Adecco : cartes développeur seulement, contrat intérim et URL publique de l'offre", async () => {
    const cards = parseAdeccoGroupSearch(await fixture("adecco_search.json").json(), ADECCO_GROUP_SITES.adecco)!;
    // « Data Scientist » et « Business developpeur » ne sont pas des métiers de développeur.
    expect(cards.map((card) => card.title)).toEqual(["Développeur PHP (H/F)"]);
    expect(cards[0]).toMatchObject({
      id: "adecco:1000000002", company: "Adecco", location: "Versailles, Yvelines", contract: "Intérim",
      url: "https://www.adecco.com/fr-fr/offres-emploi/1000000002", date: "2030-01-12", source: "adecco",
    });
    expect(cardInRegion(cards[0])).toBe(true);
    // L'intérim n'est pas un motif de rejet (contracts.interim).
    expect(contratRefuse(cards[0])).toBeNull();
  });

  test("Akkodis : même API, CDI d'ESN, lien officiel de l'offre", async () => {
    const cards = parseAdeccoGroupSearch(await fixture("akkodis_search.json").json(), ADECCO_GROUP_SITES.akkodis)!;
    expect(cards.map((card) => card.title)).toEqual(["Développeur C++ H/F", "Développeur Salesforce H/F"]);
    expect(cards[1]).toMatchObject({
      id: "akkodis:00000000-AAAA-BBBB-CCCC-000000000002", company: "Akkodis", contract: "CDI", source: "akkodis",
      url: "https://application.akkodis.com/jobboard/?JobId=EXEMPLE0000002&lang=fr",
    });
    for (const card of cards) expect(cardInRegion(card)).toBe(true);
    // Les filtres de stack du scanner continuent de s'appliquer aux offres d'agence.
    expect(cards.some((card) => stackCandidate(card.title))).toBe(false);
  });

  test("pagination bornée et échec de lecture distinct d'une liste vide", async () => {
    const payload = await fixture("akkodis_search.json").json();
    const ranges: number[] = [];
    const cards = await searchAdeccoGroup("akkodis", "", 1, async (_url, init) => {
      const range = JSON.parse(String(init.body)).range;
      ranges.push(range);
      return { ...payload, pagination: { total: 25, nextRange: range + 10 } };
    });
    expect(ranges).toEqual([0, 10, 20]);
    expect(cards).toHaveLength(6);
    expect(parseAdeccoGroupSearch({ error: "x" }, ADECCO_GROUP_SITES.adecco)).toBeNull();
    expect(await searchAdeccoGroup("adecco", "", 1, async () => null)).toEqual([]);
  });

  test("la fiche complète vient de l'API de détail publique", async () => {
    const urls: string[] = [];
    const text = await fetchAdeccoGroupDescription({ id: "akkodis:00000000-AAAA-BBBB-CCCC-000000000002", source: "akkodis" }, async (url) => {
      urls.push(url);
      return { jobDescription: "<p>Vous développerez <b>Salesforce</b>.</p>" };
    });
    expect(urls).toEqual(["https://www.akkodis.com/api/data/jobs/job-description-details/00000000-AAAA-BBBB-CCCC-000000000002/akkodis/FR/fr/job-details"]);
    expect(text).toBe("Vous développerez Salesforce .");
  });
});

describe("agences : intérim développeur seulement", () => {
  test("les trois agences sont enregistrées et aucune n'est une plateforme freelance", () => {
    const names = SOURCES.map((source) => source.name);
    for (const name of ["randstad", "adecco", "akkodis"]) expect(names).toContain(name);
    for (const company of ["Randstad", "Randstad Professional", "Adecco", "Akkodis", "Manpower", "Expectra", "Synergie"]) {
      expect(contratRefuse({ company, title: "Développeur PHP Symfony", contract: "Intérim" })).toBeNull();
    }
  });

  test("le filtre d'intitulé des agences écarte le commercial et garde le développeur", () => {
    expect(titreDeveloppeurAgence("Développeur PHP Symfony (H/F)")).toBe(true);
    expect(titreDeveloppeurAgence("Ingénieur d'études et développement Java")).toBe(true);
    expect(titreDeveloppeurAgence("Business developpeur (h/f)")).toBe(false);
    expect(titreDeveloppeurAgence("Développeur commercial automobile")).toBe(false);
    expect(titreDeveloppeurAgence("Préparateur de commandes")).toBe(false);
  });

  // Les filtres métier non développeur et stack absente s'appliquent aux offres
  // d'agence comme aux autres.
  test.each([
    ["Intérim préparateur de commandes", "Adecco", "poste non developpeur"],
    ["Intérim technicien support", "Manpower", "poste non developpeur"],
  ])("%s — %s reste écarté", (title, company, motif) => {
    expect(contratRefuse({ title, company })).toBeNull();
    expect(discoveryTitleRefusal(title)).toBe(motif);
  });

  test("Intérim développeur PHP — Randstad Digital passe", () => {
    const offre = { title: "Intérim développeur PHP", company: "Randstad Digital", contract: "Intérim" };
    expect(contratRefuse(offre)).toBeNull();
    expect(discoveryTitleRefusal(offre.title)).toBe("");
    expect(stackCandidate(offre.title)).toBe(true);
  });
});
