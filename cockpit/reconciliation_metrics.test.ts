import { expect, test } from "bun:test";
import {
  PREUVE_CONFIRMATION_MANUELLE, lignesDepuis, parseCsv, synchroniserEnvoisJournal, type Ligne,
} from "./suivi.ts";
import { agreger, mesurerReconciliation } from "./reconciliation_metrics.ts";

const ligne = (source: string, status: string, applicationProof = ""): Ligne => ({
  source,
  status,
  application_proof: applicationProof,
  company: source,
  role: "Développeur",
  job_key: source,
});

test("les métriques distinguent chaque preuve et leur dénominateur avant/après", () => {
  const journalUrl = "https://jobs.example/journal";
  const confirmedUrl = "https://jobs.example/confirmed";
  const legacyUrl = "https://jobs.example/legacy";
  const staleUrl = "https://jobs.example/stale";
  const lignes = [
    ligne(journalUrl, "postulé"),
    ligne(confirmedUrl, "postulé", PREUVE_CONFIRMATION_MANUELLE),
    ligne(legacyUrl, "postulé"),
    ligne(staleUrl, "postulé"),
    ligne("https://jobs.example/follow-up", "relancé"),
    ligne("https://jobs.example/pending", "à postuler"),
  ];
  const urlsPostulees = new Set([journalUrl]);
  const urlsPrepareesManuellement = new Set([confirmedUrl, staleUrl]);

  const avant = agreger(lignes, urlsPostulees, urlsPrepareesManuellement);
  expect(avant).toMatchObject({
    postulees: 4,
    statutsEnvoyes: 5,
    fauxPostulesManuelSansConfirmation: 1,
    tauxFauxPostulesManuelSansConfirmation: 0.25,
    canauxEtatPostule: {
      journalPostuleNonDryRun: 1,
      confirmationManuelleAutorisee: 1,
      trackerHistoriqueSansContradiction: 1,
      preparationManuelleSansConfirmation: 1,
    },
  });

  synchroniserEnvoisJournal(lignes, [
    { url: confirmedUrl, status: "MANUEL", dryRun: false },
    { url: staleUrl, status: "MANUEL", dryRun: false },
    { url: journalUrl, status: "POSTULE", dryRun: false },
  ]);
  const apres = agreger(lignes, urlsPostulees, urlsPrepareesManuellement);
  expect(apres).toMatchObject({
    aPostuler: 2,
    postulees: 3,
    statutsEnvoyes: 4,
    fauxPostulesManuelSansConfirmation: 0,
    tauxFauxPostulesManuelSansConfirmation: 0,
    canauxEtatPostule: {
      journalPostuleNonDryRun: 1,
      confirmationManuelleAutorisee: 1,
      trackerHistoriqueSansContradiction: 1,
      preparationManuelleSansConfirmation: 0,
    },
  });
});

const trackerFixture = new URL("./fixtures/reconciliation/tracker.csv", import.meta.url);
const journalFixture = new URL("./fixtures/reconciliation/applications.jsonl", import.meta.url);

async function reconciledFixture() {
  const lignes = lignesDepuis(parseCsv(await Bun.file(trackerFixture).text()));
  const journal = (await Bun.file(journalFixture).text()).trim().split("\n").map((line) => JSON.parse(line));
  synchroniserEnvoisJournal(lignes, journal);
  return lignes;
}

test("une confirmation humaine figée résiste à une préparation MANUEL", async () => {
  const confirmee = (await reconciledFixture()).find((ligne) => ligne.source === "https://jobs.example/confirmed");

  expect(confirmee).toMatchObject({
    status: "postulé",
    applied_at: "2030-09-04",
    application_proof: PREUVE_CONFIRMATION_MANUELLE,
  });
  expect(agreger([confirmee!], new Set(), new Set()).canauxEtatPostule).toMatchObject({
    confirmationManuelleAutorisee: 1,
    trackerHistoriqueSansContradiction: 0,
  });
});

test("une offre explicitement non envoyée reste à postuler sans date d'envoi", async () => {
  const handicapJob = (await reconciledFixture()).find((ligne) => ligne.source === "https://jobs.example/pending");

  expect(handicapJob).toMatchObject({
    status: "à postuler",
    applied_at: "",
    application_proof: "",
  });
  expect(handicapJob?.notes).toContain("Ne pas postuler en l’état");
});

test("la mesure compare un snapshot figé sans modifier ses sources", async () => {
  const trackerAvant = await Bun.file(trackerFixture).text();
  const journalAvant = await Bun.file(journalFixture).text();
  const mesure = await mesurerReconciliation(trackerFixture.pathname, journalFixture.pathname);

  expect(mesure.ecriture).toBe(false);
  expect(mesure.preuvesJournal).toEqual({ evenementsPostuleNonDryRun: 1, urlsPostuleesUniques: 1 });
  expect(mesure.avant).toMatchObject({
    lignes: 4, postulees: 2, aPostuler: 2,
    fauxPostulesManuelSansConfirmation: 1, tauxFauxPostulesManuelSansConfirmation: 0.5,
  });
  expect(mesure.apres).toMatchObject({
    lignes: 4, postulees: 2, aPostuler: 2, statutsEnvoyes: 2,
    fauxPostulesManuelSansConfirmation: 0, tauxFauxPostulesManuelSansConfirmation: 0,
    doublonsUrl: 0, doublonsIdentite: 0,
    canauxEtatPostule: {
      journalPostuleNonDryRun: 1, confirmationManuelleAutorisee: 1,
      trackerHistoriqueSansContradiction: 0, preparationManuelleSansConfirmation: 0,
    },
  });
  expect(mesure.reconciliation).toEqual({ ajoutees: 0, misesAJour: 2 });
  expect(await Bun.file(trackerFixture).text()).toBe(trackerAvant);
  expect(await Bun.file(journalFixture).text()).toBe(journalAvant);
  const stale = (await reconciledFixture()).find((ligne) => ligne.source === "https://jobs.example/stale");
  expect(stale).toMatchObject({ status: "à postuler", applied_at: "", application_proof: "" });
});
