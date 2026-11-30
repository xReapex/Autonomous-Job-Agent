// Targeting rules compiled from config/candidate.json (section `search`).
//
// Nothing here knows a stack, a profession or a region: every list comes from the
// candidate's configuration. An empty list means "no opinion" — the corresponding
// filter lets everything through and the LLM fit decides.
//
// Keyword syntax (every list):
//   "symfony"              plain phrase, accent/case-insensitive, whole words,
//                          spaces also match "-" ("full stack" ≈ "full-stack")
//   "/(?<![a-z])php/"      regex literal, applied to the FOLDED text (lower case,
//                          accents removed: write "developpeur", not "développeur")
// See docs/cockpit.md for what each list drives.

import { candidate, foldAccents, type Candidate } from "./config.ts";

export const fold = (s: string) => foldAccents(String(s || "")).replace(/[’`]/g, "'");

export interface Matcher {
  /** at least one keyword configured */
  readonly any: boolean;
  test(text: string): boolean;
  /** number of (non-overlapping) occurrences in the text */
  count(text: string): number;
  /** the source fragment, for debugging and composition */
  readonly source: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One keyword → regex source (no flags). */
export function keywordSource(entry: string): string {
  const e = entry.trim();
  const literal = /^\/(.+)\/[a-z]*$/s.exec(e);
  if (literal) return literal[1];
  const words = fold(e).trim();
  if (!words) return "";
  const body = escapeRe(words).replace(/\s+/g, "[\\s-]+");
  // Word boundaries that also work for keywords starting/ending with punctuation
  // (".net", "c#", "c++").
  return `(?<![a-z0-9])${body}(?![a-z0-9])`;
}

export function matcher(entries: readonly string[] = []): Matcher {
  const parts = entries.map(keywordSource).filter(Boolean);
  if (!parts.length) {
    return { any: false, source: "", test: () => false, count: () => 0 };
  }
  const source = parts.map((p) => `(?:${p})`).join("|");
  const once = new RegExp(source, "i");
  const all = new RegExp(source, "gi");
  return {
    any: true,
    source,
    test: (text: string) => once.test(fold(text)),
    count: (text: string) => (fold(text).match(all) || []).length,
  };
}

const union = (...lists: (readonly string[] | undefined)[]) => [...new Set(lists.flatMap((l) => l || []))];

export interface NamedPattern { name: string; match: Matcher }

function named(entries: Candidate["search"]["excludedTech"]): NamedPattern[] {
  return entries.map((e) => (typeof e === "string"
    ? { name: e.replace(/^\/|\/[a-z]*$/g, ""), match: matcher([e]) }
    : { name: e.name, match: matcher([e.pattern || e.name]) }));
}

export function compileRules(c: Candidate = candidate) {
  const s = c.search;
  const tech = (l: Candidate["search"]["excludedTech"]) => l.map((e) => (typeof e === "string" ? e : e.pattern || e.name));
  const cvKeywords = s.cvKeywords.length ? s.cvKeywords : union(s.strongKeywords, s.weakKeywords);
  const excludedTitleTech = s.excludedTitleTech.length ? s.excludedTitleTech : tech(s.excludedTech);
  return {
    /** core stack: any mention sends the offer to the LLM and protects it from downgrades */
    strong: matcher(s.strongKeywords),
    /** secondary ecosystem keywords (scoring) */
    weak: matcher(s.weakKeywords),
    /** everything that justifies an LLM evaluation besides the core stack */
    adjacent: matcher(union(s.weakKeywords, s.adjacentKeywords)),
    /** the CV's stack: "one CV axis is a real part of the job" */
    cvAxis: matcher(cvKeywords),
    /** keywords proving that an adjacent (non-developer) role uses one of the CV axes */
    adjacentAxis: matcher(s.adjacentAxisKeywords),
    /** words naming the target profession in a title ("développeur", "engineer"…) */
    roleTitle: matcher(s.roleTitleWords),
    /** accepted neighbouring roles ("chef de projet digital"…) */
    adjacentRoles: matcher(s.adjacentRoles),
    /** roles always excluded, even next to a target word ("devops", "support"…) */
    excludedRoles: matcher(s.excludedRoles),
    /** roles excluded unless they are an accepted adjacent role ("chef de projet"…) */
    conditionalRoles: matcher(s.conditionalRoles),
    /** seniority levels that are excluded ("lead", "manager"…) */
    seniority: matcher(s.seniorityWords),
    /** technologies absent from the CV, named for readable downgrade reasons */
    excludedTech: named(s.excludedTech),
    /** same, checked in titles */
    excludedTitleTech: matcher(excludedTitleTech),
    /** cheap pre-filter on titles (before any detail fetch) */
    prefilterExclusions: matcher(s.prefilterTitleExclusions.length ? s.prefilterTitleExclusions
      : union(excludedTitleTech, s.excludedRoles, s.conditionalRoles)),
    /** per-technology years, only used to name a requirement */
    techYears: s.techYears.map((t) => ({ name: t.name, match: matcher([t.pattern || t.name]), years: t.years })),
    /** any stack configured at all? If not, pre-filters let everything through. */
    get hasStack() { return this.strong.any || this.adjacent.any || this.cvAxis.any; },
  };
}

export type Rules = ReturnType<typeof compileRules>;
export const rules: Rules = compileRules();
