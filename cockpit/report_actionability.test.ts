import { expect, test } from "bun:test";
import { buildReport, recommendationOf, verdictProposable } from "./report.ts";
import { Registre, clefOffre } from "./identite.ts";
import { ageJours } from "./scanner.ts";
import { communeOf, isAlwaysAcceptedCity, minutesOf, MAX_MINUTES } from "./trajet.ts";
import { isFullRemote } from "./teletravail.ts";
import { autonomousEligibleOffers } from "./automation_queue.ts";

const advice = "## Recommandation\nPostuler dès maintenant.";
const offer = (id: string, extra: any = {}) => ({ id, title: "Développeur Symfony", company: id,
  url: `https://example.org/${id}`, location: "Île-de-France", verdict: "moyen", langue: "fr", report: advice, ...extra });

// Same isolated builder seam as report_selection: no business-state writes or network.
async function selection(offers: any[], cache: Record<string, number | null>) {
  let refreshed: string[] = [];
  const bindings = {
    state: { reported: [], dismissed: [], dismissedKeys: [] }, registreEngage: async () => new Registre(), getRadarOffers: () => offers,
    verdictProposable, REPORT_MAX_AGE_DAYS: 30, MAX_AGE_ANNONCE: 45, Registre, clefOffre, ageJours,
    refreshMany: async (locations: string[]) => { refreshed = locations; return cache; },
    minutesOf, communeOf, isAlwaysAcceptedCity, MAX_MINUTES, REMOTE_ANYWHERE: true, recommendationOf, isFullRemote,
    parisParts: () => ({ ymd: "2030-11-21" }), reportHealthText: () => "",
  };
  const report = await new Function(...Object.keys(bindings), `return (${buildReport.toString()})(state)`)(...Object.values(bindings));
  return { report, refreshed };
}

test("région seule : reste visible mais trajet non vérifié, jamais conseillé de postuler", async () => {
  const { report } = await selection([offer("Davidson")], {});
  expect(report.offers).toHaveLength(1);
  expect(report.offers[0].recommendation).toContain("Bloqué");
  expect(report.offers[0].recommendation).toContain("trajet non vérifié");
  expect(report.offers[0].recommendation).not.toContain("Postuler dès maintenant");
  expect(autonomousEligibleOffers([offer("Davidson")], report.offers)).toHaveLength(0);
});

test("trajet résolu avant statut : Moyen reste actionnable et consommable par enqueue", async () => {
  const radar = [offer("Torcy", { location: "Torcy" })];
  const { report, refreshed } = await selection(radar, { Torcy: 80 });
  expect(refreshed).toEqual(["Torcy"]);
  expect(report.offers[0].recommendation).toContain("Actionnable");
  expect(autonomousEligibleOffers(radar, report.offers)).toHaveLength(1);
});

test("accès au site bloqué reste visible avec motif réel, sans recommandation de postuler", async () => {
  const { report } = await selection([offer("route", { location: "Paris", applicationRoute: { status: "blocked", reason: "CAPTCHA" } })], {});
  expect(report.offers).toHaveLength(1);
  expect(report.offers[0].recommendation).toContain("Bloqué");
  expect(report.offers[0].recommendation).toContain("CAPTCHA");
  expect(report.offers[0].recommendation).not.toContain("Postuler dès maintenant");
});

test("langue non vérifiée : statut bloqué plutôt que postuler", async () => {
  const { report } = await selection([offer("language", { location: "Paris", langue: "en" })], {});
  expect(report.offers[0].recommendation).toContain("français non vérifié");
});

test("recommandation sans markdown garde un statut explicite", () => {
  expect(recommendationOf("", { title: "Développeur Symfony", location: "Paris", langue: "fr" } as any)).toContain("Actionnable");
});

