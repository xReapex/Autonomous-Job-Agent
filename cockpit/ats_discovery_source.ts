// Public, tenant-scoped ATS discovery. Never an all-employer ATS search.
import type { Card, Source } from "./sources.ts";
import { sourceOption } from "./config.ts";
import { inZone, REGION_NAME, ZONE_CONFIGURED, ZONE_DEPARTMENTS } from "./zone.ts";

export interface AtsTenant {
  ats: "smartrecruiters" | "lever";
  tenant: string;
  company: string;
  careerUrl?: string;
  verifiedAt?: string;
}
// Tenants come from config/candidate.json → sources.options.ats.tenants
// ([{ats: "smartrecruiters"|"lever", tenant, company, careerUrl?, verifiedAt?}]).
// Add only employers verified with ordinary anonymous GETs: Lever's API is public; its
// hosted HTML/form may answer 403. URLs are discovery, NOT proof that an application can
// be submitted. Do not add guessed tenants. No tenant configured = both sources off.
function configuredTenants(): AtsTenant[] {
  const raw = sourceOption<unknown>("ats", "tenants", []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((t: any) => t && (t.ats === "smartrecruiters" || t.ats === "lever")
    && typeof t.tenant === "string" && /^[A-Za-z0-9_.-]+$/.test(t.tenant) && typeof t.company === "string")
    .map((t: any) => ({ ats: t.ats, tenant: t.tenant, company: t.company,
      ...(typeof t.careerUrl === "string" ? { careerUrl: t.careerUrl } : {}),
      ...(typeof t.verifiedAt === "string" ? { verifiedAt: t.verifiedAt } : {}) }));
}
export const VERIFIED_ATS_TENANTS: readonly AtsTenant[] = configuredTenants();
// Lever `location` filter (sources.options.ats.leverLocation, e.g. "Paris"); empty = none.
const LEVER_LOCATION = String(sourceOption<unknown>("ats", "leverLocation", "") || "");
// Distinctive terms tried before the whole query (sources.options.ats.queryTerms).
const QUERY_TERMS: string[] = (() => {
  const raw = sourceOption<unknown>("ats", "queryTerms", []);
  return Array.isArray(raw) ? raw.map((t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()).filter(Boolean) : [];
})();
interface AtsOptions {
  timeoutMs?: number;
  budgetMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  tenants: readonly AtsTenant[];
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

// Pick a distinctive term instead of demanding the whole scanner query phrase.
function queryTerm(query: string): string {
  const q = query.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/\bfull[\s-]?stack\b/.test(q)) return "fullstack";
  if (/\b(?:ia|ai)\b/.test(q)) return "ai";
  return QUERY_TERMS.find(t => q.includes(t)) || q;
}
function queryMatches(value: string, query: string): boolean {
  const haystack = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const term = queryTerm(query);
  if (term === "fullstack") return /\bfull[\s-]?stack\b/.test(haystack);
  if (term === "ai") return /\b(?:ai|ia|llm)\b|artificial intelligence|intelligence artificielle/.test(haystack);
  return haystack.includes(term);
}
export function createAtsSources(options: AtsOptions = {tenants: VERIFIED_ATS_TENANTS}): Source[] {
  const fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const cache = new Map<string, {value: any; expires: number}>();
  const pending = new Map<string, Promise<any>>();
  const request = async (url: string, deadline: number): Promise<any> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = async () => {
        const response = await fetcher(url, {method: "GET", headers: {Accept: "application/json"}, signal: controller.signal, redirect: "error"});
        return response.ok ? await response.json() : null;
      };
      const value = await Promise.race([work(), new Promise<null>(resolve => {
        timer = setTimeout(() => {controller.abort(); resolve(null);}, Math.max(1, Math.min(options.timeoutMs ?? 8000, deadline - Date.now())));
      })]);
      if (value) {
        if (cache.size >= 64) cache.delete(cache.keys().next().value!);
        // Shorter than the two-minute express cadence so the next pass really
        // re-reads employer catalogues instead of serving a five-minute-old hit.
        // All four query variants still share this one bounded tenant inventory.
        cache.set(url, {value, expires: now() + (options.cacheTtlMs ?? 90_000)});
      }
      return value;
    } catch { return null; }
    finally { if (timer) clearTimeout(timer); }
  };
  const load = async (url: string, deadline: number): Promise<any> => {
    if (Date.now() >= deadline) return null;
    const entry = cache.get(url);
    if (entry && entry.expires > now()) return entry.value;
    cache.delete(url);
    if (pending.has(url)) return pending.get(url);
    const work = request(url, deadline).finally(() => pending.delete(url));
    pending.set(url, work);
    return work;
  };
  return [{name: "smartrecruiters", enabled: () => options.tenants.some(t => t.ats === "smartrecruiters"), async search(query, page = 1) {
    const deadline = Date.now() + (options.budgetMs ?? 30_000);
    const cards: AtsCard[] = [];
    const seen = new Set<string>();
    for (const t of options.tenants.filter(t => t.ats === "smartrecruiters")) {
      const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(t.tenant)}/postings`;
      const params = new URLSearchParams({country: "fr", q: queryTerm(query), limit: "25", offset: String((page - 1) * 25)});
      const listing: any = await load(`${base}?${params}`, deadline);
      for (const row of Array.isArray(listing?.content) ? listing.content : []) {
        const key = `${t.tenant}:${text(row?.id)}`;
        if (!/^\d+$/.test(text(row?.id)) || seen.has(key) || !smartLocation(row?.location)) continue;
        seen.add(key);
        const detail = await load(`${base}/${encodeURIComponent(row.id)}`, deadline);
        const card = normalizeSmartPosting(detail, t.tenant);
        if (card && queryMatches(`${card.title} ${card.description}`, query)) cards.push(card);
      }
    }
    return cards;
  }}, {name: "lever", enabled: () => options.tenants.some(t => t.ats === "lever"), async search(query, page = 1) {
    const deadline = Date.now() + (options.budgetMs ?? 30_000);
    const cards = new Map<string, AtsCard>();
    // Tenants are independent public catalogues: bounded parallel reads keep the
    // same request budget while returning in the time of the slowest catalogue
    // rather than the sum of all catalogues.
    const batches = await Promise.all(options.tenants.filter(t => t.ats === "lever").map(async (t) => {
      const tenantCards: AtsCard[] = [];
      for (let skip = 0; skip < 200; skip += 100) {
        const params = new URLSearchParams({mode: "json", ...(LEVER_LOCATION ? {location: LEVER_LOCATION} : {}), limit: "100", skip: String(skip)});
        const rows = await load(`https://api.lever.co/v0/postings/${encodeURIComponent(t.tenant)}?${params}`, deadline);
        if (!Array.isArray(rows)) break;
        for (const row of rows) {
          const card = normalizeLeverPosting(row, t.tenant, t.company);
          if (!card || /candidature spontan|spontaneous|open application/i.test(card.title)) continue;
          if (queryMatches(`${card.title} ${card.description}`, query)) tenantCards.push(card);
        }
        if (rows.length < 100) break;
      }
      return tenantCards;
    }));
    // Round-robin prevents one large tenant (more than 25 matching roles) from
    // occupying the whole express page and hiding every later tenant.
    const width = Math.max(0, ...batches.map((batch) => batch.length));
    for (let index = 0; index < width; index++) {
      for (const batch of batches) {
        const card = batch[index];
        if (card) cards.set(card.id, card);
      }
    }
    return [...cards.values()].slice((page - 1) * 25, page * 25);
  }}];
}

export interface AtsCard extends Card {
  sourceTenant: string;
  sourceId: string;
  applyUrl?: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
function plain(value: unknown): string {
  const entities: Record<string, string> = { amp: "&", nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", eacute: "é", agrave: "à" };
  return text(value).replace(/<[^>]*>/g, " ").replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, entity) => {
    if (!entity.startsWith("#")) return entities[entity.toLowerCase()] ?? match;
    const n = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
  }).replace(/\s+/g, " ").trim();
}

// French postings only; inside the configured zone (region, city or postcode department),
// labelled with the zone's region name so the shared zone guard recognises them.
// SmartRecruiters writes Île-de-France as "IDF".
function smartLocation(loc: any): string | undefined {
  if (text(loc?.country).toLowerCase() !== "fr") return;
  const rawRegion = text(loc?.region), city = text(loc?.city), postal = text(loc?.postalCode);
  const region = /^idf$/i.test(rawRegion) ? "Île-de-France" : rawRegion;
  const dept = /^\d{5}$/.test(postal) ? (postal.startsWith("97") ? postal.slice(0, 3) : postal.slice(0, 2)) : "";
  const zoneHit = !ZONE_CONFIGURED || (!!region && inZone(region)) || (!!city && inZone(city)) || (!!dept && ZONE_DEPARTMENTS.has(dept));
  if (!zoneHit) return;
  return [city, postal, (ZONE_CONFIGURED && REGION_NAME) || region, "France"].filter(Boolean).join(", ");
}
function officialUrl(value: unknown, host: string, pathPrefix: string): string | undefined {
  try {
    const u = new URL(text(value));
    if (u.protocol !== "https:" || u.host !== host || u.username || u.password || !u.pathname.startsWith(pathPrefix)) return;
    return u.toString();
  } catch { return; }
}

export function normalizeLeverPosting(job: any, tenant: string, company: string): AtsCard | null {
  const id = text(job?.id);
  const url = officialUrl(job?.hostedUrl, "jobs.lever.co", `/${tenant}/${id}`);
  const location = smartLocation({country: job?.country, city: job?.categories?.location});
  const description = text(job?.descriptionPlain) || plain(job?.description);
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) || !text(job?.text) || !url || new URL(url).pathname !== `/${tenant}/${id}` || !location || !description) return null;
  const lists = Array.isArray(job.lists) ? job.lists : [];
  return {
    id: `lever:${tenant}:${id}`, source: "lever", sourceTenant: tenant, sourceId: id,
    title: job.text, company, url, location,
    applyUrl: officialUrl(job.applyUrl, "jobs.lever.co", `/${tenant}/${id}/apply`),
    contract: text(job.categories?.commitment) || undefined,
    remote: ({hybrid: "Télétravail partiel", remote: "Télétravail possible", "on-site": "Sur site"} as Record<string,string>)[job.workplaceType],
    // The documented API has no publication date. createdAt is NOT datePosted.
    description: [description, ...lists.map((l: any) => [plain(l?.text), plain(l?.content)].filter(Boolean).join("\n")), text(job.additionalPlain) || plain(job.additional)].filter(Boolean).join("\n\n"),
  };
}

export function normalizeSmartPosting(job: any, tenant: string): AtsCard | null {
  const id = text(job?.id), location = smartLocation(job?.location);
  const url = officialUrl(job?.postingUrl, "jobs.smartrecruiters.com", `/${tenant}/${id}-`);
  if (!/^\d+$/.test(id) || !text(job?.name) || job?.company?.identifier !== tenant || !location || !url || job?.active !== true || job?.visibility !== "PUBLIC" || !plain(job?.jobAd?.sections?.jobDescription?.text)) return null;
  const sections = Object.values(job.jobAd.sections) as any[];
  const fields = Array.isArray(job.customField) ? job.customField : [];
  const contract = text(fields.find((f: any) => /type de contrat/i.test(text(f?.fieldLabel)))?.valueLabel) || text(job.typeOfEmployment?.label) || undefined;
  const metadata = fields.map((f: any) => `${plain(f?.fieldLabel)}: ${plain(f?.valueLabel)}`).join("\n");
  const date = /^\d{4}-\d{2}-\d{2}T/.test(text(job.releasedDate)) && Number.isFinite(Date.parse(job.releasedDate)) ? job.releasedDate.slice(0, 10) : undefined;
  return {
    id: `smartrecruiters:${tenant}:${job.id}`, source: "smartrecruiters",
    sourceTenant: tenant, sourceId: job.id, title: job.name,
    company: job.company?.name, url,
    applyUrl: officialUrl(job.applyUrl, "jobs.smartrecruiters.com", `/${tenant}/${id}-`),
    contract,
    remote: job.location.hybrid === true ? "Télétravail partiel" : job.location.remote === true ? "Télétravail possible" : undefined,
    location,
    date,
    description: [metadata, text(job.experienceLevel?.label), ...sections.map(s => [plain(s?.title), plain(s?.text)].filter(Boolean).join("\n"))].filter(Boolean).join("\n\n"),
  };
}
