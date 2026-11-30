// Notification dispatcher.
//
//   NOTIFY_CHANNELS = comma list among discord,telegram,slack,ntfy,webhook,email
//                     (empty = no notification; everything stays on the dashboard)
//
// Every enabled channel receives the same notification. A failing or misconfigured
// channel never blocks the others: its error is appended to $JC_DATA/notify-errors.log
// (secrets redacted) and reported in the result. `alert` notifications carrying a
// dedupKey are sent once per incident until resolveAlert(key) is called ("one alert
// max"), so a long outage does not flood the channels.
//
// Same env schema and message kinds as agent/notify.py.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dataPath } from "../config.ts";
import type { Channel, Env, FetchLike, Notification, NotifyKind } from "./types.ts";
import { discord } from "./discord.ts";
import { telegram } from "./telegram.ts";
import { slack } from "./slack.ts";
import { ntfy } from "./ntfy.ts";
import { webhook } from "./webhook.ts";
import { email } from "./email.ts";

export type { Notification, NotifyKind, NotifyLink, NotifyOffer } from "./types.ts";

export const CHANNELS: Record<string, Channel> = { discord, telegram, slack, ntfy, webhook, email };

export interface NotifyResult { channel: string; ok: boolean; error?: string; skipped?: boolean }

export interface NotifyOptions {
  env?: Env;
  fetch?: FetchLike;
  /** channels to leave out (e.g. "discord" when the interactive bot already delivered) */
  skip?: string[];
  /** overrides for tests */
  errorLog?: string;
  alertState?: string;
}

/** Enabled channel names, in NOTIFY_CHANNELS order, unknown names ignored. */
export function enabledChannels(env: Env = process.env): string[] {
  const names = (env.NOTIFY_CHANNELS || "").split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return [...new Set(names)].filter((n) => n in CHANNELS);
}

/** Enabled AND configured (all required env vars present). */
export function configuredChannels(env: Env = process.env): string[] {
  return enabledChannels(env).filter((n) => CHANNELS[n].required.every((k) => !!env[k]));
}

export function missingConfig(env: Env = process.env): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const n of enabledChannels(env)) {
    const miss = CHANNELS[n].required.filter((k) => !env[k]);
    if (miss.length) out[n] = miss;
  }
  return out;
}

const SECRET_KEYS = ["DISCORD_WEBHOOK_URL", "DISCORD_BOT_TOKEN", "TELEGRAM_BOT_TOKEN", "SLACK_WEBHOOK_URL",
  "NTFY_TOKEN", "NTFY_URL", "NOTIFY_WEBHOOK_URL", "SMTP_PASS", "SMTP_USER"];
export function redact(text: string, env: Env = process.env): string {
  let out = text;
  for (const k of SECRET_KEYS) {
    const v = env[k];
    if (v && v.length >= 6) out = out.split(v).join(`<${k}>`);
  }
  return out.replace(/bot\d+:[A-Za-z0-9_-]{20,}/g, "bot<TOKEN>");
}

function logError(path: string, channel: string, kind: NotifyKind, message: string) {
  try { appendFileSync(path, `${new Date().toISOString()}\t${channel}\t${kind}\t${message.replace(/\s+/g, " ")}\n`); }
  catch { /* logging must never break a delivery */ }
}

// ---------- alert de-duplication ----------
function readAlerts(path: string): Record<string, number> {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) || {} : {}; } catch { return {}; }
}
function writeAlerts(path: string, s: Record<string, number>) {
  try { writeFileSync(path, JSON.stringify(s, null, 2)); } catch { /* best effort */ }
}
/** The incident is over: the next alert with this key will be sent again. */
export function resolveAlert(key: string, opts: Pick<NotifyOptions, "alertState"> = {}) {
  const path = opts.alertState || dataPath("notify_alerts.json");
  const s = readAlerts(path);
  if (key in s) { delete s[key]; writeAlerts(path, s); }
}

/** Send to every enabled channel. Never throws. */
export async function notify(n: Notification, opts: NotifyOptions = {}): Promise<NotifyResult[]> {
  const env = opts.env || process.env;
  const doFetch: FetchLike = opts.fetch || ((url, init) => fetch(url, init));
  const errorLog = opts.errorLog || dataPath("notify-errors.log");
  const alertPath = opts.alertState || dataPath("notify_alerts.json");
  const skip = new Set(opts.skip || []);
  const names = enabledChannels(env).filter((c) => !skip.has(c));
  if (!names.length) return [];

  if (n.kind === "alert" && n.dedupKey) {
    const s = readAlerts(alertPath);
    if (s[n.dedupKey]) return names.map((channel) => ({ channel, ok: true, skipped: true }));
    s[n.dedupKey] = Date.now();
    writeAlerts(alertPath, s);
  }

  return Promise.all(names.map(async (channel): Promise<NotifyResult> => {
    const ch = CHANNELS[channel];
    const missing = ch.required.filter((k) => !env[k]);
    if (missing.length) {
      const error = `configuration manquante : ${missing.join(", ")}`;
      logError(errorLog, channel, n.kind, error);
      return { channel, ok: false, error };
    }
    try {
      await ch.send(n, { env, fetch: doFetch });
      return { channel, ok: true };
    } catch (e) {
      const error = redact(String((e as Error)?.message ?? e), env);
      logError(errorLog, channel, n.kind, error);
      return { channel, ok: false, error };
    }
  }));
}

/** At least one channel delivered (skipped duplicates count as delivered). */
export const delivered = (r: NotifyResult[]) => r.some((x) => x.ok);

// ---------- dashboard links ----------
/** Public dashboard base URL: DASHBOARD_URL, else $JC_DATA/dashboard_url.txt (tunnels). */
export function dashboardBase(env: Env = process.env): string {
  if (env.DASHBOARD_URL) return env.DASHBOARD_URL.replace(/\/+$/, "");
  try {
    const p = dataPath("dashboard_url.txt");
    if (existsSync(p)) return readFileSync(p, "utf8").trim().replace(/\/+$/, "");
  } catch { /* none */ }
  return "";
}

export type OfferAction = "done" | "discard" | "prepare";
/** Link to the dashboard confirmation page of an action on an offer ("" without DASHBOARD_URL). */
export function actionUrl(action: OfferAction, offerId: string, base = dashboardBase()): string {
  return base && offerId ? `${base}/a/${action}/${encodeURIComponent(offerId)}` : "";
}
