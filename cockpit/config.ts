// Job Cockpit — single source of paths, environment and candidate configuration.
//
// Resolution (identical to agent/jc_config.py):
//   JC_ROOT   = env JC_ROOT, else the repository root (parent of this file's folder)
//   .env      = $JC_ROOT/.env (KEY=VALUE). Real environment variables always win.
//               Set JC_DOTENV=0 to skip it (the test preload does).
//   JC_DATA   = env JC_DATA, else $JC_ROOT/data      (runtime files, never committed)
//   JC_CONFIG = env JC_CONFIG, else $JC_ROOT/config  (candidate.json, criteria.md, …)
//
// Every module reads paths and owner-specific values from here: no absolute path,
// no personal value is hard-coded anywhere else in cockpit/.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

// ---------- .env ----------
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    out[m[1]] = value;
  }
  return out;
}

export const JC_ROOT = resolve(process.env.JC_ROOT || join(import.meta.dir, ".."));

function loadDotEnv(path: string) {
  if (process.env.JC_DOTENV === "0" || !existsSync(path)) return;
  try {
    for (const [k, v] of Object.entries(parseDotEnv(readFileSync(path, "utf8")))) {
      if (process.env[k] === undefined) process.env[k] = v;
    }
  } catch (e) {
    console.error(`  config: .env illisible (${path}) : ${(e as Error).message}`);
  }
}
loadDotEnv(join(JC_ROOT, ".env"));

const env = (key: string, fallback = ""): string => {
  const v = process.env[key];
  return v === undefined || v === "" ? fallback : v;
};

export const JC_DATA = resolve(env("JC_DATA", join(JC_ROOT, "data")));
export const JC_CONFIG = resolve(env("JC_CONFIG", join(JC_ROOT, "config")));
export const COCKPIT_DIR = import.meta.dir;
try { mkdirSync(JC_DATA, { recursive: true }); } catch { /* read-only setups still start */ }

export const dataPath = (...parts: string[]) => join(JC_DATA, ...parts);
export const configPath = (...parts: string[]) => join(JC_CONFIG, ...parts);
const inConfig = (p: string) => (isAbsolute(p) ? p : configPath(p));

// ---------- binaries & external tools ----------
export const HERMES_HOME = env("HERMES_HOME", join(homedir(), ".hermes"));
export const HERMES_BIN = env("HERMES_BIN", "hermes");
export const CLAUDE_BIN = env("CLAUDE_BIN", "claude");
export const BUN_BIN = env("BUN_BIN", process.execPath || "bun");
export const PYTHON_BIN = env("PYTHON_BIN", "python3");
export const BROWSER_CDP_URL = env("BROWSER_CDP_URL", "http://127.0.0.1:9222");
export const LINKEDIN_CLI_DIR = join(JC_ROOT, "vendor", "linkedin-search");
export const KICK_JOB_AGENT = join(JC_ROOT, "hermes", "scripts", "kick_job_agent.py");
export const TZ = env("TZ", "Europe/Paris");

// ---------- AI auth & models ----------
// AI_AUTH=subscription → Claude Pro/Max (bare aliases, CLAUDE_CODE_OAUTH_TOKEN).
// AI_AUTH=api          → API key (full model ids, ANTHROPIC_API_KEY or another Hermes provider).
export type AiAuth = "subscription" | "api";
export const AI_AUTH: AiAuth = env("AI_AUTH", "subscription").toLowerCase() === "api" ? "api" : "subscription";
const MODEL_DEFAULTS: Record<AiAuth, { job: string; fit: string; letter: string; review: string }> = {
  subscription: { job: "sonnet", fit: "haiku", letter: "opus", review: "sonnet" },
  api: { job: "claude-sonnet-5-5", fit: "claude-haiku-5-5", letter: "claude-opus-5-5", review: "claude-sonnet-5-5" },
};
// Read at call time so a test (or a restart with a new .env) sees the current value.
export const models = {
  get job() { return env("JOB_AGENT_MODEL", MODEL_DEFAULTS[AI_AUTH].job); },
  get fit() { return env("FIT_MODEL", MODEL_DEFAULTS[AI_AUTH].fit); },
  get letter() { return env("LETTER_MODEL", MODEL_DEFAULTS[AI_AUTH].letter); },
  get review() { return env("REVIEW_MODEL", MODEL_DEFAULTS[AI_AUTH].review); },
};
export const hermesProvider = () => env("HERMES_PROVIDER", "");
export const agentEngine = (): "hermes" | "claude" => (env("JOB_AGENT_ENGINE", "hermes") === "claude" ? "claude" : "hermes");

/** Environment for a spawned `hermes` / `claude` child. In subscription mode the
 * `claude` engine must not inherit an API key, or Claude Code bills the API instead
 * of the subscription (same rule as the former claude-job wrapper). */
export function agentEnv(engine: "hermes" | "claude", base: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...base, HERMES_HOME };
  if (engine === "claude" && AI_AUTH === "subscription") {
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) delete out[k];
  }
  return out;
}

// ---------- candidate.json ----------
// Full key reference: docs/cockpit.md. Defaults are neutral: no stack, no region,
// no commute limit — an empty list means "no filter", the LLM fit decides.
export interface BlacklistEntry { name: string; pattern: string }
export type TechEntry = string | { name: string; pattern?: string };
export type CommuteProvider = "auto" | "idfm" | "distance" | "none";
export interface SearchConfig {
  // zone
  linkedinGeoId: string;
  linkedinLocation: string;
  regionName: string;
  departments: string[];
  locationPattern: string;
  cities: string[];
  alwaysAcceptedCities: string[];
  maxCommuteMinutes: number;
  commuteProvider: CommuteProvider;
  kmPerHour: number;
  fullRemoteAnywhereInFrance: boolean;
  maxPostingAgeDays: number;
  // targeting
  queries: string[];
  fastQueries: string[];
  strongKeywords: string[];
  weakKeywords: string[];
  adjacentKeywords: string[];
  cvKeywords: string[];
  adjacentAxisKeywords: string[];
  roleTitleWords: string[];
  adjacentRoles: string[];
  excludedRoles: string[];
  conditionalRoles: string[];
  seniorityWords: string[];
  excludedTech: TechEntry[];
  excludedTitleTech: string[];
  prefilterTitleExclusions: string[];
  techYears: { name: string; pattern?: string; years: number }[];
  contracts: { cdi: boolean; cdd: boolean; interim: boolean; freelance: boolean; internship: boolean; apprenticeship: boolean };
  maxRequiredYears: number;
  refuseEnglishWorkingLanguage: boolean;
}
export interface SourcesConfig {
  /** source names to run; empty = every source enabled by default */
  enabled: string[];
  /** per-source options (region parameters, agency lists…), see docs/cockpit.md */
  options: Record<string, Record<string, unknown>>;
}
export interface Candidate {
  name: string; firstName: string; lastName: string; civility: string;
  email: string; applicationEmail: string; phone: string;
  linkedin: string; github: string; website: string;
  city: string; postalCode: string; home: { lat: number; lon: number } | null;
  cvPdf: string; cvTex: string; headline: string;
  experienceYears: number; salaryFloorEur: number; availability: string;
  search: SearchConfig;
  sources: SourcesConfig;
  employerBlacklist: BlacklistEntry[];
}

export const DEFAULT_CANDIDATE: Candidate = {
  name: "", firstName: "", lastName: "", civility: "",
  email: "", applicationEmail: "", phone: "",
  linkedin: "", github: "", website: "",
  city: "", postalCode: "", home: null,
  cvPdf: "cv.pdf", cvTex: "", headline: "",
  experienceYears: 0, salaryFloorEur: 0, availability: "",
  search: {
    linkedinGeoId: "", linkedinLocation: "", regionName: "", departments: [], locationPattern: "",
    cities: [], alwaysAcceptedCities: [],
    maxCommuteMinutes: 0, commuteProvider: "auto", kmPerHour: 30,
    fullRemoteAnywhereInFrance: true,
    maxPostingAgeDays: 45,
    queries: [], fastQueries: [],
    strongKeywords: [], weakKeywords: [], adjacentKeywords: [], cvKeywords: [], adjacentAxisKeywords: [],
    roleTitleWords: [], adjacentRoles: [], excludedRoles: [], conditionalRoles: [], seniorityWords: [],
    excludedTech: [], excludedTitleTech: [], prefilterTitleExclusions: [], techYears: [],
    contracts: { cdi: true, cdd: true, interim: true, freelance: false, internship: false, apprenticeship: false },
    maxRequiredYears: 0,
    refuseEnglishWorkingLanguage: false,
  },
  sources: { enabled: [], options: {} },
  employerBlacklist: [],
};

export class ConfigError extends Error {}

const isStrArray = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
const PROVIDERS: CommuteProvider[] = ["auto", "idfm", "distance", "none"];

/** Merge a parsed candidate.json over the defaults and validate the types. */
export function normalizeCandidate(raw: any, source = "candidate.json"): Candidate {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError(`${source} : objet JSON attendu`);
  const d = DEFAULT_CANDIDATE;
  const errors: string[] = [];
  const str = (v: unknown, key: string, fallback: string) => {
    if (v === undefined || v === null) return fallback;
    if (typeof v !== "string") { errors.push(`${key} doit être une chaîne`); return fallback; }
    return v;
  };
  const num = (v: unknown, key: string, fallback: number) => {
    if (v === undefined || v === null || v === "") return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) { errors.push(`${key} doit être un nombre positif`); return fallback; }
    return n;
  };
  const regexOk = (entry: string, key: string) => {
    const lit = /^\/(.+)\/[a-z]*$/s.exec(entry.trim());
    if (lit) { try { new RegExp(lit[1]); } catch { errors.push(`${key} : regex invalide ${entry}`); } }
  };
  const arr = (v: unknown, key: string, fallback: string[]) => {
    if (v === undefined || v === null) return fallback;
    if (!isStrArray(v)) { errors.push(`${key} doit être une liste de chaînes`); return fallback; }
    const out = (v as string[]).map((x) => x.trim()).filter(Boolean);
    out.forEach((x) => regexOk(x, key));
    return out;
  };
  const bool = (v: unknown, key: string, fallback: boolean) => {
    if (v === undefined || v === null) return fallback;
    if (typeof v !== "boolean") { errors.push(`${key} doit être true/false`); return fallback; }
    return v;
  };
  let home: Candidate["home"] = null;
  if (raw.home !== undefined && raw.home !== null) {
    const lat = Number(raw.home?.lat), lon = Number(raw.home?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) errors.push("home doit être {lat, lon}");
    else home = { lat, lon };
  }
  const s = raw.search ?? {};
  if (typeof s !== "object" || Array.isArray(s)) errors.push("search doit être un objet");
  const c = s.contracts ?? {};
  const techYears: SearchConfig["techYears"] = [];
  if (s.techYears !== undefined) {
    if (!Array.isArray(s.techYears)) errors.push("search.techYears doit être une liste de {name, pattern?, years}");
    else for (const [i, t] of s.techYears.entries()) {
      const years = Number(t?.years);
      if (!t || typeof t.name !== "string" || !Number.isFinite(years)) { errors.push(`search.techYears[${i}] : {name, years} requis`); continue; }
      if (t.pattern !== undefined && typeof t.pattern !== "string") { errors.push(`search.techYears[${i}].pattern doit être une chaîne`); continue; }
      if (t.pattern) regexOk(t.pattern, `search.techYears[${i}]`);
      techYears.push({ name: t.name, pattern: t.pattern, years });
    }
  }
  const excludedTech: TechEntry[] = [];
  if (s.excludedTech !== undefined) {
    if (!Array.isArray(s.excludedTech)) errors.push("search.excludedTech doit être une liste");
    else for (const [i, t] of s.excludedTech.entries()) {
      if (typeof t === "string" && t.trim()) { regexOk(t, "search.excludedTech"); excludedTech.push(t.trim()); }
      else if (t && typeof t.name === "string" && (t.pattern === undefined || typeof t.pattern === "string")) {
        if (t.pattern) regexOk(t.pattern, `search.excludedTech[${i}]`);
        excludedTech.push({ name: t.name, pattern: t.pattern });
      } else errors.push(`search.excludedTech[${i}] : chaîne ou {name, pattern} attendu`);
    }
  }
  const blacklist: BlacklistEntry[] = [];
  if (raw.employerBlacklist !== undefined) {
    if (!Array.isArray(raw.employerBlacklist)) errors.push("employerBlacklist doit être une liste");
    else for (const [i, e] of raw.employerBlacklist.entries()) {
      if (!e || typeof e.name !== "string" || typeof e.pattern !== "string" || !e.pattern) { errors.push(`employerBlacklist[${i}] : {name, pattern} requis`); continue; }
      try { new RegExp(e.pattern); blacklist.push({ name: e.name, pattern: e.pattern }); }
      catch { errors.push(`employerBlacklist[${i}].pattern n'est pas une regex valide`); }
    }
  }
  const src = raw.sources ?? {};
  if (typeof src !== "object" || Array.isArray(src)) errors.push("sources doit être un objet");
  const options: SourcesConfig["options"] = {};
  if (src.options !== undefined) {
    if (!src.options || typeof src.options !== "object" || Array.isArray(src.options)) errors.push("sources.options doit être un objet");
    else for (const [k, v] of Object.entries(src.options)) {
      if (!v || typeof v !== "object" || Array.isArray(v)) errors.push(`sources.options.${k} doit être un objet`);
      else options[k] = v as Record<string, unknown>;
    }
  }
  const provider = str(s.commuteProvider, "search.commuteProvider", d.search.commuteProvider) as CommuteProvider;
  if (!PROVIDERS.includes(provider)) errors.push(`search.commuteProvider : ${PROVIDERS.join(" | ")}`);
  if (s.locationPattern) { try { new RegExp(s.locationPattern, "i"); } catch { errors.push("search.locationPattern n'est pas une regex valide"); } }
  const firstName = str(raw.firstName, "firstName", "");
  const lastName = str(raw.lastName, "lastName", "");
  const cand: Candidate = {
    name: str(raw.name, "name", [firstName, lastName].filter(Boolean).join(" ")),
    firstName, lastName,
    civility: str(raw.civility, "civility", ""),
    email: str(raw.email, "email", ""),
    applicationEmail: str(raw.applicationEmail, "applicationEmail", ""),
    phone: str(raw.phone, "phone", ""),
    linkedin: str(raw.linkedin, "linkedin", ""),
    github: str(raw.github, "github", ""),
    website: str(raw.website, "website", ""),
    city: str(raw.city, "city", ""),
    postalCode: str(raw.postalCode, "postalCode", ""),
    home,
    cvPdf: str(raw.cvPdf, "cvPdf", d.cvPdf),
    cvTex: str(raw.cvTex, "cvTex", ""),
    headline: str(raw.headline, "headline", d.headline),
    experienceYears: num(raw.experienceYears, "experienceYears", d.experienceYears),
    salaryFloorEur: num(raw.salaryFloorEur, "salaryFloorEur", d.salaryFloorEur),
    availability: str(raw.availability, "availability", d.availability),
    search: {
      linkedinGeoId: str(s.linkedinGeoId, "search.linkedinGeoId", ""),
      linkedinLocation: str(s.linkedinLocation, "search.linkedinLocation", ""),
      regionName: str(s.regionName, "search.regionName", ""),
      departments: arr(s.departments, "search.departments", []),
      locationPattern: str(s.locationPattern, "search.locationPattern", ""),
      cities: arr(s.cities, "search.cities", []),
      alwaysAcceptedCities: arr(s.alwaysAcceptedCities, "search.alwaysAcceptedCities", []),
      maxCommuteMinutes: num(s.maxCommuteMinutes, "search.maxCommuteMinutes", d.search.maxCommuteMinutes),
      commuteProvider: provider,
      kmPerHour: num(s.kmPerHour, "search.kmPerHour", d.search.kmPerHour) || d.search.kmPerHour,
      fullRemoteAnywhereInFrance: bool(s.fullRemoteAnywhereInFrance, "search.fullRemoteAnywhereInFrance", d.search.fullRemoteAnywhereInFrance),
      maxPostingAgeDays: num(s.maxPostingAgeDays, "search.maxPostingAgeDays", d.search.maxPostingAgeDays),
      queries: arr(s.queries, "search.queries", []),
      fastQueries: arr(s.fastQueries, "search.fastQueries", []),
      strongKeywords: arr(s.strongKeywords, "search.strongKeywords", []),
      weakKeywords: arr(s.weakKeywords, "search.weakKeywords", []),
      adjacentKeywords: arr(s.adjacentKeywords, "search.adjacentKeywords", []),
      cvKeywords: arr(s.cvKeywords, "search.cvKeywords", []),
      adjacentAxisKeywords: arr(s.adjacentAxisKeywords, "search.adjacentAxisKeywords", []),
      roleTitleWords: arr(s.roleTitleWords, "search.roleTitleWords", []),
      adjacentRoles: arr(s.adjacentRoles, "search.adjacentRoles", []),
      excludedRoles: arr(s.excludedRoles, "search.excludedRoles", []),
      conditionalRoles: arr(s.conditionalRoles, "search.conditionalRoles", []),
      seniorityWords: arr(s.seniorityWords, "search.seniorityWords", []),
      excludedTech,
      excludedTitleTech: arr(s.excludedTitleTech, "search.excludedTitleTech", []),
      prefilterTitleExclusions: arr(s.prefilterTitleExclusions, "search.prefilterTitleExclusions", []),
      techYears,
      contracts: {
        cdi: bool(c.cdi, "search.contracts.cdi", d.search.contracts.cdi),
        cdd: bool(c.cdd, "search.contracts.cdd", d.search.contracts.cdd),
        interim: bool(c.interim, "search.contracts.interim", d.search.contracts.interim),
        freelance: bool(c.freelance, "search.contracts.freelance", d.search.contracts.freelance),
        internship: bool(c.internship, "search.contracts.internship", d.search.contracts.internship),
        apprenticeship: bool(c.apprenticeship, "search.contracts.apprenticeship", d.search.contracts.apprenticeship),
      },
      maxRequiredYears: num(s.maxRequiredYears, "search.maxRequiredYears", 0),
      refuseEnglishWorkingLanguage: bool(s.refuseEnglishWorkingLanguage, "search.refuseEnglishWorkingLanguage", d.search.refuseEnglishWorkingLanguage),
    },
    sources: { enabled: arr(src.enabled, "sources.enabled", []), options },
    employerBlacklist: blacklist,
  };
  if (!cand.search.departments.every((x) => /^\d{2,3}$|^2[AB]$/i.test(x))) errors.push("search.departments : codes de département attendus (\"75\", \"94\"…)");
  if (errors.length) throw new ConfigError(`${source} invalide :\n  - ${errors.join("\n  - ")}`);
  return cand;
}

/** candidate.json, falling back (with a warning) to candidate.example.json, then defaults. */
export function loadCandidate(dir = JC_CONFIG): { candidate: Candidate; source: string } {
  for (const name of ["candidate.json", "candidate.example.json"]) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(path, "utf8")); }
    catch (e) { throw new ConfigError(`${path} : JSON invalide (${(e as Error).message})`); }
    if (name !== "candidate.json") console.warn(`  config: ${join(dir, "candidate.json")} absent, utilisation de ${name}`);
    return { candidate: normalizeCandidate(raw, path), source: path };
  }
  console.warn(`  config: aucun candidate.json dans ${dir}, valeurs par défaut (aucun filtre)`);
  return { candidate: normalizeCandidate({}, "défauts"), source: "" };
}

const loaded = loadCandidate();
export const candidate: Candidate = loaded.candidate;
export const CANDIDATE_SOURCE = loaded.source;

// Derived values used across modules.
/** 0 = no commute limit. */
export const MAX_COMMUTE_MINUTES = candidate.search.maxCommuteMinutes;
/** Longest experience requirement the candidate accepts (defaults to their total years;
 * Infinity when neither is configured, i.e. no seniority check). */
export const TOTAL_EXPERIENCE_YEARS = candidate.search.maxRequiredYears || candidate.experienceYears || Infinity;
/** Salary floor in k€ (0 = none). */
export const SALARY_FLOOR_KE = Math.round(candidate.salaryFloorEur / 1000);
export function sourceOption<T = unknown>(source: string, key: string, fallback: T): T {
  const v = candidate.sources.options[source]?.[key];
  return v === undefined || v === null ? fallback : (v as T);
}
export const CV_PDF = inConfig(candidate.cvPdf || "cv.pdf");
export const CV_TEX = candidate.cvTex ? inConfig(candidate.cvTex) : "";
export const CRITERIA_MD = configPath("criteria.md");
export const PROFILE_FACTS_MD = configPath("profile_facts.md");
/** Candidate's own addresses: never mistaken for a recruiter's contact. */
export const CANDIDATE_EMAILS = new Set([candidate.email, candidate.applicationEmail]
  .map((e) => e.trim().toLowerCase()).filter(Boolean));
/** "Vincennes (94300)" or "" when unknown. */
export const HOME_LABEL = candidate.city ? `${candidate.city}${candidate.postalCode ? ` (${candidate.postalCode})` : ""}` : "";

export function foldAccents(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// ---------- runtime file names (all under JC_DATA) ----------
export const paths = {
  data: JC_DATA,
  drafts: dataPath("drafts"),
  applications: dataPath("applications.jsonl"),
  radar: dataPath("radar.json"),
  scannerState: dataPath("scanner_state.json"),
  fitResults: dataPath("fit_results.json"),
  tracker: dataPath("job_search_tracker.csv"),
  reportState: dataPath("report_state.json"),
  evaluationRetry: dataPath("evaluation_retry.json"),
  trajets: dataPath("trajets.json"),
  communes: dataPath("communes.json"),
  spontaneousTargets: dataPath("spontaneous_targets.json"),
  linkedinAuthWatch: dataPath("linkedin_auth_watch_state.json"),
  letters: dataPath("letters"),
  dossiers: dataPath("dossiers"),
  dashboardUrlFile: dataPath("dashboard_url.txt"),
};
