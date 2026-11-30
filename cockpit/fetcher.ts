// Robust page fetcher — the anti-block scraper.
//
// Two tiers, escalating only when needed:
//   1. Fast raw HTTP with a real browser's headers (works for most pages).
//   2. Stealth headless Chromium (Playwright) — renders JS and clears the
//      basic anti-bot walls (Cloudflare "just a moment", HTTP 999, empty JS
//      shells) that a plain fetch cannot get past.
//
// The dashboard uses this to grab a job's full description SERVER-SIDE and feed
// it to the claude assistant, so the model never has to WebFetch a blocked page.

import { join } from "node:path";
import { COCKPIT_DIR, LINKEDIN_CLI_DIR } from "./config.ts";

const LINKEDIN_CLI = LINKEDIN_CLI_DIR;
// Node (pas Bun) pour le pilotage CDP : NODE_BIN, sinon `node` du PATH.
const NODE_BIN = process.env.NODE_BIN || "node";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

const CDP_FETCH = join(COCKPIT_DIR, "cdp_fetch.cjs");

function looksBlocked(html: string): boolean {
  if (!html || html.length < 400) return true;
  return /just a moment|cf-browser-verification|attention required|_cf_chl|captcha|enable javascript|verify you are human|access denied|error 999|999 error|unusual traffic/i
    .test(html.slice(0, 4000));
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "'", lsquo: "'",
    eacute: "é", egrave: "è", ecirc: "ê", euml: "ë", agrave: "à", acirc: "â", auml: "ä",
    ugrave: "ù", ucirc: "û", uuml: "ü", icirc: "î", iuml: "ï", ocirc: "ô", ouml: "ö",
    ccedil: "ç", oelig: "œ", aelig: "æ", ndash: "–", mdash: "—", hellip: "…", euro: "€",
  };
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => { try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return " "; } })
    .replace(/&#(\d+);/g, (_, decimal) => { try { return String.fromCodePoint(parseInt(decimal, 10)); } catch { return " "; } })
    .replace(/&([a-z]+);/gi, (whole, name) => named[String(name).toLowerCase()] ?? whole);
}

function htmlToText(html: string): string {
  return decodeHtmlEntities(html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
  ).replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
}

export function extractJobPostingDescription(html: string): string {
  const scripts = html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  const find = (value: any): string => {
    if (!value || typeof value !== "object") return "";
    if (Array.isArray(value)) {
      for (const item of value) { const hit = find(item); if (hit) return hit; }
      return "";
    }
    const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
    if (types.some((type) => String(type).toLowerCase() === "jobposting") && typeof value.description === "string") {
      return htmlToText(value.description).replace(/\s+/g, " ").trim();
    }
    for (const child of Object.values(value)) { const hit = find(child); if (hit) return hit; }
    return "";
  };
  for (const match of scripts) {
    try { const hit = find(JSON.parse(match[1])); if (hit) return hit; } catch { /* malformed unrelated script */ }
  }
  return "";
}

async function rawFetch(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, {
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
        "Cache-Control": "no-cache",
      },
      signal: AbortSignal.timeout(12000),
      redirect: "follow",
    });
    if (!r.ok) return null;
    return await r.text();
  } catch { return null; }
}

export async function browserFetchHtml(
  url: string,
  settleMode: "default" | "apec-public-search" = "default",
): Promise<{ html: string; text: string } | null> {
  return browserFetch(url, settleMode);
}

async function browserFetch(
  url: string,
  settleMode: "default" | "apec-public-search" = "default",
): Promise<{ html: string; text: string } | null> {
  try {
    // Playwright's CDP websocket hangs under Bun on this host, while Node is healthy.
    // The helper attaches to the persistent sandboxed Chromium and closes only its tab.
    const proc = Bun.spawn([NODE_BIN, CDP_FETCH, url, settleMode], {
      cwd: COCKPIT_DIR, stdout: "pipe", stderr: "pipe",
    });
    const [out, , code] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    if (code !== 0) return null;
    const parsed = JSON.parse(out);
    return { html: String(parsed.html || ""), text: String(parsed.text || "") };
  } catch { return null; }
}

export interface FetchResult { text: string; method: string; blocked: boolean; }

// Fetch readable text from any URL, escalating to a real browser if blocked.
export async function robustFetchText(url: string): Promise<FetchResult> {
  const raw = await rawFetch(url);
  if (raw && !looksBlocked(raw)) {
    const structured = extractJobPostingDescription(raw);
    if (structured.length > 120) return { text: structured.slice(0, 14000), method: "json-ld", blocked: false };
    return { text: htmlToText(raw).slice(0, 14000), method: "http", blocked: false };
  }
  const b = await browserFetch(url);
  if (b) {
    const structured = extractJobPostingDescription(b.html || "");
    if (structured.length > 120) return { text: structured.slice(0, 14000), method: "browser-json-ld", blocked: false };
    if (b.text && b.text.trim().length > 200) return { text: b.text.trim().slice(0, 14000), method: "browser", blocked: false };
    if (b.html && !looksBlocked(b.html)) return { text: htmlToText(b.html).slice(0, 14000), method: "browser", blocked: false };
  }
  const fallback = raw ? htmlToText(raw).slice(0, 14000) : "";
  return { text: fallback, method: "failed", blocked: true };
}

// LinkedIn job description via the working guest CLI (reliable, avoids the 999 wall).
async function linkedinDetail(idOrUrl: string): Promise<string> {
  try {
    const proc = Bun.spawn([process.execPath, "run", "src/cli.ts", "detail", idOrUrl, "--format", "plain"], {
      cwd: LINKEDIN_CLI, stdout: "pipe", stderr: "pipe",
    });
    const [out, , code] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    return code === 0 ? out.trim() : "";
  } catch { return ""; }
}

// Best available description for a posting: LinkedIn via CLI, else robust fetch.
export async function fetchJobDescription(url: string): Promise<FetchResult> {
  if (/linkedin\.com/i.test(url)) {
    const d = await linkedinDetail(url);
    if (d && d.length > 120) return { text: d, method: "linkedin-cli", blocked: false };
  }
  return robustFetchText(url);
}
