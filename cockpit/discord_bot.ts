// Discord gateway bot — interactive daily report + reply parsing.
//
// A webhook is write-only, so anything interactive needs a bot. This is a minimal
// raw gateway (v10) client over Bun's native WebSocket. It:
//   • delivers one paginated daily report plus a text attachment containing every URL;
//     ✅ records that the user already applied, 🗑 records that they discarded the offer;
//   • also accepts a plain text reply ("postulé 1 3") as a fallback.
// Button clicks arrive as INTERACTION_CREATE over the gateway (no public endpoint
// needed, since no interactions endpoint URL is configured on the app).
//
// Optional: this is the interactive layer of the "discord" notification channel. It
// only starts when NOTIFY_CHANNELS contains "discord" AND DISCORD_BOT_TOKEN is set; the
// other channels (and Discord without a bot) get plain messages with dashboard links.
// Setup (once): create an application + bot at discord.com/developers, enable the
// "MESSAGE CONTENT" privileged intent, invite the bot with "Send Messages" permission,
// and set DISCORD_BOT_TOKEN + DISCORD_WEBHOOK_URL (or DISCORD_CHANNEL_ID) in .env.
// The channel is auto-detected from the report webhook. Optional threads:
// DISCORD_MANUAL_THREAD_ID (offers to finish by hand), DISCORD_SENT_THREAD_ID
// (applications sent), DISCORD_LETTER_THREAD_ID (paste an offer URL → cover letter PDF).

import {
  markAppliedByNumbers, dismissByNumbers, notifyDiscord, registerBotDelivery,
  pendingItems, reportDate, frDate, fmtLoc, ageTexte, rappelsTexte, dashboardUrl,
  getReportMessageIds, setReportMessageIds, reportHealthText,
  type ReportItem, type DailyReport,
} from "./report.ts";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { applySelection, isAuthorizedPrincipal } from "./discord_action.ts";
import { applyManualTrackerDecision, dismissManualTrackerDecision } from "./report.ts";
import { aujourdhui, ecrireSuivi, lireSuivi } from "./suivi.ts";
import {
  extractLetterUrl, generateLetterPdf, generatedPdfBasename,
  letterDeleteComponents, letterFilename, LETTER_OUTPUT_DIR,
} from "./letter_generator.ts";
import { prepareManualApplication } from "./manual_preparation.ts";
import { enabledChannels } from "./notify/index.ts";

const TOKEN = process.env.DISCORD_BOT_TOKEN || "";
const WEBHOOK = process.env.DISCORD_WEBHOOK_URL || "";
const API = "https://discord.com/api/v10";
const GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json";
const AUTHORIZED_USER_ID = process.env.DISCORD_AUTHORIZED_USER_ID || "";
// GUILD_MESSAGES (1<<9) + MESSAGE_CONTENT (1<<15) — content is a privileged intent.
const INTENTS = (1 << 9) | (1 << 15);
const PAGE_SIZE = 5;                 // Discord allows at most five buttons per action row
const ACCENT = 0x4ea1ff;
// Thread ids are optional: an unset thread disables the matching feature ("" never
// matches an incoming channel id).
const MANUAL_THREAD_ID = process.env.DISCORD_MANUAL_THREAD_ID || "";
const SENT_THREAD_ID = process.env.DISCORD_SENT_THREAD_ID || "";
const LETTER_THREAD_ID = process.env.DISCORD_LETTER_THREAD_ID || "";

export function manualBlockerUrl(content: string): string {
  const match = String(content || "").match(/https?:\/\/[^\s<>]+/i);
  return match ? match[0].replace(/[),.;]+$/, "") : "";
}

function manualBlockerUrls(content: string): string[] {
  return [...String(content || "").matchAll(/https?:\/\/[^\s<>]+/gi)]
    .map((match) => match[0].replace(/[),.;]+$/, ""));
}

const ANSI_ESCAPE_RE = /\u001B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const INTERNAL_CUA_LINE_RE = /platform_linux::|X11 channel rejected command|__cua_runtime_|sender_missing|overlay:\s*X11/i;

type ManualAgentMessagePolicy = { action: "keep" | "patch" | "delete"; content: string };

/** Reject non-offer blocker cards and remove terminal diagnostics before Discord sees them. */
export function manualAgentMessagePolicy(content: string): ManualAgentMessagePolicy {
  const original = String(content || "");
  const cleaned = original.replace(ANSI_ESCAPE_RE, "").replace(CONTROL_CHAR_RE, "")
    .split("\n").filter((line) => !INTERNAL_CUA_LINE_RE.test(line)).join("\n")
    .replace(/[ \t]+\n/g, "\n").trim();
  const isBlockerOutcome = /\bOUTCOME:\s*(?:QUESTION|MANUEL)\b/i.test(cleaned);
  const identifiesOffer = /^\s*Offre\s*:/im.test(cleaned) && manualBlockerUrls(cleaned).length > 0;
  if (isBlockerOutcome && !identifiesOffer) return { action: "delete", content: original };
  if (cleaned !== original) return { action: "patch", content: cleaned };
  return { action: "keep", content: original };
}

function normalizedUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    parsed.search = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return String(url || "").replace(/\/$/, "");
  }
}

function foldedWords(text: string): string[] {
  const stop = new Set(["h", "f", "hf", "fh", "x", "de", "des", "du", "la", "le", "les", "et", "en", "a"]);
  return String(text || "").normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 2 && !stop.has(word));
}

/** Find the tracker row behind a manual Discord card, even when the card uses
 * an employer/ATS URL different from the discovery URL stored in the tracker. */
export function matchManualTrackerLine(lignes: any[], content: string): any | undefined {
  const allowed = new Set(["à postuler", "postulé", "abandonné"]);
  const candidates = (lignes || []).filter((line) => allowed.has(line.status));
  const urls = manualBlockerUrls(content);
  const normalized = new Set(urls.map(normalizedUrl));
  const exact = candidates.find((line) => {
    const source = String(line.source || "");
    return normalized.has(normalizedUrl(source)) || urls.some((url) => String(line.notes || "").includes(url));
  });
  if (exact) return exact;

  const messageWords = new Set(foldedWords(content));
  const messageFolded = [...messageWords].join(" ");
  const ranked = candidates.map((line) => {
    const companyWords = foldedWords(line.company || "");
    if (!companyWords.length || !companyWords.every((word) => messageWords.has(word))) return { line, score: 0 };
    const roleWords = [...new Set(foldedWords(line.role || ""))];
    const overlap = roleWords.filter((word) => messageWords.has(word)).length;
    const required = roleWords.length <= 1 ? 1 : 2;
    const roleScore = roleWords.length ? overlap / roleWords.length : 0;
    const companyPhrase = foldedWords(line.company || "").join(" ");
    return { line, score: overlap >= required && messageFolded.includes(companyPhrase) ? roleScore : 0 };
  }).filter((entry) => entry.score >= 0.45).sort((a, b) => b.score - a.score);

  if (!ranked.length || ranked.length > 1 && ranked[0].score - ranked[1].score < 0.2) return undefined;
  return ranked[0].line;
}

export function isSettledManualTrackerLine(line: any): boolean {
  return line?.status === "postulé" || line?.status === "abandonné";
}

export function manualBlockerComponents(): any[] {
  return [{ type: 1, components: [
    { type: 2, style: 3, label: "✅ Fait", custom_id: "mb:done" },
    { type: 2, style: 4, label: "🗑 Supprimer", custom_id: "mb:delete" },
    { type: 2, style: 1, label: "✉️ Préparer", custom_id: "mb:prepare" },
  ] }];
}

let channelId = "";
let ws: WebSocket | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let lastSeq: number | null = null;
let acked = true;
let started = false;
let reconnectDelay = 1000;

// ---------- REST helpers (bot identity) ----------
export function discordRetryAfterMs(payload: any): number {
  const seconds = Number(payload?.retry_after);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : 1000;
}

async function botReq(method: string, path: string, body: unknown): Promise<Response | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(`${API}${path}`, {
        method,
        headers: { authorization: `Bot ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status !== 429 || attempt === 4) return res;
      const payload = await res.clone().json().catch(() => ({}));
      await new Promise((resolve) => setTimeout(resolve, discordRetryAfterMs(payload)));
    } catch {
      if (attempt === 4) return null;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  return null;
}
const botPost = (path: string, body: unknown) => botReq("POST", path, body);
const botDelete = (path: string) => botReq("DELETE", path, undefined);
async function botGet(path: string): Promise<Response | null> {
  try {
    return await fetch(`${API}${path}`, { headers: { authorization: `Bot ${TOKEN}` } });
  } catch { return null; }
}

export function manualCardComponentIds(components: any[]): string[] {
  return (components || []).flatMap((row: any) => row.components || [])
    .map((button: any) => String(button.custom_id || ""))
    .filter((id: string) => id.startsWith("mb:"));
}

function hasManualCardComponents(message: any): boolean {
  return manualCardComponentIds(message?.components || []).length > 0;
}

async function guardManualAgentMessage(message: any): Promise<"kept" | "patched" | "deleted"> {
  if (!message?.id || !hasManualCardComponents(message)) return "kept";
  const policy = manualAgentMessagePolicy(String(message.content || ""));
  if (policy.action === "delete") {
    const deleted = await botDelete(`/channels/${MANUAL_THREAD_ID}/messages/${message.id}`);
    return deleted?.ok ? "deleted" : "kept";
  }
  if (policy.action === "patch") {
    const updated = await botReq("PATCH", `/channels/${MANUAL_THREAD_ID}/messages/${message.id}`, {
      content: policy.content, allowed_mentions: { parse: [] },
    });
    if (updated?.ok) {
      message.content = policy.content;
      return "patched";
    }
  }
  return "kept";
}

export async function reconcileManualThreadMessages(): Promise<number> {
  if (!MANUAL_THREAD_ID) return 0;
  const res = await botGet(`/channels/${MANUAL_THREAD_ID}/messages?limit=100`);
  if (!res?.ok) return 0;
  const messages = await res.json().catch(() => []) as any[];
  const lignes = await lireSuivi();
  let removed = 0;
  for (const message of messages) {
    if (!hasManualCardComponents(message)) continue;
    const componentIds = manualCardComponentIds(message.components || []);
    const guarded = await guardManualAgentMessage(message);
    if (guarded === "deleted") { removed++; continue; }
    const ligne = matchManualTrackerLine(lignes, String(message.content || ""));
    if (isSettledManualTrackerLine(ligne)) {
      const deleted = await botDelete(`/channels/${MANUAL_THREAD_ID}/messages/${message.id}`);
      if (deleted?.ok) removed++;
      continue;
    }
    if (componentIds.includes("mb:keep")) {
      await botReq("PATCH", `/channels/${MANUAL_THREAD_ID}/messages/${message.id}`, {
        components: manualBlockerComponents(),
      });
    }
  }
  return removed;
}

let letterGenerationRunning = false;

function letterPdfFromComponents(components: any[]): string {
  for (const row of components || []) for (const button of row.components || []) {
    const match = /^letter:delete:(lettre_[a-z0-9]+\.pdf)$/i.exec(String(button.custom_id || ""));
    if (match) return match[1];
  }
  return "";
}

async function removeLetterArtifact(filename: string) {
  if (!/^lettre_[a-z0-9]+\.pdf$/i.test(filename)) return;
  await unlink(join(LETTER_OUTPUT_DIR, filename)).catch(() => {});
}

async function deletePreviousLetterMessages() {
  const res = await botGet(`/channels/${LETTER_THREAD_ID}/messages?limit=50`);
  if (!res?.ok) return;
  const messages = await res.json().catch(() => []) as any[];
  for (const message of messages) {
    const pdf = letterPdfFromComponents(message.components || []);
    const isLetter = pdf || (message.components || []).some((row: any) =>
      (row.components || []).some((button: any) => button.custom_id === "letter:delete"));
    if (!isLetter) continue;
    if (pdf) await removeLetterArtifact(pdf);
    await botDelete(`/channels/${LETTER_THREAD_ID}/messages/${message.id}`);
  }
}

async function postGeneratedLetter(content: string, pdfPath = "", company = "") {
  const pdfBase = pdfPath ? generatedPdfBasename(pdfPath) : "";
  const payload = {
    content: content.slice(0, 1900),
    components: letterDeleteComponents(pdfBase),
    allowed_mentions: { parse: [] },
  };
  if (!pdfPath) return botPost(`/channels/${LETTER_THREAD_ID}/messages`, payload);
  return botMultipartPost(`/channels/${LETTER_THREAD_ID}/messages`, () => {
    const form = new FormData();
    form.append("payload_json", JSON.stringify(payload));
    form.append("files[0]", Bun.file(pdfPath), letterFilename(company));
    return form;
  });
}

async function handleLetterRequest(message: any) {
  const actor = String(message?.author?.id || "");
  if (!isAuthorizedPrincipal(actor, AUTHORIZED_USER_ID) || message?.author?.bot || message?.webhook_id) return;
  const url = extractLetterUrl(String(message?.content || ""));
  if (!url) return;
  if (message.id) await botDelete(`/channels/${LETTER_THREAD_ID}/messages/${message.id}`);
  if (letterGenerationRunning) return;
  letterGenerationRunning = true;
  await botPost(`/channels/${LETTER_THREAD_ID}/typing`, {});
  const typing = setInterval(() => { botPost(`/channels/${LETTER_THREAD_ID}/typing`, {}).catch(() => {}); }, 8000);
  try {
    const result = await generateLetterPdf(url);
    await deletePreviousLetterMessages();
    const res = await postGeneratedLetter(
      `📄 **Lettre de motivation — ${result.company}**\n${result.role}\n${result.sourceUrl}`,
      result.pdfPath,
      result.company,
    );
    if (!res?.ok) {
      await removeLetterArtifact(generatedPdfBasename(result.pdfPath));
      throw new Error(`Discord a refusé le PDF (${res?.status || "réseau"})`);
    }
  } catch (error: any) {
    await deletePreviousLetterMessages();
    const raw = String(error?.message || "");
    const reason = /anglais/i.test(raw)
      ? "L’annonce est en anglais et a été refusée."
      : /illisible|protégée/i.test(raw)
        ? "L’annonce est illisible ou protégée ; aucune lettre n’a été inventée."
        : "La lettre n’a pas pu être générée ; aucun document incomplet n’a été publié.";
    await postGeneratedLetter(`⚠️ **Génération impossible**\n${reason}\n${url}`);
  } finally {
    clearInterval(typing);
    letterGenerationRunning = false;
  }
}

async function botMultipartPatch(path: string, makeForm: () => FormData): Promise<Response | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(`${API}${path}`, {
        method: "PATCH",
        headers: { authorization: `Bot ${TOKEN}` },
        body: makeForm(),
      });
      if (res.status !== 429 || attempt === 4) return res;
      const payload = await res.clone().json().catch(() => ({}));
      await new Promise((resolve) => setTimeout(resolve, discordRetryAfterMs(payload)));
    } catch {
      if (attempt === 4) return null;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  return null;
}

async function botMultipartPost(path: string, makeForm: () => FormData): Promise<Response | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(`${API}${path}`, {
        method: "POST",
        headers: { authorization: `Bot ${TOKEN}` },
        body: makeForm(),
      });
      if (res.status !== 429 || attempt === 4) return res;
      const payload = await res.clone().json().catch(() => ({}));
      await new Promise((resolve) => setTimeout(resolve, discordRetryAfterMs(payload)));
    } catch {
      if (attempt === 4) return null;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  return null;
}

async function resolveChannel(): Promise<string> {
  if (process.env.DISCORD_CHANNEL_ID) return process.env.DISCORD_CHANNEL_ID; // explicit override
  for (let i = 0; i < 4; i++) {                        // webhook GET can be transiently rate-limited
    try {
      const res = await fetch(WEBHOOK);
      if (res.ok) { const j = await res.json() as { channel_id?: string }; if (j.channel_id) return j.channel_id; }
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return "";
}

// ---------- complete report rendering ----------
export function offerLine(it: ReportItem): string {
  const tag = it.isNew ? " 🆕" : "";
  const trajet = it.teletravailComplet ? " · 🏠 100 % télétravail" : it.minutes != null ? ` · 🚆 ${it.minutes} min` : "";
  // L'âge de l'ANNONCE, pas la fraîcheur de la découverte : sans lui, une offre de
  // plusieurs mois se présentait exactement comme une offre publiée ce matin.
  const quand = ` · 🗓 ${ageTexte(it.age)}`;
  const paie = it.salary ? ` · 💶 ${it.salary}` : "";
  const rec = it.recommendation ? `\n> ${it.recommendation}` : "";
  return `\`${it.n}.\` **${it.title}**${tag}\n${it.company || "Entreprise ?"} · ${fmtLoc(it.location, it.uncertainLoc)}${trajet}${quand}${paie}${rec}\n${it.url}`;
}

export function urlListFile(items: ReportItem[]): string {
  return items.filter((it) => !!it.url).map((it) => it.url).join("\n") + (items.some((it) => !!it.url) ? "\n" : "");
}

export function reportMultipartForm(
  rendered: { embeds: any[]; components: any[] }, items: ReportItem[], date: string,
): FormData {
  const form = new FormData();
  form.append("payload_json", JSON.stringify({
    embeds: rendered.embeds,
    components: rendered.components,
    allowed_mentions: { parse: [] },
  }));
  const urls = urlListFile(items);
  if (urls.trim()) form.append("files[0]", new File(
    [urls], `urls-offres-${date}.txt`, { type: "text/plain;charset=utf-8" },
  ));
  return form;
}

// Discord limits a component row to five buttons. Instead of hiding most offers
// behind pagination, publish enough five-offer messages to make the full list visible.
export function renderFullReport(
  items: ReportItem[], date: string, dashUrl: string, rappels = "",
): Array<{ embeds: any[]; components: any[] }> {
  const dashLine = dashUrl ? `🔗 [Ouvrir le tableau de bord](${dashUrl})\n\n` : "";
  if (!items.length) return [{
    embeds: [{
      color: ACCENT,
      title: `📋 Rapport emploi — ${frDate(date)}`,
      description: `${dashLine}Aucune offre pertinente en attente.${rappels || "\n\nLe radar continue de chercher."}`,
    }],
    components: [],
  }];

  const messages: Array<{ embeds: any[]; components: any[] }> = [];
  const count = Math.ceil(items.length / PAGE_SIZE);
  for (let chunk = 0; chunk < count; chunk++) {
    const slice = items.slice(chunk * PAGE_SIZE, (chunk + 1) * PAGE_SIZE);
    messages.push({
      embeds: [{
        color: ACCENT,
        title: chunk === 0 ? `📋 Rapport emploi — ${frDate(date)}` : `📋 Offres — suite ${chunk + 1}/${count}`,
        description: (chunk === 0 ? dashLine : "") + slice.map(offerLine).join("\n\n") + (chunk === count - 1 ? rappels : ""),
        footer: { text: `${chunk * PAGE_SIZE + 1}–${chunk * PAGE_SIZE + slice.length}/${items.length} · ✅ = j’ai postulé · 🗑 = j’ai jeté l’offre` },
      }],
      components: [
        { type: 1, components: slice.map((it) => ({ type: 2, style: 3, label: `✅ ${it.n}`, custom_id: `ap:${it.n}:${chunk}` })) },
        { type: 1, components: slice.map((it) => ({ type: 2, style: 4, label: `🗑 ${it.n}`, custom_id: `dm:${it.n}:${chunk}` })) },
      ],
    });
  }
  return messages;
}

export function settleOfferButtons(
  components: any[], number: number, decision: "applied" | "dismissed",
): any[] {
  return (components || []).map((row) => ({
    ...row,
    components: (row.components || []).map((button: any) => {
      const [kind, rawNumber] = String(button.custom_id || "").split(":");
      if ((kind !== "ap" && kind !== "dm") || Number(rawNumber) !== number) return { ...button };
      const label = decision === "applied" && kind === "ap"
        ? `✅ Postulé ${number}`
        : decision === "dismissed" && kind === "dm"
          ? `🗑 Jetée ${number}`
          : button.label;
      return { ...button, label, disabled: true };
    }),
  }));
}

export function fitDiscordEmbedDescription(primary: string, extra = "", maxChars = 3900): string {
  if ((primary + extra).length <= maxChars) return primary + extra;
  const marker = "\n\n… Rappels abrégés — consulter le fil manuel pour la liste complète.";
  if (primary.length + marker.length >= maxChars) return primary.slice(0, maxChars - marker.length) + marker;
  return primary + extra.slice(0, maxChars - primary.length - marker.length) + marker;
}

export function renderPaginatedReport(items: ReportItem[], page: number, date: string, dashUrl: string, rappels = "", health = ""): { embeds: any[]; components: any[] } {
  const dashLine = (dashUrl ? `🔗 [Ouvrir le tableau de bord](${dashUrl})\n\n` : "") + (health ? `${health}\n\n` : "");
  if (!items.length) {
    // Même sans offre neuve, le suivi peut réclamer une relance ou annoncer un
    // entretien : c'est justement les jours creux qu'on oublie de le regarder.
    return {
      // « Tout est traité » serait faux : les offres déjà retenues sortent du rapport
      // mais restent à envoyer. Le bloc de rappels dit ce qui attend vraiment.
      embeds: [{ color: ACCENT, title: `📋 Rapport emploi — ${frDate(date)}`, description: fitDiscordEmbedDescription(`${dashLine}${health ? "" : "Aucune nouvelle offre forte retenue ce matin. La veille continue."}`, rappels) }],
      components: [],
    };
  }
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const p = Math.min(Math.max(0, page), pageCount - 1);
  const slice = items.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);

  const embed = {
    color: ACCENT,
    title: `📋 Rapport emploi — ${frDate(date)}`,
    description: fitDiscordEmbedDescription(dashLine + slice.map(offerLine).join("\n\n"), rappels),
    footer: { text: `${items.length} offre(s) · Page ${p + 1}/${pageCount} · ✅ = j’ai postulé · 🗑 = j’ai jeté l’offre` },
  };

  // Two lines of icon-only buttons: a ✅ row (mark applied) then a 🗑 row (dismiss),
  // one button per offer keyed by its stable number.
  const components: any[] = [
    { type: 1, components: slice.map((it) => ({ type: 2, style: 3, label: `✅ ${it.n}`, custom_id: `ap:${it.n}:${p}` })) },
    { type: 1, components: slice.map((it) => ({ type: 2, style: 4, label: `🗑 ${it.n}`, custom_id: `dm:${it.n}:${p}` })) },
  ];
  // Pagination row only when it earns its place.
  if (pageCount > 1) {
    components.push({
      type: 1,
      components: [
        { type: 2, style: 2, label: "◀", custom_id: `pg:${p - 1}`, disabled: p === 0 },
        { type: 2, style: 2, label: `Page ${p + 1}/${pageCount}`, custom_id: "noop", disabled: true },
        { type: 2, style: 2, label: "▶", custom_id: `pg:${p + 1}`, disabled: p >= pageCount - 1 },
      ],
    });
  }
  return { embeds: [embed], components };
}

// Delivery entry point registered with report.ts (supersedes the webhook digest).
// Un seul tableau vivant — MAIS éditer en silence un vieux message veut dire que
// l'utilisateur n'est jamais notifié des nouveautés (c'était la cause de « j'ai jamais reçu
// les offres »). Compromis : dès qu'il y a AU MOINS une nouvelle offre, on poste un
// message NEUF (qui déclenche une notification) et on efface l'ancien tableau pour ne
// pas encombrer. S'il n'y a que du report (rien de neuf), on édite en place — pas de
// flood inutile. Retombe sur un nouveau message si l'ancien a disparu.
async function sendPaginatedReport(_rep: DailyReport): Promise<boolean> {
  const items = await pendingItems();
  const date = await reportDate();
  const rendered = renderPaginatedReport(items, 0, date, await dashboardUrl(), await rappelsTexte(), _rep.health || "");
  const existing = await getReportMessageIds();
  const created = await botMultipartPost(
    `/channels/${channelId}/messages`,
    () => reportMultipartForm(rendered, items, date),
  );
  if (!created?.ok) {
    if (WEBHOOK) await notifyDiscord("⚠️ Le bot n'a pas pu publier le rapport paginé et son fichier d'URL. L'ancien rapport est conservé.");
    return false;
  }
  let id = "";
  try { id = ((await created.json()) as { id?: string }).id || ""; } catch { /* handled below */ }
  if (!id) return false;

  // The replacement is complete before the former report is removed.
  for (const id of existing) await botDelete(`/channels/${channelId}/messages/${id}`);
  await setReportMessageIds([id]);
  return true;
}

// ---------- interaction (button click) handling ----------
async function ackUpdate(id: string, token: string, data: any) {
  // type 7 = UPDATE_MESSAGE (edits the message the button lives on, in place).
  await fetch(`${API}/interactions/${id}/${token}/callback`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: 7, data }),
  }).catch(() => {});
}

async function ackDenied(id: string, token: string) {
  await fetch(`${API}/interactions/${id}/${token}/callback`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: 4, data: { content: "⛔ Action non autorisée.", flags: 64 } }),
  }).catch(() => {});
}

async function ackEphemeral(id: string, token: string, content: string) {
  await fetch(`${API}/interactions/${id}/${token}/callback`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: 4, data: { content: content.slice(0, 1900), flags: 64 } }),
  }).catch(() => {});
}

async function ackDeferredUpdate(id: string, token: string) {
  await fetch(`${API}/interactions/${id}/${token}/callback`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: 6 }),
  }).catch(() => {});
}

async function handleInteraction(d: any) {
  if (!d || d.type !== 3) return;                     // 3 = MESSAGE_COMPONENT
  const inReport = !!channelId && d.channel_id === channelId;
  const inManualThread = d.channel_id === MANUAL_THREAD_ID;
  const inLetterThread = d.channel_id === LETTER_THREAD_ID;
  if (!inReport && !inManualThread && !inLetterThread) return;
  const cid: string = d.data?.custom_id || "";
  const [kind, a, b] = cid.split(":");
  const actorUserId = String(d.member?.user?.id || d.user?.id || "");

  if (kind === "letter") {
    if (!isAuthorizedPrincipal(actorUserId, AUTHORIZED_USER_ID)) {
      await ackDenied(d.id, d.token);
      return;
    }
    if (a !== "delete") {
      await ackEphemeral(d.id, d.token, "⚠️ Action inconnue.");
      return;
    }
    await ackDeferredUpdate(d.id, d.token);
    if (b) await removeLetterArtifact(b);
    if (d.message?.id) await botDelete(`/channels/${LETTER_THREAD_ID}/messages/${d.message.id}`);
    return;
  }

  if (kind === "mb") {
    if (!isAuthorizedPrincipal(actorUserId, AUTHORIZED_USER_ID)) {
      await ackDenied(d.id, d.token);
      return;
    }
    const content = String(d.message?.content || "");
    const lignes = await lireSuivi();
    const ligne = matchManualTrackerLine(lignes, content);
    if (a === "prepare") {
      if (!ligne || ligne.status !== "à postuler" || !d.message?.id) {
        await ackEphemeral(d.id, d.token, "⚠️ Cette offre n’est plus en attente ou son URL est introuvable.");
        return;
      }
      const prepared = prepareManualApplication(ligne);
      const files: string[] = [];
      for (const path of prepared.files) if (await Bun.file(path).exists()) files.push(path);
      const payload = {
        content: prepared.content.slice(0, 1900),
        components: manualBlockerComponents(),
        attachments: [],
        allowed_mentions: { parse: [] },
      };
      await ackDeferredUpdate(d.id, d.token);
      if (files.length) {
        await botMultipartPatch(`/channels/${MANUAL_THREAD_ID}/messages/${d.message.id}`, () => {
          const form = new FormData();
          form.append("payload_json", JSON.stringify(payload));
          files.forEach((path, index) => form.append(`files[${index}]`, Bun.file(path), path.split("/").pop() || `document-${index + 1}.pdf`));
          return form;
        });
      } else {
        await botReq("PATCH", `/channels/${MANUAL_THREAD_ID}/messages/${d.message.id}`, payload);
      }
      return;
    }
    if (a === "delete" || a === "keep") {
      if (!ligne) {
        await ackEphemeral(d.id, d.token, "⚠️ Cette offre est introuvable dans le suivi.");
        return;
      }
      if (ligne.status === "à postuler") {
        if (!dismissManualTrackerDecision(lignes, ligne.source, aujourdhui())) {
          await ackEphemeral(d.id, d.token, "⚠️ Cette offre n’est plus en attente.");
          return;
        }
        await ecrireSuivi(lignes);
      }
      await ackDeferredUpdate(d.id, d.token);
      if (d.message?.id) await botDelete(`/channels/${MANUAL_THREAD_ID}/messages/${d.message.id}`);
      return;
    }
    if (a !== "done") {
      await ackEphemeral(d.id, d.token, "⚠️ Action inconnue.");
      return;
    }
    if (!ligne) {
      await ackEphemeral(d.id, d.token, "⚠️ Cette offre est introuvable dans le suivi.");
      return;
    }
    if (isSettledManualTrackerLine(ligne)) {
      await ackDeferredUpdate(d.id, d.token);
      if (d.message?.id) await botDelete(`/channels/${MANUAL_THREAD_ID}/messages/${d.message.id}`);
      return;
    }
    if (ligne.status !== "à postuler" || !applyManualTrackerDecision(lignes, ligne.source, aujourdhui())) {
      await ackEphemeral(d.id, d.token, "⚠️ Cette offre n’est plus en attente.");
      return;
    }
    await ecrireSuivi(lignes);
    await ackDeferredUpdate(d.id, d.token);
    if (SENT_THREAD_ID) await botPost(`/channels/${SENT_THREAD_ID}/messages`, {
      content: `✅ **${ligne.company || "Entreprise"} — ${ligne.role || "Candidature"}**\nCandidature manuelle confirmée.\n${ligne.source}`,
      allowed_mentions: { parse: [] },
    });
    if (d.message?.id) await botDelete(`/channels/${MANUAL_THREAD_ID}/messages/${d.message.id}`);
    return;
  }

  if (kind === "ap") {
    await applySelection({
      actorUserId, authorizedUserId: AUTHORIZED_USER_ID, number: Number(a) || 0,
    }, {
      markApplied: async (n) => (await markAppliedByNumbers([n])).length > 0,
      acknowledge: async () => {
        await ackUpdate(d.id, d.token, {
          components: settleOfferButtons(d.message?.components || [], Number(a) || 0, "applied"),
        });
      },
      confirm: async (message) => { await notifyDiscord(message); },
      deny: async () => { await ackDenied(d.id, d.token); },
    });
  } else if (!isAuthorizedPrincipal(actorUserId, AUTHORIZED_USER_ID)) {
    await ackDenied(d.id, d.token);
  } else if (kind === "pg") {
    const items = await pendingItems();
    await ackUpdate(d.id, d.token, renderPaginatedReport(items, Number(a) || 0, await reportDate(), await dashboardUrl(), await rappelsTexte(), reportHealthText()));
  } else if (kind === "dm") {
    await dismissByNumbers([Number(a) || 0]);
    await ackUpdate(d.id, d.token, {
      components: settleOfferButtons(d.message?.components || [], Number(a) || 0, "dismissed"),
    });
  } else {
    // unknown / noop — must still ACK to avoid "interaction failed"
    await ackUpdate(d.id, d.token, {});
  }
}

// ---------- text reply fallback ("postulé 1 3") ----------
async function replyViaBot(messageId: string, content: string): Promise<boolean> {
  const res = await botPost(`/channels/${channelId}/messages`, {
    content: content.slice(0, 1900),
    message_reference: { message_id: messageId, fail_if_not_exists: false },
    allowed_mentions: { parse: [] },
  });
  return !!res?.ok;
}
async function confirm(messageId: string, content: string) {
  if (!(await replyViaBot(messageId, content))) await notifyDiscord(content);
}

function parseNumbers(content: string, isReply: boolean): number[] | null {
  const looksIntentional = isReply || /postul|appliqu|applied|candidat/i.test(content) || /^[\s\d.,;:!+&/-]*$/.test(content);
  if (!looksIntentional) return null;
  const nums = (content.match(/\d+/g) || []).map(Number).filter((n) => n > 0 && n < 10000);
  return nums.length ? [...new Set(nums)] : null;
}

async function handleMessage(d: any) {
  if (!d) return;
  if (d.channel_id === MANUAL_THREAD_ID && (d.author?.bot || d.webhook_id)) {
    await guardManualAgentMessage(d);
    return;
  }
  if (d.channel_id === LETTER_THREAD_ID) {
    await handleLetterRequest(d);
    return;
  }
  if (d.channel_id !== channelId) return;
  if (d.author?.bot || d.webhook_id) return;
  if (!isAuthorizedPrincipal(String(d.author?.id || ""), AUTHORIZED_USER_ID)) return;
  const nums = parseNumbers(String(d.content || ""), !!d.message_reference);
  if (!nums) return;
  const added = await markAppliedByNumbers(nums);
  if (added.length) {
    const list = added.map((x) => `#${x.n} ${x.company || x.title}`).join(", ");
    await confirm(d.id, `✅ Marquée(s) comme déjà postulée(s) : ${list}. Aucun envoi automatique.`);
  } else {
    await confirm(d.id, `⚠️ Aucun de ces numéros (${nums.join(", ")}) ne correspond au dernier rapport.`);
  }
}

// ---------- gateway plumbing ----------
function clearHeartbeat() { if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; } }
function send(op: number, data: unknown) { try { ws?.send(JSON.stringify({ op, d: data })); } catch { /* closing */ } }
function startHeartbeat(intervalMs: number) {
  clearHeartbeat();
  acked = true;
  heartbeatTimer = setInterval(() => {
    if (!acked) { try { ws?.close(4000); } catch { /* */ } return; }
    acked = false; send(1, lastSeq);
  }, intervalMs);
}

function connect() {
  ws = new WebSocket(GATEWAY);

  ws.addEventListener("message", async (ev) => {
    let payload: any;
    try { payload = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch { return; }
    const { op, d, s, t } = payload;
    if (s != null) lastSeq = s;

    if (op === 10) {
      startHeartbeat(d.heartbeat_interval);
      send(2, { token: TOKEN, intents: INTENTS, properties: { os: "linux", browser: "job-cockpit", device: "job-cockpit" } });
    } else if (op === 1) { send(1, lastSeq); }
    else if (op === 11) { acked = true; }
    else if (op === 7 || op === 9) { try { ws?.close(4000); } catch { /* */ } }
    else if (op === 0) {
      if (t === "READY") {
        reconnectDelay = 1000;
        console.log("  bot Discord: connecté");
        reconcileManualThreadMessages().then((removed) => {
          if (removed) console.log(`  bot Discord: ${removed} carte(s) manuelle(s) terminée(s) retirée(s)`);
        }).catch(() => {});
      }
      else if (t === "MESSAGE_CREATE") { handleMessage(d).catch(() => {}); }
      else if (t === "INTERACTION_CREATE") { handleInteraction(d).catch(() => {}); }
    }
  });

  const reconnect = (ev?: CloseEvent) => {
    clearHeartbeat();
    ws = null;
    if (ev?.code === 4004) { console.error("  bot Discord: token invalide (DISCORD_BOT_TOKEN) — arrêt"); return; }
    if (ev?.code === 4013 || ev?.code === 4014) {
      console.error("  bot Discord: intent refusé — active « MESSAGE CONTENT » dans le portail développeur Discord, puis redémarre — arrêt");
      return;
    }
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, 60000);
    setTimeout(connect, delay);
  };
  ws.addEventListener("close", reconnect);
  ws.addEventListener("error", () => { try { ws?.close(); } catch { /* */ } });
}

export async function startDiscordBot() {
  if (started) return;
  if (!enabledChannels().includes("discord") || !TOKEN || (!WEBHOOK && !process.env.DISCORD_CHANNEL_ID)) {
    if (TOKEN) console.log("  bot Discord: en veille — ajoute « discord » à NOTIFY_CHANNELS et DISCORD_WEBHOOK_URL ou DISCORD_CHANNEL_ID");
    return;
  }
  channelId = await resolveChannel();
  if (!channelId) { console.log("  bot Discord: canal introuvable (webhook invalide ?)"); return; }
  registerBotDelivery(sendPaginatedReport);          // interactive delivery supersedes webhook
  started = true;
  console.log(`  bot Discord: écoute du canal ${channelId} (pagination + fichier URL + suivi manuel ✅/🗑)`);
  connect();
}
