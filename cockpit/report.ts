// Daily job report → notification channels (config: NOTIFY_CHANNELS, see notify/).
//
// Once a day (REPORT_HOUR, default 08:00 in TZ) this collects every "Fort" or "Moyen"
// offer the radar has found that the candidate has NOT yet engaged with (not in the
// tracker at all — so not applied and not refused), keeps those inside the configured
// zone (commute limit, cities always accepted, or full remote), flags the ones
// discovered since the last report as "nouveau", and sends the digest to every
// enabled notification channel. Discord with a bot token gets the interactive
// (paginated, buttons) version from discord_bot.ts; the other channels get text plus
// dashboard links (/a/<done|discard|prepare>/<id>) where the actions live.
//
// Delivery is idempotent per day (report_state.json holds lastReportDate + the set
// of offer ids already reported). Runs in-process inside the dashboard server
// (started by startReportScheduler()), so it survives restarts.
//
// Design choices:
//   zone      = config/candidate.json (search.*) + full remote anywhere in France if enabled
//   inclusion = offres "Fort" ou "Moyen" absentes du suivi (ni postulées ni refusées)
//   heure     = REPORT_HOUR (08:00), tous les jours
//   livraison = notification channels, plus un bouton "envoyer maintenant" côté dashboard

import { getRadarOffers, getScannerState, ageJours } from "./scanner.ts";
import { refreshMany, loadCache, minutesOf, communeOf, isAlwaysAcceptedCity, MAX_MINUTES } from "./trajet.ts";
import { isFullRemote } from "./teletravail.ts";
import {
  lireSuivi, ecrireSuivi, registreSuivi, ajouterAuSuivi, statistiques, etatRelance, aujourdhui,
  PREUVE_CONFIRMATION_MANUELLE,
  type Ligne,
} from "./suivi.ts";
import { Registre, clefOffre } from "./identite.ts";
import { aPostuler } from "./apostuler.ts";
import { priorite, parPriorite } from "./priorite.ts";
import { autonomousBlockReason, type AutonomousOffer } from "./autonomous_guard.ts";
import { candidate, paths, TZ } from "./config.ts";
import { REGION_NAME, zoneLabel } from "./zone.ts";
import {
  notify, delivered, configuredChannels, enabledChannels, dashboardBase, actionUrl,
  CHANNELS, type Notification,
} from "./notify/index.ts";

const REPORT_STATE = paths.reportState;

const REPORT_HOUR = Math.min(23, Math.max(0, Number(process.env.REPORT_HOUR ?? 8) || 0)); // 08:00 in TZ
const REPORT_MAX_AGE_DAYS = 30;              // don't resurface offers older than this (stale links)
// Âge de l'ANNONCE elle-même. Distinct du précédent, qui ne mesure que le temps écoulé
// depuis NOTRE évaluation : une annonce publiée il y a quatre mois et découverte hier
// passait ce filtre-là sans problème. C'est ce qui envoyait des offres périmées.
// Une annonce sans date connue reste proposée, mais signalée.
// Config : search.maxPostingAgeDays (0 = pas de limite).
const MAX_AGE_ANNONCE = candidate.search.maxPostingAgeDays || Infinity;
// Télétravail complet accepté partout en France (search.fullRemoteAnywhereInFrance).
const REMOTE_ANYWHERE = candidate.search.fullRemoteAnywhereInFrance;
const FORT_COLOR = 0x4ea1ff;                 // Discord embed accent (blue)

// Le rapport montre aussi les offres imparfaites mais raisonnablement postulables.
// « Faible » reste exclu pour ne pas transformer le rapport en bruit.
export const verdictProposable = (verdict: string): boolean =>
  verdict === "fort" || verdict === "moyen";

// ---------- ce qui est déjà engagé ----------
// Une URL identifie une ANNONCE : la même offre diffusée sur deux plateformes a deux
// adresses et finirait deux fois dans le suivi. Le registre reconnaît le POSTE
// (employeur + intitulé), donc la republication comme la diffusion parallèle.
async function registreEngage(): Promise<Registre> {
  try { return registreSuivi(await lireSuivi()); } catch { return new Registre(); }
}

// ---------- report state (idempotency + last-report number map) ----------
// items = the numbered offers from the LAST sent report, so a Discord reply like
// "postulé 1 3" can resolve number → offer and mark it applied.
export interface ReportItem {
  n: number; id: string; url: string; title: string; company: string;
  location?: string; uncertainLoc?: boolean; recommendation?: string; isNew?: boolean;
  minutes?: number; // trajet porte-à-porte depuis le domicile configuré, si connu
  teletravailComplet?: boolean; // 100 % télétravail prouvé : pas de trajet à afficher
  posted?: string; age?: number | null; salary?: string; source?: string;
  manual?: boolean;
}

export function manualReportItems(lignes: Ligne[]): ReportItem[] {
  return lignes
    .filter((l) => l.status === "à postuler" && /\[MANUEL\]/i.test(l.notes || "") && !!l.source)
    .map((l, i) => ({
      n: i + 1,
      id: `manual:${l.job_key || l.source}`,
      title: l.role || "Candidature à terminer",
      company: l.company || "Entreprise ?",
      location: l.location || "",
      url: l.source,
      minutes: l.minutes ? Number(l.minutes) : undefined,
      recommendation: `⚠️ À faire manuellement — ${(l.notes || "").replace(/\[MANUEL\]\s*/i, "")}`,
      source: l.channel || "",
      manual: true,
    }));
}

export function applyManualTrackerDecision(lignes: Ligne[], url: string, jour: string): boolean {
  const ligne = lignes.find((l) => l.source === url && l.status === "à postuler" && /\[(?:MANUEL|QUESTION)\]/i.test(l.notes || ""));
  if (!ligne) return false;
  ligne.status = "postulé";
  ligne.applied_at = jour;
  ligne.updated_at = jour;
  ligne.application_proof = PREUVE_CONFIRMATION_MANUELLE;
  return true;
}

export function dismissManualTrackerDecision(lignes: Ligne[], url: string, jour: string): boolean {
  const ligne = lignes.find((l) => l.source === url && l.status === "à postuler" && /\[(?:MANUEL|QUESTION)\]/i.test(l.notes || ""));
  if (!ligne) return false;
  ligne.status = "abandonné";
  ligne.updated_at = jour;
  return true;
}

// Âge d'une annonce en clair. « publiée aujourd'hui » et « publiée il y a 38 j » ne se
// candidatent pas de la même façon : la seconde mérite un doute avant d'y passer une
// heure. Un âge inconnu se dit, il ne se cache pas.
export function ageTexte(age?: number | null): string {
  if (age == null) return "date inconnue";
  if (age <= 0) return "publiée aujourd'hui";
  if (age === 1) return "publiée hier";
  if (age < 31) return `publiée il y a ${age} j`;
  return `publiée il y a ${Math.round(age / 30)} mois`;
}
// dismissed = offer ids the user chose to hide ("ne plus l'afficher"), NOT applied.
// messageId = the single persistent Discord (bot) report message we edit every day.
// dismissedKeys = les mêmes refus, mais exprimés en IDENTITÉ de poste. Sans eux,
// « ne plus m'afficher cette offre » ne tenait que jusqu'à la republication suivante,
// qui portait un autre id.
interface ReportState {
  lastReportDate: string; reported: string[]; items: ReportItem[];
  attemptDate?: string; attemptCount?: number; lastAttemptAt?: number;
  degradedEmptyDate?: string; recoveredDate?: string; itemsDate?: string;
  dismissed: string[]; dismissedKeys: string[]; messageId: string; messageIds: string[];
}
export function reportMessageIdsOf(s: { messageId?: unknown; messageIds?: unknown }): string[] {
  if (Array.isArray(s.messageIds)) return s.messageIds.filter((id): id is string => typeof id === "string" && !!id);
  return typeof s.messageId === "string" && s.messageId ? [s.messageId] : [];
}
async function loadReportState(): Promise<ReportState> {
  const f = Bun.file(REPORT_STATE);
  if (await f.exists()) {
    try {
      const s = JSON.parse(await f.text());
      return {
        lastReportDate: s.lastReportDate || "",
        attemptDate: s.attemptDate || "",
        attemptCount: Number.isSafeInteger(s.attemptCount) && s.attemptCount >= 0 ? s.attemptCount : 0,
        lastAttemptAt: Number.isFinite(s.lastAttemptAt) ? s.lastAttemptAt : 0,
        degradedEmptyDate: s.degradedEmptyDate || "",
        recoveredDate: s.recoveredDate || "",
        itemsDate: s.itemsDate || "",
        reported: Array.isArray(s.reported) ? s.reported : [],
        items: Array.isArray(s.items) ? s.items : [],
        dismissed: Array.isArray(s.dismissed) ? s.dismissed : [],
        dismissedKeys: Array.isArray(s.dismissedKeys) ? s.dismissedKeys : [],
        messageId: s.messageId || "",
        messageIds: reportMessageIdsOf(s),
      };
    } catch { /* fall through */ }
  }
  return { lastReportDate: "", reported: [], items: [], dismissed: [], dismissedKeys: [], messageId: "", messageIds: [] };
}

export async function getReportMessageId(): Promise<string> { return (await loadReportState()).messageId; }
export async function setReportMessageId(id: string) {
  const state = await loadReportState();
  await saveReportState({ ...state, messageId: id, messageIds: id ? [id] : [] });
}
export async function getReportMessageIds(): Promise<string[]> { return (await loadReportState()).messageIds; }
export async function setReportMessageIds(ids: string[]) {
  const state = await loadReportState();
  const clean = ids.filter(Boolean);
  await saveReportState({ ...state, messageId: clean[0] || "", messageIds: clean });
}
async function saveReportState(s: ReportState) {
  await Bun.write(REPORT_STATE, JSON.stringify(s, null, 2));
}

// ---------- local clock (TZ, default Europe/Paris; DST-correct via Intl) ----------
function parisParts(): { ymd: string; hour: number; minute: number } {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => p.find((x) => x.type === t)?.value || "";
  let hour = Number(get("hour"));
  if (hour === 24) hour = 0; // some engines emit 24 for midnight
  return { ymd: `${get("year")}-${get("month")}-${get("day")}`, hour, minute: Number(get("minute")) };
}

// ---------- report building ----------
export interface ReportOffer {
  n: number; id: string; title: string; company: string; location: string; url: string;
  isNew: boolean; uncertainLoc: boolean; recommendation: string; minutes?: number;
  // Télétravail complet prouvé (search.fullRemoteAnywhereInFrance) : accepté partout en France sans
  // trajet. Le libellé du board suit l'offre jusqu'au garde-fou de la file autonome.
  remote?: string; teletravailComplet?: boolean;
  // Date de PUBLICATION de l'annonce et son âge : « nouveau » disait seulement que
  // le candidat ne l'avait pas encore vue, pas que l'annonce était fraîche.
  posted?: string; age?: number | null; salary?: string; source?: string;
}
export interface DailyReport {
  date: string; offers: ReportOffer[]; newCount: number; carryCount: number;
  health?: string;
}

// Do not interpret an unavailable evaluator as evidence of an empty market.
// One bounded diagnostic belongs in the daily digest, never one alert per offer.
export function reportHealthText(scan: { evaluation?: { enPanne?: boolean }; lastRunEnd?: number; running?: boolean; sources?: Array<{ abimee?: boolean; muette?: boolean }> } = getScannerState(), now = Date.now()): string {
  if (scan.evaluation?.enPanne) return "⚠️ Évaluation indisponible : la sélection est incomplète. Ce bilan ne permet pas de conclure qu’il n’y a aucune offre. Les offres déjà validées restent disponibles.";
  if (!scan.lastRunEnd || now - scan.lastRunEnd > 24 * 60 * 60 * 1000) return "⚠️ Veille incomplète : aucun cycle terminé dans les dernières 24 h. L’absence de nouvelles offres n’est pas confirmée.";
  if (scan.sources?.some((s) => s.abimee || s.muette)) return "⚠️ Veille partielle : une ou plusieurs sources sont indisponibles. La sélection peut être incomplète.";
  return "";
}

// Pull the "Recommandation" line(s) out of the stored fit markdown, one clean line.
export function recommendationOf(md: string, offer?: AutonomousOffer & {
  langue?: string; applicationRoute?: { status?: string; reason?: string };
}): string {
  // Fit advice is not permission to send. Resolve the commute first in buildReport,
  // then use the same guard as enqueue, without dropping unresolved candidates.
  // Preserve the one-argument markdown extractor for existing callers.
  if (offer) {
    const reason = autonomousBlockReason({ ...offer, evidenceText: md })
      || (offer.langue !== "fr" ? "français non vérifié" : "")
      || (offer.applicationRoute?.status === "blocked" ? offer.applicationRoute.reason || "accès au site bloqué" : "");
    if (reason) return `⛔ Bloqué — ${reason}. Envoi autonome suspendu.`;
    const advice = recommendationOf(md);
    return `✅ Actionnable selon les critères vérifiés — contrôles du formulaire encore requis.${advice ? ` ${advice}` : ""}`;
  }
  if (!md) return "";
  const m = /(?:\*\*)?\s*Recommandation\s*(?:\*\*)?\s*\n+([\s\S]*?)(?:\n\s*\n|\n#|$)/i.exec(md);
  let body = m ? m[1] : "";
  body = body
    .replace(/^[\s\-*•]+/gm, " ")   // drop bullet markers / leading whitespace
    .replace(/\*\*/g, "")           // drop leaked bold (embeds would render it, looks noisy)
    .replace(/[—–]/g, ",")          // em/en dash → comma (house style)
    .replace(/\s+/g, " ")           // collapse whitespace
    .replace(/\s+([,.;:!?])(?=\s|$)/g, "$1") // space before END punctuation only (keeps "intitulé .NET")
    .trim();
  // Cut on a word boundary and add an ellipsis when we truncate.
  if (body.length > 220) body = body.slice(0, 220).replace(/\s+\S*$/, "") + "…";
  return body;
}

// Build (but do not send) the report from current radar + tracker + report state.
export async function buildReport(state: ReportState): Promise<DailyReport> {
  const engage = await registreEngage();
  const reported = new Set(state.reported);
  const dismissed = new Set(state.dismissed);
  const clefsIgnorees = new Set(state.dismissedKeys || []);
  const forts = getRadarOffers().filter((o) => verdictProposable(o.verdict));
  const minEvaluatedAt = Date.now() - REPORT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

  // Filtres bon-marché d'abord (aucun réseau) : déjà engagée (même republiée
  // ailleurs) / masquée / lien trop vieux.
  const vus = new Registre();
  const candidats = forts.filter((o) => {
    if (!o.url) return false;
    if (o.evaluatedAt && o.evaluatedAt < minEvaluatedAt) return false;
    const age = ageJours(o.date);
    if (age !== null && age > MAX_AGE_ANNONCE) return false;
    if (dismissed.has(o.id) || clefsIgnorees.has(clefOffre(o))) return false;
    if (engage.connait(o)) return false;
    // Dernier filet : deux annonces du même poste encore présentes dans le radar ne
    // doivent pas produire deux lignes numérotées dans le rapport.
    if (vus.connait(o)) return false;
    vus.ajouter(o);
    return true;
  });

  // Puis le temps de trajet depuis le domicile configuré (fournisseur de trajet, en
  // cache : seules les communes jamais vues déclenchent un appel réseau).
  // Un poste en télétravail complet est accepté partout en France, sans calcul de
  // trajet, si search.fullRemoteAnywhereInFrance est actif.
  const distants = new Set(candidats.filter((o) => REMOTE_ANYWHERE && isFullRemote({ ...o, evidenceText: o.report })).map((o) => o.id));
  const trajets = await refreshMany(candidats.filter((o) => !distants.has(o.id)).map((o) => o.location || ""));

  const offers: ReportOffer[] = [];
  for (const o of candidats) {
    const distant = distants.has(o.id);
    const min = distant ? null : minutesOf(o.location || "", trajets);
    // Villes toujours acceptées (search.alwaysAcceptedCities, ex. Paris intra-muros) ;
    // ailleurs, estimation par commune ≤ search.maxCommuteMinutes (MAX_MINUTES, Infinity si 0).
    // Le reste (hors zone, trajet inconnu) est tranché par le garde-fou.
    const toujours = isAlwaysAcceptedCity(o.location || "");
    if (!distant && !toujours && min !== null && min > MAX_MINUTES) continue;
    offers.push({
      n: 0, id: o.id, title: o.title, company: o.company || "", location: o.location || "",
      url: o.url, isNew: !reported.has(o.id),
      uncertainLoc: !distant && communeOf(o.location || "") === null,
      recommendation: recommendationOf(o.report, { ...o, minutes: min }),
      minutes: min ?? undefined,
      remote: o.remote || "", teletravailComplet: distant,
      posted: o.date || "", age: ageJours(o.date), salary: (o as any).salary || "",
      source: o.source || "",
    });
  }
  // Nouveautés d'abord, puis, à égalité, l'annonce la plus FRAÎCHE : entre deux offres
  // également nouvelles pour le candidat, celle publiée hier a plus de chances d'être encore
  // ouverte que celle publiée il y a un mois. Âge inconnu en dernier de son groupe.
  offers.sort((a, b) =>
    Number(b.isNew) - Number(a.isNew) ||
    (a.age ?? 999) - (b.age ?? 999));
  offers.forEach((o, i) => { o.n = i + 1; });            // 1-based number for replies (« postulé 1 3 »)
  const newCount = offers.filter((o) => o.isNew).length;
  return { date: parisParts().ymd, offers, newCount, carryCount: offers.length - newCount, health: reportHealthText() };
}

// Ce que le suivi réclame aujourd'hui : les échéances datées et les relances dues.
// Le rapport ne parlait que des offres à découvrir ; or une candidature envoyée puis
// oubliée coûte plus cher qu'une offre ratée, parce que le travail est déjà fait. Le
// bloc reste court et disparaît complètement quand il n'y a rien : un rappel
// permanent cesse d'être lu.
export async function rappelsTexte(): Promise<string> {
  let lignes: Awaited<ReturnType<typeof lireSuivi>>;
  try { lignes = await lireSuivi(); } catch { return ""; }
  const st = statistiques(lignes);
  const jour = aujourdhui();

  const proches = st.echeances.filter((e) => e.jours !== null && e.jours <= 7);
  const parties: string[] = [];

  // Le travail en attente passe AVANT les rappels. Une offre entrée au suivi n'est plus
  // proposée dans le rapport (elle est déjà sur la liste) : sans ce bloc, un rapport vide
  // dirait « tout est traité » alors que des candidatures attendent d'être envoyées.
  // Les trois prochaines à envoyer sont nommées, avec ce qui les rend prioritaires :
  // un simple compteur ne fait rien avancer.
  if (st.aPostuler) {
    parties.push(`📥 ${st.aPostuler} offre(s) retenue(s) restent à envoyer`);
    try {
      const suivi = registreSuivi(lignes);
      const file = aPostuler(suivi, lignes).aFaire as any[];
      const cache = await loadCache();
      for (const o of file) if (o.minutes == null) o.minutes = minutesOf(o.lieu || "", cache);
      const top = file.filter((o) => !o.morte).sort(parPriorite).slice(0, 3);
      for (const o of top) {
        const p = priorite(o);
        const detail = [
          o.minutes != null ? `${o.minutes} min` : "",
          o.salary || "",
          ...p.raisons.slice(0, 2),
        ].filter(Boolean).join(" · ");
        const lien = o.lien || o.offreUrl;
        parties.push(`   ▸ ${lien ? `[${o.company || o.title}](${lien})` : (o.company || o.title)}${detail ? ` : ${detail}` : ""}`);
      }
    } catch { /* la liste des prochaines est un bonus, jamais un motif d'échec du rapport */ }
  }
  for (const e of proches.slice(0, 4)) {
    const quand = e.jours! < 0 ? `en retard de ${-e.jours!} j` : e.jours === 0 ? "aujourd'hui" : e.jours === 1 ? "demain" : `dans ${e.jours} j`;
    parties.push(`📌 ${e.label} chez ${e.company || "?"} : ${quand}`);
  }

  // No follow-up work suggestions: only facts from the tracker.
  const muettes = lignes.filter((l) => etatRelance(l).silence).length;
  if (muettes) parties.push(`🕸 ${muettes} candidature(s) sans nouvelle depuis plus d'un mois`);

  if (!parties.length) return "";
  void jour;
  return "\n\n" + parties.join("\n");
}

// ---------- rendering ----------
const DOW = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MON = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
export function frDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dow = DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${dow} ${d} ${MON[m - 1]} ${y}`;
}

// Human location for a report offer (drops the ", <region>, France" tail).
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const REGION_TAIL = REGION_NAME ? new RegExp(`,?\\s*${escapeRe(REGION_NAME)}$`, "i") : null;
const REGION_LABEL = REGION_NAME || "France";
export function fmtLoc(loc?: string, uncertain?: boolean): string {
  if (uncertain) return `${REGION_LABEL} (lieu imprécis)`;
  let out = (loc || "").replace(/,?\s*France$/i, "");
  if (REGION_TAIL) out = out.replace(REGION_TAIL, "");
  return out.trim() || REGION_LABEL;
}

// Date of the staged items, including during bot delivery and after restart.
// This is not a delivery receipt; lastReportDate alone confirms delivery.
export async function reportDate(): Promise<string> {
  const state = await loadReportState();
  return state.itemsDate || state.lastReportDate || parisParts().ymd;
}

function headerLine(rep: DailyReport): string {
  return `${rep.newCount} nouvelle(s) · ${rep.carryCount} en attente · zone ${zoneLabel()} · fit Fort/Moyen`;
}

function offerSummary(o: ReportOffer): { tag: string; meta: string; rec: string } {
  const loc = fmtLoc(o.location, o.uncertainLoc);
  const trajet = o.teletravailComplet ? " · 🏠 100 % télétravail" : o.minutes != null ? ` · 🚆 ${o.minutes} min` : "";
  const paie = o.salary ? ` · 💶 ${o.salary}` : "";
  return {
    tag: o.isNew ? " 🆕" : "",
    meta: `${o.company || "Entreprise ?"} · ${loc}${trajet} · 🗓 ${ageTexte(o.age)}${paie}`,
    rec: o.recommendation || "",
  };
}

// Discord webhook rendering (no bot): content ≤ 2000 chars, ≤ 10 embeds/message, embed
// description ≤ 4096. We pack the offer list into embed descriptions and split across messages.
export function buildMessages(rep: DailyReport): Array<{ content?: string; embeds?: any[] }> {
  const hint = "\n_Déjà postulé ? Utilise les liens du tableau de bord pour retirer une offre des prochains rapports._";
  const header = rep.offers.length
    ? `📋 **Rapport emploi — ${frDate(rep.date)}**\n${headerLine(rep)}${hint}`
    : `📋 **Rapport emploi — ${frDate(rep.date)}**\n${rep.health || "Aucune nouvelle offre forte retenue aujourd’hui. La veille continue."}`;

  if (!rep.offers.length) return [{ content: header }];

  const line = (o: ReportOffer) => {
    const { tag, meta, rec } = offerSummary(o);
    const actions = offerActionLinks(o.id);
    return `\`${o.n}.\` **[${o.title}](${o.url})**${tag}\n${meta}${rec ? `\n> ${rec}` : ""}${actions ? `\n${actions}` : ""}`;
  };

  // Chunk offers into embed descriptions (≤ ~3800 chars each). Discord caps the
  // COMBINED embed text at 6000 chars/message, so we send one embed per message
  // (the header rides on the first message's `content`, which has its own budget).
  const descriptions: string[] = [];
  let buf = "";
  for (const o of rep.offers) {
    const block = line(o);
    if (buf && (buf.length + block.length + 2) > 3800) { descriptions.push(buf); buf = ""; }
    buf += (buf ? "\n\n" : "") + block;
  }
  if (buf) descriptions.push(buf);

  return descriptions.map((description, i) => ({
    content: i === 0 ? header + (rep.health ? `\n${rep.health}` : "") : undefined,
    embeds: [{ color: FORT_COLOR, description }],
  }));
}

/** "[✅ Postulé](…) · [🗑 Ignorer](…) · [✉️ Préparer](…)" or "" without DASHBOARD_URL. */
export function offerActionLinks(id: string, base = dashboardBase()): string {
  const done = actionUrl("done", id, base);
  if (!done) return "";
  return `[✅ Postulé](${done}) · [🗑 Ignorer](${actionUrl("discard", id, base)}) · [✉️ Préparer](${actionUrl("prepare", id, base)})`;
}

/** Channel-neutral digest (Telegram, Slack, ntfy, e-mail, webhook; Discord without bot). */
export function reportNotification(rep: DailyReport, rappels = "", base = dashboardBase()): Notification {
  const title = `📋 Rapport emploi — ${frDate(rep.date)}`;
  const parts: string[] = [];
  if (rep.offers.length) {
    parts.push(headerLine(rep));
    for (const o of rep.offers) {
      const { tag, meta, rec } = offerSummary(o);
      const actions = offerActionLinks(o.id, base);
      parts.push([`${o.n}. **[${o.title}](${o.url})**${tag}`, meta, rec ? `› ${rec}` : "", actions].filter(Boolean).join("\n"));
    }
  } else {
    parts.push("Aucune nouvelle offre forte retenue aujourd’hui. La veille continue.");
  }
  if (rep.health) parts.push(rep.health);
  if (rappels.trim()) parts.push(rappels.trim());
  return {
    kind: "report",
    title,
    text: parts.join("\n\n"),
    url: base || undefined,
    links: base ? [{ label: "Tableau de bord", url: base }] : [],
    discord: buildMessages(rep),
  };
}

// ---------- preview (no send, no state mutation) ----------
export async function previewReport(): Promise<DailyReport> {
  return buildReport(await loadReportState());
}

// Items from the last report that are STILL pending (not yet in the tracker).
// Used by the interactive (button-paginated) Discord delivery to re-render pages
// after a "Postulé" click, robust across restarts.
export async function pendingItems(): Promise<ReportItem[]> {
  const state = await loadReportState();
  const engage = await registreEngage();
  const dismissed = new Set(state.dismissed);
  const clefs = new Set(state.dismissedKeys || []);
  const idsVus = new Set<string>();
  return state.items.filter((it) => {
    if (!it.url || dismissed.has(it.id) || clefs.has(clefOffre(it as any))) return false;
    if (!it.manual && engage.connait({ company: it.company, title: it.title, url: it.url })) return false;
    if (idsVus.has(it.id)) return false;
    idsVus.add(it.id);
    return true;
  });
}

// Hide offers from all future reports without marking them applied ("ne plus
// l'afficher"). Resolves numbers from the last report, adds their ids to dismissed.
export async function dismissByNumbers(numbers: number[]): Promise<ReportItem[]> {
  const state = await loadReportState();
  const want = new Set(numbers);
  return dismissItems(state.items.filter((it) => want.has(it.n)));
}

// Dismiss/undismiss by offer id (used by the dashboard Veille "Ignorer" button so
// notifications and the dashboard stay in sync on what's hidden). On enregistre AUSSI
// l'identité du poste : refuser une annonce, c'est refuser le poste, pas l'adresse.
export async function dismissByIds(ids: string[], offres: Array<{ company?: string; title?: string; url?: string }> = []): Promise<number> {
  const state = await loadReportState();
  const dismissed = new Set(state.dismissed);
  const clefs = new Set(state.dismissedKeys || []);
  for (const id of ids) if (id) dismissed.add(id);
  for (const o of offres) { const k = clefOffre(o); if (k) clefs.add(k); }
  await saveReportState({ ...state, dismissed: [...dismissed].slice(-4000), dismissedKeys: [...clefs].slice(-4000) });
  return dismissed.size;
}
export async function undismissByIds(ids: string[], offres: Array<{ company?: string; title?: string; url?: string }> = []): Promise<number> {
  const state = await loadReportState();
  const dismissed = new Set(state.dismissed);
  const clefs = new Set(state.dismissedKeys || []);
  for (const id of ids) dismissed.delete(id);
  for (const o of offres) clefs.delete(clefOffre(o));
  await saveReportState({ ...state, dismissed: [...dismissed], dismissedKeys: [...clefs] });
  return dismissed.size;
}
export async function getDismissedIds(): Promise<string[]> {
  return (await loadReportState()).dismissed;
}

// Public dashboard URL for links in notifications: DASHBOARD_URL, or the file
// $JC_DATA/dashboard_url.txt that a tunnel wrapper may refresh on each start.
export async function dashboardUrl(): Promise<string> {
  return dashboardBase();
}

// The Discord bot registers its interactive (buttons + pagination) delivery here.
// When registered it replaces the plain Discord webhook digest; the other channels
// still receive the neutral digest.
let botDeliver: ((rep: DailyReport) => Promise<boolean>) | null = null;
export function registerBotDelivery(fn: (rep: DailyReport) => Promise<boolean>) { botDeliver = fn; }

/** Notification channels ready to carry the report (bot counts as Discord). */
function reportChannels(): string[] {
  const list = configuredChannels();
  if (botDeliver && !list.includes("discord")) list.push("discord");
  return list;
}

// ---------- send (used by scheduler + manual endpoint) ----------
// Persist attempts separately from receipts: at most three automatic attempts per
// day/phase, thirty minutes apart, including across process restarts.
const REPORT_RETRY_MS = 30 * 60 * 1000;
const REPORT_MAX_ATTEMPTS = 3;
let reportSending = false;
function reportAttemptDue(state: ReportState, day: string): boolean {
  if (state.lastReportDate === day && (state.degradedEmptyDate !== day || state.recoveredDate === day)) return false;
  return state.attemptDate !== day || ((state.attemptCount || 0) < REPORT_MAX_ATTEMPTS
    && Date.now() - (state.lastAttemptAt || 0) >= REPORT_RETRY_MS);
}
/** `webhook` (kept for API compatibility) = at least one notification channel is configured. */
export async function sendReportNow(scheduled = false): Promise<{ sent: boolean; report: DailyReport; webhook: boolean; channels: string[]; reason?: string }> {
  if (reportSending) throw new Error("Rapport déjà en cours");
  reportSending = true;
  try {
  let state = await loadReportState();
  const day = parisParts().ymd;
  const channels = reportChannels();
  const configured = channels.length > 0;
  if (scheduled && !reportAttemptDue(state, day)) {
    return { sent: false, report: { date: day, offers: [], newCount: 0, carryCount: 0 }, webhook: configured, channels, reason: "Rapport différé ou déjà livré" };
  }
  const recovering = state.lastReportDate === day && state.degradedEmptyDate === day && state.recoveredDate !== day;
  // A delivered degraded empty digest is not resent while still empty. Only a
  // real selected offer unlocks the single recovery update (even if health is partial).
  const recoveryReport = recovering ? await buildReport(state) : null;
  if (scheduled && recoveryReport && !recoveryReport.offers.length) {
    return { sent: false, report: recoveryReport, webhook: configured, channels, reason: "Aucune offre récupérée" };
  }
  if (configured) {
    state = { ...state, attemptDate: day, attemptCount: state.attemptDate === day ? (state.attemptCount || 0) + 1 : 1, lastAttemptAt: Date.now() };
    await saveReportState(state);
  }
  const report = recoveryReport || await buildReport(state);

  if (!configured) {
    const enabled = enabledChannels();
    return { sent: false, report, webhook: false, channels,
      reason: enabled.length ? `Canal(aux) incomplet(s) : ${enabled.join(", ")} (voir notify-errors.log)` : "NOTIFY_CHANNELS non défini" };
  }

  // Items must exist BEFORE bot delivery so interactive pages can re-render (and so
  // dashboard action links resolve). Neither novelty nor the confirmed delivery date
  // is consumed by an attempt.
  const reported = new Set(state.reported);
  for (const o of report.offers) reported.add(o.id);
  const items: ReportItem[] = report.offers.map((o) => ({
    n: o.n, id: o.id, url: o.url, title: o.title, company: o.company,
    location: o.location, uncertainLoc: o.uncertainLoc, recommendation: o.recommendation, isNew: o.isNew,
    minutes: o.minutes, teletravailComplet: o.teletravailComplet, posted: o.posted, age: o.age, salary: o.salary, source: o.source,
  }));
  // A normal browser blocker must not make an offer disappear. Manual-required rows
  // are re-injected every morning and included in the same one-URL-per-line file.
  const urls = new Set(items.map((it) => it.url));
  for (const manual of manualReportItems(await lireSuivi())) {
    if (!urls.has(manual.url)) items.push({ ...manual, n: items.length + 1 });
  }
  await saveReportState({ ...state, items, itemsDate: report.date });

  // Interactive bot delivery (buttons + pagination) replaces the Discord webhook digest;
  // every other channel gets the neutral digest with dashboard links.
  let sent = false;
  if (botDeliver) sent = await botDeliver(report);
  const others = await notify(reportNotification(report, await rappelsTexte()), { skip: botDeliver ? ["discord"] : [] });
  sent = sent || delivered(others);

  if (sent) {
    // Delivery may update message IDs via the bot: never overwrite its latest state.
    const latest = await loadReportState();
    const degradedEmpty = !report.offers.length && !!report.health;
    await saveReportState({ ...latest, lastReportDate: report.date, reported: [...reported].slice(-2000),
      degradedEmptyDate: degradedEmpty ? report.date : latest.degradedEmptyDate,
      recoveredDate: recovering && report.offers.length ? report.date : latest.recoveredDate,
      // Recovery has its own bounded budget; keep the cooldown from the delivery.
      attemptCount: degradedEmpty && !recovering ? 0 : latest.attemptCount,
    });
  }
  return { sent, report, webhook: true, channels };
  } finally { reportSending = false; }
}

// ---------- Discord-only confirmations ----------
// Post a plain-text message to the Discord channel (used by the bot to confirm a
// mark-as-applied typed in Discord). Only Discord: it answers a Discord action.
export async function notifyDiscord(content: string): Promise<boolean> {
  if (!process.env.DISCORD_WEBHOOK_URL) return false;
  try {
    await CHANNELS.discord.send({ kind: "alert", title: "", text: "", discord: [{ content: content.slice(0, 1900) }] },
      { env: process.env, fetch: (u, i) => fetch(u, i) });
    return true;
  } catch { return false; }
}

// ---------- offer actions (Discord buttons/replies and dashboard links) ----------
// Marque les offres comme déjà postulées manuellement par le candidat. Le clic ne crée
// aucune file d'envoi : il ajoute directement une candidature réelle au suivi puis
// l'exclut des rapports suivants.
export function manualApplicationStatus(): "postulé" { return "postulé"; }
export async function markAppliedByNumbers(numbers: number[]): Promise<ReportItem[]> {
  const state = await loadReportState();
  const want = new Set(numbers);
  return markAppliedItems(state.items.filter((it) => want.has(it.n) && it.url));
}

export async function markAppliedItems(picked: ReportItem[]): Promise<ReportItem[]> {
  if (!picked.length) return [];
  const manual = picked.filter((it) => it.manual);
  if (manual.length) {
    const lignes = await lireSuivi();
    for (const it of manual) applyManualTrackerDecision(lignes, it.url, aujourdhui());
    await ecrireSuivi(lignes);
  }
  await ajouterAuSuivi(picked.filter((it) => !it.manual).map((it) => ({
    company: it.company, title: it.title, url: it.url,
    location: it.location, minutes: it.minutes, fit: "Fort",
    notes: it.recommendation || "",
  })), manualApplicationStatus());
  return picked;   // déjà suivie ou nouvellement ajoutée : dans les deux cas, c'est fait
}

/** Hide offers from future reports (manual tracker rows are marked « abandonné »). */
export async function dismissItems(picked: ReportItem[]): Promise<ReportItem[]> {
  if (!picked.length) return [];
  const state = await loadReportState();
  const dismissed = new Set(state.dismissed);
  const clefs = new Set(state.dismissedKeys || []);
  for (const it of picked) { dismissed.add(it.id); const k = clefOffre(it as any); if (k) clefs.add(k); }
  const manual = picked.filter((it) => it.manual);
  if (manual.length) {
    const lignes = await lireSuivi();
    for (const it of manual) dismissManualTrackerDecision(lignes, it.url, aujourdhui());
    await ecrireSuivi(lignes);
  }
  await saveReportState({ ...state, dismissed: [...dismissed].slice(-4000), dismissedKeys: [...clefs].slice(-4000) });
  return picked;
}

/** Resolve an offer id from the last report, the manual tracker rows or the radar. */
export async function findOffer(id: string): Promise<ReportItem | null> {
  if (!id) return null;
  const state = await loadReportState();
  const fromReport = state.items.find((it) => it.id === id);
  if (fromReport) return fromReport;
  try {
    const manual = manualReportItems(await lireSuivi()).find((it) => it.id === id);
    if (manual) return manual;
  } catch { /* tracker unreadable */ }
  const o = getRadarOffers().find((x) => x.id === id);
  if (!o || !o.url) return null;
  return { n: 0, id: o.id, url: o.url, title: o.title, company: o.company || "", location: o.location || "",
    recommendation: recommendationOf(o.report), source: o.source || "" };
}

// ---------- scheduler ----------
let started = false;
export function startReportScheduler() {
  if (started) return;
  started = true;
  const tick = async () => {
    try {
      if (!reportChannels().length || reportSending) return;
      const { ymd, hour } = parisParts();
      const state = await loadReportState();
      // Fire once per day at/after REPORT_HOUR (catch-up if the server was down then).
      if (hour >= REPORT_HOUR && reportAttemptDue(state, ymd)) {
        const result = await sendReportNow(true);
        if (!result.reason) console.log(`  rapport: ${result.sent ? "envoyé" : "livraison échouée"} pour ${ymd}`);
      }
    } catch (e) {
      console.error("  rapport: erreur du planificateur", (e as Error)?.message ?? e);
    }
  };
  setInterval(tick, 60 * 1000);
  setTimeout(tick, 15 * 1000); // first check shortly after boot
  const ch = configuredChannels();
  console.log(`  rapport: planificateur armé (${String(REPORT_HOUR).padStart(2, "0")}:00 ${TZ})${ch.length ? ` — canaux : ${ch.join(", ")}` : " — aucun canal de notification (NOTIFY_CHANNELS)"}`);
}
