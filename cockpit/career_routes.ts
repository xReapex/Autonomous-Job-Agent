// Read-only public declarations, never a guessed endpoint or an application submission.
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, BlockList } from "node:net";

const denied = new BlockList();
for (const [ip, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) denied.addSubnet(ip, prefix, "ipv4");
for (const [ip, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) denied.addSubnet(ip, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
function publicIp(ip: string): boolean {
  const family = isIP(ip);
  return family === 4 ? !denied.check(ip, "ipv4") : family === 6 && globalV6.check(ip, "ipv6") && !denied.check(ip, "ipv6");
}
const MAX_BYTES = 1_500_000;
function sendPinned(url: string, address: string, signal: AbortSignal, ajax = false): Promise<PublicPage> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    // Keep hostname/SNI and certificate verification; resolve exactly once and pin
    // that public address for the socket. No cookies, proxy, redirects or browser.
    const req = httpsRequest(u, {
      method: "GET", agent: false, signal, servername: u.hostname,
      headers: {
        "User-Agent": "JobCockpit-PublicRouteVerifier/1.0",
        Accept: "text/html,application/json",
        "Accept-Encoding": "identity",
        ...(ajax ? { "X-Requested-With": "XMLHttpRequest" } : {}),
      },
      lookup: (_host, options, callback) => {
        const value = { address, family: isIP(address) };
        if ((options as any).all) (callback as any)(null, [value]);
        else (callback as any)(null, value.address, value.family);
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) { response.destroy(new Error("response too large")); return; }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks).toString("utf8"), headers: Object.fromEntries(Object.entries(response.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v])) }));
    });
    req.on("error", reject);
    req.end();
  });
}
export async function safePublicRequest(url: string, options: {
  lookup?: (host: string) => Promise<string[]>;
  send?: (url: string, address: string, signal: AbortSignal, ajax?: boolean) => Promise<PublicPage>;
  signal?: AbortSignal;
  ajax?: boolean;
} = {}): Promise<PublicPage> {
  const u = safeUrl(url);
  if (!u) throw new Error("unsafe URL");
  const signal = options.signal || AbortSignal.timeout(7000);
  signal.throwIfAborted();
  const operation = async () => {
    const addresses = await (options.lookup || (async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address)))(u.hostname);
    if (!addresses.length || !addresses.every(publicIp)) throw new Error("non-public DNS");
    signal.throwIfAborted();
    const result = await (options.send || sendPinned)(url, addresses[0], signal, options.ajax === true);
    if (Buffer.byteLength(result.body) > MAX_BYTES) throw new Error("response too large");
    return result;
  };
  return await new Promise((resolve, reject) => {
    const abort = () => reject(new Error("public request timed out"));
    signal.addEventListener("abort", abort, { once: true });
    operation().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
export type CareerRouteStatus = "verified" | "not_found" | "blocked" | "closed" | "unverified" | "unsafe" | "unavailable";
export interface CareerRoute {
  status: CareerRouteStatus;
  canonicalUrl?: string; // Set only after current target verification.
  declaredUrl?: string;
  sourceUrl: string;
  verificationUrl?: string;
  evidence?: "public-ats-metadata" | "public-job-page";
  verifiedAt: string; // Time of the check, including unsuccessful checks (see status).
  reason: string;
}
export interface CareerRouteFields {
  listingUrl?: string;
  applicationUrl?: string;
  applicationAliases?: string[];
  applicationRoute?: CareerRoute;
}
type Offer = { url: string; title: string; company?: string };
// Queue/API projection is additive. Old/blocked proofs cannot remain clickable as
// verified routes; workers must still re-check the exact form before any submission.
export function careerRouteFields(card: { url?: string; applicationRoute?: unknown }, now = Date.now()): CareerRouteFields {
  const route = card.applicationRoute as CareerRoute | undefined;
  const age = route ? now - Date.parse(route.verifiedAt) : Number.NaN;
  const verified = route?.status === "verified" && !!route.canonicalUrl && !!safeUrl(route.canonicalUrl)
    && Number.isFinite(age) && age >= 0 && age <= 24 * 3600 * 1000;
  return { listingUrl: card.url, applicationUrl: verified ? route!.canonicalUrl : undefined,
    applicationAliases: verified ? [route!.canonicalUrl!] : [],
    applicationRoute: route?.status === "verified" && !verified
      ? { ...route, status: "unverified", canonicalUrl: undefined, reason: "route proof expired or invalid; re-verification required" } : route };
}

export interface PublicPage { body: string; status: number; headers: Record<string, string | undefined>; }
export interface CareerRouteOptions {
  request?: (url: string, signal?: AbortSignal) => Promise<PublicPage>;
  now?: Date;
}
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\bh\s*[\/-]\s*f\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
function jobs(html: string): any[] {
  const out: any[] = [];
  const visit = (x: any) => {
    if (!x || typeof x !== "object") return;
    if ([x["@type"]].flat().includes("JobPosting")) out.push(x);
    else for (const value of Object.values(x)) visit(value);
  };
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(m[1])); } catch { /* unrelated malformed structured data */ }
  }
  return out;
}
function applyLinks(html: string, base: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!/postuler|candidater|apply/i.test(m[2].replace(/<[^>]+>/g, " "))) continue;
    try { out.push(new URL(decode(m[1]), base).href); } catch { /* invalid declaration */ }
  }
  return [...new Set(out)];
}
function hasNativeApplicationControl(html: string): boolean {
  const visible = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  for (const match of visible.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const attributes = match[2];
    if (/\bdisabled(?:\s|=|>|$)/i.test(attributes) || /\baria-disabled\s*=\s*["']?true/i.test(attributes)) continue;
    const label = match[3].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (/\b(?:postuler|candidater|candidature|apply)(?:\b|\s+[àa]\b)/i.test(label)) return true;
  }
  return false;
}
function safeUrl(raw: string): URL | null {
  try {
    if (/[\\\s]/.test(raw)) return null;
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port || !u.hostname.includes(".")
      || !/^[a-z0-9.-]+$/.test(u.hostname) || /^[\d.]+$/.test(u.hostname)
      || /\.(localhost|local|internal|test|invalid)$/.test(u.hostname)) return null;
    if (/(?:^|\/)(?:redirect|out|login|signin|auth)(?:\/|$)/i.test(u.pathname)) return null;
    if ([...u.searchParams].some(([k, v]) => /^(?:url|uri|redirect.*|return.*|next|continue|callback|dest.*|target|token|access_token|session|auth|password)$/i.test(k) || /^(?:https?:|\/\/)/i.test(v))) return null;
    return u;
  } catch { return null; }
}
function allowedTarget(raw: string, employerUrls: string[]): boolean {
  const u = safeUrl(raw);
  if (!u) return false;
  const ats = (/^[a-z0-9-]+\.teamtailor\.com$/.test(u.hostname) && /^\/jobs\/\d+[\w-]*(?:\/|$)/.test(u.pathname))
    || (u.hostname === "jobs.lever.co" && /^\/[^/]+\/[0-9a-f-]{36}(?:\/apply)?\/?$/.test(u.pathname))
    || (u.hostname === "jobs.smartrecruiters.com" && /^\/[^/]+\/\d+[\w-]*/.test(u.pathname))
    || (/^[a-z0-9-]+\.recruitee\.com$/.test(u.hostname) && /^\/o\/[^/]+/.test(u.pathname));
  const employer = employerUrls.some((raw) => {
    const e = safeUrl(raw);
    if (!e) return false;
    const base = e.hostname.replace(/^www\./, "");
    return [e.hostname, base, `www.${base}`, `jobs.${base}`, `careers.${base}`, `recrutement.${base}`].includes(u.hostname)
      && u.pathname.split("/").filter(Boolean).length >= 2;
  });
  return ats || employer;
}
function matches(job: any, card: Offer): boolean {
  return !!card.company && norm(String(job?.title || "")) === norm(card.title)
    && norm(String(job?.hiringOrganization?.name || "")) === norm(card.company);
}
function smartRoute(raw: string): { tenant: string; id: string; api: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "jobs.smartrecruiters.com") return null;
  const m = /^\/([a-zA-Z0-9_-]+)\/(\d{6,20})(?:-[a-zA-Z0-9_%.-]+)?\/?$/.exec(u.pathname);
  return m ? { tenant: m[1], id: m[2], api: `https://api.smartrecruiters.com/v1/companies/${m[1]}/postings/${m[2]}` } : null;
}

function meteojobRoute(raw: string): { id: string; url: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "www.meteojob.com") return null;
  const match = /^\/jobs\/(\d{5,20})\/?$/.exec(u.pathname);
  return match ? { id: match[1], url: `${u.origin}/jobs/${match[1]}` } : null;
}

function talentRoute(raw: string): { id: string; url: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "fr.talent.com" || u.pathname !== "/view") return null;
  const id = u.searchParams.get("id") || "";
  if (!/^\d{12,}$/.test(id) || [...u.searchParams.keys()].some((key) => key !== "id")) return null;
  return { id, url: `https://fr.talent.com/view?id=${id}` };
}

function freeWorkRoute(raw: string): { jobSlug: string; slug: string; url: string; api: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "www.free-work.com" || u.search || u.hash) return null;
  const match = /^\/fr\/tech-it\/job-mission\/([a-z0-9-]+)\/([a-z0-9-]+)\/?$/.exec(u.pathname);
  if (!match) return null;
  const url = `${u.origin}/fr/tech-it/job-mission/${match[1]}/${match[2]}`;
  return {
    jobSlug: match[1], slug: match[2], url,
    api: `${u.origin}/api/job_postings/${match[2]}?jobSlug=${match[1]}`,
  };
}

function dogfinanceRoute(raw: string): { path: string; url: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "dogfinance.com" || u.search || u.hash) return null;
  if (!/^\/offre\/[a-z0-9-]+\/[a-z0-9-]+\/?$/i.test(u.pathname)) return null;
  const path = u.pathname.replace(/\/$/, "");
  return { path, url: `${u.origin}${path}` };
}

function lesJoiesDuCodeRoute(raw: string): { url: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "lesjoiesducode.fr" || u.search || u.hash
    || !/^\/emploi\/[a-z0-9-]+$/i.test(u.pathname)) return null;
  return { url: `${u.origin}${u.pathname}` };
}

function weLoveDevsRoute(raw: string): { url: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "welovedevs.com" || u.search || u.hash
    || !/^\/fr\/app\/job\/[a-z0-9-]+$/i.test(u.pathname)) return null;
  return { url: `${u.origin}${u.pathname}` };
}

function dogfinanceOffer(html: string): any | null {
  const serialized = /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1] || "";
  if (!serialized) return null;
  try { return JSON.parse(serialized)?.props?.initialProps?.pageProps?.offreSSR || null; }
  catch { return null; }
}

function meteojobState(html: string, id: string): any | null {
  const script = /<script\b[^>]*\bid=["']candidate-front-state["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (!script) return null;
  try {
    const state = JSON.parse(script);
    const job = state?.[`app:job-opening:${id}`]?.jobOffer;
    const route = meteojobRoute(`https://www.meteojob.com${String(job?.url?.jobOffer || "")}`);
    return String(job?.id || "") === id && route?.id === id ? job : null;
  } catch { return null; }
}

function compatibleCompany(a: string, b: string): boolean {
  const left = norm(a), right = norm(b);
  return !!left && !!right && (left === right || left.startsWith(`${right} `) || right.startsWith(`${left} `));
}

async function verifyMeteojob(
  raw: string,
  card: Offer,
  sourceUrl: string,
  request: NonNullable<CareerRouteOptions["request"]>,
  direct: boolean,
): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = meteojobRoute(raw)!;
  const evidence = { sourceUrl: direct ? route.url : sourceUrl, declaredUrl: route.url, evidence: "public-ats-metadata" as const };
  const page = await request(route.url);
  const state = pageState(page);
  if (state) return { ...evidence, status: state, reason: `public Meteojob page HTTP ${page.status}` };
  const job = meteojobState(page.body, route.id);
  const redirect = safeUrl(String(job?.url?.redirect || ""));
  if (!job || job.status !== "PUBLISHED" || !job.title || !job.company?.name) {
    return { ...evidence, status: "unverified", reason: "Meteojob state lacks an exact published job identity" };
  }
  if (direct && (norm(String(job.title)) !== norm(card.title) || !compatibleCompany(String(job.company.name), card.company || ""))) {
    return { ...evidence, status: "unverified", reason: "Meteojob title or employer does not match the discovered card" };
  }
  if (!redirect) {
    if (direct && hasNativeApplicationControl(page.body)) {
      return {
        ...evidence,
        status: "verified",
        canonicalUrl: route.url,
        verificationUrl: route.url,
        reason: "exact published Meteojob job identity exposes a native application control",
      };
    }
    return { ...evidence, status: "unverified", reason: "Meteojob page lacks a safe employer redirect or verified native application control" };
  }

  const target = await request(redirect.href);
  const targetState = pageState(target);
  if (targetState) return { ...evidence, verificationUrl: redirect.href, status: targetState, reason: `declared employer target HTTP ${target.status}` };
  const targetJobs = jobs(target.body);
  if (targetJobs.length !== 1
    || norm(String(targetJobs[0].title || "")) !== norm(String(job.title))
    || !compatibleCompany(String(targetJobs[0].hiringOrganization?.name || ""), String(job.company.name))
    || !applyLinks(target.body, redirect.href).some((url) => !!safeUrl(url))) {
    return { ...evidence, verificationUrl: redirect.href, status: "unverified", reason: "declared employer target lacks the exact Meteojob title, employer or application control" };
  }
  const validity = currentJob(targetJobs[0], Date.now());
  if (validity) return { ...evidence, verificationUrl: redirect.href, status: validity, reason: "declared employer publication validity is expired or unproven" };
  return {
    ...evidence,
    status: "verified",
    canonicalUrl: redirect.href,
    verificationUrl: redirect.href,
    reason: "published Meteojob id declares an exact employer route with matching current JobPosting and application control",
  };
}

async function verifyTalent(
  raw: string,
  card: Offer,
  request: NonNullable<CareerRouteOptions["request"]>,
): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = talentRoute(raw)!;
  const evidence = { sourceUrl: route.url, declaredUrl: route.url, evidence: "public-job-page" as const };
  const page = await request(route.url);
  const state = pageState(page);
  if (state) return { ...evidence, status: state, reason: `public Talent page HTTP ${page.status}` };
  const sourceJobs = jobs(page.body);
  if (sourceJobs.length !== 1 || !matches(sourceJobs[0], card)) {
    return { ...evidence, status: "unverified", reason: "Talent page lacks an unambiguous matching employer/job declaration" };
  }
  const validity = currentJob(sourceJobs[0], Date.now());
  if (validity) return { ...evidence, status: validity, reason: "Talent publication validity is expired or unproven" };
  if (!hasNativeApplicationControl(page.body)) {
    return { ...evidence, status: "unverified", reason: "Talent page lacks a current native application control" };
  }
  // Talent's outbound `/redirect` is intentionally not resolved here: it is an
  // opaque same-origin redirect. The exact listing itself is safe and sufficient
  // for the persistent browser agent to use the normal Postuler control.
  return {
    ...evidence,
    status: "verified",
    canonicalUrl: route.url,
    verificationUrl: route.url,
    reason: "exact current Talent JobPosting exposes a native application control; outbound redirect not followed",
  };
}

async function verifyFreeWork(
  raw: string,
  card: Offer,
  request: NonNullable<CareerRouteOptions["request"]>,
  now: number,
): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = freeWorkRoute(raw)!;
  const evidence = { sourceUrl: route.api, verificationUrl: route.api, declaredUrl: route.url, evidence: "public-ats-metadata" as const };
  const detailPage = await request(route.api);
  const detailState = pageState(detailPage);
  if (detailState) return { ...evidence, status: detailState, reason: `public Free-Work API HTTP ${detailPage.status}` };
  let job: any;
  try { job = JSON.parse(detailPage.body); } catch {
    return { ...evidence, status: "unverified", reason: "invalid Free-Work public detail response" };
  }
  const expires = Date.parse(String(job?.expiredAt || ""));
  const published = Date.parse(String(job?.publishedAt || ""));
  if (job?.published !== true || job?.status !== "published"
    || job?.slug !== route.slug || job?.job?.slug !== route.jobSlug
    || norm(String(job?.title || "")) !== norm(card.title)
    || (!!card.company && !compatibleCompany(String(job?.company?.name || ""), card.company))
    || !Number.isFinite(expires) || expires < now || !Number.isFinite(published) || published > now) {
    return { ...evidence, status: Number.isFinite(expires) && expires < now ? "closed" : "unverified", reason: "Free-Work current state, route, identity or validity mismatch" };
  }

  const external = safeUrl(String(job?.applicationUrl || ""));
  if (job?.applicationType === "url") {
    if (!external) return { ...evidence, status: "unverified", reason: "Free-Work external application URL is absent or unsafe" };
    return {
      ...evidence,
      status: "verified",
      canonicalUrl: external.href,
      declaredUrl: external.href,
      reason: "current published Free-Work metadata declares the exact external application URL; form access not tested",
    };
  }

  // Native Free-Work/Turnover applications remain on the exact public listing.
  // Verify that the current page actually exposes an enabled Postuler control;
  // metadata alone is not enough to claim the form can be reached.
  const listing = await request(route.url);
  const listingState = pageState(listing);
  if (listingState) return { ...evidence, verificationUrl: route.url, status: listingState, reason: `public Free-Work listing HTTP ${listing.status}` };
  if (!hasNativeApplicationControl(listing.body)) {
    return { ...evidence, verificationUrl: route.url, status: "unverified", reason: "Free-Work listing lacks a current native application control" };
  }
  return {
    ...evidence,
    status: "verified",
    canonicalUrl: route.url,
    verificationUrl: route.url,
    reason: "current published Free-Work metadata and exact listing expose a native application control",
  };
}

async function verifyDogfinance(
  raw: string,
  card: Offer,
  request: NonNullable<CareerRouteOptions["request"]>,
  now: number,
): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = dogfinanceRoute(raw)!;
  const evidence = { sourceUrl: route.url, verificationUrl: route.url, declaredUrl: route.url, evidence: "public-ats-metadata" as const };
  const page = await request(route.url);
  const state = pageState(page);
  if (state) return { ...evidence, status: state, reason: `public Dogfinance listing HTTP ${page.status}` };
  const job = dogfinanceOffer(page.body);
  const published = Number(job?.datePub) * 1000;
  if (!job || String(job?.urlSexy || "").replace(/\/$/, "") !== route.path
    || norm(String(job?.titre || "")) !== norm(card.title)
    || (!!card.company && !compatibleCompany(String(job?.auteur?.nom || ""), card.company))) {
    return { ...evidence, status: "unverified", reason: "Dogfinance route, title or employer identity mismatch" };
  }
  if (job.status !== 1) return { ...evidence, status: "closed", reason: "Dogfinance current listing status is not active" };
  if (!Number.isFinite(published) || published <= 0 || published > now) {
    return { ...evidence, status: "unverified", reason: "Dogfinance publication date is invalid or in the future" };
  }

  const external = safeUrl(String(job?.urlCandid || ""));
  if (job?.typeCandid === "EXTERNE") {
    if (!external) return { ...evidence, status: "unverified", reason: "Dogfinance external application URL is absent or unsafe" };
    return {
      ...evidence,
      status: "verified",
      canonicalUrl: external.href,
      declaredUrl: external.href,
      reason: "active Dogfinance metadata declares the exact external application URL; form access not tested",
    };
  }
  if (!hasNativeApplicationControl(page.body)) {
    return { ...evidence, status: "unverified", reason: "Dogfinance listing lacks a current native application control" };
  }
  return {
    ...evidence,
    status: "verified",
    canonicalUrl: route.url,
    reason: "active Dogfinance listing exposes a native application control",
  };
}

async function verifyLesJoiesDuCode(
  raw: string,
  card: Offer,
  request: NonNullable<CareerRouteOptions["request"]>,
  now: number,
): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = lesJoiesDuCodeRoute(raw)!;
  const evidence = { sourceUrl: route.url, verificationUrl: route.url, evidence: "public-job-page" as const };
  const page = await request(route.url);
  const state = pageState(page);
  if (state) return { ...evidence, status: state, reason: `public Les Joies du Code listing HTTP ${page.status}` };
  const sourceJobs = jobs(page.body);
  if (sourceJobs.length !== 1 || !matches(sourceJobs[0], card)) {
    return { ...evidence, status: "unverified", reason: "Les Joies du Code listing lacks an exact unique job identity" };
  }
  const validity = currentJob(sourceJobs[0], now);
  if (validity) return { ...evidence, status: validity, reason: "Les Joies du Code publication validity is expired or unproven" };

  const contacts = [sourceJobs[0]?.applicationContact].flat()
    .map((contact: any) => safeUrl(String(contact?.url || "")))
    .filter((url): url is URL => !!url);
  const declared = [...new Map(contacts.map((url) => [url.href, url])).values()];
  if (!declared.length) return { ...evidence, status: "not_found", reason: "no applicationContact declared by Les Joies du Code" };
  if (declared.length !== 1) return { ...evidence, status: "unverified", reason: "multiple applicationContact routes declared by Les Joies du Code" };

  const target = declared[0].href;
  if (leverRoute(target)) return await verifyLever(target, card, route.url, request, false);
  if (smartRoute(target)) return await verifySmart(target, card, route.url, request, false);
  const organization = sourceJobs[0]?.hiringOrganization || {};
  const employerUrls = [organization.url, organization.sameAs].flat().map(String);
  if (!allowedTarget(target, employerUrls)) {
    return { ...evidence, declaredUrl: target, status: "unsafe", reason: "declared applicationContact is not an approved employer/ATS job route" };
  }
  return {
    ...evidence,
    status: "verified",
    canonicalUrl: target,
    declaredUrl: target,
    reason: "matching current JobPosting declares the exact applicationContact URL; form access not tested",
  };
}

async function verifyWeLoveDevs(
  raw: string,
  card: Offer,
  request: NonNullable<CareerRouteOptions["request"]>,
  now: number,
): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = weLoveDevsRoute(raw)!;
  const evidence = { sourceUrl: route.url, verificationUrl: route.url, declaredUrl: route.url, evidence: "public-job-page" as const };
  const page = await request(route.url);
  const state = pageState(page);
  if (state) return { ...evidence, status: state, reason: `public WeLoveDevs listing HTTP ${page.status}` };
  const sourceJobs = jobs(page.body);
  if (sourceJobs.length !== 1 || !matches(sourceJobs[0], card)) {
    return { ...evidence, status: "unverified", reason: "WeLoveDevs listing lacks an exact unique job identity" };
  }
  const validity = currentJob(sourceJobs[0], now);
  if (validity) return { ...evidence, status: validity, reason: "WeLoveDevs publication validity is expired or unproven" };
  if (!hasNativeApplicationControl(page.body)) {
    return { ...evidence, status: "unverified", reason: "WeLoveDevs listing lacks a current native application control" };
  }
  return {
    ...evidence,
    status: "verified",
    canonicalUrl: route.url,
    reason: "exact current WeLoveDevs JobPosting exposes a native application control",
  };
}

function franceTravailRoute(raw: string): { id: string; detailApi: string; applyApi: string } | null {
  const u = safeUrl(raw);
  if (!u || u.hostname !== "candidat.francetravail.fr") return null;
  const match = /^\/offres\/recherche\/detail\/([A-Z0-9-]+)\/?$/i.exec(u.pathname);
  if (!match) return null;
  const id = match[1];
  return {
    id,
    detailApi: `https://candidat.francetravail.fr/api-descriptifoffre/offre/${encodeURIComponent(id)}`,
    applyApi: `https://candidat.francetravail.fr/offres/recherche/detail.detailstandalone.postuler.contact:chargercontact?t:ac=${encodeURIComponent(id)}`,
  };
}

export function franceTravailDeclaredApplication(body: string, id: string): string[] {
  try {
    const payload = JSON.parse(body);
    const strings: string[] = [];
    const visit = (value: unknown) => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") Object.values(value).forEach(visit);
    };
    visit(payload?._tapestry?.content);
    const partner: string[] = [];
    for (const value of strings) {
      for (const match of value.matchAll(/<a\b[^>]*\bid=["']idLienPartenaire["'][^>]*\bhref=["']([^"']+)["']/gi)) {
        const candidate = decode(match[1]);
        if (safeUrl(candidate)) partner.push(candidate);
      }
    }
    if (partner.length) return [...new Set(partner)];

    strings.length = 0;
    visit(payload?._tapestry?.inits);
    const native = strings.filter((value) => {
      const u = safeUrl(value);
      return !!u && u.hostname === "candidat.francetravail.fr"
        && u.pathname === `/candidature/postulerenligne/${id}`;
    });
    return [...new Set(native)];
  } catch { return []; }
}

async function verifyFranceTravail(
  raw: string,
  card: Offer,
  request: NonNullable<CareerRouteOptions["request"]>,
  applyRequest: NonNullable<CareerRouteOptions["request"]> = request,
): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = franceTravailRoute(raw)!;
  const evidence = { sourceUrl: route.detailApi, verificationUrl: route.applyApi, evidence: "public-ats-metadata" as const };
  const detailPage = await request(route.detailApi);
  const detailState = pageState(detailPage);
  if (detailState) return { ...evidence, status: detailState, reason: `public France Travail detail HTTP ${detailPage.status}` };
  let detail: any;
  try { detail = JSON.parse(detailPage.body); } catch {
    return { ...evidence, status: "unverified", reason: "invalid France Travail public detail response" };
  }
  if (!String(detail?.numeroOffre || "").endsWith(route.id) || norm(String(detail?.intituleOffre || "")) !== norm(card.title)) {
    return { ...evidence, status: "unverified", reason: "France Travail offer id or title mismatch" };
  }

  const applyPage = await applyRequest(route.applyApi);
  const applyState = pageState(applyPage);
  if (applyState) return { ...evidence, status: applyState, reason: `France Travail application endpoint HTTP ${applyPage.status}` };
  const candidates = franceTravailDeclaredApplication(applyPage.body, route.id);
  if (!candidates.length) return { ...evidence, status: "not_found", reason: "no application route declared by France Travail" };
  if (candidates.length !== 1) return { ...evidence, status: "unverified", reason: "multiple France Travail application routes" };
  if (meteojobRoute(candidates[0])) {
    const chained = await verifyMeteojob(candidates[0], card, route.detailApi, request, false);
    if (chained.status === "verified") return chained;
  }
  return {
    ...evidence,
    status: "verified",
    canonicalUrl: candidates[0],
    declaredUrl: candidates[0],
    reason: "current France Travail detail and application endpoint declare the exact partner route; target form access not tested",
  };
}
async function verifySmart(raw: string, card: Offer, sourceUrl: string, request: NonNullable<CareerRouteOptions["request"]>, direct: boolean): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = smartRoute(raw)!;
  const evidence = { sourceUrl: direct ? route.api : sourceUrl, verificationUrl: route.api, declaredUrl: raw, evidence: "public-ats-metadata" as const };
  // https://developers.smartrecruiters.com/docs/endpoints: public Posting API,
  // not the authenticated candidate API. No forms or protected endpoints requested.
  const page = await request(route.api);
  const state = pageState(page);
  if (state) return { ...evidence, status: state, reason: `public SmartRecruiters API HTTP ${page.status}` };
  const job = JSON.parse(page.body);
  if (job.active === false) return { ...evidence, status: "closed", reason: "public ATS posting active=false" };
  const posting = smartRoute(String(job.postingUrl || ""));
  const apply = smartRoute(String(job.applyUrl || ""));
  if (job.active !== true || job.visibility !== "PUBLIC" || String(job.id) !== route.id
    || job.company?.identifier !== route.tenant || norm(String(job.company?.name || "")) !== norm(card.company || "")
    || norm(String(job.name || "")) !== norm(card.title) || !posting || !apply
    || posting.tenant !== route.tenant || posting.id !== route.id || apply.tenant !== route.tenant || apply.id !== route.id) {
    return { ...evidence, status: "unverified", reason: "public ATS current state, employer, tenant/id or declared apply URL mismatch" };
  }
  return { ...evidence, status: "verified", canonicalUrl: job.applyUrl, reason: "active PUBLIC ATS posting declares exact tenant/id application URL; form access not tested" };
}
function leverRoute(raw: string): { tenant: string; id: string; base: string; api: string } | null {
  const u = safeUrl(raw);
  if (!u || !["jobs.lever.co", "jobs.eu.lever.co"].includes(u.hostname)) return null;
  const m = /^\/([a-z0-9-]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/apply)?\/?$/.exec(u.pathname);
  if (!m) return null;
  return { tenant: m[1], id: m[2], base: `${u.origin}/${m[1]}/${m[2]}`, api: `https://${u.hostname === "jobs.eu.lever.co" ? "api.eu.lever.co" : "api.lever.co"}/v0/postings/${m[1]}/${m[2]}?mode=json` };
}
async function verifyLever(raw: string, card: Offer, sourceUrl: string, request: NonNullable<CareerRouteOptions["request"]>, direct: boolean): Promise<Omit<CareerRoute, "verifiedAt">> {
  const route = leverRoute(raw)!;
  const evidence = { sourceUrl: direct ? route.api : sourceUrl, verificationUrl: route.api, declaredUrl: raw, evidence: "public-ats-metadata" as const };
  // The official Postings API exposes ONLY currently published jobs:
  // https://github.com/lever/postings-api#get-a-specific-job-posting
  const page = await request(route.api);
  const state = pageState(page);
  if (state) return { ...evidence, status: state, reason: `published Lever API HTTP ${page.status}` };
  const job = JSON.parse(page.body);
  const hosted = safeUrl(String(job.hostedUrl || ""));
  const apply = safeUrl(String(job.applyUrl || ""));
  const titleMatches = norm(String(job.text || "")) === norm(card.title);
  // Lever does not return the employer name: a matching title alone cannot
  // transfer an employer identity to another tenant, even via a job board.
  const tenantMatches = !!card.company && norm(card.company).replace(/ /g, "") === norm(route.tenant).replace(/ /g, "");
  if (job.id !== route.id || !titleMatches || !tenantMatches || !hosted || !apply
    || hosted.origin + hosted.pathname !== route.base || apply.origin + apply.pathname !== route.base + "/apply") {
    return { ...evidence, status: "unverified", reason: "published ATS tenant, posting id, title or apply URL mismatch" };
  }
  return { ...evidence, status: "verified", canonicalUrl: job.applyUrl, reason: "current published ATS posting declares exact tenant/id application URL; form access not tested" };
}
const SOURCE_HOSTS = new Set(["www.hellowork.com", "www.linkedin.com", "fr.linkedin.com", "www.apec.fr", "choisirleservicepublic.gouv.fr", "candidat.francetravail.fr", "www.welcometothejungle.com", "www.meteojob.com", "www.free-work.com", "dogfinance.com", "lesjoiesducode.fr", "welovedevs.com"]);
function pageState(page: PublicPage): CareerRouteStatus | null {
  const visible = page.body.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ");
  if ([401, 403, 429, 999].includes(page.status) || /just a moment|verify you are human|access denied|connexion requise|login required|security check/i.test(visible)) return "blocked";
  if ([404, 410].includes(page.status) || /(?:this job|this position|cette offre|ce poste) (?:is no longer available|has been filled|n['’]est plus disponible|a [ée]t[ée] pourvu)/i.test(visible)) return "closed";
  // No redirect is followed, even same-origin: a redirect is not a current job.
  if (page.status !== 200) return "unverified";
  return null;
}
function currentJob(job: any, now: number): CareerRouteStatus | null {
  if (job.validThrough) {
    const until = Date.parse(String(job.validThrough).length === 10 ? `${job.validThrough}T23:59:59Z` : job.validThrough);
    if (!Number.isFinite(until)) return "unverified";
    if (until < now) return "closed";
    return null;
  }
  const posted = Date.parse(job.datePosted || "");
  return Number.isFinite(posted) && posted <= now && now - posted <= 45 * 86400000 ? null : "unverified";
}
export async function enrichCareerRoute<T extends Offer>(card: T, options: CareerRouteOptions = {}): Promise<T & CareerRouteFields> {
  const checked = (options.now || new Date()).toISOString();
  const finish = (route: Omit<CareerRoute, "verifiedAt">): T & CareerRouteFields => ({
    ...card, listingUrl: card.url, applicationUrl: route.canonicalUrl,
    applicationAliases: route.canonicalUrl ? [route.canonicalUrl] : [], applicationRoute: { ...route, verifiedAt: checked },
  });
  const request = options.request || ((url: string, signal?: AbortSignal) => safePublicRequest(url, { signal }));
  if (!safeUrl(card.url)) return finish({ status: "unsafe", sourceUrl: card.url, reason: "unsafe listing URL" });
  if (!SOURCE_HOSTS.has(new URL(card.url).hostname) && !leverRoute(card.url) && !smartRoute(card.url) && !meteojobRoute(card.url) && !talentRoute(card.url) && !freeWorkRoute(card.url) && !dogfinanceRoute(card.url) && !lesJoiesDuCodeRoute(card.url) && !weLoveDevsRoute(card.url)) return finish({ status: "unverified", sourceUrl: card.url, reason: "unsupported public listing provider" });
  let sourceUrl = card.url;
  try {
    if (leverRoute(card.url)) return finish(await verifyLever(card.url, card, sourceUrl, request, true));
    if (smartRoute(card.url)) return finish(await verifySmart(card.url, card, sourceUrl, request, true));
    if (meteojobRoute(card.url)) return finish(await verifyMeteojob(card.url, card, sourceUrl, request, true));
    if (talentRoute(card.url)) return finish(await verifyTalent(card.url, card, request));
    if (freeWorkRoute(card.url)) return finish(await verifyFreeWork(card.url, card, request, Date.parse(checked)));
    if (dogfinanceRoute(card.url)) return finish(await verifyDogfinance(card.url, card, request, Date.parse(checked)));
    if (lesJoiesDuCodeRoute(card.url)) return finish(await verifyLesJoiesDuCode(card.url, card, request, Date.parse(checked)));
    if (weLoveDevsRoute(card.url)) return finish(await verifyWeLoveDevs(card.url, card, request, Date.parse(checked)));
    if (franceTravailRoute(card.url)) {
      const applyRequest = options.request
        ? request
        : ((url: string, signal?: AbortSignal) => safePublicRequest(url, { signal, ajax: true }));
      return finish(await verifyFranceTravail(card.url, card, request, applyRequest));
    }
    const listing = new URL(card.url);
    const wttj = listing.hostname === "www.welcometothejungle.com" && /^\/[a-z]{2}\/companies\/([^/]+)\/jobs\/([^/]+)\/?$/.exec(listing.pathname);
    if (wttj) sourceUrl = `https://api.welcometothejungle.com/api/v1/organizations/${wttj[1]}/jobs/${wttj[2]}`;
    const source = await request(sourceUrl);
    const sourceState = pageState(source);
    if (sourceState) return finish({ status: sourceState, sourceUrl, reason: "listing unavailable; no target followed" });
    let candidates: string[];
    let employerUrls: string[];
    if (wttj) {
      // This is the existing, live-tested public WTTJ detail contract used by sources.ts.
      const job = JSON.parse(source.body)?.job;
      if (!matches({ title: job?.name, hiringOrganization: job?.organization }, card)) return finish({ status: "unverified", sourceUrl, reason: "source job identity mismatch" });
      if (job.status !== "published") return finish({ status: job.status === "archived" ? "closed" : "unverified", sourceUrl, reason: `public job status ${String(job.status).slice(0, 40)}` });
      candidates = typeof job.apply_url === "string" && job.apply_url ? [job.apply_url] : [];
      employerUrls = [String(job.organization?.media_website_url || "")];
    } else {
      const sourceJobs = jobs(source.body);
      if (sourceJobs.length !== 1 || !matches(sourceJobs[0], card)) return finish({ status: "unverified", sourceUrl, reason: "source lacks an unambiguous matching employer/job declaration" });
      candidates = applyLinks(source.body, card.url).filter((u) => new URL(u).origin !== listing.origin);
      employerUrls = [String(sourceJobs[0].hiringOrganization?.url || sourceJobs[0].hiringOrganization?.sameAs || "")];
    }
    if (!candidates.length) return finish({ status: "not_found", sourceUrl, reason: "no declared external application link" });
    if (candidates.length > 1) return finish({ status: "unverified", sourceUrl, reason: "multiple distinct declared application routes; manual verification required" });
    const declaredUrl = candidates[0];
    if (leverRoute(declaredUrl)) return finish(await verifyLever(declaredUrl, card, sourceUrl, request, false));
    if (smartRoute(declaredUrl)) return finish(await verifySmart(declaredUrl, card, sourceUrl, request, false));
    if (!allowedTarget(declaredUrl, employerUrls)) return finish({ status: "unsafe", sourceUrl, reason: "destination not an approved employer/ATS HTTPS job route" });
    const target = await request(declaredUrl);
    const targetState = pageState(target);
    if (targetState) return finish({ status: targetState, declaredUrl, sourceUrl, reason: `target HTTP ${target.status}; no redirect or access-control bypass` });
    const targetJobs = jobs(target.body);
    if (targetJobs.length === 1 && matches(targetJobs[0], card) && applyLinks(target.body, declaredUrl).some((u) => !!safeUrl(u))) {
      const state = currentJob(targetJobs[0], Date.parse(checked));
      if (state) return finish({ status: state, declaredUrl, sourceUrl, reason: "target publication validity is expired or unproven" });
      return finish({ status: "verified", canonicalUrl: declaredUrl, declaredUrl, sourceUrl, verificationUrl: declaredUrl, evidence: "public-job-page", reason: "declared route; matching current JobPosting and application control" });
    }
    return finish({ status: "unverified", declaredUrl, sourceUrl, reason: "target lacks exact job identity or application control" });
  } catch { return finish({ status: "unavailable", sourceUrl, reason: "public request failed" }); }
}
