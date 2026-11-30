import { join } from "node:path";
import { ensureScannerLoaded, getRadarOffers } from "./scanner.ts";
import { previewReport, type ReportOffer } from "./report.ts";
import { ajouterAuSuivi, lireSuivi, type Ligne, type OffreAAjouter } from "./suivi.ts";
import { isAutonomousOfferAllowed } from "./autonomous_guard.ts";
import { ApplicationHistory, analyzeAutonomousQueue, readApplicationHistory, type HistoryRecord } from "./application_history.ts";

import { candidate, COCKPIT_DIR, HOME_LABEL, paths } from "./config.ts";

const SPONTANEOUS_TARGETS = paths.spontaneousTargets;
const LINKEDIN_PREFLIGHT = join(COCKPIT_DIR, "linkedin_apply.cjs");
// The CDP helpers are plain CommonJS run by Node (NODE_BIN, default `node` on PATH).
const NODE_BIN = process.env.NODE_BIN || "node";

interface RadarVerdict {
  url?: string;
  verdict?: string;
  langue?: string;
  report?: string;
}

export interface SpontaneousTarget {
  company?: string; url?: string; fit?: string; verifiedAt?: string;
  reason?: string; title?: string; location?: string;
}

export function isAutonomousStrong(verdict?: string): boolean {
  return (verdict || "").trim().toLowerCase() === "fort";
}

export function isAutonomousEligible(verdict?: string): boolean {
  const normalized = (verdict || "").trim().toLowerCase();
  return normalized === "fort" || normalized === "moyen";
}

export function autonomousEligibleOffers(
  radar: RadarVerdict[], reportOffers: ReportOffer[],
  historyRecords: HistoryRecord[] = [],
): ReportOffer[] {
  const history = new ApplicationHistory(historyRecords);
  const radarByUrl = new Map(radar
    .map((offer) => [(offer.url || "").trim(), offer] as const)
    .filter(([url]) => !!url));
  return reportOffers.filter((offer) => {
    const evidence = radarByUrl.get((offer.url || "").trim());
    return !history.blockReason(offer)
      && isAutonomousEligible(evidence?.verdict)
      && evidence?.langue === "fr"
      && isAutonomousOfferAllowed({
        ...offer,
        evidenceText: [evidence?.report, offer.recommendation].filter(Boolean).join("\n"),
      });
  });
}

// Compatibility for older imports. New queueing uses autonomousEligibleOffers.
export const autonomousStrongOffers = autonomousEligibleOffers;

export function autonomousSpontaneousTargets(
  targets: SpontaneousTarget[], today = new Date().toISOString().slice(0, 10),
): ReportOffer[] {
  const now = Date.parse(`${today}T00:00:00Z`);
  return targets.filter((target) => {
    const verified = Date.parse(`${target.verifiedAt || ""}T00:00:00Z`);
    const age = Number.isFinite(verified) ? Math.floor((now - verified) / 86_400_000) : Infinity;
    return isAutonomousStrong(target.fit)
      && /^https:\/\//i.test(target.url || "")
      && !!target.company?.trim()
      && age >= 0 && age <= 30;
  }).map((target, i) => ({
    n: i + 1,
    id: `spontaneous:${target.company}:${target.url}`,
    title: target.title || `Candidature spontanée${candidate.headline ? ` — ${candidate.headline}` : ""}`,
    company: target.company!.trim(),
    location: target.location || candidate.search.regionName || HOME_LABEL || "",
    url: target.url!,
    isNew: true,
    uncertainLoc: !target.location,
    recommendation: `[SPONTANÉE] Canal officiel vérifié le ${target.verifiedAt}. ${target.reason || "Entreprise alignée avec le profil."}`,
  }));
}

async function readSpontaneousTargets(): Promise<SpontaneousTarget[]> {
  const file = Bun.file(SPONTANEOUS_TARGETS);
  if (!(await file.exists())) return [];
  try {
    const parsed = JSON.parse(await file.text());
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export function linkedinProbeState(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { status?: unknown; mode?: unknown };
    const status = typeof parsed.status === "string" ? parsed.status : "unavailable";
    const mode = typeof parsed.mode === "string" ? parsed.mode : "none";
    return status === "ready" || (status === "login_required" && mode !== "none" && mode !== "unknown")
      ? `${status}:${mode}`
      : status;
  } catch {
    return "unavailable";
  }
}

export function linkedinSessionFromStates(states: string[]): string {
  return states.find(state => state.startsWith("ready:"))
    || states.find(state => state.startsWith("login_required"))
    || states.find(state => state === "unavailable")
    || states.find(state => state === "unresolved")
    || states.find(state => state === "closed")
    || "not_applicable";
}

const LINKEDIN_SESSION_CACHE_MS = 60_000;
let linkedinSessionCache: { state: string; at: number } | null = null;
let linkedinSessionProbeInFlight: Promise<string> | null = null;

/** Authentication is shared by every LinkedIn vacancy in the persistent profile.
 * Read the local cookie jar once, without navigating to each pending vacancy or
 * colliding with an open Easy Apply modal.
 */
export function resetLinkedinSessionProbeCacheForTests(): void {
  linkedinSessionCache = null;
  linkedinSessionProbeInFlight = null;
}

export async function probeLinkedinSession(pendingKeys: string[]): Promise<string> {
  const urls = pendingKeys.filter(isLinkedinJobUrl);
  if (!urls.length) return "not_applicable";
  if (linkedinSessionCache && Date.now() - linkedinSessionCache.at < LINKEDIN_SESSION_CACHE_MS) {
    return linkedinSessionCache.state;
  }
  if (linkedinSessionProbeInFlight) return linkedinSessionProbeInFlight;
  linkedinSessionProbeInFlight = (async () => {
    try {
      const process = Bun.spawn([NODE_BIN, LINKEDIN_PREFLIGHT, "--session"], { stdout: "pipe", stderr: "ignore" });
      const [output, exitCode] = await Promise.all([new Response(process.stdout).text(), process.exited]);
      const state = exitCode === 0 ? linkedinProbeState(output) : "unavailable";
      if (state.startsWith("ready:") || state.startsWith("login_required")) {
        linkedinSessionCache = { state, at: Date.now() };
      }
      return state;
    } catch {
      return "unavailable";
    }
  })();
  try {
    return await linkedinSessionProbeInFlight;
  } finally {
    linkedinSessionProbeInFlight = null;
  }
}

type QueueWithPending = {
  pendingKeys: string[];
  pending: number;
  totalPending: number;
  manualPending: number;
  blockedReasons: Array<Record<string, unknown>>;
};

export const isLinkedinJobUrl = (value: string): boolean =>
  /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/jobs\/view\//i.test(value);

/** A logged-out LinkedIn vacancy waits for the persistent session. Once that shared
 * session is ready, the listing stays in the autonomous queue and Easy Apply may run.
 */
export function gateLinkedinQueue<T extends QueueWithPending>(queued: T, linkedinSession: string): T & { linkedinSession: string } {
  const gated = linkedinSession.startsWith("ready:") ? [] : queued.pendingKeys.filter(isLinkedinJobUrl);
  if (!gated.length) return { ...queued, linkedinSession };
  const reason = linkedinSession.startsWith("login_required") ? "linkedin-login-required" : `linkedin-${linkedinSession}`;
  return {
    ...queued,
    pendingKeys: queued.pendingKeys.filter(key => !isLinkedinJobUrl(key)),
    pending: Math.max(0, queued.pending - gated.length),
    manualPending: queued.manualPending + gated.length,
    blockedReasons: [
      ...queued.blockedReasons,
      ...gated.map(url => ({ company: "LinkedIn", title: "Session requise", url, reason })),
    ],
    linkedinSession,
  };
}

export async function enqueueAutonomousStrongOffers() {
  await ensureScannerLoaded();
  const report = await previewReport();
  const radar = getRadarOffers();
  const [history, rows, targets] = await Promise.all([readApplicationHistory(), lireSuivi(), readSpontaneousTargets()]);
  const queued = await enqueueAutonomousSnapshot({ offers: report.offers, radar, history, rows, spontaneous: autonomousSpontaneousTargets(targets) }, ajouterAuSuivi);
  const linkedinSession = await probeLinkedinSession(queued.pendingKeys);
  return gateLinkedinQueue(queued, linkedinSession);
}

export interface AutonomousQueueSnapshot {
  offers: ReportOffer[]; radar: Array<RadarVerdict & HistoryRecord>;
  history: HistoryRecord[]; rows: Ligne[]; spontaneous: ReportOffer[];
}

export function planAutonomousQueue(snapshot: AutonomousQueueSnapshot) {
  const { radar, history, rows } = snapshot;
  const liveOffers = autonomousEligibleOffers(radar, snapshot.offers, [...history, ...rows]);
  const spontaneous = snapshot.spontaneous;
  const analysis = analyzeAutonomousQueue([...liveOffers, ...spontaneous], [...history, ...rows], radar);
  // A pending manual record is kept, never deleted or duplicated on another board.
  const tracked = new ApplicationHistory(rows.map(row => ({ ...row, status: "EN_COURS" })));
  const pendingTracked = new ApplicationHistory(rows
    .filter(row => row.status === "à postuler")
    .map(row => ({ ...row, status: "EN_COURS" })));
  const selected = analysis.actionable.filter(offer => !tracked.blockReason(offer));
  // A fresh board ID for a still-pending identity must refresh the existing row.
  // It is an upsert, not a second application and not a duplicate tracker entry.
  const refreshable = analysis.actionable.filter(offer => pendingTracked.blockReason(offer) === "active-attempt");
  return { selected, refreshable, liveOffers, spontaneous, blocked: analysis.blocked, alreadyTracked: analysis.actionable.length - selected.length };
}

export async function enqueueAutonomousSnapshot(
  snapshot: AutonomousQueueSnapshot,
  add: (offers: OffreAAjouter[], status: string) => Promise<{ ajoutees: OffreAAjouter[]; deja: OffreAAjouter[] }>,
) {
  const { radar, rows, history } = snapshot;
  const { selected, refreshable, liveOffers, spontaneous, alreadyTracked } = planAutonomousQueue(snapshot);
  const verdictByUrl = new Map(radar.map((offer) => [(offer.url || "").trim(), (offer.verdict || "").trim().toLowerCase()]));
  const upserts = [...selected, ...refreshable];
  const queued = upserts.length ? await add(upserts.map((offer) => {
    const verdict = verdictByUrl.get((offer.url || "").trim());
    const fit = verdict === "moyen" ? "Moyen" : "Fort";
    return {
      company: offer.company,
      title: offer.title,
      url: offer.url,
      location: offer.location,
      minutes: offer.minutes,
      fit,
      notes: offer.recommendation || `Candidature autonome — verdict ${fit}.`,
    };
  }), "à postuler") : { ajoutees: [], deja: [] };
  const pendingRows = rows.filter(row => row.status === "à postuler").map(row => ({
    ...row, title: row.role, url: row.source, minutes: row.minutes ? Number(row.minutes) : null,
  }));
  const pendingAnalysis = analyzeAutonomousQueue(pendingRows, [...history, ...rows], radar);
  const pending = pendingAnalysis.actionable.length + queued.ajoutees.length;
  const totalPending = pendingRows.length + queued.ajoutees.length;
  // Identité des offres actionnables : le déclencheur ne relance l'agent que si cet
  // ensemble a changé (sinon il relisait la même file toutes les 10 minutes).
  // Keep the listing as tracker identity; only the wake/gate key uses the verified
  // employer route already projected by application_history. Writer output strips
  // route metadata, so recover it from the exact selected listing (not company/title).
  const addedOffers = queued.ajoutees.map(added => upserts.find(offer => offer.url === added.url) || added);
  const pendingKeys = [...pendingAnalysis.actionable, ...addedOffers]
    .map((offer: any) => (offer.employerApplicationUrl || offer.url || offer.source || `${offer.company}|${offer.title}`).trim())
    .filter(Boolean);
  return {
    pendingKeys,
    candidates: selected.length,
    liveCandidates: liveOffers.length,
    spontaneousCandidates: spontaneous.length,
    added: queued.ajoutees.length,
    alreadyTracked,
    refreshedCandidates: refreshable.length,
    pending,
    totalPending,
    manualPending: totalPending - pending,
    blockedReasons: pendingAnalysis.blocked.map(({ offer, reason }) => ({ company: offer.company, title: offer.title, url: offer.url, reason })),
  };
}

if (import.meta.main) {
  console.log(JSON.stringify(await enqueueAutonomousStrongOffers()));
}
