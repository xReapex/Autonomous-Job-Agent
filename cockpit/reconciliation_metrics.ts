// Mesure la réconciliation sur un snapshot, sans écrire le tracker ni le journal.
// Usage : bun cockpit/reconciliation_metrics.ts [--tracker chemin] [--journal chemin]

import { paths } from "./config.ts";
import { clefOffre } from "./identite.ts";
import {
  COLONNES, PREUVE_CONFIRMATION_MANUELLE, STATUTS_ENVOYES, parseCsv,
  synchroniserEnvoisJournal, type Ligne, type TentativeJournal,
} from "./suivi.ts";

const option = (nom: string, defaut: string) => {
  const i = process.argv.indexOf(nom);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : defaut;
};
const trackerPath = option("--tracker", paths.tracker);
const journalPath = option("--journal", paths.applications);

function lignesDepuisSnapshot(brut: string): Ligne[] {
  const rows = parseCsv(brut);
  if (!rows.length) return [];
  const entete = rows[0];
  return rows.slice(1).map((row) => {
    const ligne: Ligne = {};
    entete.forEach((colonne, i) => { ligne[colonne] = row[i] ?? ""; });
    for (const colonne of COLONNES) if (ligne[colonne] === undefined) ligne[colonne] = "";
    return ligne;
  });
}

function journalDepuisSnapshot(brut: string): TentativeJournal[] {
  return brut.split("\n").flatMap((ligne) => {
    try {
      const tentative = JSON.parse(ligne);
      return tentative && typeof tentative === "object" ? [tentative as TentativeJournal] : [];
    } catch {
      return [];
    }
  });
}

export function agreger(
  lignes: Ligne[],
  urlsPostulees: Set<string>,
  urlsPrepareesManuellement: Set<string>,
) {
  const urls = lignes.map((ligne) => ligne.source).filter(Boolean);
  const identites = lignes.map((ligne) => ligne.job_key || clefOffre({
    company: ligne.company,
    title: ligne.role,
    url: ligne.source,
  })).filter(Boolean);
  const postulees = lignes.filter((ligne) => ligne.status === "postulé");
  const journalPostuleNonDryRun = postulees.filter((ligne) => urlsPostulees.has(ligne.source));
  const confirmationManuelleAutorisee = postulees.filter((ligne) =>
    !urlsPostulees.has(ligne.source)
    && ligne.application_proof === PREUVE_CONFIRMATION_MANUELLE
  );
  const preparationManuelleSansConfirmation = postulees.filter((ligne) =>
    urlsPrepareesManuellement.has(ligne.source)
    && !urlsPostulees.has(ligne.source)
    && ligne.application_proof !== PREUVE_CONFIRMATION_MANUELLE
  );
  const trackerHistoriqueSansContradiction = postulees.filter((ligne) =>
    !urlsPostulees.has(ligne.source)
    && ligne.application_proof !== PREUVE_CONFIRMATION_MANUELLE
    && !urlsPrepareesManuellement.has(ligne.source)
  );
  return {
    lignes: lignes.length,
    aPostuler: lignes.filter((ligne) => ligne.status === "à postuler").length,
    statutsEnvoyes: lignes.filter((ligne) => STATUTS_ENVOYES.includes(ligne.status)).length,
    postulees: postulees.length,
    canauxEtatPostule: {
      journalPostuleNonDryRun: journalPostuleNonDryRun.length,
      confirmationManuelleAutorisee: confirmationManuelleAutorisee.length,
      trackerHistoriqueSansContradiction: trackerHistoriqueSansContradiction.length,
      preparationManuelleSansConfirmation: preparationManuelleSansConfirmation.length,
    },
    fauxPostulesManuelSansConfirmation: preparationManuelleSansConfirmation.length,
    tauxFauxPostulesManuelSansConfirmation: postulees.length
      ? preparationManuelleSansConfirmation.length / postulees.length
      : 0,
    urlsUniques: new Set(urls).size,
    identitesUniques: new Set(identites).size,
    doublonsUrl: urls.length - new Set(urls).size,
    doublonsIdentite: identites.length - new Set(identites).size,
  };
}

export async function mesurerReconciliation(trackerPath: string, journalPath: string) {
  const tracker = Bun.file(trackerPath);
  const journal = Bun.file(journalPath);
  const avant = await tracker.exists() ? lignesDepuisSnapshot(await tracker.text()) : [];
  const tentatives = await journal.exists() ? journalDepuisSnapshot(await journal.text()) : [];
  const apres = avant.map((ligne) => ({ ...ligne }));
  const resultat = synchroniserEnvoisJournal(apres, tentatives);
  const postuleReels = tentatives.filter((tentative) => tentative.status === "POSTULE" && tentative.dryRun !== true);
  const urlsPostulees = new Set(postuleReels.map((tentative) => String(tentative.url || "").trim()).filter(Boolean));
  const urlsPrepareesManuellement = new Set(tentatives
    .filter((tentative) => tentative.status === "MANUEL" && tentative.dryRun !== true)
    .map((tentative) => String(tentative.url || "").trim()).filter(Boolean));

  return {
    ecriture: false,
    preuvesJournal: { evenementsPostuleNonDryRun: postuleReels.length, urlsPostuleesUniques: urlsPostulees.size },
    avant: agreger(avant, urlsPostulees, urlsPrepareesManuellement),
    apres: agreger(apres, urlsPostulees, urlsPrepareesManuellement),
    reconciliation: {
      ajoutees: resultat.ajoutees,
      misesAJour: resultat.misesAJour,
    },
  };
}

if (import.meta.main) {
  console.log(JSON.stringify(await mesurerReconciliation(trackerPath, journalPath), null, 2));
}
