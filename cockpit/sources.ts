// Job sources — one adapter per board, all normalised to the same Card shape.
//
// The scanner harvests every ENABLED source for each query, so adding a board is
// just adding an entry to SOURCES. Design rules:
//   • id must be globally unique and stable → prefix by source ("apec:123"),
//     EXCEPT LinkedIn which keeps its bare numeric id (backward-compat with the
//     already-persisted scanner `seen`/`radar` stores).
//   • url is the canonical public posting URL (the report links to it).
//   • description (optional) is the full JD when the source returns it inline —
//     when present the scanner skips a separate detail fetch.
//   • a source that fails (network, block, layout change) returns [] and NEVER
//     throws — one flaky board must never break a harvest cycle.
//
// Zone scope: every card is filtered through inZone() (zone.ts, config/candidate.json →
// search.regionName/departments/locationPattern/cities) as a safety net even when the
// source already filters server-side. No zone configured = no geographic filter.
// Region parameters of each board come from `sources.options.<name>` (docs/cockpit.md);
// without them a board searches France-wide. `sources.enabled` restricts the boards.
//
// Exception (search.fullRemoteAnywhereInFrance) : les
// recherches France entière restreintes au télétravail complet (harvestRemoteFrance). Leurs
// cartes portent `teletravailRecherche` et passent le filet si leur lieu est en France et que
// leur libellé ne contredit pas le 100 % distant. La preuve elle-même est exigée plus loin,
// sur la fiche lue (scanner) puis dans le garde-fou autonome.

import { candidate, LINKEDIN_CLI_DIR, sourceOption } from "./config.ts";
import { inZone, OUTSIDE_CITY_IN_TITLE, REGION_NAME, ZONE_CONFIGURED, ZONE_DEPARTMENTS } from "./zone.ts";
import { loadApecSearch } from "./apec_search.ts";
import { extractHelloworkDescription } from "./hellowork_description.ts";
import { createAtsSources } from "./ats_discovery_source.ts";
import { browserFetchHtml, fetchJobDescription } from "./fetcher.ts";
import { isFullRemote, lieuEnFrance } from "./teletravail.ts";

const LINKEDIN_CLI = LINKEDIN_CLI_DIR;

// ---- shared tuning ----
// Zone de recherche LinkedIn : search.linkedinLocation + search.linkedinGeoId (config) ;
// sans zone, la France entière.
// Recherche France entière en télétravail : geoId France
// + f_WT=2 (« --remote remote » du CLI). Ce filtre LinkedIn est déclaratif et bruité (il
// rend aussi des « Télétravail partiel ») : il ne prouve rien, la fiche tranche ensuite.
const FRANCE_LOCATION = "France";
const FRANCE_GEOID = "105015875";
const JOBAGE = 30;                 // last month
const PER_QUERY_LIMIT = 25;        // offers pulled per query per source
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
// Zone departments (boards that filter by departement code); empty = no filter.
const ZONE_DEPTS = [...ZONE_DEPARTMENTS];
// Le CLI exige --location ; --geoid (bien plus fiable que le texte) est facultatif.
const LINKEDIN_LOCATION = candidate.search.linkedinLocation || REGION_NAME || FRANCE_LOCATION;
const LINKEDIN_GEOID = candidate.search.linkedinGeoId
  || (candidate.search.linkedinLocation || REGION_NAME ? "" : FRANCE_GEOID);

/** sources.enabled (config) : liste vide = toutes les sources actives par défaut. */
export function sourceSelected(name: string, enabled: readonly string[] = candidate.sources.enabled): boolean {
  return !enabled.length || enabled.includes(name);
}
const optStr = (source: string, key: string, fallback = ""): string => {
  const v = sourceOption<unknown>(source, key, fallback);
  return typeof v === "string" ? v : fallback;
};
const optList = (source: string, key: string): string[] => {
  const v = sourceOption<unknown>(source, key, []);
  return Array.isArray(v) ? v.map(String).map((x) => x.trim()).filter(Boolean) : [];
};
/** Option regex : "/…/" (littéral) ou texte brut ; null si absente ou invalide. */
const optRegex = (source: string, key: string): RegExp | null => {
  const raw = optStr(source, key).trim();
  if (!raw) return null;
  const lit = /^\/(.+)\/([a-z]*)$/s.exec(raw);
  try { return lit ? new RegExp(lit[1], lit[2].includes("i") ? lit[2] : lit[2] + "i") : new RegExp(raw, "i"); }
  catch { return null; }
};

export interface Card {
  id: string; title: string; company?: string; location?: string; date?: string;
  url: string; description?: string; source?: string;
  // Ce que les boards affichent déjà sur la carte : le récupérer évite d'aller le
  // chercher dans la fiche, et permet d'écarter un CDD ou une mission AVANT de
  // dépenser une évaluation LLM dessus.
  contract?: string; salary?: string; remote?: string;
  // Carte issue d'une recherche France entière restreinte au télétravail complet : hors
  // la zone configurée, elle n'est gardée que si la fiche prouve le 100 % distant.
  teletravailRecherche?: boolean;
  // L'APEC signale les offres qui ont reçu peu de candidatures. C'est rare et
  // c'est un avantage concret : autant le voir avant de choisir par quoi commencer.
  peuCandidatures?: boolean;
}
// `page` commence à 1. Ne lire que la page 1 de chaque source reviendrait à relire
// sans fin les mêmes résultats : tout ce qui est classé plus bas resterait invisible.
export interface Source { name: string; enabled: () => boolean; search: (query: string, page?: number) => Promise<Card[]>; }

// ---- helpers ----
// inZone() vient de zone.ts : les traits d'union sont facultatifs (« Île-de-France » comme
// « Ile de France »), car une offre de la zone rejetée par le filet de sécurité disparaît
// sans laisser de trace.
export { inZone };
/** @deprecated ancien nom, conservé pour les appelants : inZone(). */
export const inIleDeFrance = inZone;

// Some aggregators occasionally stamp every result with the searched region even
// when the exact title still carries the real city.  Jobijoba did this live for
// "... - Rouen - ...": both its card and JobPosting JSON-LD claimed Paris.  Keep
// this deliberately conservative (large, unambiguous cities outside the zone bounded
// as a title token, zone.ts) so an uncertain location remains reviewable instead of lost.
export function cardInRegion(card: Pick<Card, "location" | "source" | "title">): boolean {
  if (!inZone(card.location)) return false;
  if (card.source !== "jobijoba" || !OUTSIDE_CITY_IN_TITLE) return true;
  const title = (card.title || "").normalize("NFC");
  return !OUTSIDE_CITY_IN_TITLE.test(title);
}

// Filet de la récolte : la zone configurée, ou carte d'une recherche télétravail
// complet France dont le lieu est en France et dont le libellé (s'il existe) ne dit pas
// « hybride » / « partiel ». Un libellé vide (LinkedIn) laisse la fiche trancher.
export function cardInZone(card: Pick<Card, "location" | "source" | "title" | "remote" | "teletravailRecherche">): boolean {
  if (cardInRegion(card)) return true;
  if (card.teletravailRecherche !== true || !lieuEnFrance(card.location)) return false;
  return !(card.remote || "").trim() || isFullRemote({ remote: card.remote });
}
function decodeEntities(s: string): string {
  return (s || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return " "; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return " "; } })
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&rsquo;/gi, "'").replace(/&quot;/gi, '"').replace(/&eacute;/gi, "é").replace(/&agrave;/gi, "à")
    .replace(/[  ]/g, " ").replace(/\s+/g, " ").trim();
}
function stripHtml(s: string): string {
  return decodeEntities((s || "").replace(/<[^>]+>/g, " "));
}
// Beaucoup de boards n'affichent pas une date mais une ancienneté (« il y a 3 jours »,
// « En ligne depuis le 15 juillet 2030 »). Sans conversion, ces offres arrivent SANS
// date, et rien ne peut plus les écarter quand elles sont vieilles : c'est exactement
// comme ça qu'une annonce périmée se retrouve dans le rapport du matin.
const MOIS_FR = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function dateDepuisTexte(s: string, now = new Date()): string {
  const t = (s || "").toLowerCase().trim();
  if (!t) return "";
  // « il y a 3 jours », « il y a 11 heures », « il y a 2 mois »
  const rel = /il y a\s+(\d+)\s*(minute|min|heure|h|jour|j|semaine|mois|an)/.exec(t);
  if (rel) {
    const n = Number(rel[1]);
    const par: Record<string, number> = { minute: 0, min: 0, heure: 0, h: 0, jour: 1, j: 1, semaine: 7, mois: 30, an: 365 };
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() - n * (par[rel[2]] ?? 0));
    return iso(d);
  }
  if (/aujourd|à l'instant|moins d'une heure/.test(t)) return iso(now);
  if (/\bhier\b/.test(t)) { const d = new Date(now); d.setUTCDate(d.getUTCDate() - 1); return iso(d); }
  // « 15 juillet 2030 »
  const abs = /(\d{1,2})\s+([a-zéû]+)\.?\s+(\d{4})/.exec(t);
  if (abs) {
    const m = MOIS_FR.findIndex((x) => x.startsWith(abs[2].slice(0, 4)));
    if (m >= 0) return `${abs[3]}-${String(m + 1).padStart(2, "0")}-${abs[1].padStart(2, "0")}`;
  }
  // Jobijoba and several aggregators omit the year on fresh cards ("14 novembre").
  // Infer the current year, except around New Year where a future-looking month is
  // necessarily from the previous year.
  const sansAnnee = /^(\d{1,2})\s+([a-zéû]+)\.?$/.exec(t);
  if (sansAnnee) {
    const m = MOIS_FR.findIndex((x) => x.startsWith(sansAnnee[2].slice(0, 4)));
    if (m >= 0) {
      let year = now.getUTCFullYear();
      let d = new Date(Date.UTC(year, m, Number(sansAnnee[1])));
      if (d.getTime() > now.getTime() + 36 * 3600_000) d = new Date(Date.UTC(--year, m, Number(sansAnnee[1])));
      return iso(d);
    }
  }
  // « 2030-07-15 » / « 15/07/2030 »
  const isoM = /(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (isoM) return isoM[0];
  const fr = /(\d{2})\/(\d{2})\/(\d{4})/.exec(t);
  if (fr) return `${fr[3]}-${fr[2]}-${fr[1]}`;
  return "";
}

async function timed<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}
async function getJson(url: string, init?: RequestInit): Promise<any | null> {
  try {
    const r = await fetch(url, {
      ...init,
      headers: { "User-Agent": UA, Accept: "application/json", "Accept-Language": "fr-FR,fr;q=0.9", ...(init?.headers || {}) },
      signal: init?.signal || AbortSignal.timeout(15000),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}
async function getHtml(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "fr-FR,fr;q=0.9" },
      signal: AbortSignal.timeout(15000), redirect: "follow",
    });
    if (!r.ok) return null;
    return await r.text();
  } catch { return null; }
}

// ---------- LinkedIn (guest CLI) ----------
export function linkedinCliCommand(args: string[]): string[] {
  // PM2 intentionally has a narrow PATH; reuse the Bun executable that runs this server.
  return [process.execPath, "run", "src/cli.ts", ...args];
}
async function linkedinCli(args: string[]): Promise<any | null> {
  try {
    const proc = Bun.spawn(linkedinCliCommand(args), { cwd: LINKEDIN_CLI, stdout: "pipe", stderr: "pipe" });
    const [out, , code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) return null;
    try { return JSON.parse(out); } catch { return null; }
  } catch { return null; }
}
async function linkedinDetail(id: string): Promise<string> {
  const data = await linkedinCli(["detail", id, "--format", "json"]);
  return data?.description || "";
}
export function linkedinSearchArgs(query: string, page = 1, options: {
  jobage?: number; limit?: number; sort?: "recent" | "relevant"; remoteFrance?: boolean;
} = {}): string[] {
  const zone = options.remoteFrance
    ? ["--location", FRANCE_LOCATION, "--geoid", FRANCE_GEOID, "--remote", "remote"]
    : ["--location", LINKEDIN_LOCATION, ...(LINKEDIN_GEOID ? ["--geoid", LINKEDIN_GEOID] : [])];
  return [
    "search", "--query", query, ...zone,
    "--jobage", String(options.jobage ?? JOBAGE), "--limit", String(options.limit ?? PER_QUERY_LIMIT),
    "--sort", options.sort ?? "relevant",
    "--page", String(page), "--format", "json",
  ];
}
async function searchLinkedin(query: string, page = 1, options: {
  jobage?: number; limit?: number; sort?: "recent" | "relevant"; remoteFrance?: boolean;
} = {}): Promise<Card[]> {
  const data = await linkedinCli(linkedinSearchArgs(query, page, options));
  return ((data?.results ?? []) as Card[]).map((c) => ({ ...c, source: "linkedin" }));
}
const linkedin: Source = {
  name: "linkedin",
  enabled: () => true,
  search: searchLinkedin,
};

// ---------- APEC (official JSON search + normal public-browser fallback) ----------
export function buildApecPublicSearchUrl(query: string, page = 1): string {
  const url = new URL("https://www.apec.fr/candidat/recherche-emploi.html/emploi");
  url.searchParams.set("q", query.trim());
  if (page > 1) url.searchParams.set("page", String(Math.max(0, Math.trunc(page) - 1)));
  return url.toString();
}

export function parseApecPublicSearch(html: string, now = new Date()): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  // The rendered public page exposes one semantic anchor per vacancy. Splitting on
  // anchors keeps every title/company/location/date inside its own card and avoids
  // a cross-card regex accidentally combining neighbouring offers.
  for (const raw of String(html || "").split(/<a\b/i).slice(1)) {
    const close = raw.search(/<\/a>/i);
    if (close < 0) continue;
    const block = raw.slice(0, close);
    const tagEnd = block.indexOf(">");
    if (tagEnd < 0) continue;
    const opening = block.slice(0, tagEnd + 1);
    if (!/\brod-offre-list-card\b/i.test(opening)) continue;
    const route = /href=["']([^"']*detail-offre\/([a-z0-9-]+)[^"']*)["']/i.exec(opening);
    const id = route?.[2] || "";
    if (!id || seen.has(id)) continue;
    const title = stripHtml(/<h2\b[^>]*\brod-offre-list-card-title\b[^>]*>([\s\S]*?)<\/h2>/i.exec(block)?.[1] || "");
    const company = stripHtml(/\brod-offre-list-card-content-company\b[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || "");
    const location = stripHtml(/<p\b[^>]*\brod-offre-list-card-content-location\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || "");
    if (!title || !location) continue;
    seen.add(id);
    const description = stripHtml(/<p\b[^>]*\brod-offre-list-card-description\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || "");
    const tags = [...block.matchAll(/<span\b[^>]*\brod-tags\b[^>]*>([\s\S]*?)<\/span>/gi)]
      .map((match) => stripHtml(match[1])).filter(Boolean);
    const age = [...block.matchAll(/<p\b[^>]*>(\s*(?:Il y a|Aujourd'hui|Aujourd’hui|Hier)[^<]*)<\/p>/gi)]
      .map((match) => stripHtml(match[1])).find(Boolean) || "";
    cards.push({
      id: `apec:${id}`,
      title,
      company,
      location,
      date: dateDepuisTexte(age, now),
      url: `https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/${id}`,
      description: description.slice(0, 6000),
      source: "apec",
      contract: tags.find((tag) => /^(?:CDI|CDD|intérim|alternance|stage|freelance)\b/i.test(tag)) || "",
      salary: tags.find((tag) => /(?:€|\b\d+\s*k\b)/i.test(tag)) || "",
      remote: tags.find((tag) => /télétravail/i.test(tag)) || "",
      peuCandidatures: /peu de candidatures|faible candidature/i.test(block),
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards;
}

type ApecSourceDeps = {
  loadSearch?: typeof loadApecSearch;
  loadPublicHtml?: (url: string) => Promise<string | null>;
};

export function createApecSource(deps: ApecSourceDeps = {}): Source {
  const loadSearch = deps.loadSearch || loadApecSearch;
  const loadPublicHtml = deps.loadPublicHtml || (async (url: string) =>
    (await browserFetchHtml(url, "apec-public-search"))?.html || null);
  return {
    name: "apec",
    enabled: () => true,
    async search(query, page = 1) {
      const data = await loadSearch({
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA, Accept: "application/json", "Accept-Language": "fr-FR,fr;q=0.9" },
      body: JSON.stringify({
        motsCles: query,
        // L'APEC ne filtre pas par région dans cette requête : elle répond pour toute
        // la France, et inZone() coupe ensuite. Sur 25 résultats il n'en
        // restait que 3 ou 4 ; on demande donc plus large pour que la moisson
        // francilienne vaille le trajet.
        pagination: { range: PER_QUERY_LIMIT * 3, startIndex: (page - 1) * PER_QUERY_LIMIT * 3 },
        sorts: [{ type: "DATE", direction: "DESCENDING" }],
      }),
    });
    if (!data) {
      // The direct JSON endpoint currently answers 403 from the VPS, while the
      // ordinary public page succeeds after its automatic device check in the
      // already-running persistent browser. This route neither clicks a challenge
      // nor changes browser identity; it simply waits for the public result cards.
      const html = await loadPublicHtml(buildApecPublicSearchUrl(query, page));
      return html ? parseApecPublicSearch(html) : [];
    }
    const rows: any[] = data?.resultats ?? [];
    return rows.map((o) => {
      // « A négocier », « Selon profil » : ce n'est pas un montant, ne pas l'afficher
      // comme s'il en était un. Mieux vaut rien qu'une fausse précision.
      const paie = String(o.salaireTexte || "").trim();
      const salary = /\d/.test(paie) ? paie : "";
      return {
        id: `apec:${o.numeroOffre}`,
        title: o.intitule || "",
        company: o.nomCommercial || "",
        location: o.lieuTexte || "",
        date: (o.datePublication || o.dateValidation || "").slice(0, 10),
        url: `https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/${o.numeroOffre}`,
        // Le détail de l'APEC est derrière un mur de connexion (403/401, revérifié) :
        // on n'a que ce teaser de 283 caractères, et c'est sur lui que le fit est jugé.
        description: stripHtml(o.texteOffre || "").slice(0, 6000),
        source: "apec",
        salary,
        peuCandidatures: !!o.indicateurFaibleCandidature,
      };
    });
    },
  };
}

const apec = createApecSource();

// ---------- HelloWork (server-rendered HTML) ----------
//
// L'aria-label de chaque carte contient TOUT ce dont on a besoin, écrit en clair pour
// les lecteurs d'écran : « Voir offre de <titre> à <lieu>, chez <entreprise>, pour un
// <contrat>, avec un salaire de <montant>, en temps plein, <télétravail> ». On le lit
// plutôt que de deviner l'entreprise en coupant l'attribut title sur un tiret, ce que
// faisait l'ancienne version (et qui se trompait dès qu'un intitulé contenait « - »).
//
// L'ancienneté (« il y a 3 jours ») est en bas de carte : sans elle, les offres HelloWork
// arriveraient SANS DATE et une annonce périmée ne pourrait pas être écartée.
// t=Complet (facette « Télétravail complet ») + l=France : les cartes rendues portent alors
// « Télétravail complet » dans leur aria-label.
export function buildHelloworkSearchUrl(query: string, page = 1, options: { remoteFrance?: boolean } = {}): string {
  // d=w-000001 → publiée dans le mois ; l= lieu en texte (sources.options.hellowork.location,
  // France par défaut) ; p= page.
  const lieu = encodeURIComponent(options.remoteFrance ? "France" : optStr("hellowork", "location", "France"));
  return `https://www.hellowork.com/fr-fr/emploi/recherche.html?k=${encodeURIComponent(query)}&l=${lieu}&d=w-000001${options.remoteFrance ? "&t=Complet" : ""}${page > 1 ? `&p=${page}` : ""}`;
}

export function parseHelloworkSearch(html: string): Card[] {
    const out: Card[] = [];
    const vus = new Set<string>();
    // Chaque résultat est un <li data-id-storage-target="item"> : découper dessus donne
    // un bloc par offre, donc plus de risque qu'une regex avale le voisin.
    for (const bloc of html.split('data-id-storage-target="item"').slice(1)) {
      const lien = /href="\/fr-fr\/emplois\/(\d+)\.html"/.exec(bloc);
      if (!lien) continue;
      const id = lien[1];
      if (vus.has(id)) continue;
      vus.add(id);
      const aria = decodeEntities(/data-cy="offerTitle"[\s\S]{0,400}?aria-label="([^"]+)"/.exec(bloc)?.[1] || "");
      const titleAttr = decodeEntities(/title="([^"]+)"[\s\S]{0,200}?data-cy="offerTitle"/.exec(bloc)?.[1] || "");
      const am = /Voir offre de\s+(.+?)\s+à\s+([^,]+)(?:,\s*chez\s+([^,]+))?(?:,\s*pour un\s+([^,]+))?(?:,\s*avec un salaire de\s+([^,]+))?/i.exec(aria);
      const title = (am?.[1] || titleAttr.split(" - ")[0] || "").trim();
      if (!title) continue;
      const location = (am?.[2] || "").trim();
      let company = (am?.[3] || "").trim();
      if (!company) {                                   // repli : « Titre - Entreprise »
        const tiret = titleAttr.lastIndexOf(" - ");
        if (tiret > 0) company = titleAttr.slice(tiret + 3).trim();
      }
      const contract = (am?.[4] || decodeEntities(/data-cy="contractCard"[^>]*>\s*([^<]+)</.exec(bloc)?.[1] || "")).trim();
      const salary = (am?.[5] || "").trim();
      // Le badge contractTag a disparu de certaines cartes : l'aria-label finit alors par
      // le télétravail (« …, en temps plein, Télétravail complet »).
      const remote = decodeEntities(/data-cy="contractTag"[^>]*>\s*([^<]+)</.exec(bloc)?.[1] || "").trim()
        || (/,\s*((?:T[ée]l[ée]travail|Pas de t[ée]l[ée]travail)[^,]*)\s*$/i.exec(aria)?.[1] || "").trim();
      const age = /il y a\s+[^<]{1,20}/.exec(bloc.replace(/<[^>]+>/g, " "))?.[0] || "";
      out.push({
        id: `hw:${id}`, title, company, location,
        date: dateDepuisTexte(age),
        url: `https://www.hellowork.com/fr-fr/emplois/${id}.html`, source: "hellowork",
        contract, salary, remote,
      });
      if (out.length >= PER_QUERY_LIMIT) break;
    }
    return out;
}

export async function searchHellowork(query: string, page = 1, options: { remoteFrance?: boolean } = {}, load: FtHtmlLoader = getHtml): Promise<Card[]> {
  try {
    const html = await load(buildHelloworkSearchUrl(query, page, options));
    return html ? parseHelloworkSearch(html) : [];
  } catch { return []; }
}

const hellowork: Source = {
  name: "hellowork",
  enabled: () => true,
  search: (query, page = 1) => searchHellowork(query, page),
};

// ---------- Choisir le service public (emploi public, HTML DSFR) ----------
//
// Le portail officiel de l'emploi public (ex Place de l'emploi public). Aucun des
// autres boards ne couvre ce secteur : les administrations publient ici, pas sur
// LinkedIn.
//
// Le filtre de région n'a aucun effet dans l'URL (testé), donc on récolte le flux
// national trié par date et on laisse inZone() faire le tri : chaque carte
// porte son département, ce qui suffit.
const servicepublic: Source = {
  name: "servicepublic",
  enabled: () => true,
  async search(query, page = 1) {
    const cards: Card[] = [];
    // Le filtre « mot-clés » du portail cherche l'expression entière : « developpeur-
    // php-symfony » ne renvoie rien alors que « symfony » renvoie vingt offres. On
    // réduit donc la requête à son mot le plus distinctif, sinon la source ne sort
    // jamais rien et son silence passerait pour une absence d'offres publiques.
    const q = query.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    // Mots distinctifs à privilégier : sources.options.servicepublic.keywords (ex. les
    // technologies du CV), sinon le dernier mot long de la requête.
    const TECHS = optList("servicepublic", "keywords").map((t) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
    const mot = TECHS.find((t) => q.includes(t)) || q.split(/\s+/).filter((w) => w.length > 3).pop() || q;
    const slug = mot.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    // Deux pages : les résultats sont triés du plus récent au plus ancien, et une
    // seule page (20 offres) ne laisse presque rien après le filtre de zone.
    for (const p of [page * 2 - 1, page * 2]) {
      const url = `https://choisirleservicepublic.gouv.fr/nos-offres/filtres/mot-cles/${encodeURIComponent(slug)}/${p > 1 ? `page/${p}/` : ""}`;
      const html = await getHtml(url);
      if (!html) break;
      for (const bloc of html.split("fr-card--offer").slice(1)) {
        const a = /href="(https:\/\/choisirleservicepublic\.gouv\.fr\/offre-emploi\/[^"]+)"[\s\S]{0,700}?>\s*([^<]{5,160}?)\s*<\/a>/.exec(bloc);
        if (!a) continue;
        const href = a[1];
        const ref = /reference-([\w-]+)\/?$/.exec(href)?.[1] || href;
        const dep = /Localisation\s*:\s*<\/span>\s*([^<]*?)\s*(?:<strong>\(([^)]+)\)<\/strong>)?\s*<\/li>/.exec(bloc);
        const loc = [dep?.[1]?.trim(), dep?.[2]?.trim()].filter(Boolean).join(" ");
        const emp = /Employeur\s*:\s*<\/span>\s*([^<]+?)\s*<\/li>/.exec(bloc);
        const quand = /En ligne depuis le\s*([^<]+?)\s*<\/li>/.exec(bloc);
        cards.push({
          id: `csp:${ref}`,
          title: decodeEntities(a[2]),
          company: decodeEntities(emp?.[1] || "Fonction publique"),
          location: loc,
          date: dateDepuisTexte(quand?.[1] || ""),
          url: href,
          source: "servicepublic",
          contract: "Fonction publique",
        });
        if (cards.length >= PER_QUERY_LIMIT * 2) break;
      }
    }
    return cards;
  },
};

// ---------- Indeed (adapter parked until an authorized feed is available) ----------
const indeed: Source = {
  name: "indeed",
  // Disabled: fr.indeed.com currently serves a Security Check instead of results.
  // Keep the parser ready, but do not bypass that control or pretend an empty/blocked
  // scrape is a live source. Enable only through a normal accessible page or an
  // authorized partner feed.
  enabled: () => false,
  async search(query) {
    const url = `https://fr.indeed.com/jobs?q=${encodeURIComponent(query)}&l=${encodeURIComponent(optStr("indeed", "location", "France"))}&fromage=30&sort=date`;
    const got = await timed(browserFetchHtml(url), 30000, null);
    if (!got?.html) return [];
    const html = got.html;
    const out: Card[] = [];
    const seen = new Set<string>();
    // Indeed embeds cards as <a data-jk="..."> with the title in a nested span.
    const re = /data-jk="([a-f0-9]+)"[\s\S]{0,600}?(?:<span[^>]*title="([^"]+)"|>([^<]{6,90})<\/span>)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      const jk = m[1];
      if (seen.has(jk)) continue;
      seen.add(jk);
      const title = decodeEntities(m[2] || m[3] || "");
      if (!title) continue;
      out.push({
        id: `indeed:${jk}`, title, company: "", location: optStr("indeed", "location", "France"),
        url: `https://fr.indeed.com/viewjob?jk=${jk}`, source: "indeed",
      });
      if (out.length >= PER_QUERY_LIMIT) break;
    }
    return out;
  },
};

// ---------- Talent.com (public, server-rendered French search + JSON-LD detail) ----------
// Talent exposes stable numeric posting ids and exact timestamps on every result
// card. `date=1` is its verified last-24-hours filter; broader/deep scans use the
// same public route with a 30-day window. Detail pages publish the complete
// JobPosting description as JSON-LD, so the scanner never has to grade a teaser.
export function buildTalentSearchUrl(query: string, page = 1, days = 30): string {
  const url = new URL("https://fr.talent.com/jobs");
  url.searchParams.set("k", query.trim());
  // The public service recognizes a city label and returns its surrounding market
  // (sources.options.talent.location, e.g. "Paris"; France by default); the shared
  // zone guard still checks every normalized card before it can enter the scanner.
  url.searchParams.set("l", optStr("talent", "location", "France"));
  url.searchParams.set("date", String(Math.max(1, Math.min(30, Math.trunc(days) || 30))));
  if (page > 1) url.searchParams.set("p", String(Math.max(2, Math.trunc(page) || 2)));
  return url.toString();
}

export function parseTalentSearch(html: string): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const block of String(html || "").split(/<div\s+data-job-id=["']/i).slice(1)) {
    const id = /\bdata-new-id=["'](\d{12,})["']/i.exec(block)?.[1] || "";
    const title = stripHtml(/<h2\b[^>]*class=["'][^"']*JobCard_title__[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i.exec(block)?.[1] || "");
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const dateTime = /<time\b[^>]*class=["'][^"']*JobCard_timeText__[^"']*["'][^>]*\bdateTime=["']([^"']+)["']/i.exec(block)?.[1] || "";
    cards.push({
      id: `talent:${id}`,
      title,
      company: stripHtml(/<span\b[^>]*class=["'][^"']*JobCard_company__[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block)?.[1] || ""),
      location: stripHtml(/<span\b[^>]*class=["'][^"']*JobCard_location__[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block)?.[1] || ""),
      date: dateTime.slice(0, 10),
      url: `https://fr.talent.com/view?id=${id}`,
      // This is deliberately a teaser (<400 chars): `describe()` will fetch the
      // exact public detail and extract its full JobPosting JSON-LD before grading.
      description: stripHtml(/<p\b[^>]*class=["'][^"']*JobCard_snippet__[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || ""),
      source: "talent",
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

export async function searchTalent(query: string, page = 1, days = 30, load: FtHtmlLoader = getHtml): Promise<Card[]> {
  try {
    const html = await load(buildTalentSearchUrl(query, page, days));
    return html ? parseTalentSearch(html) : [];
  } catch { return []; }
}

const talent: Source = { name: "talent", enabled: () => true, search: searchTalent };

// ---------- Free-Work (public Tech/IT API) ----------
// Free-Work mixes freelance assignments and salaried roles. Its public search API
// supports exact region keys (sources.options.freework.locationKey, e.g.
// "fr~ile-de-france~~"; France by default) and explicit contract filters,
// so keep only CDI/CDD at the source instead of downloading the much larger
// freelance surface and trying to infer the status from prose afterwards.
type FreeWorkJsonLoader = (url: string) => Promise<any | null>;

function freeWorkFreshness(days: number): string {
  const bounded = Math.max(1, Math.min(30, Math.trunc(days) || 30));
  if (bounded <= 1) return "less_than_24_hours";
  if (bounded <= 7) return "less_than_7_days";
  if (bounded <= 14) return "less_than_14_days";
  return "less_than_30_days";
}

// France entière en télétravail complet : locationKeys=fr~~~ + remoteMode=full (les
// offres rendues portent alors `remoteMode: "full"`).
const FREEWORK_FRANCE = "fr~~~";

export function buildFreeWorkSearchUrl(query: string, page = 1, days = 30, remoteFrance = false): string {
  const url = new URL("https://www.free-work.com/api/job_postings");
  url.searchParams.set("page", String(Math.max(1, Math.trunc(page) || 1)));
  url.searchParams.set("itemsPerPage", String(PER_QUERY_LIMIT));
  url.searchParams.set("searchKeywords", query.trim());
  url.searchParams.set("locationKeys", remoteFrance ? FREEWORK_FRANCE : optStr("freework", "locationKey", FREEWORK_FRANCE));
  if (remoteFrance) url.searchParams.set("remoteMode", "full");
  // The API accepts a comma-delimited OR list. Repeated parameters mean AND and
  // accidentally return zero jobs for offers that declare only one contract.
  url.searchParams.set("contracts", "permanent,fixed-term");
  url.searchParams.set("publishedSince", freeWorkFreshness(days));
  url.searchParams.set("order", "date");
  return url.toString();
}

function freeWorkPublicUrl(row: any): string {
  const jobSlug = String(row?.job?.slug || "").trim();
  const slug = String(row?.slug || "").trim();
  if (!/^[a-z0-9-]+$/.test(jobSlug) || !/^[a-z0-9-]+$/.test(slug)) return "";
  return `https://www.free-work.com/fr/tech-it/job-mission/${jobSlug}/${slug}`;
}

export function parseFreeWorkSearch(payload: any): Card[] {
  const rows: any[] = Array.isArray(payload?.["hydra:member"]) ? payload["hydra:member"] : [];
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row?.id || "");
    const title = stripHtml(String(row?.title || ""));
    const url = freeWorkPublicUrl(row);
    const contracts: string[] = Array.isArray(row?.contracts) ? row.contracts.map(String) : [];
    // Fail closed if the API ever stops honoring the salaried-contract filter.
    const contract = contracts.includes("permanent") ? "CDI" : contracts.includes("fixed-term") ? "CDD" : "";
    if (!/^\d+$/.test(id) || !title || !url || !contract || seen.has(id)) continue;
    seen.add(id);
    const remote = row?.remoteMode === "full" ? "Télétravail complet"
      : row?.remoteMode === "partial" ? "Télétravail partiel" : "";
    cards.push({
      id: `freework:${id}`,
      title,
      company: stripHtml(String(row?.company?.name || "")),
      location: stripHtml(String(row?.location?.label || row?.location?.shortLabel || "")),
      date: String(row?.publishedAt || row?.createdAt || "").slice(0, 10),
      url,
      source: "freework",
      contract,
      salary: stripHtml(String(row?.annualSalary || "")),
      remote,
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards;
}

async function freeWorkJson(url: string): Promise<any | null> {
  return getJson(url, {
    headers: {
      Accept: "application/ld+json",
      "X-Varnish-Public": "1",
      "X-Jobs-Filtered": "1",
      "X-Requested-With": "XMLHttpRequest",
    },
  });
}

export async function searchFreeWork(query: string, page = 1, days = 30, load: FreeWorkJsonLoader = freeWorkJson, remoteFrance = false): Promise<Card[]> {
  try {
    const payload = await load(buildFreeWorkSearchUrl(query, page, days, remoteFrance));
    return parseFreeWorkSearch(payload);
  } catch { return []; }
}

function freeWorkDetailRoute(raw: string): { jobSlug: string; slug: string; api: string } | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "www.free-work.com" || url.search || url.hash) return null;
    const match = /^\/fr\/tech-it\/job-mission\/([a-z0-9-]+)\/([a-z0-9-]+)\/?$/.exec(url.pathname);
    if (!match) return null;
    return {
      jobSlug: match[1], slug: match[2],
      api: `https://www.free-work.com/api/job_postings/${match[2]}?jobSlug=${match[1]}`,
    };
  } catch { return null; }
}

export async function fetchFreeWorkDescription(raw: string, load: FreeWorkJsonLoader = freeWorkJson): Promise<string> {
  const route = freeWorkDetailRoute(raw);
  if (!route) return "";
  try {
    const job = await load(route.api);
    if (!job || job.published !== true || job.status !== "published"
      || job.slug !== route.slug || job.job?.slug !== route.jobSlug) return "";
    return [job.description, job.candidateProfile, job.companyDescription]
      .map((value) => stripHtml(String(value || ""))).filter(Boolean).join(" ").slice(0, 14000);
  } catch { return ""; }
}

const freework: Source = { name: "freework", enabled: () => true, search: searchFreeWork };

// ---------- Dogfinance (public French finance/IT board, server-rendered Next data) ----------
// The name is finance-oriented, but its public catalogue has a dedicated software
// category and current developer roles from banks/insurers.  Search and detail data
// are serialized server-side: no account, browser automation or private API needed.
function dogfinanceNextData(html: string): any | null {
  const serialized = /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(String(html || ""))?.[1] || "";
  if (!serialized) return null;
  try { return JSON.parse(serialized); } catch { return null; }
}

export function buildDogfinanceSearchUrl(query: string, page = 1): string {
  const url = new URL("https://dogfinance.com/offres");
  url.searchParams.set("search", query.trim());
  if (page > 1) url.searchParams.set("page", String(Math.max(1, Math.trunc(page) || 1)));
  return url.toString();
}

export function parseDogfinanceSearch(html: string): Card[] {
  const rows = dogfinanceNextData(html)?.props?.initialProps?.pageProps?.data?.offres;
  if (!Array.isArray(rows)) return [];
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row?.id || "").trim();
    const title = String(row?.titre || "").trim();
    const path = String(row?.urlSexy || "").trim();
    const company = String(row?.auteur?.nom || "").trim();
    const city = String(row?.ville?.nom || "").trim();
    const department = String(row?.departement?.code || "").trim();
    const region = String(row?.region?.nom || "").trim();
    const published = Number(row?.datePub);
    if (!/^\d+$/.test(id) || !title || !company || !/^\/offre\/[a-z0-9-]+\/[a-z0-9-]+\/?$/i.test(path)
      || !city || (ZONE_DEPTS.length > 0 && !ZONE_DEPTS.includes(department)) || !Number.isFinite(published) || published <= 0 || seen.has(id)) continue;
    seen.add(id);
    cards.push({
      id: `dogfinance:${id}`,
      title,
      company,
      location: `${city} (${department})${region ? ` - ${region}` : ""}`,
      date: new Date(published * 1000).toISOString().slice(0, 10),
      url: `https://dogfinance.com${path.replace(/\/$/, "")}`,
      source: "dogfinance",
      contract: String(row?.contrat || "").trim(),
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

// Surface fixe (sources.options.dogfinance.surfaceQuery, ex. « Développeur ») ; sans
// option, la requête du scanner elle-même.
const DOGFINANCE_SURFACE_QUERY = optStr("dogfinance", "surfaceQuery");
const DOGFINANCE_CACHE_MS = 90_000; // one network read despite several scanner keywords
const dogfinancePageCache = new Map<string, { at: number; promise: Promise<string | null> }>();
let dogfinanceLastSuccessfulFetch = 0;

// `null` means the source has no separate availability proof. Dogfinance can
// distinguish a valid empty Next payload from a network/schema failure, which is
// essential for a niche board where zero jobs in 24 h is normal.
export function sourceHealthSignal(source: string, now = Date.now()): boolean | null {
  // Agences : surface relue une fois par heure, d'où une fenêtre d'une heure.
  if (source in agenceLastSuccessfulFetch) {
    const lastAgence = agenceLastSuccessfulFetch[source];
    return lastAgence ? now - lastAgence <= 60 * 60_000 : false;
  }
  const last = source === "dogfinance" ? dogfinanceLastSuccessfulFetch
    : source === "lesjoiesducode" ? lesJoiesDuCodeLastSuccessfulFetch
    : source === "welovedevs" ? weLoveDevsLastSuccessfulFetch
    : 0;
  return last ? now - last <= 5 * 60_000
    : source === "dogfinance" || source === "lesjoiesducode" || source === "welovedevs" ? false : null;
}

async function loadDogfinancePage(query: string, page: number, load: FtHtmlLoader): Promise<string | null> {
  const url = buildDogfinanceSearchUrl(DOGFINANCE_SURFACE_QUERY || query, page);
  if (load !== getHtml) return load(url);
  const now = Date.now();
  const cached = dogfinancePageCache.get(url);
  if (cached && now - cached.at < DOGFINANCE_CACHE_MS) return cached.promise;
  if (dogfinancePageCache.size > 64) dogfinancePageCache.clear();
  const promise = load(url);
  dogfinancePageCache.set(url, { at: now, promise });
  return promise;
}

export async function searchDogfinance(query: string, page = 1, days = JOBAGE, load: FtHtmlLoader = getHtml): Promise<Card[]> {
  try {
    // Dogfinance's `search` behaves like a strict phrase query. Long scanner
    // phrases miss current roles ("développeur IA" returned two, PHP/API returned
    // zero) while the newest-first "Développeur" surface returns all developer
    // titles. Pull that bounded page once, then apply our stricter local gates.
    const html = await loadDogfinancePage(query, page, load);
    if (!html) return [];
    const rows = dogfinanceNextData(html)?.props?.initialProps?.pageProps?.data?.offres;
    if (!Array.isArray(rows)) return [];
    dogfinanceLastSuccessfulFetch = Date.now();
    const cutoff = Date.now() - Math.max(1, days) * 86400_000;
    return parseDogfinanceSearch(html).filter((card) => {
      const published = Date.parse(`${card.date}T23:59:59Z`);
      return Number.isFinite(published) && published >= cutoff;
    });
  } catch { return []; }
}

function dogfinanceRoute(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.hostname !== "dogfinance.com" || url.search || url.hash
      || !/^\/offre\/[a-z0-9-]+\/[a-z0-9-]+\/?$/i.test(url.pathname)) return null;
    return url.pathname.replace(/\/$/, "");
  } catch { return null; }
}

export async function fetchDogfinanceDescription(raw: string, load: FtHtmlLoader = getHtml): Promise<string> {
  const path = dogfinanceRoute(raw);
  if (!path) return "";
  try {
    const html = await load(`https://dogfinance.com${path}`);
    const job = html ? dogfinanceNextData(html)?.props?.initialProps?.pageProps?.offreSSR : null;
    if (!job || job.status !== 1 || String(job.urlSexy || "").replace(/\/$/, "") !== path) return "";
    return [job.descEntreprise, job.missions, job.profil]
      .map((value) => stripHtml(String(value || ""))).filter(Boolean).join(" ").slice(0, 14000);
  } catch { return ""; }
}

const dogfinance: Source = { name: "dogfinance", enabled: () => true, search: searchDogfinance };

// ---------- Les Joies du Code (French developer-only job board) ----------
// Its public regional catalogues (sources.options.lesjoiesducode.regionPath, e.g.
// "ile-de-france"; the source stays off without it) are server-rendered and each
// exact detail exposes JobPosting metadata plus the declared applicationContact.  The board
// is deliberately queried as a broad developer surface: local scanner gates do
// a better job than repeating four network searches over the same 50 roles.
const LES_JOIES_REGION = optStr("lesjoiesducode", "regionPath").replace(/^\/+|\/+$/g, "");
export function buildLesJoiesDuCodeSearchUrl(page = 1, region = LES_JOIES_REGION): string {
  const safePage = Math.max(1, Math.trunc(page) || 1);
  const base = `https://lesjoiesducode.fr/emplois/${encodeURIComponent(region)}`;
  return safePage === 1 ? base : `${base}/page/${safePage}/`;
}

export function parseLesJoiesDuCodeSearch(html: string, now = new Date()): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const chunk of String(html || "").split(/<div\s+data-jx=["']/i).slice(1)) {
    const id = /^(\d+)["']/.exec(chunk)?.[1] || "";
    if (!id || seen.has(id) || !/\bjob-card\b/i.test(chunk.slice(0, 300))) continue;
    const link = /<a\b(?=[^>]*\bclass=["'][^"']*job-card__link)[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(chunk);
    const url = decodeEntities(link?.[1] || "");
    const title = stripHtml(link?.[2] || "");
    let parsedUrl: URL;
    try { parsedUrl = new URL(url); } catch { continue; }
    if (!title || parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "lesjoiesducode.fr"
      || !/^\/emploi\/[a-z0-9-]+$/i.test(parsedUrl.pathname)) continue;

    const companyLinks = [...chunk.matchAll(/<a\b[^>]*href=["']https:\/\/lesjoiesducode\.fr\/entreprises\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi)];
    const company = companyLinks.map((match) => stripHtml(match[1])).find(Boolean)
      || decodeEntities(/<img\b[^>]*\balt=["']([^"']+)["']/i.exec(chunk)?.[1] || "");
    const factsBlock = /<div\b[^>]*class=["'][^"']*text-sm[^"']*font-inter[^"']*font-medium[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(chunk)?.[1] || "";
    const facts = [...factsBlock.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)]
      .map((match) => stripHtml(match[1])).filter(Boolean);
    // Les cartes du catalogue régional (data-jx-ctx="region") ne nomment que la commune :
    // « Velizy-villacoublay », « Arcueil », « Le Kremlin-Bicêtre », que le filet inZone()
    // jetterait. La page est bornée à la région : on le dit dans
    // le lieu (search.regionName). Les cartes sponsorisées (autres contextes) gardent leur
    // lieu brut et restent soumises au filet.
    const regional = /^\d+["']\s+data-jx-ctx=["']region["']/i.test(chunk);
    const commune = facts[0] || "";
    // Une grande ville explicitement hors zone (« Lyon ») n'est jamais requalifiée.
    const location = commune && regional && REGION_NAME && !inZone(commune)
      && !OUTSIDE_CITY_IN_TITLE?.test(commune.normalize("NFC")) ? `${commune}, ${REGION_NAME}` : commune;
    const contract = facts.slice(1).find((fact) => /^(?:CDI|CDD|Stage|Alternance|Freelance|Intérim|Temps plein)/i.test(fact)) || "";
    const remote = facts.slice(1).find((fact) => /télétravail|hybride|remote|sur site/i.test(fact)) || "";
    const dateText = stripHtml(/<span\b[^>]*>\s*((?:il y a|aujourd|hier)[\s\S]{0,40}?)<\/span>/i.exec(chunk)?.[1] || "");
    const teaser = stripHtml(/<p\b[^>]*class=["'][^"']*line-clamp-2[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(chunk)?.[1] || "");
    const technologies = [...chunk.matchAll(/<span\b[^>]*class=["'][^"']*rounded-full[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)]
      .map((match) => stripHtml(match[1])).filter(Boolean);
    const salary = stripHtml(/<span\b[^>]*class=["'][^"']*font-bold\s+text-lg[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(chunk)?.[1] || "");
    if (!company || !location || !inZone(location)) continue;
    seen.add(id);
    cards.push({
      id: `lesjoiesducode:${id}`, title, company, location,
      date: dateDepuisTexte(dateText, now), url: parsedUrl.href,
      description: [teaser, technologies.join(", ")].filter(Boolean).join("\n"),
      source: "lesjoiesducode", contract, remote, salary,
    });
  }
  return cards;
}

const LES_JOIES_CACHE_MS = 90_000;
const lesJoiesPageCache = new Map<number, { at: number; promise: Promise<string | null> }>();
let lesJoiesDuCodeLastSuccessfulFetch = 0;

async function loadLesJoiesPage(page: number, load: FtHtmlLoader): Promise<string | null> {
  const url = buildLesJoiesDuCodeSearchUrl(page);
  if (load !== getHtml) return load(url);
  const now = Date.now();
  const cached = lesJoiesPageCache.get(page);
  if (cached && now - cached.at < LES_JOIES_CACHE_MS) return cached.promise;
  const promise = load(url);
  lesJoiesPageCache.set(page, { at: now, promise });
  return promise;
}

export async function searchLesJoiesDuCode(
  _query: string,
  page = 1,
  days = JOBAGE,
  load: FtHtmlLoader = getHtml,
): Promise<Card[]> {
  try {
    // The archive is sponsor-rotated rather than strictly chronological.  The
    // express lane therefore reads all three bounded pages; the hourly deep scan
    // still reads only its requested page.  The shared cache makes four express
    // keywords cost three requests total, not twelve.
    const pages = days <= 1 ? [1, 2, 3] : [Math.max(1, Math.trunc(page) || 1)];
    const htmlPages = await Promise.all(pages.map((current) => loadLesJoiesPage(current, load)));
    const validPages = htmlPages.filter((html): html is string => !!html && /data-jx-ctx=["'](?:region|city|techno)["']/i.test(html));
    if (!validPages.length) return [];
    lesJoiesDuCodeLastSuccessfulFetch = Date.now();
    const cutoff = Date.now() - Math.max(1, days) * 86400_000;
    const cards = new Map<string, Card>();
    for (const html of validPages) {
      for (const card of parseLesJoiesDuCodeSearch(html)) {
        const published = Date.parse(`${card.date}T23:59:59Z`);
        if (Number.isFinite(published) && published >= cutoff) cards.set(card.id, card);
      }
    }
    return [...cards.values()];
  } catch { return []; }
}

const lesjoiesducode: Source = { name: "lesjoiesducode", enabled: () => !!LES_JOIES_REGION, search: searchLesJoiesDuCode };

// ---------- WeLoveDevs (public developer-only search + exact native apply page) ----------
// The public search page server-renders its Algolia result in a normal script tag.
// Query and pagination are official URL state (`query`, `page`); no private search
// credential or browser scraping is needed. Each hit includes the full description,
// compensation, remote policy and canonical public detail slug.
// Facette Algolia rendue côté serveur : refinementList[details.remotePolicy.frequency][0]=
// fullTime (les offres rendues sont alors toutes `fullTime`).
export function buildWeLoveDevsSearchUrl(query: string, page = 1, remoteFrance = false): string {
  const url = new URL("https://welovedevs.com/fr/app/jobs");
  url.searchParams.set("query", query.trim());
  if (remoteFrance) url.searchParams.set("refinementList[details.remotePolicy.frequency][0]", "fullTime");
  if (page > 1) url.searchParams.set("page", String(Math.max(2, Math.trunc(page) || 2)));
  return url.toString();
}

function weLoveDevsInitialResults(html: string): any | null {
  const marker = 'window[Symbol.for("InstantSearchInitialResults")] = ';
  const start = String(html || "").indexOf(marker);
  if (start < 0) return null;
  const end = html.indexOf("</script>", start);
  if (end < 0) return null;
  const serialized = html.slice(start + marker.length, end).trim().replace(/;$/, "");
  try { return JSON.parse(serialized)?.public_jobs || null; }
  catch { return null; }
}

function weLoveDevsContract(types: unknown): string {
  const labels: Record<string, string> = {
    permanent: "CDI", fixed_term: "CDD", "fixed-term": "CDD",
    apprenticeship: "Alternance", internship: "Stage", contractor: "Freelance",
  };
  return (Array.isArray(types) ? types : []).map(String).map((value) => labels[value] || value).join(", ");
}

function weLoveDevsSalary(value: any): string {
  const min = Number(value?.min), max = Number(value?.max);
  if (!Number.isFinite(min) && !Number.isFinite(max)) return "";
  const range = Number.isFinite(min) && Number.isFinite(max) && min !== max ? `${min}\u2013${max}` : String(Number.isFinite(min) ? min : max);
  const currency = String(value?.currency || "\u20ac");
  const recurrence = /year|an/i.test(String(value?.recurrence || "")) ? " / an"
    : /month|mois/i.test(String(value?.recurrence || "")) ? " / mois" : "";
  return `${range} k${currency}${recurrence}`;
}

function weLoveDevsRemote(value: any): string {
  const frequency = String(value?.frequency || "");
  const days = Number(value?.daysPerWeek);
  if (/full|remote/i.test(frequency) && !/hybrid/i.test(frequency)) return "T\u00e9l\u00e9travail complet";
  if (/hybrid/i.test(frequency)) return `Hybride${Number.isFinite(days) && days > 0 ? ` \u00b7 ${days} j/sem.` : ""}`;
  if (/office|onsite|on_site/i.test(frequency)) return "Sur site";
  return "";
}

export function parseWeLoveDevsSearch(html: string, remoteFrance = false): Card[] {
  const payload = weLoveDevsInitialResults(html);
  const result = Array.isArray(payload?.results) ? payload.results[0] : null;
  const rows: any[] = Array.isArray(result?.hits) ? result.hits : [];
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row?.id || row?.objectID || "").trim();
    const slug = String(row?.seoAlias || "").trim();
    const title = stripHtml(String(row?.title || ""));
    const company = stripHtml(String(row?.smallCompany?.companyName || ""));
    const locations: string[] = Array.isArray(row?.formattedPlaces) ? row.formattedPlaces.map((value: unknown) => stripHtml(String(value))) : [];
    // Recherche télétravail complet : n'importe quel lieu explicitement en France, et
    // seulement si la politique de l'offre elle-même est le 100 % distant.
    const fullRemote = weLoveDevsRemote(row?.details?.remotePolicy) === "T\u00e9l\u00e9travail complet";
    const location = locations.find(inZone)
      || (remoteFrance && fullRemote ? locations.find((place) => /,\s*France$/i.test(place)) || "" : "");
    const published = Number(row?.publishDate);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id) || !/^[a-z0-9-]+$/.test(slug)
      || !title || !company || !location || row?.status !== "JOB_PUBLISHED"
      || !Number.isFinite(published) || published <= 0 || seen.has(id)) continue;
    seen.add(id);
    const skills = (Array.isArray(row?.skillsList) ? row.skillsList : [])
      .map((skill: any) => stripHtml(String(skill?.name || ""))).filter(Boolean);
    cards.push({
      id: `welovedevs:${id}`, title, company, location,
      date: new Date(published).toISOString().slice(0, 10),
      url: `https://welovedevs.com/fr/app/job/${slug}`,
      description: [stripHtml(String(row?.mdDescription || row?.descriptionPreview || "")), skills.join(", ")].filter(Boolean).join("\n"),
      source: "welovedevs",
      contract: weLoveDevsContract(row?.contractTypes),
      salary: weLoveDevsSalary(row?.details?.salary),
      remote: weLoveDevsRemote(row?.details?.remotePolicy),
      ...(remoteFrance ? { teletravailRecherche: true } : {}),
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards;
}

let weLoveDevsLastSuccessfulFetch = 0;

export async function searchWeLoveDevs(
  query: string,
  page = 1,
  _days = JOBAGE,
  load: FtHtmlLoader = getHtml,
  remoteFrance = false,
): Promise<Card[]> {
  try {
    const html = await load(buildWeLoveDevsSearchUrl(query, page, remoteFrance));
    const payload = html ? weLoveDevsInitialResults(html) : null;
    if (!payload || !Array.isArray(payload.results)) return [];
    weLoveDevsLastSuccessfulFetch = Date.now();
    return parseWeLoveDevsSearch(html!, remoteFrance);
  } catch { return []; }
}

const welovedevs: Source = { name: "welovedevs", enabled: () => true, search: searchWeLoveDevs };

// ---------- Jobijoba (public French aggregator, server-rendered cards) ----------
// Jobijoba exposes exact stable posting pages with JobPosting JSON-LD. Its outbound
// redirect can require a human CAPTCHA, so discovery keeps the canonical Jobijoba
// detail page; the application agent then resolves the official employer route.
function jobijobaQuerySlug(query: string): string {
  return query.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .trim().replace(/\s+/g, "+");
}

// Zone : sources.options.jobijoba.where (ex. « Ile-de-france ») + whereType (« region »,
// « city »…) ; sans option, la France entière.
export function buildJobijobaSearchUrl(query: string, page = 1): string {
  const slug = jobijobaQuerySlug(query);
  const where = optStr("jobijoba", "where");
  if (page <= 1) return `https://www.jobijoba.com/fr/emploi/${encodeURIComponent(slug)}${where ? `/${encodeURIComponent(where)}` : ""}`;
  const empty = { company: [] as string[], sector: [] as string[], jobtitle: [] as string[], unknown: [] as string[] };
  const whats = { ...empty, unknown: [query.trim()] };
  const whatUrls = { ...empty, unknown: [slug] };
  const url = new URL("https://www.jobijoba.com/fr/ajax_pagination");
  for (const [key, value] of Object.entries({
    whats: JSON.stringify(whats), whatUrls: JSON.stringify(whatUrls),
    where, where_type: where ? optStr("jobijoba", "whereType", "region") : "", perimeter: "", period: "",
    contract_type: "", remote_work_type: "", page: String(Math.max(2, Math.trunc(page) || 2)),
    editor_id: "54", clean: "1", category: "job",
  })) url.searchParams.set(key, value);
  return url.toString();
}

function jobijobaSpanFeature(block: string, icon: string): string {
  const re = new RegExp(`<span\\s+class=["'][^"']*feature[^"']*["'][^>]*>[\\s\\S]{0,260}?class=["'][^"']*${icon}[^"']*["'][^>]*>[\\s\\S]{0,180}?<span[^>]*>([\\s\\S]*?)<\\/span>\\s*<\\/span>`, "i");
  return stripHtml(re.exec(block)?.[1] || "");
}

function jobijobaDivFeature(block: string, icon: string): string {
  const re = new RegExp(`<div\\s+class=["'][^"']*feature[^"']*["'][^>]*>[\\s\\S]{0,220}?class=["'][^"']*${icon}[^"']*["'][^>]*>[\\s\\S]{0,100}?<\\/span>\\s*([\\s\\S]*?)<\\/div>`, "i");
  return stripHtml(re.exec(block)?.[1] || "");
}

export function parseJobijobaSearch(html: string, now = new Date()): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const block of String(html || "").split(/<div\s+class=["']offer["']/i).slice(1)) {
    const id = /^\s+data-id=["']ad_([a-f0-9]{16,})["']/i.exec(block)?.[1] || "";
    const link = /class=["'][^"']*permalink-link[^"']*["'][^>]*href=["']https:\/\/www\.jobijoba\.com\/fr\/annonce\/(\d+)\/([a-f0-9]{16,})["']/i.exec(block);
    // Sponsored cards without an exact public detail route are intentionally skipped.
    if (!id || !link || link[2] !== id || seen.has(id)) continue;
    const title = stripHtml(/<h3\b[^>]*class=["'][^"']*offer-header-title[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i.exec(block)?.[1] || "");
    if (!title) continue;
    seen.add(id);
    const published = stripHtml(/class=["'][^"']*publication_date[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block)?.[1] || "");
    cards.push({
      id: `jobijoba:${id}`,
      title,
      company: jobijobaSpanFeature(block, "icon-apartment"),
      location: jobijobaSpanFeature(block, "icon-map-marker"),
      date: dateDepuisTexte(published, now),
      url: `https://www.jobijoba.com/fr/annonce/${link[1]}/${id}`,
      source: "jobijoba",
      contract: jobijobaSpanFeature(block, "icon-register"),
      salary: jobijobaDivFeature(block, "icon-banknot"),
      remote: jobijobaDivFeature(block, "icon-home"),
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards;
}

export async function searchJobijoba(query: string, page = 1, load: FtHtmlLoader = getHtml): Promise<Card[]> {
  try {
    const html = await load(buildJobijobaSearchUrl(query, page));
    return html ? parseJobijobaSearch(html) : [];
  } catch { return []; }
}

const jobijoba: Source = { name: "jobijoba", enabled: () => true, search: searchJobijoba };

// ---------- Meteojob (public server-rendered state) ----------
// Meteojob embeds the complete normalized search response in a JSON script. This
// gives us the description and profile requirements without opening every card.
export function buildMeteojobSearchUrl(query: string, page = 1): string {
  const url = new URL("https://www.meteojob.com/jobs");
  url.searchParams.set("what", query);
  const where = optStr("meteojob", "where");          // ex. « Île-de-France » ; vide = France
  if (where) url.searchParams.set("where", where);
  if (page > 1) url.searchParams.set("page", String(Math.max(1, Math.trunc(page) || 1)));
  return url.toString();
}

function meteojobSalary(value: any): string {
  const from = Number(value?.from);
  const to = Number(value?.to);
  const yearly = /ANNUM|YEAR/i.test(String(value?.period || ""));
  if (!yearly || (!Number.isFinite(from) && !Number.isFinite(to))) return "";
  const format = (amount: number) => Number.isInteger(amount / 1000) ? String(amount / 1000) : (amount / 1000).toFixed(1);
  if (from > 0 && to > 0 && from !== to) return `${format(from)} - ${format(to)} k€ / an`;
  const only = from > 0 ? from : to;
  return only > 0 ? `${format(only)} k€ / an` : "";
}

export function parseMeteojobSearch(html: string): Card[] {
  const serialized = /<script\b[^>]*id=["']candidate-front-state["'][^>]*>([\s\S]*?)<\/script>/i.exec(String(html || ""))?.[1] || "";
  if (!serialized) return [];
  let rows: any[] = [];
  try {
    const state = JSON.parse(serialized);
    rows = Array.isArray(state?.["app:search:offers"]?.content) ? state["app:search:offers"].content : [];
  } catch { return []; }
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row?.id || "").trim();
    const title = String(row?.title || row?.mainJob?.label || "").trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const description = [stripHtml(String(row?.description || "")), stripHtml(String(row?.profileDescription || ""))]
      .filter(Boolean).join(" ").slice(0, 12000);
    cards.push({
      id: `meteojob:${id}`,
      title,
      company: String(row?.recruiter || row?.company?.name || row?.publisher || "").trim(),
      location: String(row?.locality || row?.locations?.[0]?.name || "").trim(),
      date: String(row?.publicationDate || row?.lastModification || "").slice(0, 10),
      url: `https://www.meteojob.com/jobs/${encodeURIComponent(id)}`,
      source: "meteojob",
      description,
      contract: (Array.isArray(row?.contractTypes) ? row.contractTypes : []).join(", ")
        || String(row?.labels?.contractTypeList?.[0]?.value || ""),
      salary: meteojobSalary(row?.salary),
      remote: String(row?.labels?.telework?.value || "").trim(),
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

export async function searchMeteojob(query: string, page = 1, load: FtHtmlLoader = getHtml): Promise<Card[]> {
  try {
    const html = await load(buildMeteojobSearchUrl(query, page));
    return html ? parseMeteojobSearch(html) : [];
  } catch { return []; }
}

const meteojob: Source = { name: "meteojob", enabled: () => true, search: searchMeteojob };

// ---------- LesJeudis (specialist IT board, server-rendered cards) ----------
export function buildLesJeudisSearchUrl(query: string, page = 1): string {
  const normalized = query.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const category = /\bia\b|intelligence artificielle/.test(normalized)
    ? "intelligence-artificielle"
    : /full[ -]?stack/.test(normalized)
      ? "developpeur-full-stack"
      : /node|php|symfony|backend|back-end/.test(normalized)
        ? "developpeur-backend"
        : "developpement";
  const region = optStr("lesjeudis", "regionPath").replace(/^\/+|\/+$/g, "");  // ex. « ile-de-france »
  const url = new URL(`https://lesjeudis.com/emploi/${category}${region ? `/${encodeURIComponent(region)}` : ""}`);
  if (page > 1) url.searchParams.set("page", String(Math.max(1, Math.trunc(page) || 1)));
  return url.toString();
}

function lesJeudisMarker(block: string, marker: string): string {
  const expression = new RegExp(`class=["'][^"']*${marker}[^"']*["'][\\s\\S]*?<\\/svg>\\s*([^<]+)<\\/span>`, "i");
  return stripHtml(expression.exec(block)?.[1] || "");
}

export function parseLesJeudisSearch(html: string, now = new Date()): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const block of String(html || "").split(/<div\s+class=["']group relative flex flex-col sm:flex-row items-stretch/i).slice(1)) {
    const slug = /href=["']\/offers\/([^"'?#]+)["']/i.exec(block)?.[1] || "";
    const title = stripHtml(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(block)?.[1] || "");
    const company = stripHtml(/<h3\b[^>]*>[\s\S]*?<\/h3>\s*<div\b[^>]*>([\s\S]*?)<\/div>/i.exec(block)?.[1] || "");
    if (!slug || !title || seen.has(slug)) continue;
    seen.add(slug);
    const published = stripHtml(/Publi[ée]e?(?:\s*<!--[\s\S]*?-->)?\s*([\s\S]{1,80}?)<\/div>/i.exec(block)?.[1] || "");
    cards.push({
      id: `lesjeudis:${slug}`,
      title,
      company,
      location: lesJeudisMarker(block, "lucide-map-pin"),
      date: dateDepuisTexte(published, now),
      url: `https://lesjeudis.com/offers/${encodeURIComponent(slug)}`,
      source: "lesjeudis",
      contract: lesJeudisMarker(block, "lucide-briefcase"),
      remote: lesJeudisMarker(block, "lucide-wifi"),
    });
    if (cards.length >= PER_QUERY_LIMIT) break;
  }
  return cards;
}

export async function searchLesJeudis(query: string, page = 1, load: FtHtmlLoader = getHtml): Promise<Card[]> {
  try {
    const html = await load(buildLesJeudisSearchUrl(query, page));
    return html ? parseLesJeudisSearch(html) : [];
  } catch { return []; }
}

const lesjeudis: Source = { name: "lesjeudis", enabled: () => true, search: searchLesJeudis };

// ---------- Welcome to the Jungle (public read-only API) ----------
const WTTJ_API = "https://api.welcometothejungle.com/api/v3/public/jobs";
// Zone WTTJ : sources.options.wttj.location (l'objet « locations » que le site envoie
// lui-même, ex. {label, state, country, external_id, latitude, longitude, country_code}),
// algoliaStates (facettes offices.state de la voie express) et regionLabel (ajouté au lieu
// des cartes, search.regionName par défaut). Sans option : France entière.
const WTTJ_LOCATION = sourceOption<Record<string, unknown> | null>("wttj", "location", null);
const WTTJ_ALGOLIA_STATES = optList("wttj", "algoliaStates");
const WTTJ_REGION = WTTJ_LOCATION || WTTJ_ALGOLIA_STATES.length ? optStr("wttj", "regionLabel", REGION_NAME) : "";

export function buildWttjJobsUrl(query: string, page = 1): string {
  const url = new URL(WTTJ_API);
  url.searchParams.set("job_title", query);
  url.searchParams.set("page", String(Math.max(1, Math.trunc(page) || 1)));
  if (WTTJ_LOCATION && typeof WTTJ_LOCATION === "object") url.searchParams.set("locations", JSON.stringify([WTTJ_LOCATION]));
  return url.toString();
}

const WTTJ_CONTRACTS: Record<string, string> = {
  full_time: "CDI",
  temporary: "CDD",
  internship: "Stage",
  apprenticeship: "Alternance",
  freelance: "Freelance",
};
const WTTJ_REMOTE: Record<string, string> = {
  fulltime: "Télétravail total",
  full_time: "Télétravail total",
  partial: "Télétravail partiel",
  ponctual: "Télétravail ponctuel",
  occasional: "Télétravail ponctuel",
  none: "Pas de télétravail",
};

function wttjSalary(job: any): string {
  const rawMin = Number(job?.salary_min ?? job?.salary_minimum);
  const rawMax = Number(job?.salary_max ?? job?.salary_maximum);
  const min = Number.isFinite(rawMin) && rawMin > 0 ? rawMin : Number.NaN;
  const max = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : Number.NaN;
  if (!Number.isFinite(min) && !Number.isFinite(max)) return "";
  const period = String(job?.salary_period || "");
  const yearly = period === "yearly";
  const currency = job?.salary_currency === "EUR" ? "€" : String(job?.salary_currency || "");
  const amount = (value: number) => String(yearly ? value / 1000 : value).replace(/\.0+$/, "");
  const values = Number.isFinite(min) && Number.isFinite(max)
    ? `${amount(min)} - ${amount(max)}`
    : amount(Number.isFinite(min) ? min : max);
  const unit = yearly ? ` k${currency} / an` : period === "daily" ? ` ${currency} / jour` : ` ${currency}`;
  return `${values}${unit}`.trim();
}

export function normalizeWttjJob(job: any, region = WTTJ_REGION): Card | null {
  const reference = String(job?.reference || job?.wk_reference || "").trim();
  const title = String(job?.name || "").trim();
  const jobSlug = String(job?.slug || "").trim();
  const companySlug = String(job?.organization?.website_organization?.slug || job?.organization?.slug || "").trim();
  if (!reference || !title || !jobSlug || !companySlug) return null;
  const offices = Array.isArray(job?.offices) && job.offices.length ? job.offices : job?.office ? [job.office] : [];
  const cities = [...new Set(offices.map((office: any) => String(office?.city || "").trim()).filter(Boolean))];
  // La région n'est ajoutée que pour la recherche de zone. Une offre de la recherche
  // télétravail France ne doit pas devenir « Lyon, <région> » et passer le filet de zone.
  const location = [...cities, region].filter(Boolean).join(", ");
  const contract = String(job?.contract_type || "").toLowerCase();
  const remote = String(job?.remote || "").toLowerCase();
  return {
    id: `wttj:${reference}`,
    title,
    company: String(job?.organization?.name || "").trim(),
    location,
    date: String(job?.published_at || "").slice(0, 10),
    url: `https://www.welcometothejungle.com/fr/companies/${encodeURIComponent(companySlug)}/jobs/${encodeURIComponent(jobSlug)}`,
    source: "wttj",
    contract: WTTJ_CONTRACTS[contract] || String(job?.contract_type || ""),
    salary: wttjSalary(job),
    remote: WTTJ_REMOTE[remote] || String(job?.remote || ""),
  };
}

const WTTJ_MAX_PAGES = 3;
const WTTJ_REQUEST_TIMEOUT_MS = 12000;
type WttjLoader = (url: string, signal?: AbortSignal) => Promise<any | null>;

export async function fetchWttjDescription(
  postingUrl: string,
  load: WttjLoader = (url, signal) => getJson(url, { signal }),
  timeoutMs = WTTJ_REQUEST_TIMEOUT_MS,
): Promise<string> {
  try {
    const path = new URL(postingUrl).pathname.split("/").filter(Boolean);
    const companies = path.indexOf("companies");
    const jobs = path.indexOf("jobs");
    if (companies < 0 || jobs < 0 || !path[companies + 1] || !path[jobs + 1]) return "";
    const detailUrl = `https://api.welcometothejungle.com/api/v1/organizations/${encodeURIComponent(path[companies + 1])}/jobs/${encodeURIComponent(path[jobs + 1])}`;
    const payload = await loadWttjPage(detailUrl, load, timeoutMs);
    return [payload?.job?.description, payload?.job?.profile]
      .map((part) => stripHtml(String(part || "")))
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 6000);
  } catch { return ""; }
}

async function loadWttjPage(url: string, load: WttjLoader, timeoutMs: number): Promise<any | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    return await Promise.race([load(url, controller.signal), timeout]);
  } catch { return null; }
  finally { if (timer) clearTimeout(timer); }
}

export async function searchWttjJobs(
  query: string,
  page = 1,
  load: WttjLoader = (url, signal) => getJson(url, { signal }),
  timeoutMs = WTTJ_REQUEST_TIMEOUT_MS,
): Promise<Card[]> {
  // Source pages are batches, like servicepublic's two-page batches. Advancing
  // by one API page reread 2/3 of the surface batch on scanner page 2 and left
  // deeper results unreachable. Keep the same three-request budget, no overlap.
  const firstPage = (Math.max(1, Math.trunc(page) || 1) - 1) * WTTJ_MAX_PAGES + 1;
  try {
    const first = await loadWttjPage(buildWttjJobsUrl(query, firstPage), load, timeoutMs);
    if (!first || !Array.isArray(first.data)) return [];
    const reportedLast = Number(first.metadata?.page_count);
    const lastPage = Math.min(
      firstPage + WTTJ_MAX_PAGES - 1,
      Number.isFinite(reportedLast) ? Math.max(firstPage, Math.trunc(reportedLast)) : firstPage,
    );
    const remainingPages = Array.from({ length: lastPage - firstPage }, (_, index) => firstPage + index + 1);
    const remaining = await Promise.all(
      remainingPages.map(async (nextPage) => {
        const payload = await loadWttjPage(buildWttjJobsUrl(query, nextPage), load, timeoutMs);
        return Array.isArray(payload?.data) ? payload.data : [];
      }),
    );
    const seen = new Set<string>();
    const cards: Card[] = [];
    for (const raw of [first.data, ...remaining].flat()) {
      const card = normalizeWttjJob(raw);
      if (!card || seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
      // Keep all unique results from the already bounded fetched pages.
    }
    return cards;
  } catch { return []; }
}

const wttj: Source = {
  name: "wttj",
  enabled: () => true,
  search: searchWttjJobs,
};

// The anonymous WTTJ front-end ships a search-only Algolia key and uses this
// public index itself. The regular v3 endpoint ranks by relevance; that can bury
// a job published minutes ago. The express lane reads one bounded public-index
// page, then retains only the last 36 hours locally. No account, cookie or write.
const WTTJ_ALGOLIA_URL = "https://csekhvms53-dsn.algolia.net/1/indexes/*/queries?x-algolia-agent=Algolia%20for%20JavaScript%20(4.26.0)%3B%20Browser&search_origin=jobs_search_client";
const WTTJ_ALGOLIA_APP_ID = "CSEKHVMS53";
const WTTJ_ALGOLIA_SEARCH_KEY = "4bd8f6215d0cc52b26430765769e65a0"; // public search-only key embedded in the anonymous site
const WTTJ_FRESH_WINDOW_MS = 36 * 3600 * 1000;
const WTTJ_FRESH_ATTRIBUTES = [
  "slug", "name", "language", "published_at", "reference", "organization",
  "contract_type", "salary_currency", "salary_minimum", "salary_maximum",
  "salary_period", "office", "offices", "remote",
];

// France entière en télétravail complet : facettes remote:fulltime + offices.country_code:FR
// (les offres rendues sont alors toutes `remote: "fulltime"`).
export function buildWttjFreshSearchRequest(query: string, remoteFrance = false): { url: string; init: RequestInit } {
  const params = new URLSearchParams({
    query,
    hitsPerPage: "100",
    page: "0",
    facetFilters: JSON.stringify(remoteFrance
      ? [["remote:fulltime"], ["offices.country_code:FR"], ["language:fr"]]
      : [...(WTTJ_ALGOLIA_STATES.length ? [WTTJ_ALGOLIA_STATES.map((state) => `offices.state:${state}`)] : []), ["language:fr"]]),
    attributesToRetrieve: JSON.stringify(WTTJ_FRESH_ATTRIBUTES),
  });
  return {
    url: WTTJ_ALGOLIA_URL,
    init: {
      method: "POST",
      headers: {
        "x-algolia-application-id": WTTJ_ALGOLIA_APP_ID,
        "x-algolia-api-key": WTTJ_ALGOLIA_SEARCH_KEY,
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://www.welcometothejungle.com",
        referer: "https://www.welcometothejungle.com/",
      },
      body: JSON.stringify({ requests: [{ indexName: "wk_cms_jobs_production", params: params.toString() }] }),
    },
  };
}

type WttjFreshLoader = (url: string, init: RequestInit) => Promise<any | null>;
export async function searchWttjFreshJobs(query: string, options: {
  load?: WttjFreshLoader;
  now?: Date;
  timeoutMs?: number;
  remoteFrance?: boolean;
  windowMs?: number;
} = {}): Promise<Card[]> {
  const remoteFrance = options.remoteFrance === true;
  const request = buildWttjFreshSearchRequest(query, remoteFrance);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const load = options.load || (async (url: string, init: RequestInit) => {
    try {
      const response = await fetch(url, init);
      return response.ok ? await response.json() : null;
    } catch { return null; }
  });
  try {
    const payload = await Promise.race([
      load(request.url, { ...request.init, signal: controller.signal }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, options.timeoutMs ?? 12000);
      }),
    ]);
    const hits = payload?.results?.[0]?.hits;
    if (!Array.isArray(hits)) return [];
    const now = (options.now || new Date()).getTime();
    const cutoff = now - (options.windowMs ?? WTTJ_FRESH_WINDOW_MS);
    const seen = new Set<string>();
    const cards: Card[] = [];
    for (const hit of hits) {
      const published = Date.parse(String(hit?.published_at || ""));
      const offices = Array.isArray(hit?.offices) && hit.offices.length ? hit.offices : hit?.office ? [hit.office] : [];
      const rawLocation = offices.map((office: any) => [office?.city, office?.district, office?.state].filter(Boolean).join(" ")).join(" ");
      if (!Number.isFinite(published) || published < cutoff || published > now + 3600_000) continue;
      if (remoteFrance ? String(hit?.remote || "") !== "fulltime" : !inZone(rawLocation)) continue;
      const base = normalizeWttjJob(hit, remoteFrance && !inZone(rawLocation) ? "France" : WTTJ_REGION);
      const card = base && remoteFrance ? { ...base, teletravailRecherche: true } : base;
      if (!card || seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
    return cards;
  } catch { return []; }
  finally { if (timer) clearTimeout(timer); }
}

// ---------- France Travail (OAuth API + public search fallback) ----------
//
// The partner API is the richest route, but it is useful only when OAuth
// credentials have been provisioned.  The public candidate search is also
// server-rendered and deliberately includes partner offers (APEC, HelloWork,
// etc.).  Keeping it as a fallback means a missing secret no longer removes an
// entire source from the scanner.
// FT_CLIENT_ID/FT_CLIENT_SECRET (noms historiques) ou FRANCE_TRAVAIL_CLIENT_ID/_SECRET.
const FT_ID = process.env.FT_CLIENT_ID || process.env.FRANCE_TRAVAIL_CLIENT_ID || "";
const FT_SECRET = process.env.FT_CLIENT_SECRET || process.env.FRANCE_TRAVAIL_CLIENT_SECRET || "";
let ftToken: { value: string; exp: number } | null = null;
async function ftAccessToken(): Promise<string> {
  if (ftToken && ftToken.exp > Date.now() + 30000) return ftToken.value;
  try {
    const body = new URLSearchParams({
      grant_type: "client_credentials", client_id: FT_ID, client_secret: FT_SECRET,
      scope: "api_offresdemploiv2 o2dsoffre",
    });
    const r = await fetch("https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=%2Fpartenaire", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(), signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return "";
    const j: any = await r.json();
    ftToken = { value: j.access_token, exp: Date.now() + (j.expires_in || 1200) * 1000 };
    return ftToken.value;
  } catch { return ""; }
}

type FtHtmlLoader = (url: string) => Promise<string | null>;
type FtJsonLoader = (url: string) => Promise<any | null>;

export function buildFranceTravailPublicSearchUrl(query: string, page = 1): string {
  const safePage = Math.max(1, Math.trunc(page) || 1);
  const start = (safePage - 1) * PER_QUERY_LIMIT;
  // sources.options.francetravail.lieux : code de lieu du site (« 11R » = région
  // Île-de-France, « 75D » = département…) ; vide = France entière.
  const lieux = optStr("francetravail", "lieux");
  const params = new URLSearchParams({
    motsCles: query,
    ...(lieux ? { lieux } : {}),
    offresPartenaires: "true",    // includes APEC and the other syndicated boards
    range: `${start}-${start + PER_QUERY_LIMIT - 1}`,
    rayon: "10",
    tri: "1",                     // newest first
  });
  return `https://candidat.francetravail.fr/offres/recherche?${params}`;
}

export function parseFranceTravailPublicSearch(html: string): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const chunk of String(html || "").split(/<li\s+data-id-offre="/i).slice(1)) {
    const block = chunk.split(/<\/li>/i, 1)[0] || "";
    const id = /^([A-Z0-9-]+)"/i.exec(chunk)?.[1] || "";
    if (!id || seen.has(id)) continue;

    const title = stripHtml(/class="media-heading-title"[^>]*>([\s\S]*?)<\/span>/i.exec(block)?.[1] || "");
    if (!title) continue;
    const subtext = /<p[^>]*class="subtext"[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || "";
    const location = stripHtml(/<span[^>]*>([\s\S]*?)<\/span>/i.exec(subtext)?.[1] || "");
    const company = stripHtml(subtext.replace(/<span[\s\S]*?<\/span>/i, "")).replace(/\s*-\s*$/, "").trim();
    const description = stripHtml(/<p[^>]*class="description"[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || "");
    const contract = stripHtml(/<p[^>]*class="contrat visible-xs[^\"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || "");
    const published = stripHtml(/<p[^>]*class="date"[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || "");

    seen.add(id);
    cards.push({
      id: `ft:${id}`,
      title,
      company,
      location,
      date: dateDepuisTexte(published),
      url: `https://candidat.francetravail.fr/offres/recherche/detail/${id}`,
      description: description.slice(0, 6000),
      source: "francetravail",
      contract,
    });
  }
  return cards;
}

export async function searchFranceTravailPublic(
  query: string,
  page = 1,
  load: FtHtmlLoader = getHtml,
): Promise<Card[]> {
  try {
    const html = await load(buildFranceTravailPublicSearchUrl(query, page));
    return html ? parseFranceTravailPublicSearch(html) : [];
  } catch { return []; }
}

export async function fetchFranceTravailDescription(
  postingUrl: string,
  load: FtJsonLoader = getJson,
): Promise<string> {
  const id = /francetravail\.fr\/offres\/recherche\/detail\/([A-Z0-9-]+)/i.exec(postingUrl)?.[1] || "";
  if (!id) return "";
  try {
    const payload = await load(`https://candidat.francetravail.fr/api-descriptifoffre/offre/${encodeURIComponent(id)}`);
    return stripHtml(String(payload?.descriptif || "")).slice(0, 14000);
  } catch { return ""; }
}

const francetravail: Source = {
  name: "francetravail",
  enabled: () => true,
  async search(query, page = 1) {
    if (FT_ID && FT_SECRET) {
      const token = await ftAccessToken();
      if (token) {
        const start = (Math.max(1, Math.trunc(page) || 1) - 1) * PER_QUERY_LIMIT;
        // Contrats acceptés (search.contracts) → codes France Travail ; zone → départements.
        const accepte = candidate.search.contracts;
        const typeContrat = [accepte.cdi && "CDI", accepte.cdd && "CDD", accepte.interim && "MIS"].filter(Boolean).join(",");
        const params = new URLSearchParams({
          motsCles: query,
          ...(ZONE_DEPTS.length ? { departement: ZONE_DEPTS.join(",") } : {}),
          ...(typeContrat ? { typeContrat } : {}),
          publieeDepuis: "31", sort: "1", range: `${start}-${start + PER_QUERY_LIMIT - 1}`,
        });
        try {
          const r = await fetch(`https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search?${params}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
            signal: AbortSignal.timeout(15000),
          });
          if (r.status === 204) return [];
          if (r.ok) {
            const j: any = await r.json();
            const rows: any[] = j?.resultats ?? [];
            return rows.map((o) => ({
              id: `ft:${o.id}`,
              title: o.intitule || "",
              company: o.entreprise?.nom || "",
              location: o.lieuTravail?.libelle || "",
              date: (o.dateCreation || "").slice(0, 10),
              url: o.origineOffre?.urlOrigine || `https://candidat.francetravail.fr/offres/recherche/detail/${o.id}`,
              description: stripHtml(o.description || "").slice(0, 6000),
              source: "francetravail",
            }));
          }
        } catch { /* fall through to the public route */ }
      }
    }
    return searchFranceTravailPublic(query, page);
  },
};

// ---------- Agences d'intérim et ESN ----------
// L'intérim n'a de sens que pour le métier visé : chaque agence est interrogée sur sa rubrique
// informatique quand elle en a une, toujours avec UN mot-clé de métier
// (sources.options.agencies.query, ex. « developpeur »), et les cartes dont l'intitulé ne
// nomme pas ce métier (agencies.titlePattern / titleExclusions) sont jetées dès la récolte
// (les filtres du scanner s'appliquent ensuite comme pour n'importe quel board).
// Sans agencies.query, les trois agences restent éteintes : une surface « tout l'intérim »
// ramènerait toute l'industrie et la logistique. Zones : randstad.zones, adecco.states.
// Routes publiques, lisibles sans cookie ni défi anti-robot :
//   randstad  https://www.randstad.fr/emploi/q-developpeur/<zone>/ — page serveur dont le JSON
//             `window.__ROUTE_DATA__` contient les résultats (agences Randstad ET Randstad
//             Professional, ex-Expectra). Le « secteur » Randstad est celui du CLIENT (un
//             poste de développeur peut être classé « secteur public »), d'où le mot-clé plus
//             le filtre d'intitulé plutôt que la rubrique « système d'information ».
//   adecco    POST https://www.adecco.com/api/data/jobs/summarized — l'API JSON publique de la
//             page de recherche, filtres StateName (départements, option adecco.states) et
//             ParentIndustryId:(L) « Informatique - Technologie de l'information ».
//   akkodis   même plateforme (groupe Adecco), ESN d'ingénierie et d'informatique.
// Non branchés : Manpower (défi Cloudflare « Just a moment »), Expectra (redirige vers
// randstadprofessional.fr, déjà couvert par randstad.fr), Synergie (aucune route de recherche
// publique trouvée sans JavaScript), Randstad Digital (site vitrine sans offres).
// Comme Dogfinance, ces surfaces sont fixes : une requête « développeur » par agence et par
// heure (cache), quelle que soit la requête du scanner, pour ne pas multiplier le trafic.

// Métier visé dans l'intitulé (agencies.titlePattern) ; titleExclusions écarte les faux amis
// (« business developer », développement commercial : ce n'est pas du code).
const AGENCE_QUERY = optStr("agencies", "query").trim();
const AGENCE_TITRE = optRegex("agencies", "titlePattern");
const AGENCE_EXCLU = optRegex("agencies", "titleExclusions");
export function titreDeveloppeurAgence(title: string): boolean {
  return (!AGENCE_TITRE || AGENCE_TITRE.test(title)) && !(AGENCE_EXCLU && AGENCE_EXCLU.test(title));
}
const agenceQuerySlug = (q: string) => q.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const AGENCE_CACHE_MS = 55 * 60_000;
const agenceLastSuccessfulFetch: Record<string, number> = { randstad: 0, adecco: 0, akkodis: 0 };
const agenceCache = new Map<string, { at: number; promise: Promise<Card[] | null> }>();
// Une surface fixe n'est relue qu'une fois par heure ; un échec (null) n'est pas mis en cache.
function cachedAgence(name: string, run: () => Promise<Card[] | null>): Promise<Card[] | null> {
  const now = Date.now();
  const hit = agenceCache.get(name);
  if (hit && now - hit.at < AGENCE_CACHE_MS) return hit.promise;
  const promise = run().then((cards) => {
    if (cards === null) agenceCache.delete(name);
    else agenceLastSuccessfulFetch[name] = Date.now();
    return cards;
  });
  agenceCache.set(name, { at: now, promise });
  return promise;
}
const titleCase = (s: string) => String(s || "").toLowerCase().replace(/(^|[\s'’(-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).trim();

// Lit un objet JSON littéral assigné dans une page (`window.X = {...};`), chaînes comprises.
export function extractAssignedJson(html: string, marker: string): any | null {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const start = html.indexOf("{", at);
  if (start < 0) return null;
  let depth = 0, inString = false, escaped = false;
  for (let k = start; k < html.length; k++) {
    const ch = html[k];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try { return JSON.parse(html.slice(start, k + 1)); } catch { return null; }
    }
  }
  return null;
}

// Randstad : sources.options.randstad.zones = segments de lieu du site (« paris » est une
// recherche autour de Paris, petite couronne comprise ; la grande couronne se demande par
// département : « seine-et-marne », « yvelines »…). Sans zone : la France entière.
const RANDSTAD_ZONES_CONFIG = optList("randstad", "zones");
export const RANDSTAD_ZONES = RANDSTAD_ZONES_CONFIG.length ? RANDSTAD_ZONES_CONFIG : [""];
export function buildRandstadSearchUrl(zone: string, page = 1, query = AGENCE_QUERY): string {
  const safePage = Math.max(1, Math.trunc(page) || 1);
  const zonePath = zone ? `${encodeURIComponent(zone)}/` : "";
  return `https://www.randstad.fr/emploi/q-${agenceQuerySlug(query)}/${zonePath}${safePage > 1 ? `page-${safePage}/` : ""}`;
}
export function parseRandstadSearch(html: string): Card[] | null {
  const data = extractAssignedJson(String(html || ""), "window.__ROUTE_DATA__");
  const hits = data?.searchResults?.hits?.hits;
  if (!Array.isArray(hits)) return null;
  const cards: Card[] = [];
  for (const hit of hits) {
    const job = hit?._source || {};
    const id = String(job.JobId || hit?._id || "").trim();
    const title = String(job.JobInformation?.Title || job.BlueXJobData?.Title || "").replace(/\s+/g, " ").trim();
    if (!id || !title || !titreDeveloppeurAgence(title)) continue;
    const city = String(job.JobLocation?.City || "").trim();
    const postcode = String(job.JobLocation?.Postcode || "").trim();
    const dept = /^\d{5}$/.test(postcode) ? postcode.slice(0, 2) : "";
    const path = /"url":"(\/emploi\/[^"]+\/)"/.exec(String(job.dataLayerJobClick || ""))?.[1]
      || (job.BlueXSanitized?.Title && job.BlueXSanitized?.City
        ? `/emploi/${job.BlueXSanitized.Title}_${job.BlueXSanitized.City}_${id.toLowerCase()}/` : "");
    if (!path) continue;
    const min = Number(job.Salary?.SalaryMin || 0);
    const max = Number(job.Salary?.SalaryMax || 0);
    cards.push({
      id: `randstad:${id}`,
      title,
      company: titleCase(job.JobIdentity?.CompanyName || job.BlueXJobData?.CompanyName || "Randstad"),
      location: city ? (dept ? `${city} (${dept})` : city) : "",
      date: String(job.JobDates?.DateCreated || "").slice(0, 10),
      url: `https://www.randstad.fr${path}`,
      source: "randstad",
      contract: String(job.JobInformation?.JobType || "").trim(),
      salary: min > 0 ? `${min}${max > min ? ` - ${max}` : ""} € ${String(job.Salary?.CompensationType || "").trim()}`.trim() : "",
    });
  }
  return cards;
}
export async function searchRandstad(_query: string, page = 1, load: FtHtmlLoader = getHtml): Promise<Card[]> {
  if (page > 1) return [];   // surface fixe : la page 1 de chaque zone suffit pour un seul métier
  const run = async (): Promise<Card[] | null> => {
    const seen = new Set<string>();
    const out: Card[] = [];
    let ok = false;
    for (const zone of RANDSTAD_ZONES) {
      const html = await load(buildRandstadSearchUrl(zone));
      const cards = html ? parseRandstadSearch(html) : null;
      if (!cards) continue;
      ok = true;
      for (const card of cards) if (!seen.has(card.id)) { seen.add(card.id); out.push(card); }
      if (load === getHtml) await new Promise((r) => setTimeout(r, 1500));
    }
    return ok ? out : null;
  };
  try {
    const cards = load === getHtml ? await cachedAgence("randstad", run) : await run();
    return cards || [];
  } catch { return []; }
}
const randstad: Source = { name: "randstad", enabled: () => !!AGENCE_QUERY, search: (query, page) => searchRandstad(query, page) };

// Adecco et Akkodis : même API JSON (plateforme du groupe Adecco). La recherche plein texte
// « q » et les filtres « fq » sont ceux que la page publique envoie elle-même.
interface AdeccoGroupSite {
  name: "adecco" | "akkodis"; host: string; siteName: string; brand: string; lang: string;
  company: string; filters: string[];
  publicUrl: (job: any) => string;
}
// sources.options.adecco.states : départements tels que le site les écrit (« Paris »,
// « Hauts-De-Seine »…), partagés par Akkodis ; vide = France entière.
const ADECCO_STATES = optList("adecco", "states");
const ZONE_STATES = ADECCO_STATES.length ? [`StateName:(${ADECCO_STATES.join(" OR ")})`] : [];
export const ADECCO_GROUP_SITES: Record<"adecco" | "akkodis", AdeccoGroupSite> = {
  adecco: {
    name: "adecco", host: "https://www.adecco.com", siteName: "AdeccoFR", brand: "adecco", lang: "fr-FR", company: "Adecco",
    // Rubrique « Informatique - Technologie de l'information » (ParentIndustryId L).
    filters: [...ZONE_STATES, "ParentIndustryId:(L)"],
    publicUrl: (job) => `https://www.adecco.com/fr-fr/offres-emploi/${encodeURIComponent(String(job.jobId))}`,
  },
  akkodis: {
    name: "akkodis", host: "https://www.akkodis.com", siteName: "akkodis", brand: "akkodis", lang: "fr", company: "Akkodis",
    // ESN entièrement informatique/ingénierie : pas de rubrique à filtrer, le mot-clé suffit.
    filters: [...ZONE_STATES],
    // Aucune page d'offre publique stable n'a été trouvée (les routes /careers/… rendent 404) :
    // la page officielle de l'offre est celle de candidature Akkodis, qui porte l'identifiant.
    publicUrl: (job) => String(job.applyUri || "").replace(/^https:\/\/akkodis4\.my\.salesforce-sites\.com\/jobboard\?/, "https://application.akkodis.com/jobboard/?"),
  },
};
export function buildAdeccoGroupSearchRequest(site: AdeccoGroupSite, range = 0, query = AGENCE_QUERY): { url: string; init: RequestInit } {
  const queryString = `&q=${encodeURIComponent(query)}${site.filters.map((filter) => `&fq=${filter}`).join("")}`;
  return {
    url: `${site.host}/api/data/jobs/summarized`,
    init: {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        queryString, filtersToDisplay: "", selectedFilters: "", baseSearchQuery: "", range: Math.max(0, Math.trunc(range) || 0),
        siteName: site.siteName, brand: site.brand, countryCookie: "FR", langCookie: site.lang,
      }),
    },
  };
}
const CONTRAT_AGENCE = /cdi|cdd|int[ée]rim|temporaire|alternance|apprenti|stage|free[\s-]?lance|ind[ée]pendant|portage|vacation|lib[ée]ral/i;
export function parseAdeccoGroupSearch(payload: any, site: AdeccoGroupSite): Card[] | null {
  const rows = payload?.jobs;
  if (!Array.isArray(rows)) return null;
  const cards: Card[] = [];
  for (const job of rows) {
    const id = String(job?.jobId || "").trim();
    const title = String(job?.jobTitle || "").replace(/\s+/g, " ").trim();
    if (!id || !title || !titreDeveloppeurAgence(title)) continue;
    const url = site.publicUrl(job);
    if (!/^https:\/\//.test(url)) continue;
    const city = titleCase(String(job?.cityName || "")).replace(/^St\s+/i, "Saint-");
    const state = String(job?.stateName || "").trim();
    const location = city && state ? `${city}, ${state}` : String(job?.jobLocation || "").trim();
    const contract = [job?.employmentTypeTitle, job?.contractTypeTitle, job?.jobType]
      .map((value) => String(value || "").trim()).find((value) => CONTRAT_AGENCE.test(value)) || "";
    const min = Number(job?.minsalary || 0), max = Number(job?.maxsalary || 0);
    const scale = String(job?.salaryTimeScale || "").trim();
    cards.push({
      id: `${site.name}:${id}`,
      title,
      company: site.company,
      location,
      date: String(job?.postedDate || job?.jobCreationDate || "").slice(0, 10),
      url,
      source: site.name,
      contract,
      salary: min > 0 ? `${min}${max > min ? ` - ${max}` : ""} €${scale ? ` / ${scale.toLowerCase()}` : ""}` : "",
      remote: job?.isRemote === true ? "Télétravail" : "",
    });
  }
  return cards;
}
type AgenceJsonLoader = (url: string, init: RequestInit) => Promise<any | null>;
const agenceJson: AgenceJsonLoader = (url, init) => getJson(url, init);
export async function searchAdeccoGroup(
  name: "adecco" | "akkodis", _query = "", page = 1, load: AgenceJsonLoader = agenceJson,
): Promise<Card[]> {
  if (page > 1) return [];
  const site = ADECCO_GROUP_SITES[name];
  const run = async (): Promise<Card[] | null> => {
    const out: Card[] = [];
    let range = 0;
    // Au plus 3 pages de 10 : une région compte peu d'offres « développeur » en agence.
    for (let pageIndex = 0; pageIndex < 3; pageIndex++) {
      const { url, init } = buildAdeccoGroupSearchRequest(site, range);
      const payload = await load(url, init);
      const cards = parseAdeccoGroupSearch(payload, site);
      if (!cards) return pageIndex === 0 ? null : out;
      out.push(...cards);
      const total = Number(payload?.pagination?.total || 0);
      const next = Number(payload?.pagination?.nextRange || 0);
      if (!next || next <= range || next >= total) break;
      range = next;
    }
    return out;
  };
  try {
    const cards = load === agenceJson ? await cachedAgence(name, run) : await run();
    return cards || [];
  } catch { return []; }
}
export async function fetchAdeccoGroupDescription(card: Pick<Card, "id" | "source">, load: (url: string) => Promise<any | null> = (url) => getJson(url)): Promise<string> {
  const site = ADECCO_GROUP_SITES[card.source as "adecco" | "akkodis"];
  const id = String(card.id || "").replace(/^[a-z]+:/, "");
  if (!site || !id) return "";
  try {
    const job = await load(`${site.host}/api/data/jobs/job-description-details/${encodeURIComponent(id)}/${site.brand}/FR/${site.lang}/job-details`);
    return stripHtml(String(job?.jobDescription || "")).slice(0, 14000);
  } catch { return ""; }
}
const adecco: Source = { name: "adecco", enabled: () => !!AGENCE_QUERY, search: (query, page) => searchAdeccoGroup("adecco", query, page) };
const akkodis: Source = { name: "akkodis", enabled: () => !!AGENCE_QUERY, search: (query, page) => searchAdeccoGroup("akkodis", query, page) };

// ---------- registry ----------
const atsSources = createAtsSources();
const freshLeverSource = atsSources.find((source) => source.name === "lever");
export const SOURCES: Source[] = [linkedin, apec, hellowork, servicepublic, indeed, talent, freework, dogfinance, lesjoiesducode, welovedevs, jobijoba, meteojob, lesjeudis, wttj, francetravail, randstad, adecco, akkodis, ...atsSources];
export const enabledSources = () => SOURCES.filter((s) => s.enabled() && sourceSelected(s.name));
const sourceOn = (name: string) => sourceSelected(name) && (SOURCES.find((s) => s.name === name)?.enabled() ?? true);

// Harvest every enabled source for one query, concurrently. Zone-filter + dedupe
// by id. A source that throws/times out contributes nothing (never breaks the run).
export async function harvest(query: string, page = 1): Promise<Record<string, { count: number; cards: Card[] }>> {
  const results = await Promise.all(
    enabledSources().map(async (s) => {
      try {
        const cards = (await timed(s.search(query, page), 40000, [])).filter((c) => c && c.id && c.url && cardInRegion(c));
        return [s.name, cards] as const;
      } catch { return [s.name, [] as Card[]] as const; }
    }),
  );
  const out: Record<string, { count: number; cards: Card[] }> = {};
  for (const [name, cards] of results) out[name] = { count: cards.length, cards };
  return out;
}

// LinkedIn half of the express lane: jobs from the last 24 hours, newest first.
// Kept separate from SOURCES so the two-minute cadence cannot multiply traffic to
// every board.
export async function harvestFreshLinkedin(query: string): Promise<Record<string, { count: number; cards: Card[] }>> {
  if (!sourceOn("linkedin")) return {};
  try {
    const cards = (await timed(searchLinkedin(query, 1, { jobage: 1, limit: 20, sort: "recent" }), 40000, []))
      .filter((c) => c && c.id && c.url && cardInRegion(c));
    return { linkedin: { count: cards.length, cards } };
  } catch {
    return { linkedin: { count: 0, cards: [] } };
  }
}

// Fast public lane used every two minutes. France Travail covers its partner
// surface; WTTJ, Talent, Free-Work, Dogfinance, Les Joies du Code, WeLoveDevs, Meteojob,
// LesJeudis and Jobijoba add direct public listings.
// The remaining broad/tenant sources stay on the larger hourly scan.
export async function harvestFreshSources(query: string, deps: {
  linkedin?: (query: string) => Promise<Record<string, { count: number; cards: Card[] }>>;
  franceTravail?: (query: string, page?: number) => Promise<Card[]>;
  wttj?: (query: string) => Promise<Card[]>;
  meteojob?: (query: string, page?: number) => Promise<Card[]>;
  lesjeudis?: (query: string, page?: number) => Promise<Card[]>;
  jobijoba?: (query: string, page?: number) => Promise<Card[]>;
  talent?: (query: string, page?: number, days?: number) => Promise<Card[]>;
  freework?: (query: string, page?: number, days?: number) => Promise<Card[]>;
  dogfinance?: (query: string, page?: number, days?: number) => Promise<Card[]>;
  lesjoiesducode?: (query: string, page?: number, days?: number) => Promise<Card[]>;
  welovedevs?: (query: string, page?: number, days?: number) => Promise<Card[]>;
  lever?: (query: string, page?: number) => Promise<Card[]>;
} = {}): Promise<Record<string, { count: number; cards: Card[] }>> {
  // Une source désactivée (sources.enabled, ou option de zone manquante) ne coûte rien.
  const lane = (name: string, run: () => Promise<Card[]>, ms = 20000): Promise<Card[]> =>
    sourceOn(name) ? timed(run(), ms, [] as Card[]) : Promise.resolve([] as Card[]);
  const [linkedinResult, franceTravailCards, wttjCards, meteojobCards, lesjeudisCards, jobijobaCards, talentCards, freeworkCards, dogfinanceCards, lesJoiesCards, weLoveDevsCards, leverCards] = await Promise.all([
    sourceOn("linkedin") ? (deps.linkedin || harvestFreshLinkedin)(query) : Promise.resolve({}),
    lane("francetravail", () => (deps.franceTravail || searchFranceTravailPublic)(query, 1)),
    lane("wttj", () => (deps.wttj || searchWttjFreshJobs)(query), 15000),
    lane("meteojob", () => (deps.meteojob || searchMeteojob)(query, 1)),
    lane("lesjeudis", () => (deps.lesjeudis || searchLesJeudis)(query, 1)),
    lane("jobijoba", () => (deps.jobijoba || searchJobijoba)(query, 1)),
    lane("talent", () => (deps.talent || searchTalent)(query, 1, 1)),
    lane("freework", () => (deps.freework || searchFreeWork)(query, 1, 1)),
    lane("dogfinance", () => (deps.dogfinance || searchDogfinance)(query, 1, 1)),
    lane("lesjoiesducode", () => (deps.lesjoiesducode || searchLesJoiesDuCode)(query, 1, 1)),
    lane("welovedevs", () => (deps.welovedevs || searchWeLoveDevs)(query, 1, 1)),
    lane("lever", () => deps.lever
      ? deps.lever(query, 1)
      : freshLeverSource ? freshLeverSource.search(query, 1) : Promise.resolve([] as Card[])),
  ]);
  const cards = franceTravailCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshWttj = wttjCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshMeteojob = meteojobCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshLesJeudis = lesjeudisCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshJobijoba = jobijobaCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshTalent = talentCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshFreeWork = freeworkCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshDogfinance = dogfinanceCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshLesJoies = lesJoiesCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshWeLoveDevs = weLoveDevsCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  const freshLever = leverCards
    .filter((card) => card && card.id && card.url && cardInRegion(card));
  return {
    ...linkedinResult,
    francetravail: { count: cards.length, cards },
    wttj: { count: freshWttj.length, cards: freshWttj },
    meteojob: { count: freshMeteojob.length, cards: freshMeteojob },
    lesjeudis: { count: freshLesJeudis.length, cards: freshLesJeudis },
    jobijoba: { count: freshJobijoba.length, cards: freshJobijoba },
    talent: { count: freshTalent.length, cards: freshTalent },
    freework: { count: freshFreeWork.length, cards: freshFreeWork },
    dogfinance: { count: freshDogfinance.length, cards: freshDogfinance },
    lesjoiesducode: { count: freshLesJoies.length, cards: freshLesJoies },
    welovedevs: { count: freshWeLoveDevs.length, cards: freshWeLoveDevs },
    lever: { count: freshLever.length, cards: freshLever },
  };
}

// Recherches France entière restreintes au télétravail complet
// (search.fullRemoteAnywhereInFrance ; rien n'est récolté quand l'option est désactivée).
// Seulement les boards dont le filtre public est vérifiable :
//   linkedin   geoId 105015875 (France) + f_WT=2 — déclaratif, la fiche tranche
//   wttj       Algolia remote:fulltime + offices.country_code:FR
//   freework   locationKeys=fr~~~ + remoteMode=full
//   welovedevs refinementList[details.remotePolicy.frequency]=fullTime
//   hellowork  l=France + t=Complet (récolte complète seulement)
// Écartés faute de filtre vérifiable : France Travail (aucun filtre télétravail public),
// Meteojob et LesJeudis (paramètres ignorés), Jobijoba (site en 503), APEC, Les Joies du
// Code (page /emplois/remote : une seule offre). Les résultats sont fusionnés sous le nom
// du board : pas de nouvelle « source » qui déclencherait l'alarme de source muette.
export async function harvestRemoteFrance(query: string, options: { fresh?: boolean } = {}, deps: {
  linkedin?: (query: string) => Promise<Card[]>;
  wttj?: (query: string) => Promise<Card[]>;
  freework?: (query: string) => Promise<Card[]>;
  welovedevs?: (query: string) => Promise<Card[]>;
  hellowork?: (query: string) => Promise<Card[]>;
} = {}): Promise<Record<string, { count: number; cards: Card[] }>> {
  if (!candidate.search.fullRemoteAnywhereInFrance) return {};
  const fresh = options.fresh === true;
  const days = fresh ? 1 : JOBAGE;
  const tasks: Array<[string, () => Promise<Card[]>]> = [
    ["linkedin", () => (deps.linkedin || ((q) => searchLinkedin(q, 1, fresh
      ? { jobage: 1, limit: 20, sort: "recent", remoteFrance: true }
      : { remoteFrance: true })))(query)],
    ["wttj", () => (deps.wttj || ((q) => searchWttjFreshJobs(q, { remoteFrance: true, windowMs: fresh ? WTTJ_FRESH_WINDOW_MS : days * 86400_000 })))(query)],
    ["freework", () => (deps.freework || ((q) => searchFreeWork(q, 1, days, freeWorkJson, true)))(query)],
    ["welovedevs", () => (deps.welovedevs || ((q) => searchWeLoveDevs(q, 1, days, getHtml, true)))(query)],
  ];
  if (!fresh) tasks.push(["hellowork", () => (deps.hellowork || ((q) => searchHellowork(q, 1, { remoteFrance: true })))(query)]);
  const results = await Promise.all(tasks.filter(([name]) => sourceSelected(name)).map(async ([name, run]) => {
    try {
      const cards = (await timed(run(), 40000, [] as Card[]))
        .map((card) => card ? { ...card, teletravailRecherche: true } : card)
        .filter((card) => card && card.id && card.url && cardInZone(card));
      return [name, cards] as const;
    } catch { return [name, [] as Card[]] as const; }
  }));
  const out: Record<string, { count: number; cards: Card[] }> = {};
  for (const [name, cards] of results) out[name] = { count: cards.length, cards };
  return out;
}

// Sources whose public posting page can be fetched for the full JD. APEC is not
// here: its detail page is behind a login wall and fetching it yields a shell.
// France Travail has a dedicated public JSON detail route handled in describe().
// randstad : la fiche publique porte un JSON-LD JobPosting complet.
const URL_FETCHABLE = new Set(["hellowork", "servicepublic", "lesjeudis", "lesjoiesducode", "welovedevs", "jobijoba", "talent", "randstad"]);

// Date de publication lue sur la PAGE de l'annonce. La plupart des sites d'emploi
// exposent un bloc JSON-LD `JobPosting` avec `datePosted` : c'est la donnée officielle,
// celle que Google Jobs consomme, et elle est bien plus fiable qu'un « il y a 3 jours »
// arrondi. Sert à combler les annonces récoltées avant que les adaptateurs ne sachent
// lire une date, et celles dont la carte n'en portait pas.
export async function fetchDatePubliee(url: string): Promise<string> {
  if (!url) return "";
  const html = await getHtml(url);
  if (!html) return "";
  const ld = /"datePosted"\s*:\s*"([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(html);
  if (ld) return ld[1];
  const hw = /datePublicationOffre"\s*:\s*"(\d{4})(\d{2})(\d{2})"/.exec(html);
  if (hw) return `${hw[1]}-${hw[2]}-${hw[3]}`;
  const meta = /property="og:published_time"\s+content="([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(html);
  if (meta) return meta[1];
  const enLigne = /En ligne depuis le\s*([^<]{5,30})/.exec(html);
  if (enLigne) return dateDepuisTexte(enLigne[1]);
  return "";
}

// L'annonce est-elle encore ouverte ?
//
// Une offre pourvue reste dans le radar jusqu'à ses 45 jours, et chaque clic dessus est
// du temps perdu doublé d'une déception. Mais se tromper coûte plus cher encore :
// écarter une offre vivante la fait disparaître sans que personne ne s'en aperçoive.
// D'où la règle : on ne conclut QUE sur une preuve, et l'indécision est une réponse
// valable (`null`), jamais une condamnation.
//
// Ce que chaque board sait dire, vérifié en réel :
//   linkedin      son API invité répond 404 sur une offre retirée, 200 sinon. Fiable.
//   hellowork     410 sur une offre retirée.
//   apec          répond 200 même sur un numéro inexistant (page rendue en JS) :
//                 INDÉCIDABLE, on ne juge pas.
//   autres        404/410, ou une mention explicite dans la page.
const OFFRE_FERMEE =
  /(?:offre|annonce|poste)[^.]{0,40}(?:pourvue?|cl[oô]tur[ée]e?|expir[ée]e?|n'est plus (?:disponible|d'actualité)|a été retirée)|cette offre n'existe plus|no longer (?:available|accepting)|this (?:job|position) (?:is closed|has been filled)|recrutement (?:clos|terminé)/i;

// Version de la règle de clôture. Un verdict « annonce clôturée » posé par une version plus
// ancienne est revérifié une fois (scanner.ts/verifierLiens).
export const CLOTURE_REGLE = 2;

// Seul le texte LU par un visiteur prouve une clôture : certains boards (Jobijoba) portent
// sur TOUTES leurs pages un commentaire JavaScript « // pub sur la page d'offre expirée ».
// stripHtml retire les balises mais garde le contenu des <script> : scripts, styles,
// commentaires HTML, <noscript> et <template> sont donc retirés avant la recherche.
export function texteVisible(html: string): string {
  return stripHtml((html || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " "));
}

type PublicFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export async function verifierOffreFranceTravail(
  url: string,
  load: PublicFetch = fetch,
): Promise<{ vivante: boolean | null; motif: string }> {
  const id = /candidat\.francetravail\.fr\/offres\/recherche\/detail\/([A-Z0-9-]+)/i.exec(url)?.[1] || "";
  if (!id) return { vivante: null, motif: "" };
  try {
    // La page HTML contient sur TOUTES les offres le texte d'aide « signaler une
    // offre déjà pourvue ». Le regex générique le prenait pour le statut de l'annonce
    // et a masqué toutes les offres France Travail. Leur API de détail exacte est la
    // preuve : 200 + identité cohérente = active ; 404/410 = retirée.
    const r = await load(`https://candidat.francetravail.fr/api-descriptifoffre/offre/${encodeURIComponent(id)}`, {
      headers: { "User-Agent": UA, Accept: "application/json", "Accept-Language": "fr-FR,fr;q=0.9" },
      signal: AbortSignal.timeout(15000),
    });
    if (r.status === 404 || r.status === 410) return { vivante: false, motif: "retirée de France Travail" };
    if (!r.ok) return { vivante: null, motif: "" };
    const payload: any = await r.json().catch(() => null);
    const numero = String(payload?.numeroOffre || "").toUpperCase();
    const identiteOk = numero.includes(id.toUpperCase());
    const contenuOk = !!String(payload?.intituleOffre || "").trim() && !!String(payload?.descriptif || "").trim();
    return identiteOk && contenuOk ? { vivante: true, motif: "" } : { vivante: null, motif: "" };
  } catch {
    return { vivante: null, motif: "" };
  }
}

export async function verifierLien(
  url: string,
  source = "",
  load: PublicFetch = fetch,
): Promise<{ vivante: boolean | null; motif: string; preuve?: string }> {
  if (!url) return { vivante: null, motif: "" };
  try {
    if (source === "apec" || /apec\.fr/i.test(url)) return { vivante: null, motif: "" };

    if (/candidat\.francetravail\.fr\/offres\/recherche\/detail\//i.test(url)) {
      return verifierOffreFranceTravail(url, load);
    }

    if (source === "linkedin" || /linkedin\.com/i.test(url)) {
      const id = /(\d{6,})/.exec(url)?.[1];
      if (!id) return { vivante: null, motif: "" };
      const r = await load(`https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`, {
        headers: { "User-Agent": UA, "Accept-Language": "fr-FR,fr;q=0.9" },
        signal: AbortSignal.timeout(15000),
      });
      if (r.status === 404 || r.status === 410) return { vivante: false, motif: "retirée de LinkedIn" };
      if (r.ok) return { vivante: true, motif: "" };
      return { vivante: null, motif: "" };          // 999, 429 : blocage, pas une absence
    }

    const r = await load(url, {
      headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "fr-FR,fr;q=0.9" },
      signal: AbortSignal.timeout(15000), redirect: "follow",
    });
    if (r.status === 404 || r.status === 410) return { vivante: false, motif: "page supprimée" };
    if (!r.ok) return { vivante: null, motif: "" };
    const html = await r.text();
    const m = OFFRE_FERMEE.exec(texteVisible(html).slice(0, 20000));
    if (m) return { vivante: false, motif: "annonce clôturée", preuve: m[0] };
    return { vivante: true, motif: "" };
  } catch {
    return { vivante: null, motif: "" };            // réseau : on ne conclut rien
  }
}

// La rémunération annoncée, lue sur la page de l'annonce.
//
// Savoir avant d'ouvrir si une offre affiche 40 k ou 70 k (face au plancher salarial du
// candidat, salaryFloorEur) change l'ordre dans lequel la file est traitée. La plupart des sites publient un bloc JSON-LD
// `JobPosting` avec `baseSalary` (c'est ce que consomme Google Jobs) ; HelloWork
// l'écrit aussi en clair sur la page.
export async function fetchSalaire(url: string): Promise<string> {
  if (!url) return "";
  // L'APEC : sa page de détail est un squelette JavaScript derrière un mur de
  // connexion, donc illisible. Mais son API de recherche accepte le numéro d'offre en
  // mot-clé et rend la fiche complète, salaire compris. C'est le seul chemin qui marche.
  const numApec = /detail-offre\/(\d+[A-Z])/.exec(url)?.[1];
  if (numApec) {
    const j = await getJson("https://www.apec.fr/cms/webservices/rechercheOffre", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ motsCles: numApec, pagination: { range: 3, startIndex: 0 } }),
    });
    const o = (j?.resultats || []).find((x: any) => x.numeroOffre === numApec);
    const paie = String(o?.salaireTexte || "").trim();
    return /\d/.test(paie) ? paie : "";     // « A négocier » n'est pas un montant
  }
  const html = await getHtml(url);
  if (!html) return "";
  // JSON-LD : { baseSalary: { value: { minValue, maxValue, unitText } } }
  const ld = /"baseSalary"\s*:\s*\{[\s\S]{0,400}?\}/.exec(html)?.[0] || "";
  if (ld) {
    const min = /"minValue"\s*:\s*"?([\d.]+)/.exec(ld)?.[1];
    const max = /"maxValue"\s*:\s*"?([\d.]+)/.exec(ld)?.[1];
    const val = /"value"\s*:\s*"?([\d.]+)/.exec(ld.replace(/"(?:min|max)Value"/g, ""))?.[1];
    const unite = /"unitText"\s*:\s*"([A-Z]+)"/i.exec(ld)?.[1] || "";
    const suffixe = /year|an/i.test(unite) ? " / an" : /month|mois/i.test(unite) ? " / mois" : /day|jour/i.test(unite) ? " / jour" : "";
    const fmt = (n: string) => Number(n).toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ");
    if (min && max && min !== max) return `${fmt(min)} - ${fmt(max)} €${suffixe}`;
    const seul = min || max || val;
    if (seul && Number(seul) > 1000) return `${fmt(seul)} €${suffixe}`;
  }
  // Repli : le montant écrit en clair (« 54 000 - 60 000 € / an »).
  const texte = stripHtml(html).slice(0, 30000);
  const m = /(\d{2}[  ]?\d{3})\s*(?:-|à)\s*(\d{2}[  ]?\d{3})\s*(?:€|euros)\s*\/?\s*(an|mois)?/i.exec(texte);
  if (m) return `${m[1]} - ${m[2]} €${m[3] ? " / " + m[3] : ""}`;
  return "";
}

// L'adresse de candidature, quand l'annonce en publie une.
//
// Les pages HelloWork portent toutes un gabarit `contactezmoi@vite.com` qui n'est pas
// l'adresse du recruteur, alors que le portail de l'emploi public publie de vraies adresses
// (c'est son mode de candidature normal). D'où la liste noire de gabarits ci-dessous.
const MAIL_GABARIT = /@(?:choisirleservicepublic|hellowork|apec|linkedin|indeed|welcometothejungle|exemple|example|vite|sentry|wixpress|sentry-cdn)\./i;
const MAIL_FACTICE = /nom\.prenom|jean\.dupont|votre\.|no-?reply|contactezmoi|webmaster@|rgpd@|dpo@|privacy@/i;

export async function fetchContactMail(url: string): Promise<string> {
  if (!url) return "";
  const html = await getHtml(url);
  if (!html) return "";
  const tous = [...new Set((html.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map((m) => m.toLowerCase()))]
    .filter((m) => !MAIL_GABARIT.test(m) && !MAIL_FACTICE.test(m));
  if (!tous.length) return "";
  // Une adresse qui parle de recrutement passe devant une adresse générique.
  const parlante = tous.find((m) => /recrut|candidat|rh\b|emploi|job|drh|carriere/i.test(m));
  return parlante || tous[0];
}

// Best description for a card, for the keyword pre-filter. LinkedIn via its guest
// CLI; URL-fetchable boards via the posting page; everyone else uses the inline
// text the search API already returned (APEC teaser, FranceTravail full JD).
export async function describe(card: Card): Promise<string> {
  if (card.source === "hellowork") {
    // Never fall back to full-page text (menus) or a search teaser. Keep the
    // complete structured description, including requirements beyond 6000 chars.
    const html = card.url ? await getHtml(card.url) : null;
    return html ? extractHelloworkDescription(html, card.url) : "";
  }
  if (card.source === "linkedin") {
    const bare = card.id.replace(/^linkedin:/, "");
    const d = await linkedinDetail(bare);
    if (d && d.length > 120) return d.slice(0, 6000);
    return card.description || "";
  }
  if (card.source === "wttj" && card.url) {
    const d = await fetchWttjDescription(card.url);
    if (d && d.length > 120) return d;
  }
  if (card.source === "francetravail" && card.url) {
    const d = await fetchFranceTravailDescription(card.url);
    if (d && d.length > 120) return d;
  }
  if (card.source === "freework" && card.url) {
    const d = await fetchFreeWorkDescription(card.url);
    if (d && d.length > 120) return d.slice(0, 6000);
  }
  if (card.source === "dogfinance" && card.url) {
    const d = await fetchDogfinanceDescription(card.url);
    if (d && d.length > 120) return d.slice(0, 6000);
  }
  if ((card.source === "adecco" || card.source === "akkodis") && card.id) {
    const d = await fetchAdeccoGroupDescription(card);
    if (d && d.length > 120) return d.slice(0, 6000);
  }
  if (URL_FETCHABLE.has(card.source || "") && card.url) {
    const r = await fetchJobDescription(card.url);
    if (r.text && r.text.length > 120) return r.text.slice(0, 6000);
  }
  return card.description || "";
}
