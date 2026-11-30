// Pluggable notifications — shared types and text helpers.
//
// A notification is channel-neutral: a title, a short text body and links. The text
// uses a tiny markdown subset that every channel knows how to render or strip:
//   **bold**, [label](https://url), one item per line.
// Discord may additionally receive a rich payload (embeds) through `discord`; the other
// channels always get the neutral text plus links to the dashboard, where the actions
// (mark done / discard / prepare) live.

export type NotifyKind = "report" | "sent" | "manual" | "alert" | "review";
export const NOTIFY_KINDS: NotifyKind[] = ["report", "sent", "manual", "alert", "review"];

export interface NotifyLink { label: string; url: string }

export interface NotifyOffer {
  id?: string; title?: string; company?: string; location?: string; url?: string;
  [key: string]: unknown;
}

export interface Notification {
  kind: NotifyKind;
  title: string;
  /** body, markdown subset (see above) */
  text: string;
  /** main link (dashboard page, offer…) */
  url?: string;
  /** extra buttons/links, rendered as buttons where the channel supports it */
  links?: NotifyLink[];
  /** structured offer for machine consumers (webhook channel) */
  offer?: NotifyOffer;
  /** optional Discord-only rich messages (webhook payloads); replaces title/text there */
  discord?: Array<{ content?: string; embeds?: unknown[] }>;
  /** alerts only: same key = same incident, sent once until resolveAlert(key) */
  dedupKey?: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type Env = Record<string, string | undefined>;

export interface ChannelContext {
  env: Env;
  fetch: FetchLike;
}

export interface Channel {
  name: string;
  /** names of the env vars that must be set; empty array = always usable */
  required: string[];
  send(n: Notification, ctx: ChannelContext): Promise<void>;
}

export class ChannelError extends Error {}

// ---------- text helpers ----------
const LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;
const BOLD_RE = /\*\*([^*\n]+)\*\*/g;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Plain text: **x** → x, [label](url) → label (url). */
export function toPlain(md: string): string {
  return md.replace(LINK_RE, (_m, label, url) => (label === url ? url : `${label} (${url})`))
    .replace(BOLD_RE, "$1").replace(/`([^`\n]+)`/g, "$1");
}

/** Telegram HTML parse mode (only b, i, a, code, pre are needed). */
export function toTelegramHtml(md: string): string {
  // Escape first, then re-introduce the markup we recognise.
  let out = "";
  let last = 0;
  for (const m of md.matchAll(LINK_RE)) {
    out += boldHtml(escapeHtml(md.slice(last, m.index)));
    out += `<a href="${escapeHtml(m[2])}">${escapeHtml(m[1])}</a>`;
    last = (m.index ?? 0) + m[0].length;
  }
  out += boldHtml(escapeHtml(md.slice(last)));
  return out;
}
function boldHtml(escaped: string): string {
  return escaped.replace(BOLD_RE, "<b>$1</b>").replace(/`([^`\n]+)`/g, "<code>$1</code>");
}

/** Slack mrkdwn: **x** → *x*, [label](url) → <url|label>, & < > escaped. */
export function toSlack(md: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let out = "";
  let last = 0;
  for (const m of md.matchAll(LINK_RE)) {
    out += esc(md.slice(last, m.index)).replace(BOLD_RE, "*$1*");
    out += `<${m[2]}|${m[1].replace(/[|<>]/g, " ")}>`;
    last = (m.index ?? 0) + m[0].length;
  }
  return out + esc(md.slice(last)).replace(BOLD_RE, "*$1*");
}

/** Split a long text on line boundaries into chunks of at most `max` characters. */
export function chunkText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let buf = "";
  for (const line of text.split("\n")) {
    const piece = line.length > max ? line.slice(0, max - 1) + "…" : line;
    if (buf && buf.length + 1 + piece.length > max) { chunks.push(buf); buf = ""; }
    buf += (buf ? "\n" : "") + piece;
  }
  if (buf) chunks.push(buf);
  return chunks;
}

/** Links worth turning into buttons: only absolute http(s) URLs. */
export function httpLinks(n: Notification): NotifyLink[] {
  const all = [...(n.url ? [{ label: "Ouvrir", url: n.url }] : []), ...(n.links || [])];
  const seen = new Set<string>();
  return all.filter((l) => /^https?:\/\//i.test(l.url) && !seen.has(l.url) && (seen.add(l.url), true));
}
