// Le suivi de candidatures — un seul module pour le lire, l'écrire et le comprendre.
//
// Le fichier job_search_tracker.csv était lu et RÉÉCRIT par trois endroits (server.ts,
// report.ts, le JavaScript du dashboard), chacun avec sa propre liste de colonnes. La
// première conséquence est déjà arrivée : quand le bot Discord marquait une offre
// « postulé », il réécrivait tout le fichier avec SA liste de colonnes, et toute
// colonne qu'il ne connaissait pas disparaissait. Ajouter des champs de réponse dans
// ces conditions, c'est les perdre au premier clic sur ✅.
//
// Donc : une définition des colonnes, une lecture, une écriture. Ici.
//
// Le suivi répond à deux questions, et elles n'ont pas la même nature :
//   « où en est cette candidature ? »  → statut, réponse, échéance : l'utilisateur remplit
//   « est-ce que ça marche ? »          → taux, délais, par plateforme : calculé
// Rien de ce qui est calculé n'est stocké : un chiffre stocké devient faux dès que la
// ligne change.

import { join } from "node:path";
import { rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Registre, clefOffre, canonUrl } from "./identite.ts";

import { paths } from "./config.ts";

export const TRACKER_CSV = paths.tracker;
export const APPLICATIONS_JOURNAL = paths.applications;

// Les 13 premières colonnes sont l'historique : ne jamais les réordonner, des fichiers
// existants en dépendent. Les suivantes sont ce que l'utilisateur remplit quand une réponse
// arrive. Une ligne ancienne les a vides, ce qui est la bonne valeur par défaut.
export const COLONNES = [
  // — origine —
  "date",              // date d'entrée au suivi
  "company", "sector", "role", "role_type", "channel",
  "status", "contact_person", "fit_rating", "notes",
  "cv_file", "cover_letter_file", "source",
  // — v2 : la vie de la candidature —
  "location",          // lieu de l'offre
  "minutes",           // trajet porte-à-porte connu (IDFM)
  "applied_at",        // date d'ENVOI réel (≠ date d'entrée au suivi)
  "response_date",     // date de la première réponse reçue
  "response_type",     // nature de la réponse (voir REPONSES)
  "next_step_date",    // prochaine échéance : entretien, test, relance promise
  "next_step_label",   // ce qu'est cette échéance
  "contact_email",
  "salary",            // rémunération annoncée ou proposée
  "relances",          // nombre de relances envoyées
  "last_relance",      // date de la dernière
  "job_key",           // empreinte d'identité (anti-doublon inter-plateformes)
  "updated_at",
  "application_proof", // provenance durable hors journal (confirmation manuelle autorisée)
] as const;
export type Colonne = (typeof COLONNES)[number];
export type Ligne = Record<string, string>;

// Le parcours d'une candidature. « sans réponse » n'est pas un abandon : c'est un
// constat, et il doit être distinct pour que le taux de réponse veuille dire quelque
// chose. « abandonné » est une décision de l'utilisateur.
export const STATUTS = [
  "à postuler", "postulé", "relancé", "entretien", "test technique",
  "offre", "refusé", "sans réponse", "abandonné",
] as const;

// Ce qu'un employeur répond. Distinct du statut : un refus après entretien et un refus
// sec disent la même chose sur l'issue, pas du tout la même sur le processus.
export const REPONSES = [
  "", "accusé de réception", "demande d'info", "entretien proposé",
  "test technique", "offre", "refus",
] as const;

// Une candidature encore en jeu : c'est sur celles-là qu'une relance a du sens.
export const STATUTS_ACTIFS = ["à postuler", "postulé", "relancé", "entretien", "test technique"];
// Une candidature partie : c'est le dénominateur de tous les taux.
export const STATUTS_ENVOYES = ["postulé", "relancé", "entretien", "test technique", "offre", "refusé", "sans réponse"];

// Appliquer un changement de statut sans confondre une décision d'abandon avec un
// envoi réel. `applied_at` alimente les taux de candidature : le dater pour une offre
// simplement écartée ferait artificiellement monter le nombre de CV envoyés.
export function changerStatut(ligne: Ligne, statut: (typeof STATUTS)[number], jour: string): string {
  const avant = ligne.status;
  ligne.status = statut;
  if (statut === "à postuler") {
    ligne.applied_at = "";
    // Keep any historical submission proof: a later status change must not
    // re-enable autonomous submission of an already-sent application.
  } else if (STATUTS_ENVOYES.includes(statut)) {
    if (!ligne.applied_at) ligne.applied_at = jour;
    // This helper is the dashboard's explicit human decision, not an agent outcome.
    // Persist its provenance so a historical MANUEL preparation cannot undo it.
    ligne.application_proof = PREUVE_CONFIRMATION_MANUELLE;
  }
  ligne.updated_at = jour;
  return avant;
}

// ---------------------------------------------------------------------------
// CSV (RFC-4180 : guillemets, virgules, retours à la ligne dans les champs)
// ---------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let field = "", row: string[] = [], inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c === "\r") { /* ignoré */ }
    else field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ""));
}

export function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// L'en-tête du fichier fait foi pour la LECTURE (un fichier v1 se lit sans rien
// perdre), COLONNES fait foi pour l'ÉCRITURE (le fichier se met à niveau tout seul).
export function lignesDepuis(rows: string[][]): Ligne[] {
  if (rows.length === 0) return [];
  const entete = rows[0];
  return rows.slice(1).map((r) => {
    const o: Ligne = {};
    entete.forEach((h, i) => { o[h] = r[i] ?? ""; });
    for (const c of COLONNES) if (o[c] === undefined) o[c] = "";
    return o;
  });
}

function tentativesDepuisJournal(brut: string): TentativeJournal[] {
  return brut.split("\n").flatMap((ligne) => {
    try {
      const tentative = JSON.parse(ligne);
      return tentative && typeof tentative === "object" ? [tentative as TentativeJournal] : [];
    } catch {
      return [];
    }
  });
}

// Tous les lecteurs métier passent ici : rapport, queue, bot et registre voient donc
// la preuve POSTULE avant de prendre une décision, sans dépendre d'une route HTTP.
// Cette lecture ne réécrit jamais le CSV : le journal reste la source primaire et une
// lecture concurrente ne peut ni écraser ni tronquer le suivi.
export async function lireSuivi(): Promise<Ligne[]> {
  const f = Bun.file(TRACKER_CSV);
  const lignes = (await f.exists()) ? lignesDepuis(parseCsv(await f.text())) : [];
  try {
    const journal = Bun.file(APPLICATIONS_JOURNAL);
    if (await journal.exists()) synchroniserEnvoisJournal(lignes, tentativesDepuisJournal(await journal.text()));
  } catch {
    // Le tracker reste lisible si le journal du lanceur est momentanément indisponible.
  }
  return lignes;
}

export async function ecrireSuivi(lignes: Ligne[]): Promise<void> {
  const temporaire = `${TRACKER_CSV}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await Bun.write(temporaire, serialiserSuivi(lignes));
    await rename(temporaire, TRACKER_CSV);
  } finally {
    await unlink(temporaire).catch(() => {});
  }
}

export function serialiserSuivi(lignes: Ligne[]): string {
  const out = [COLONNES.join(",")];
  for (const l of lignes) out.push(COLONNES.map((c) => csvCell(l[c] ?? "")).join(","));
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Identité : ce qui empêche de postuler deux fois au même poste
// ---------------------------------------------------------------------------

const offreDe = (l: Ligne) => ({ company: l.company, title: l.role, url: l.source });

// Le registre de TOUT ce qui est déjà engagé. Une offre qu'il reconnaît ne doit plus
// jamais être proposée : peu importe qu'elle revienne sous un autre id LinkedIn, sur
// HelloWork ou republiée trois semaines plus tard.
export function registreSuivi(lignes: Ligne[]): Registre {
  const reg = new Registre();
  for (const l of lignes) {
    if (!l.company && !l.role && !l.source) continue;
    reg.ajouter(offreDe(l), l);
  }
  return reg;
}

export async function registreEngage(): Promise<Registre> {
  return registreSuivi(await lireSuivi());
}

export function aujourdhui(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

export interface OffreAAjouter {
  company?: string; title?: string; url?: string; location?: string;
  minutes?: number; channel?: string; fit?: string; notes?: string;
  roleType?: string; salary?: string;
}

// Trace minimale d'un envoi réel du lanceur dédié. Elle est volontairement limitée
// aux champs déjà présents dans applications.jsonl : le suivi ne déclenche ni ne
// déduit jamais une candidature, il ne fait que refléter une preuve POSTULE existante.
export interface TentativeJournal {
  at?: unknown; url?: unknown; title?: unknown; company?: unknown;
  status?: unknown; dryRun?: unknown;
}

export const PREUVE_CONFIRMATION_MANUELLE = "confirmation-manuelle";

const estEnvoiJournal = (t: TentativeJournal) => t.status === "POSTULE" && t.dryRun !== true;
const texte = (v: unknown) => typeof v === "string" ? v.trim() : "";
const estNonEnvoiJournal = (t: TentativeJournal) => t.dryRun !== true && [
  "MANUEL", "BLOQUE", "BLOCKED", "QUESTION", "ABANDON", "ABANDONNE",
  "OFFRE_INTROUVABLE",
].includes(texte(t.status).toUpperCase());

// Le journal porte l'heure de l'envoi réel. `applied_at` accepte déjà les ISO complets
// (statistiques() les lit), ce qui évite de perdre cette précision dans le CSV.
const dateJournal = (at: unknown) => {
  const brut = texte(at);
  if (brut) return brut;
  if (typeof at === "number" && Number.isFinite(at)) return new Date(at).toISOString();
  return aujourdhui();
};

// Réconcilie le journal d'exécution vers le suivi sans créer d'effet externe. Une
// identité déjà suivie est mise à jour avec l'URL exacte du POSTULE, pas dupliquée.
// La fonction reste purement mémoire : l'appelant décide si et où il persiste le CSV.
export function synchroniserEnvoisJournal(
  lignes: Ligne[],
  tentatives: TentativeJournal[],
): { lignes: Ligne[]; ajoutees: number; misesAJour: number } {
  let ajoutees = 0;
  let misesAJour = 0;
  const urlsPostulees = new Set(tentatives.filter(estEnvoiJournal).map((t) => texte(t.url)).filter(Boolean));
  const urlsSansEnvoi = new Set(tentatives.filter(estNonEnvoiJournal).map((t) => texte(t.url)).filter(Boolean));

  // Un verdict explicite sans envoi (MANUEL, BLOQUE, QUESTION...) n'atteste jamais
  // d'une candidature. Si le tracker dit le contraire, il faut soit un POSTULE
  // non-dry-run, soit la confirmation manuelle durable créée par l'utilisateur.
  for (const ligne of lignes) {
    if (
      ligne.status === "postulé"
      && urlsSansEnvoi.has(ligne.source)
      && !urlsPostulees.has(ligne.source)
      && !ligne.application_proof
    ) {
      ligne.status = "à postuler";
      ligne.applied_at = "";
      misesAJour++;
    }
  }

  const reg = registreSuivi(lignes);

  for (const t of tentatives) {
    if (!estEnvoiJournal(t)) continue;
    const url = texte(t.url);
    if (!url) continue;
    const cible = { company: texte(t.company), title: texte(t.title), url };
    const existante = reg.trouver(cible);
    const appliqueeLe = dateJournal(t.at);

    if (!existante) {
      const ligne: Ligne = {};
      for (const c of COLONNES) ligne[c] = "";
      Object.assign(ligne, {
        date: appliqueeLe.slice(0, 10),
        company: cible.company,
        role: cible.title,
        channel: plateformeDe(url),
        status: "postulé",
        source: url,
        applied_at: appliqueeLe,
        job_key: clefOffre(cible),
        updated_at: appliqueeLe.slice(0, 10),
      });
      lignes.push(ligne);
      reg.ajouter(cible, ligne);
      ajoutees++;
      continue;
    }

    const ligne = existante.meta as Ligne;
    let change = false;
    if (ligne.source !== url) { ligne.source = url; reg.lier(existante, url); change = true; }
    if (ligne.status === "à postuler") { ligne.status = "postulé"; change = true; }
    if (!ligne.applied_at) { ligne.applied_at = appliqueeLe; change = true; }
    if (!ligne.job_key) { ligne.job_key = clefOffre(cible); change = true; }
    if (change) {
      ligne.updated_at = appliqueeLe.slice(0, 10);
      misesAJour++;
    }
  }
  return { lignes, ajoutees, misesAJour };
}

// Ajoute des offres au suivi SANS jamais créer de doublon. Renvoie ce qui a été
// réellement ajouté et ce qui était déjà là (le bot Discord doit pouvoir dire
// « c'était déjà suivi » plutôt que d'ajouter une deuxième ligne).
export async function ajouterAuSuivi(
  offres: OffreAAjouter[],
  statut = "à postuler",
): Promise<{ ajoutees: OffreAAjouter[]; deja: OffreAAjouter[] }> {
  const lignes = await lireSuivi();
  const reg = registreSuivi(lignes);
  const jour = aujourdhui();
  const ajoutees: OffreAAjouter[] = [];
  const deja: OffreAAjouter[] = [];
  let actualisees = 0;

  for (const o of offres) {
    const cible = { company: o.company, title: o.title, url: o.url };
    const existante = reg.trouver(cible);
    if (existante) {
      const ligne = existante.meta as Ligne;
      // A failed old listing can be republished under a fresh board ID. Keep the
      // single tracker identity, but give the worker the live URL and current facts.
      // Submitted/abandoned rows are never rewritten here.
      if (
        ligne.status === "à postuler"
        && !ligne.application_proof
        && o.url
        && canonUrl(ligne.source) !== canonUrl(o.url)
      ) {
        ligne.source = o.url;
        if (o.company) ligne.company = o.company;
        if (o.title) ligne.role = o.title;
        if (o.location) ligne.location = o.location;
        if (o.minutes != null) ligne.minutes = String(o.minutes);
        if (o.fit) ligne.fit_rating = o.fit;
        if (o.notes) ligne.notes = o.notes;
        if (o.roleType) ligne.role_type = o.roleType;
        if (o.salary) ligne.salary = o.salary;
        ligne.channel = o.channel || plateformeDe(o.url);
        ligne.job_key = clefOffre(cible);
        ligne.updated_at = jour;
        reg.lier(existante, o.url);
        actualisees++;
      }
      deja.push(o);
      continue;
    }
    const ligne: Ligne = {};
    for (const c of COLONNES) ligne[c] = "";
    Object.assign(ligne, {
      date: jour,
      company: o.company || "",
      role: o.title || "",
      role_type: o.roleType || "",
      channel: o.channel || plateformeDe(o.url || ""),
      status: statut,
      fit_rating: o.fit || "",
      notes: o.notes || "",
      source: o.url || "",
      location: o.location || "",
      minutes: o.minutes != null ? String(o.minutes) : "",
      salary: o.salary || "",
      applied_at: statut === "à postuler" ? "" : jour,
      job_key: clefOffre(cible),
      updated_at: jour,
    });
    lignes.push(ligne);
    reg.ajouter(cible, ligne);
    ajoutees.push(o);
  }
  if (ajoutees.length || actualisees) await ecrireSuivi(lignes);
  return { ajoutees, deja };
}

// Le suivi peut contenir des doublons (même poste entré depuis deux plateformes).
// Les fusionner plutôt que d'en supprimer une : la ligne la plus AVANCÉE dans le parcours gagne (elle porte le
// travail de l'utilisateur), et tout ce que l'autre apportait de non vide vient la compléter.
// L'opération est réversible tant qu'on ne l'écrit pas : elle renvoie le résultat, la
// décision d'écrire appartient à l'appelant.
export function dedoublonner(lignes: Ligne[]): { lignes: Ligne[]; fusions: Array<{ garde: Ligne; doublon: Ligne }> } {
  const reg = new Registre();
  const gardees: Ligne[] = [];
  const fusions: Array<{ garde: Ligne; doublon: Ligne }> = [];
  const avancement = (l: Ligne) => {
    const i = STATUTS.indexOf(l.status as any);
    return i < 0 ? 0 : i;
  };
  for (const l of lignes) {
    const e = reg.trouver(offreDe(l));
    if (!e) { reg.ajouter(offreDe(l), l); gardees.push(l); continue; }
    let garde = e.meta as Ligne;
    let perdue = l;
    // « à postuler » est le degré zéro : une ligne qui a bougé prime toujours.
    if (avancement(l) > avancement(garde)) {
      const i = gardees.indexOf(garde);
      if (i >= 0) gardees[i] = l;
      e.meta = l;
      [garde, perdue] = [l, garde];
    }
    for (const c of COLONNES) if (!garde[c] && perdue[c]) garde[c] = perdue[c];
    // La trace de la fusion appartient aux notes : c'est le seul endroit que l'utilisateur
    // relit, et une fusion silencieuse ressemblerait à une ligne disparue.
    const trace = `Doublon fusionné (${plateformeDe(perdue.source, perdue.channel)}, ${perdue.date || "date inconnue"}).`;
    if (!garde.notes.includes("Doublon fusionné")) garde.notes = [garde.notes, trace].filter(Boolean).join(" ");
    fusions.push({ garde, doublon: perdue });
  }
  return { lignes: gardees, fusions };
}

// ---------------------------------------------------------------------------
// Lecture du sens
// ---------------------------------------------------------------------------

// D'où vient l'offre. `channel` est souvent rempli à la va-vite (« LinkedIn » par
// défaut) ; l'URL, elle, ne ment pas. C'est ce qui permet de dire quelle plateforme
// rapporte vraiment des réponses.
export function plateformeDe(url: string, channel = ""): string {
  const u = (url || "").toLowerCase();
  if (u.includes("linkedin.")) return "LinkedIn";
  if (u.includes("hellowork.")) return "HelloWork";
  if (u.includes("apec.fr")) return "APEC";
  if (u.includes("francetravail") || u.includes("pole-emploi")) return "France Travail";
  if (u.includes("indeed.")) return "Indeed";
  if (u.includes("welcometothejungle")) return "Welcome to the Jungle";
  if (u.includes("free-work") || u.includes("freework")) return "Free-Work";
  if (channel) return channel;
  if (u) return "Site entreprise";
  return "Autre";
}

const jours = (a: string, b: string): number | null => {
  if (!a || !b) return null;
  const ta = Date.parse(a), tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null;
  return Math.round((tb - ta) / 86400000);
};

export function depuis(iso: string): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86400000);
}

// La date d'envoi. Les lignes d'avant la v2 n'ont pas `applied_at` : leur date
// d'entrée au suivi est la meilleure approximation qu'on ait, et c'est honnête de le
// dire une fois ici plutôt que de laisser chaque calcul improviser.
export const dateEnvoi = (l: Ligne) => l.applied_at || (l.status !== "à postuler" ? l.date : "");

// Une réponse est arrivée : soit l'utilisateur a daté la réponse, soit le statut ne peut
// s'expliquer que par une réponse reçue.
export const aRepondu = (l: Ligne) =>
  !!l.response_date || !!l.response_type || ["entretien", "test technique", "offre", "refusé"].includes(l.status);

// Escalade des relances : la première à J+7, la deuxième à J+14, puis on arrête. Une
// troisième relance ne fait pas venir de réponse, elle grille l'employeur.
export const DELAIS_RELANCE = [7, 14];
export const RELANCES_MAX = DELAIS_RELANCE.length;
// Au-delà, ce n'est plus « en attente », c'est un silence. Le dire permet à
// l'entonnoir de ne pas s'engorger de candidatures mortes.
export const SANS_REPONSE_JOURS = 35;

export interface EtatRelance {
  due: boolean; rang: number; joursDepuis: number | null; joursRestants: number | null; silence: boolean;
}
export function etatRelance(l: Ligne): EtatRelance {
  const vide = { due: false, rang: 0, joursDepuis: null, joursRestants: null, silence: false };
  if (!STATUTS_ACTIFS.includes(l.status) || l.status === "à postuler") return vide;
  if (aRepondu(l)) return vide;                       // on ne relance pas qui a répondu
  const envoi = dateEnvoi(l);
  const ref = l.last_relance || envoi;
  const dep = depuis(ref);
  const total = depuis(envoi);
  if (dep === null) return vide;
  const faites = Number(l.relances || 0);
  const silence = total !== null && total >= SANS_REPONSE_JOURS;
  if (faites >= RELANCES_MAX) return { due: false, rang: faites, joursDepuis: dep, joursRestants: null, silence };
  const seuil = DELAIS_RELANCE[faites] - (faites ? DELAIS_RELANCE[faites - 1] : 0);
  return {
    due: dep >= seuil, rang: faites + 1, joursDepuis: dep,
    joursRestants: Math.max(0, seuil - dep), silence,
  };
}

export interface StatsPlateforme {
  nom: string; envoyees: number; reponses: number; entretiens: number; taux: number;
}
export interface Stats {
  total: number; aPostuler: number; envoyees: number;
  reponses: number; entretiens: number; offres: number; refus: number; silence: number;
  tauxReponse: number; tauxEntretien: number;
  delaiMedian: number | null;
  relancesDues: number;
  echeances: Array<{ i: number; date: string; label: string; company: string; role: string; jours: number | null }>;
  parStatut: Record<string, number>;
  parPlateforme: StatsPlateforme[];
  parSemaine: Array<{ semaine: string; envoyees: number; reponses: number }>;
}

// Le lundi de la semaine d'une date : l'unité qui a du sens pour une recherche
// d'emploi (on ne compare pas un mardi à un dimanche).
function lundiDe(iso: string): string {
  // applied_at n'est pas toujours un simple YYYY-MM-DD : l'agent autonome horodate
  // (« 2030-01-15T05:04:02+01:00 »). On ne garde que le jour, sinon la concaténation
  // fabrique une date invalide et l'envoi disparaît de la courbe hebdomadaire.
  const d = new Date(iso.slice(0, 10) + "T12:00:00Z");
  if (Number.isNaN(d.getTime())) return "";
  const jour = (d.getUTCDay() + 6) % 7;             // lundi = 0
  d.setUTCDate(d.getUTCDate() - jour);
  return d.toISOString().slice(0, 10);
}

export function statistiques(lignes: Ligne[]): Stats {
  const parStatut: Record<string, number> = {};
  for (const s of STATUTS) parStatut[s] = 0;
  for (const l of lignes) parStatut[l.status] = (parStatut[l.status] || 0) + 1;

  const envoyeesL = lignes.filter((l) => STATUTS_ENVOYES.includes(l.status));
  const reponsesL = envoyeesL.filter(aRepondu);
  const entretiensL = lignes.filter((l) => ["entretien", "test technique", "offre"].includes(l.status));

  const delais = reponsesL
    .map((l) => jours(dateEnvoi(l), l.response_date))
    .filter((d): d is number => d !== null && d >= 0)
    .sort((a, b) => a - b);
  const delaiMedian = delais.length
    ? (delais.length % 2 ? delais[(delais.length - 1) / 2]
      : Math.round((delais[delais.length / 2 - 1] + delais[delais.length / 2]) / 2))
    : null;

  // Par plateforme : le seul chiffre qui dit où continuer à chercher.
  const parPlat = new Map<string, StatsPlateforme>();
  for (const l of envoyeesL) {
    const nom = plateformeDe(l.source, l.channel);
    const p = parPlat.get(nom) || { nom, envoyees: 0, reponses: 0, entretiens: 0, taux: 0 };
    p.envoyees++;
    if (aRepondu(l)) p.reponses++;
    if (["entretien", "test technique", "offre"].includes(l.status)) p.entretiens++;
    parPlat.set(nom, p);
  }
  const parPlateforme = [...parPlat.values()]
    .map((p) => ({ ...p, taux: p.envoyees ? p.reponses / p.envoyees : 0 }))
    .sort((a, b) => b.envoyees - a.envoyees);

  // Par semaine : l'effort fourni, et ce qu'il a rapporté. Une semaine vide entre
  // deux semaines pleines doit apparaître, sinon la courbe ment sur le rythme.
  const semaines = new Map<string, { semaine: string; envoyees: number; reponses: number }>();
  const touche = (iso: string, champ: "envoyees" | "reponses") => {
    const s = lundiDe(iso);
    if (!s) return;
    const e = semaines.get(s) || { semaine: s, envoyees: 0, reponses: 0 };
    e[champ]++;
    semaines.set(s, e);
  };
  for (const l of envoyeesL) touche(dateEnvoi(l), "envoyees");
  for (const l of reponsesL) if (l.response_date) touche(l.response_date, "reponses");
  const clefs = [...semaines.keys()].sort();
  const parSemaine: Stats["parSemaine"] = [];
  if (clefs.length) {
    const d = new Date(clefs[0] + "T12:00:00Z");
    // La courbe s'arrêtait à la dernière semaine AYANT des données : trois semaines
    // sans rien envoyer disparaissaient purement, et le graphique donnait l'impression
    // d'un rythme régulier qui s'était en fait arrêté. On va jusqu'à la semaine en
    // cours, quitte à montrer des creux : c'est justement ce qu'il faut voir.
    const lundiCourant = lundiDe(aujourdhui());
    const derniere = clefs[clefs.length - 1] > lundiCourant ? clefs[clefs.length - 1] : lundiCourant;
    const fin = new Date(derniere + "T12:00:00Z");
    while (d <= fin) {
      const k = d.toISOString().slice(0, 10);
      parSemaine.push(semaines.get(k) || { semaine: k, envoyees: 0, reponses: 0 });
      d.setUTCDate(d.getUTCDate() + 7);
    }
  }

  const echeances = lignes
    .map((l, i) => ({ i, l }))
    .filter(({ l }) => l.next_step_date && !["refusé", "abandonné"].includes(l.status))
    .map(({ i, l }) => ({
      i, date: l.next_step_date, label: l.next_step_label || "Échéance",
      company: l.company, role: l.role, jours: jours(aujourdhui(), l.next_step_date),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    total: lignes.length,
    aPostuler: parStatut["à postuler"] || 0,
    envoyees: envoyeesL.length,
    reponses: reponsesL.length,
    entretiens: entretiensL.length,
    offres: parStatut["offre"] || 0,
    refus: parStatut["refusé"] || 0,
    silence: lignes.filter((l) => etatRelance(l).silence).length,
    tauxReponse: envoyeesL.length ? reponsesL.length / envoyeesL.length : 0,
    tauxEntretien: envoyeesL.length ? entretiensL.length / envoyeesL.length : 0,
    delaiMedian,
    relancesDues: lignes.filter((l) => etatRelance(l).due).length,
    echeances,
    parStatut,
    parPlateforme,
    parSemaine,
  };
}

// Remet à niveau un fichier v1 : renseigne l'empreinte d'identité et la date d'envoi
// déduite pour les lignes déjà postulées. Sans empreinte, l'anti-doublon retomberait
// sur la comparaison employeur+intitulé à chaque lecture ; c'est correct, mais la
// stocker rend la décision visible dans le fichier, donc contestable par l'utilisateur.
export function migrer(lignes: Ligne[]): { lignes: Ligne[]; modifiees: number } {
  let modifiees = 0;
  for (const l of lignes) {
    let touchee = false;
    if (!l.job_key) { l.job_key = clefOffre(offreDe(l)); touchee = true; }
    if (!l.applied_at && l.status !== "à postuler" && l.date) { l.applied_at = l.date; touchee = true; }
    if (!l.channel) { l.channel = plateformeDe(l.source); touchee = true; }
    if (touchee) modifiees++;
  }
  return { lignes, modifiees };
}

export { canonUrl };
