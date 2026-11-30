import { canonUrl, clefOffre, memeBoite, memePoste } from "./identite.ts";
import { autonomousBlockReason } from "./autonomous_guard.ts";
import { readFile } from "node:fs/promises";
import { paths } from "./config.ts";

export type HistoryRecord = Record<string, unknown>;
const text = (v: unknown): string => typeof v === "string" ? v.trim() : "";
const normalized = (v: unknown): string => text(v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const priority = ["already-submitted", "confirmation-required", "abandoned", "active-attempt", "manual-required", "question-unresolved", "blocked"];
const SITE_BLOCK_COOLDOWN_MS = 7 * 86_400_000;
const BROWSER_BLOCK_COOLDOWN_MS = 2 * 60 * 60_000;
function hasExplicitFrenchApplicationEvidence(records: HistoryRecord[]): boolean {
  return records.some(record => {
    const evidence = normalized(record.report || record.recit || record.notes);
    if (/question(?:s)? obligatoire(?:s)?.{0,80}anglais|formulaire.{0,80}anglais|parcours.{0,80}anglais/.test(evidence)) return false;
    return /(?:description|annonce).{0,120}(?:questions obligatoires|formulaire|parcours).{0,120}francais/.test(evidence)
      || /(?:questions obligatoires|formulaire|parcours).{0,100}(?:integralement |explicitement )?en francais/.test(evidence)
      || /(?:annonce|offre|description).{0,40}(?:francaise|en francais)/.test(evidence);
  });
}
function technicalBrowserBlock(record: HistoryRecord): boolean {
  const evidence = normalized(record.report || record.recit || record.notes);
  return /err_too_many_redirects|err_insufficient_resources|connexion au navigateur.{0,80}expiree|navigateur.{0,80}(?:indisponible|inaccessible|expire|redemarr)|pilotage graphique.{0,80}(?:non autorise|indisponible)|computer.?use.{0,80}(?:timeout|expire|refus)|cua-driver|x11 channel/.test(evidence);
}
const temporaryBlock = (record: HistoryRecord): string => {
  // A site wall is an operational state, not a permanent decision about the job.
  // Keep a short cooling-off period to avoid hammering it, then allow a fresh route,
  // authenticated session or republished listing to be tried again.
  const at = Date.parse(text(record.at));
  const cooldown = technicalBrowserBlock(record) ? BROWSER_BLOCK_COOLDOWN_MS : SITE_BLOCK_COOLDOWN_MS;
  return !Number.isFinite(at) || Date.now() - at < cooldown ? "blocked" : "";
};

function reasonOf(record: HistoryRecord): string {
  if (record.dryRun === true || record.dryRun === "true" || record.dryRun === 1) return "";
  const status = normalized(record.status || record.statut).replace(/[ -]+/g, "_");
  if (status === "aucun") {
    // Un résumé de file (« 20 offres, toutes déjà traitées ») n'est pas une décision. Mais
    // l'agent journalise aussi ses verdicts par offre sous AUCUN : ceux-là en sont une,
    // sinon la même offre revient à chaque run et l'agent tourne à vide.
    const narrative = normalized(record.report || record.recit || record.notes);
    if (/\[anti-doublon\]/.test(narrative)) return "abandoned";
    if (/\[manuel\]/.test(narrative)) return "manual-required";
    if (/\[bloque-site\]/.test(narrative)) {
      // Un mur de site peut tomber (connexion ouverte, CAPTCHA disparu) : on retente après 7 jours.
      return temporaryBlock(record);
    }
    return "";
  }
  if (record.application_proof === "confirmation-manuelle") return "already-submitted";
  if (["postule", "deja_postule", "submitted", "doublon", "duplicate", "relance", "entretien", "test_technique", "offre", "refuse", "sans_reponse"].includes(status)) return "already-submitted";
  const evidence = normalized(record.report || record.recit || record.notes);
  // A click/upload followed by no positive confirmation can already have reached the
  // employer (e.g. an e-mail verification screen). It must never age
  // out like a CAPTCHA or logged-out page and become automatically retryable.
  if (
    (record.submissionAttempted === true && record.submissionConfirmed !== true)
    || /ambigu|soumission incertaine|envoi incertain|candidature non confirmee|envoi non confirme|verification (?:de l['’]adresse |par )?e-?mail/.test(evidence)
    || ["echec", "error", "submission_unknown"].includes(status)
  ) return "confirmation-required";
  if (["abandon", "abandonne", "abandoned", "offre_introuvable"].includes(status)) {
    // Un verdict métier reste définitif. Un abandon causé uniquement par le navigateur
    // est un incident d'exploitation et redevient éligible après refroidissement.
    if (record.submissionAttempted !== true && technicalBrowserBlock(record)) return temporaryBlock(record);
    return "abandoned";
  }
  // An explicit correction may reopen a verdict that was recorded in error.
  // It never overrides a real submission or an ambiguous submit attempt;
  // blockReason only uses it to supersede older abandonment verdicts.
  if (["reouvert", "reopened", "a_reexaminer"].includes(status)) return "";
  if (["en_cours", "started", "in_progress", "submitting"].includes(status)) return "active-attempt";
  if (["manuel", "manual_required"].includes(status)) return "manual-required";
  if (status === "question") return "question-unresolved";
  if (["bloque", "blocked"].includes(status)) return durableAccountWall(record) ? "blocked" : temporaryBlock(record);
  if (!status || ["a_postuler", "pending", "au_suivi"].includes(status)) {
    if (text(record.applied_at)) return "confirmation-required";
    // The tracker deliberately remains « à postuler » so the vacancy is visible,
    // but an unchanged HelloWork account/CGU wall is not work for the autonomous
    // agent. It is re-armed below only when an actually different vacancy route is
    // discovered; unlike a CAPTCHA, waiting seven days changes no useful fact.
    if (durableAccountWall(record)) return "blocked";
    return "";
  }
  return "confirmation-required"; // An unrecognised attempt is never permission to resend.
}

function durableAccountWall(record: HistoryRecord): boolean {
  const evidence = normalized(record.report || record.recit || record.notes);
  const route = [record.url, record.source, record.offreUrl, record.listingUrl, record.appliedUrl]
    .map(text).join("\n");
  return /\[bloque-site\]/.test(evidence)
    && /hellowork\.com|passerelles\.economie\.gouv\.fr|\bpasserelles\b/i.test(`${route}\n${evidence}`)
    && /(?:creation|creer|exige|impose).{0,80}compte|compte.{0,80}(?:obligatoire|requis|ouverte?)/.test(evidence);
}

type Identity = { company: string; role: string; semanticRole: string };
type Group = { ids: Set<string>; identities: Identity[]; records: HistoryRecord[] };
const anonymous = (company: string) => /^(?:zz\s*)?(?:confidentiel|confidential|anonyme|anonymous|inconnu|unknown|non renseigne|entreprise confidentielle)$/.test(normalized(company).replace(/[_-]+/g, " "));
const semanticRole = (role: string) => role.replace(/\b(?:dev|developer|developpeuse)\b/g, "developpeur")
  .replace(/\bfullstack\b/g, "full stack").replace(/\bbackend\b/g, "back end")
  .replace(/\bfrontend\b/g, "front end").split(/\s+/).filter(Boolean).sort().join(" ");

/** Keep vacancy query parameters and full APEC IDs; discard only tracking noise. */
function address(value: unknown): string {
  const raw = text(value);
  if (!raw) return "";
  if (/^(linkedin|hellowork|apec|francetravail|indeed|wttj|lever|greenhouse|teamtailor|smartrecruiters):/.test(raw)) return raw;
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return "";
    const canonical = canonUrl(raw);
    if (/^(linkedin|hellowork|apec|francetravail|indeed|wttj|lever|greenhouse|teamtailor|smartrecruiters):/.test(canonical)) return canonical;
    // A shared home/careers/login page is not a vacancy identifier.
    const pathname = normalized(decodeURIComponent(u.pathname));
    const generic = /^(?:\/(?:[a-z]{2}\/)?(?:careers?|carrieres?|jobs?|recrutement|emplois?|apply|login|connexion|candidatures?|contact|subscribe|signup|register))?\/?$/i.test(pathname);
    const vacancyQuery = [...u.searchParams.keys()].some(key => /^(?:job(?:id|_id)?|vacancy(?:id|_id)?|posting(?:id|_id)?|offer(?:id|_id)?|requisition(?:id|_id)?|reqid|jid)$/i.test(key));
    if (generic && !vacancyQuery) return "";
    return canonical;
  } catch { return ""; }
}

function sharesVacancyRoute(a: HistoryRecord, b: HistoryRecord): boolean {
  const addresses = (record: HistoryRecord): Set<string> => {
    const found = new Set<string>();
    for (const field of ["url", "source", "offreUrl", "listingUrl", "appliedUrl", "officialUrl", "applicationUrl"]) {
      const value = address(record[field]);
      if (value) found.add(value);
    }
    return found;
  };
  const left = addresses(a);
  return [...addresses(b)].some(value => left.has(value));
}

function identityOf(record: HistoryRecord): Group {
  const ids = new Set<string>();
  const identities: Identity[] = [];
  const values = (v: unknown): unknown[] => Array.isArray(v) ? v : v == null ? [] : [v];
  for (const field of ["url", "source", "offreUrl", "lien", "listingUrl", "appliedUrl", "officialUrl", "urls", "sources", "aliasUrls", "applicationUrl", "applicationAliases"]) {
    for (const value of values(record[field])) {
      const url = address(typeof value === "object" && value ? (value as HistoryRecord).url : value);
      if (url) ids.add(url);
    }
  }
  const route = record.applicationRoute as HistoryRecord | undefined;
  if (route?.status === "verified") {
    const canonical = address(route.canonicalUrl);
    if (canonical) ids.add(canonical);
  }
  for (const field of ["id", "ids", "aliasIds", "sourceIds"]) for (const value of values(record[field])) {
    const id = text(value);
    if (id) ids.add(address(id) || `id:${id}`);
  }
  const addKey = (key: string) => {
    if (!key || key.startsWith("url:")) return;
    const [company, role] = key.split("|");
    if (company && role && !anonymous(company)) identities.push({ company, role, semanticRole: semanticRole(role) });
  };
  const actualEmployer = text(record.actualEmployer);
  const knownActualEmployer = actualEmployer && !anonymous(actualEmployer);
  // A named client is the employer; the recruiting agency is not its alias.
  if (!knownActualEmployer) addKey(text(record.job_key));
  const companies = knownActualEmployer ? [actualEmployer] : [record.company, ...values(record.companyAliases)];
  for (const company of companies) {
    if (!text(company) || anonymous(text(company))) continue;
    addKey(clefOffre({ company: text(company), title: text(record.title || record.role) }));
  }
  return { ids, identities, records: [record] };
}

function matches(a: Group, b: Group): boolean {
  if ([...a.ids].some(id => b.ids.has(id))) return true;
  return a.identities.some(x => b.identities.some(y => memeBoite(x.company, y.company)
    && (memePoste(x.role, y.role) || x.semanticRole === y.semanticRole)));
}

function latestReopening(records: HistoryRecord[]): number {
  return records.reduce((latest, record) => {
    const status = normalized(record.status || record.statut).replace(/[ -]+/g, "_");
    if (!["reouvert", "reopened", "a_reexaminer"].includes(status)) return latest;
    const at = Date.parse(text(record.at || record.updated_at));
    return Number.isFinite(at) ? Math.max(latest, at) : latest;
  }, -Infinity);
}

// Une offre n'est « fermée » que sur la preuve du radar (`morte`, posée par verifierLien sur
// un 404/410 ou une mention de clôture LUE sur la page). Une réouverture explicite (REOUVERT)
// postérieure à cette vérification l'emporte (la page a pu être relue ouverte depuis).
// Une revérification du radar POSTÉRIEURE à la réouverture qui conclut encore à la clôture
// bloque de nouveau. Un verdict de clôture sans date ne prévaut pas sur une réouverture datée.
// La date se lit sur l'offre de la file (apostuler.ts recopie `lienVuLe` du radar) : les offres
// du radar passées en métadonnées excluent déjà les mortes (radarOffersFrom).
export function closedOfferEvidence(offer: HistoryRecord, facts: HistoryRecord[], reopenedAt: number): boolean {
  const dead = [offer, ...facts].filter(record => record.morte === true);
  if (!dead.length) return false;
  if (!Number.isFinite(reopenedAt)) return true;
  const checkedAt = Math.max(...dead.map(record => typeof record.lienVuLe === "number" ? record.lienVuLe : -Infinity));
  return checkedAt > reopenedAt;
}

/** Read-only replay retains all source aliases and all decisions, not just the latest.
 * No timeout or pending downgrade authorises a retry; blocked jobs need human review.
 */
export class ApplicationHistory {
  private groups: Group[] = [];

  constructor(records: HistoryRecord[] = []) {
    for (const record of records) {
      if (record.dryRun === true || record.dryRun === "true" || record.dryRun === 1) continue;
      // Un AUCUN sans verdict par offre est un résumé de file : il ne compte pas.
      if (normalized(record.status || record.statut) === "aucun" && !reasonOf(record)) continue;
      const group = identityOf(record);
      // Merge *all* bridged groups so a later neutral alias cannot hide a success.
      let changed = true;
      while (changed) {
        changed = false;
        this.groups = this.groups.filter(existing => {
          if (!matches(group, existing)) return true;
          for (const id of existing.ids) group.ids.add(id);
          group.identities.push(...existing.identities);
          group.records.push(...existing.records);
          changed = true;
          return false;
        });
      }
      this.groups.push(group);
    }
  }

  matchingRecords(offer: HistoryRecord): HistoryRecord[] {
    const probe = identityOf(offer);
    return this.groups.filter(group => matches(group, probe)).flatMap(group => group.records);
  }

  /** Date (ms) de la dernière réouverture explicite (REOUVERT) de cette offre, -Infinity sinon. */
  reopenedAt(offer: HistoryRecord): number {
    return latestReopening(this.matchingRecords(offer));
  }

  blockReason(offer: HistoryRecord): string {
    const records = this.matchingRecords(offer);
    const reopenedAt = latestReopening(records);
    const reasons = new Set(records.map(record => {
      const reason = reasonOf(record);
      const decisionAt = Date.parse(text(record.at || record.updated_at));
      if (["abandoned", "blocked", "manual-required"].includes(reason) && Number.isFinite(reopenedAt)
        && (!Number.isFinite(decisionAt) || decisionAt <= reopenedAt)) return "";
      // Durable account walls are route facts, not employer/title decisions. A
      // republished vacancy on a different official route must remain actionable.
      return reason === "blocked" && durableAccountWall(record) && !sharesVacancyRoute(record, offer) ? "" : reason;
    }));
    return priority.find(reason => reasons.has(reason)) || "";
  }
}

export function parseApplicationHistory(raw: string): HistoryRecord[] {
  return raw.split("\n").flatMap((line, index) => {
    if (!line.trim()) return [];
    let record: unknown;
    try { record = JSON.parse(line); } catch { throw new Error(`Invalid application history at line ${index + 1}`); }
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error(`Invalid application history at line ${index + 1}`);
    return [record as HistoryRecord];
  });
}

export async function readApplicationHistory(path = paths.applications): Promise<HistoryRecord[]> {
  // Unlike the manual tracker reader, autonomy must not silently ignore read/parse failures.
  return parseApplicationHistory(await readFile(path, "utf8"));
}

/** Both enqueue and the worker's actual API list use this non-mutating selector. */
export function analyzeAutonomousQueue<T extends HistoryRecord>(
  offers: T[], records: HistoryRecord[], metadata: HistoryRecord[] = [],
): { actionable: T[]; blocked: Array<{ offer: T; reason: string }> } {
  const history = new ApplicationHistory(records);
  const knowledge = new ApplicationHistory(metadata);
  const actionable: T[] = [];
  const blocked: Array<{ offer: T; reason: string }> = [];
  for (const offer of offers) {
    const facts = knowledge.matchingRecords(offer);
    const historical = history.matchingRecords(offer);
    const languageEvidence = [offer, ...facts, ...historical];
    const language = text(offer.langue) || text(facts[0]?.langue)
      || (hasExplicitFrenchApplicationEvidence(languageEvidence) ? "fr" : "");
    const verdict = normalized(offer.verdict || offer.fit_rating || offer.fit
      || facts[0]?.verdict || facts[0]?.fit_rating || facts[0]?.fit);
    let reason = history.blockReason(offer) || facts.map(fact => history.blockReason(fact)).find(Boolean) || "";
    if (!reason && language !== "fr") reason = "french-not-verified";
    if (!reason && !["fort", "moyen"].includes(verdict)) reason = "fit-not-eligible";
    const reopenedAt = Math.max(history.reopenedAt(offer), ...facts.map(fact => history.reopenedAt(fact)));
    if (!reason && closedOfferEvidence(offer, facts, reopenedAt)) reason = "closed-offer";
    // Les lignes du suivi n'ont ni libellé télétravail ni verdict du scanner : on les lit
    // sur l'offre du radar correspondante. Une mention contraire dans n'importe laquelle
    // des sources l'emporte (isFullRemote ne garde la preuve que sans contradiction).
    const remote = [offer.remote, ...facts.map(f => f.remote)].map(text).filter(Boolean).join(" · ");
    const teletravailComplet = offer.teletravailComplet === true || facts.some(f => f.teletravailComplet === true);
    if (!reason) reason = autonomousBlockReason({
      ...offer, title: text(offer.title || offer.role),
      location: text(offer.location || offer.lieu || facts[0]?.location),
      remote, teletravailComplet,
      minutes: typeof offer.minutes === "number" ? offer.minutes : null,
      evidenceText: [offer.evidenceText, offer.recommendation, offer.recit, offer.notes, ...facts.map(f => f.report)].map(text).filter(Boolean).join("\n"),
    });
    if (!reason && actionable.some(selected => matches(identityOf(selected), identityOf(offer)))) reason = "duplicate-in-queue";
    if (reason) blocked.push({ offer, reason });
    else actionable.push(offer);
  }
  return { actionable, blocked };
}
