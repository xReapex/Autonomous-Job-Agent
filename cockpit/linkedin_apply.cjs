#!/usr/bin/env node
"use strict";

const { chromium } = require("playwright-core");

function linkedinJobId(raw) {
  try {
    const url = new URL(String(raw || ""));
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return "";
    const match = url.pathname.match(/\/jobs\/view\/(?:[^/?#]*?-)?(\d{6,})(?:\/|$)/i);
    return match ? match[1] : "";
  } catch {
    return /^\d{6,}$/.test(String(raw || "")) ? String(raw) : "";
  }
}

function canonicalLinkedinJobUrl(raw) {
  const id = linkedinJobId(raw);
  return id ? `https://www.linkedin.com/jobs/view/${id}/` : "";
}

function hasLiveLinkedinCookie(cookies, now = Date.now()) {
  return Array.isArray(cookies) && cookies.some((cookie) => {
    if (cookie?.name !== "li_at" || !cookie.value) return false;
    const domain = String(cookie.domain || "").replace(/^\./, "");
    if (domain && !/(^|\.)linkedin\.com$/i.test(domain)) return false;
    const expires = Number(cookie.expires);
    return !Number.isFinite(expires) || expires <= 0 || expires * 1000 > now;
  });
}

function classifyLinkedinJobPage(input) {
  const url = String(input.url || "");
  const title = String(input.title || "");
  const text = String(input.text || "");
  const controls = Array.isArray(input.controls) ? input.controls : [];
  const all = `${title}\n${text}`;
  if (/\/authwall|\/login|\/signup/i.test(url) || /sign in|s['’]?identifier|se connecter|join linkedin/i.test(all)) {
    return { status: "login_required", mode: "none", applicationUrl: "", reason: "LinkedIn session is not authenticated" };
  }
  if (/no longer accepting applications|n['’]accepte plus les candidatures|offre d['’]emploi n['’]est plus disponible/i.test(all)) {
    return { status: "closed", mode: "none", applicationUrl: "", reason: "LinkedIn marks the job closed" };
  }
  const easy = controls.find((control) => /easy apply|candidature simplifi[ée]e|postuler facilement/i.test(String(control.text || "")));
  if (easy) return { status: "ready", mode: "easy_apply", applicationUrl: url, reason: "LinkedIn Easy Apply control is visible" };
  const external = controls.find((control) => {
    const href = String(control.href || "");
    return /postuler|apply/i.test(String(control.text || "")) && /^https:\/\//i.test(href) && !/(^|\.)linkedin\.com$/i.test(new URL(href).hostname);
  });
  if (external) return { status: "ready", mode: "external", applicationUrl: external.href, reason: "LinkedIn exposes an external application link" };
  if (/postuler|apply/i.test(all)) return { status: "unresolved", mode: "unknown", applicationUrl: "", reason: "Application control exists but its route is not resolved" };
  return { status: "unresolved", mode: "none", applicationUrl: "", reason: "No application control found on the current job page" };
}

function classifyLinkedinGuestPage(html, status = 200) {
  const body = String(html || "");
  // The localized caption is sometimes omitted from the anonymous response, while
  // LinkedIn still renders this dedicated closed-job marker.  The marker belongs
  // only to the closed-state component and is more stable than its translated text.
  if ([404, 410].includes(Number(status)) || /closed-job__flavor--closed/i.test(body)
    || /no longer accepting applications|n['’]accepte plus les candidatures|offre d['’]emploi n['’]est plus disponible/i.test(body)) {
    return { status: "closed", mode: "none", applicationUrl: "", reason: "LinkedIn guest endpoint marks the job closed" };
  }
  if (/public_jobs_apply-link-simple_onsite/i.test(body)) {
    return { status: "login_required", mode: "easy_apply", applicationUrl: "", reason: "LinkedIn guest endpoint confirms Easy Apply; authentication is required" };
  }
  if (/public_jobs_apply-link-offsite/i.test(body) || /offsite-apply-icon/i.test(body)) {
    return { status: "login_required", mode: "external", applicationUrl: "", reason: "LinkedIn guest endpoint confirms an external application route but hides its URL until authentication" };
  }
  return { status: "login_required", mode: "unknown", applicationUrl: "", reason: "LinkedIn session is not authenticated and the guest endpoint does not expose the application mode" };
}

async function inspectGuest(jobId) {
  try {
    const response = await fetch(`https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${jobId}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125 Safari/537.36",
        "Accept-Language": "fr-FR,fr;q=0.9",
      },
      signal: AbortSignal.timeout(15000),
      redirect: "follow",
    });
    return classifyLinkedinGuestPage(await response.text(), response.status);
  } catch {
    return { status: "login_required", mode: "unknown", applicationUrl: "", reason: "LinkedIn session is not authenticated; guest application mode unavailable" };
  }
}

async function inspect(raw, cdpUrl = process.env.BROWSER_CDP_URL || "http://127.0.0.1:9222") {
  const canonical = canonicalLinkedinJobUrl(raw);
  if (!canonical) throw new Error("a LinkedIn job id or URL is required");
  const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 15_000 });
  const context = browser.contexts()[0];
  if (!context) throw new Error("persistent Chromium context unavailable");
  const page = await context.newPage();
  try {
    let navigationError = "";
    try {
      await page.goto(canonical, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(1_500);
    } catch (error) {
      navigationError = String(error && error.message || error).split("\n")[0];
    }
    const result = await classifyLinkedinJobPage({
      url: page.url() === "about:blank" ? canonical : page.url(),
      title: await page.title().catch(() => ""),
      text: await page.locator("body").innerText().catch(() => ""),
      controls: await page.locator("a, button").evaluateAll((nodes) => nodes.map((node) => ({
        text: (node.innerText || node.textContent || "").trim(),
        href: node instanceof HTMLAnchorElement ? node.href : "",
      }))).catch(() => []),
    });
    if (navigationError) {
      if (/ERR_TOO_MANY_REDIRECTS/i.test(navigationError)) {
        const guest = await inspectGuest(linkedinJobId(raw));
        return { ...guest, reason: `${guest.reason}; persistent session cookie is rejected (redirect loop)`, jobId: linkedinJobId(raw), listingUrl: canonical };
      }
      return { ...result, status: "unavailable", mode: "none", applicationUrl: "", reason: navigationError, jobId: linkedinJobId(raw), listingUrl: canonical };
    }
    if (result.status === "login_required") {
      const guest = await inspectGuest(linkedinJobId(raw));
      return { ...guest, jobId: linkedinJobId(raw), listingUrl: canonical };
    }
    return { ...result, jobId: linkedinJobId(raw), listingUrl: canonical };
  } finally {
    await page.close().catch(() => {});
  }
}

async function inspectSession(cdpUrl = process.env.BROWSER_CDP_URL || "http://127.0.0.1:9222") {
  const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 15_000 });
  const context = browser.contexts()[0];
  if (!context) throw new Error("persistent Chromium context unavailable");
  const authenticated = hasLiveLinkedinCookie(await context.cookies("https://www.linkedin.com"));
  return authenticated
    ? { status: "ready", mode: "authenticated", reason: "LinkedIn persistent session is authenticated" }
    : { status: "login_required", mode: "none", reason: "LinkedIn persistent session is not authenticated" };
}

module.exports = { linkedinJobId, canonicalLinkedinJobUrl, classifyLinkedinJobPage, classifyLinkedinGuestPage, hasLiveLinkedinCookie, inspectSession, inspect };

if (require.main === module) {
  (process.argv.includes("--session") ? inspectSession() : inspect(process.argv[2] || ""))
    .then((result) => { process.stdout.write(`${JSON.stringify(result)}\n`); process.exit(0); })
    .catch((error) => { process.stderr.write(`${String(error && error.message || error)}\n`); process.exit(1); });
}
