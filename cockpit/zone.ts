// The search zone, from config/candidate.json (`search.regionName`, `departments`,
// `locationPattern`, `cities`, `alwaysAcceptedCities`, `maxCommuteMinutes`).
//
// No zone configured = no geographic filter (every French location is in zone).
// The France-specific part is only factual data: the list of French regions and of
// large cities, used to recognise a location that is explicitly OUTSIDE the zone.

import { candidate, MAX_COMMUTE_MINUTES } from "./config.ts";
import { fold } from "./rules.ts";

const z = candidate.search;

export const ZONE_CONFIGURED = !!(z.regionName || z.departments.length || z.locationPattern || z.cities.length || z.alwaysAcceptedCities.length);
export const ZONE_DEPARTMENTS = new Set(z.departments.map((d) => d.toUpperCase()));
export const REGION_NAME = z.regionName;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrase = (s: string) => escapeRe(fold(s).trim()).replace(/[\s-]+/g, "[\\s-]+");

// Location labels that belong to the zone. `locationPattern` (raw regex, case-insensitive,
// tested on the label and on its accent-free form) wins; otherwise the pattern is built
// from the region name, the cities and the department numbers.
const ZONE_RE: RegExp | null = (() => {
  if (z.locationPattern) return new RegExp(z.locationPattern, "i");
  const parts = [z.regionName, ...z.cities, ...z.alwaysAcceptedCities].filter(Boolean)
    .map((p) => `(?<![a-z0-9])${phrase(p)}(?![a-z0-9])`);
  if (z.departments.length) parts.push(`\\b(?:${z.departments.map(escapeRe).join("|")})\\b`);
  return parts.length ? new RegExp(parts.join("|"), "i") : null;
})();

/** Is this location label inside the configured zone? (true when no zone is configured) */
export function inZone(loc?: string): boolean {
  if (!ZONE_RE) return true;
  return !!loc && (ZONE_RE.test(loc) || ZONE_RE.test(fold(loc)));
}

// Cities whose location is always accepted (e.g. "Paris": any arrondissement, even
// when the commute calculator is down). Compared on the commune extracted by communeOf().
const ALWAYS = new Set(z.alwaysAcceptedCities.map((c) => fold(c).trim()));
export function isAlwaysAcceptedCommune(commune: string | null): boolean {
  return !!commune && ALWAYS.has(fold(commune).trim());
}

// ---- France-wide facts (not user configuration) ----
const FRENCH_REGIONS = ["auvergne", "rhone-alpes", "grand est", "occitanie", "hauts-de-france", "nouvelle-aquitaine",
  "provence", "alpes-cote d'azur", "cote d'azur", "bretagne", "normandie", "normandy", "pays de la loire",
  "centre-val de loire", "bourgogne", "franche-comte", "corse", "ile-de-france", "ile de france"];
const FRENCH_BIG_CITIES = ["aix-en-provence", "angers", "besançon", "bordeaux", "brest", "caen", "clermont-ferrand",
  "dijon", "grenoble", "la rochelle", "le havre", "lille", "limoges", "lyon", "marseille", "metz", "montpellier",
  "nancy", "nantes", "nice", "orléans", "paris", "reims", "rennes", "rouen", "saint-étienne", "strasbourg", "toulon",
  "toulouse", "tours"];

const inZoneWord = (w: string) => !!ZONE_RE && (ZONE_RE.test(w) || ZONE_RE.test(fold(w)));
const regionsOutside = FRENCH_REGIONS.filter((r) => !inZoneWord(r) && !(z.regionName && fold(z.regionName).replace(/-/g, " ").includes(r.replace(/-/g, " "))));
const REGIONS_OUTSIDE_RE = regionsOutside.length
  ? new RegExp(`\\b(?:${regionsOutside.map(escapeRe).join("|")})\\b`) : null;
const DEPARTEMENT = /(?:\(|[-–—]\s*)(\d{2}|2a|2b)\)?(?:\s|,|$)/;

/** A French location explicitly OUTSIDE the zone (named region or department). Used to
 * give a readable reason; no match proves nothing. Always false without a zone. */
export function lieuHorsZone(location: string | undefined): boolean {
  if (!ZONE_CONFIGURED) return false;
  const lieu = fold(location || "").replace(/\s+/g, " ").trim();
  if (!lieu || inZone(location)) return false;
  if (REGIONS_OUTSIDE_RE?.test(lieu)) return true;
  const dept = DEPARTEMENT.exec(lieu)?.[1];
  return !!dept && ZONE_DEPARTMENTS.size > 0 && !ZONE_DEPARTMENTS.has(dept.toUpperCase());
}

// Some aggregators stamp every result with the searched region even when the title
// still names the real city (Jobijoba: "... - Rouen - ..." labelled Paris). Large,
// unambiguous cities OUTSIDE the zone, bounded as a title token.
const citiesOutside = FRENCH_BIG_CITIES.filter((c) => !inZoneWord(c));
export const OUTSIDE_CITY_IN_TITLE: RegExp | null = ZONE_CONFIGURED && citiesOutside.length
  ? new RegExp(String.raw`(?:^|[\s(\[\-–—/])(?:${citiesOutside.map(escapeRe).join("|")})(?=$|[\s)\]\-–—/,])`, "i")
  : null;

/** Department-code alternation for location parsers ("75|77|…", or any French department). */
export const DEPT_ALTERNATION = z.departments.length ? z.departments.map(escapeRe).join("|") : "\\d{2}|2[ABab]";

/** Short human label of the zone for reports and UI. */
export function zoneLabel(): string {
  const parts: string[] = [];
  if (z.alwaysAcceptedCities.length) parts.push(z.alwaysAcceptedCities.join(", "));
  if (z.regionName) parts.push(MAX_COMMUTE_MINUTES ? `${z.regionName} ≤ ${formatMinutes(MAX_COMMUTE_MINUTES)}` : z.regionName);
  else if (MAX_COMMUTE_MINUTES) parts.push(`trajet ≤ ${formatMinutes(MAX_COMMUTE_MINUTES)}`);
  if (z.fullRemoteAnywhereInFrance) parts.push("télétravail complet France");
  return parts.join(" + ") || "France";
}
export function formatMinutes(m: number): string {
  const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} h${r ? ` ${String(r).padStart(2, "0")}` : ""}` : `${r} min`;
}
