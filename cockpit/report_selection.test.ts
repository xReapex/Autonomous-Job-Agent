import { describe, expect, test } from "bun:test";
import { buildReport, recommendationOf, verdictProposable } from "./report.ts";
import { Registre, clefOffre } from "./identite.ts";
import { ageJours } from "./scanner.ts";
import { communeOf, isAlwaysAcceptedCity, minutesOf, MAX_MINUTES } from "./trajet.ts";
import { isFullRemote } from "./teletravail.ts";

// Exercise the real builder with isolated IO: no scanner startup, cache writes,
// tracker reconciliation, Discord delivery, or module mocks leaking to other tests.
async function selection(offers: any[], cache: Record<string, number | null>, overrides: any = {}, engaged = new Registre()) {
  const state = { reported: [], dismissed: [], dismissedKeys: [], ...overrides };
  const bindings = {
    state, registreEngage: async () => engaged, getRadarOffers: () => offers,
    verdictProposable, REPORT_MAX_AGE_DAYS: 30, MAX_AGE_ANNONCE: 45,
    Registre, clefOffre, ageJours, refreshMany: async () => cache,
    minutesOf, communeOf, isAlwaysAcceptedCity, MAX_MINUTES, REMOTE_ANYWHERE: true, recommendationOf, isFullRemote,
    parisParts: () => ({ ymd: "2030-01-15" }), reportHealthText: () => "",
  };
  return new Function(...Object.keys(bindings), `return (${buildReport.toString()})(state)`)(...Object.values(bindings));
}

function offer(id: string, location: string, extra: any = {}) {
  return { id, title: `Développeur ${id}`, company: id, location,
    url: `https://example.org/jobs/${id}`, verdict: "fort", report: "", evaluatedAt: Date.now(), ...extra };
}

test("Paris intra-muros reste accepté même si le cache dépasse 90 minutes", async () => {
  const rep = await selection([offer("paris", "Paris, Île-de-France, France")], { Paris: 120 });
  expect(rep.offers.map((o: any) => o.id)).toEqual(["paris"]);
});

test.each(["Paris 01 - 75", "Paris 15e - 75", "Paris 20ème arrondissement"])("exception intra-muros : %s", async (location) => {
  expect((await selection([offer("paris", location)], { [location]: 120 })).offers).toHaveLength(1);
});

test.each(["Paris et sa région", "Chartres - Paris", "Villeparisis"])("pas d'exception par simple sous-chaîne : %s", async (location) => {
  expect((await selection([offer("ailleurs", location)], { [location]: 120 })).offers).toHaveLength(0);
});

test("90 minutes par commune suffisent, sans adresse exacte ; 91 sont exclus", async () => {
  const offers = [offer("limite", "Torcy", { verdict: "moyen" }), offer("loin", "Cergy")];
  const rep = await selection(offers, { Torcy: 90, Cergy: 91 });
  expect(rep.offers.map((o: any) => o.id)).toEqual(["limite"]);
});

test("un accès bloqué n'est pas une fermeture ni un filtre du rapport", async () => {
  const o = offer("blocked", "Torcy", { applicationRoute: { status: "blocked", reason: "listing unavailable; no target followed" } });
  expect((await selection([o], { Torcy: 90 })).offers).toHaveLength(1);
});

test("déjà rapportée reste visible en attente, sans redevenir nouvelle", async () => {
  const rep = await selection([offer("connue", "Torcy")], { Torcy: 90 }, { reported: ["connue"] });
  expect(rep.offers).toHaveLength(1);
  expect(rep.newCount).toBe(0);
  expect(rep.carryCount).toBe(1);
});

test("les refus et l'identité engagée restent exclus, même à Paris", async () => {
  const offers = [offer("id", "Paris"), offer("clef", "Paris"), offer("engagee", "Paris")];
  const engage = new Registre();
  engage.ajouter({ ...offers[2], url: "https://other.example/republication" });
  const rep = await selection(offers, { Paris: 120 }, { dismissed: ["id"], dismissedKeys: [clefOffre(offers[1])] }, engage);
  expect(rep.offers).toEqual([]);
});

test("dates périmées restent exclues malgré l'exception Paris", async () => {
  const offers = [
    offer("evaluation-ancienne", "Paris", { evaluatedAt: Date.now() - 31 * 86400000 }),
    offer("publication-ancienne", "Paris", { date: new Date(Date.now() - 46 * 86400000).toISOString().slice(0, 10) }),
  ];
  expect((await selection(offers, { Paris: 120 })).offers).toEqual([]);
});

describe("sélection du rapport quotidien", () => {
  test.each([
    ["fort", true],
    ["moyen", true],
    ["faible", false],
    ["", false],
  ])("inclut le verdict %s : %s", (verdict, attendu) => {
    expect(verdictProposable(verdict)).toBe(attendu);
  });
});
