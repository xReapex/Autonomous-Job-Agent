// Temps de trajet domicile → lieu de l'offre.
//
// Trois fournisseurs (config `search.commuteProvider`, "auto" par défaut) :
//   · idfm     — calculateur d'itinéraires d'Île-de-France Mobilités (API PRIM, clé PRIM_KEY).
//                Porte-à-porte en transport en commun depuis un POINT (pas une gare) :
//                marche + bus + train + marche. Une distance à vol d'oiseau ne voit pas
//                qu'un centre-ville sans gare commence par un bus : une ville proche à vol
//                d'oiseau peut demander deux heures de trajet.
//   · distance — estimation : distance à vol d'oiseau (BAN) / search.kmPerHour. Grossier,
//                mais disponible partout en France sans clé.
//   · none     — aucun calcul : la zone seule tranche.
// "auto" = idfm si PRIM_KEY est défini et que la zone est en Île-de-France, sinon distance
// si le domicile (`home`) est connu, sinon none.
//
// Télétravail complet : aucun trajet n'est calculé pour un poste 100 % à distance. La
// preuve se lit avec isFullRemote() de teletravail.ts, jamais ici.
//
// Cache `trajets.json` (commune → minutes) : une commune n'est calculée qu'UNE fois.
// Sans fournisseur, tout rend null → le filtre laisse passer (fail-open : on préfère
// montrer une offre douteuse que tout cacher par erreur de config).

import { candidate, paths, MAX_COMMUTE_MINUTES } from "./config.ts";
import { DEPT_ALTERNATION, isAlwaysAcceptedCommune, ZONE_DEPARTMENTS } from "./zone.ts";

const CACHE = paths.trajets;
const KEY = process.env.PRIM_KEY || "";
const HOME = candidate.home;
const IDF_DEPTS = ["75", "77", "78", "91", "92", "93", "94", "95"];
const ZONE_IN_IDF = ZONE_DEPARTMENTS.size > 0 && [...ZONE_DEPARTMENTS].every((d) => IDF_DEPTS.includes(d));

export type CommuteMode = "idfm" | "distance" | "none";
export function commuteMode(
  provider = candidate.search.commuteProvider, key = KEY, home = HOME, idf = ZONE_IN_IDF,
): CommuteMode {
  if (provider === "idfm") return key && home ? "idfm" : "none";
  if (provider === "distance") return home ? "distance" : "none";
  if (provider === "none") return "none";
  if (key && home && idf) return "idfm";
  return home ? "distance" : "none";
}
export const COMMUTE_MODE: CommuteMode = commuteMode();

const NAVITIA = "https://prim.iledefrance-mobilites.fr/marketplace/v2/navitia/journeys";
const BAN = "https://api-adresse.data.gouv.fr/search/";

export type TrajetCache = Record<string, number | null>;

// « Boulogne-Billancourt, Île-de-France, France » → « Boulogne-Billancourt ».
// France Travail inverse souvent le département et la commune :
// « 92 - Neuilly-sur-Seine » → « Neuilly-sur-Seine ». Les autres sources écrivent
// plutôt « Neuilly-sur-Seine - 92 » ; les deux doivent partager la même entrée cache.
// Les arrondissements (Paris, Lyon, Marseille) partagent volontairement la commune : une
// ville « toujours acceptée » l'est entière, et BAN géocode mieux la municipalité.
// « St.-Denis » → « Saint-Denis » (sinon l'API vise Saint-Denis de La Réunion).
// Une annonce qui ne nomme aucune ville rend null : inconnue, pas zéro.
export function communeOf(location: string): string | null {
  let c = (location || "").split(",")[0].trim();
  if (!c) return null;
  if (/^(île-de-france|ile-de-france|france|remote|télétravail)$/i.test(c)) return null;
  const meteojob = c.match(new RegExp(`^(.+?)\\s*\\((${DEPT_ALTERNATION})\\)(?:\\s*[-–—]\\s*[^()]+)?$`, "i"));
  if (meteojob) c = meteojob[1].trim();
  const prefixeDepartement = c.match(new RegExp(`^(${DEPT_ALTERNATION})\\s*[-–—]\\s*(.+)$`));
  if (prefixeDepartement) c = prefixeDepartement[2].trim();
  const suffixeDepartement = c.match(new RegExp(`^(.+?)\\s*[-–—]\\s*(${DEPT_ALTERNATION})$`));
  if (suffixeDepartement) c = suffixeDepartement[1].trim();
  const arrondissement = /^(Paris|Lyon|Marseille)(?:\s+(?:0?[1-9]|1\d|20)(?:er|e|ème|eme)?(?:\s+arrondissement)?)?$/i.exec(c);
  if (arrondissement) return arrondissement[1][0].toUpperCase() + arrondissement[1].slice(1).toLowerCase();
  return c.replace(/^St\.?-/i, "Saint-").replace(/^Ste\.?-/i, "Sainte-");
}

/** Commune listed in search.alwaysAcceptedCities (e.g. "Paris", all arrondissements). */
export function isAlwaysAcceptedCity(location: string): boolean {
  return isAlwaysAcceptedCommune(communeOf(location));
}

// BAN (gratuit, sans clé) : commune → [lon, lat]. Biaisé vers le domicile, et contrôle
// du code postal de la zone pour rejeter un homonyme hors région (un résultat à 9000 km
// est un bug, pas une offre).
async function geocode(nom: string): Promise<[number, number] | null> {
  const biais = HOME ? `&lat=${HOME.lat}&lon=${HOME.lon}` : "";
  const u = `${BAN}?q=${encodeURIComponent(nom)}&type=municipality&limit=1${biais}`;
  try {
    const r = await fetch(u);
    if (!r.ok) return null;
    const f = (await r.json() as any).features?.[0];
    if (!f) return null;
    const cp = f.properties?.postcode || "";
    if (ZONE_DEPARTMENTS.size && ![...ZONE_DEPARTMENTS].some((d) => cp.toUpperCase().startsWith(d))) return null;
    const [lon, lat] = f.geometry.coordinates;
    return [lon, lat];
  } catch { return null; }
}

// Un jour de semaine ouvré à 08:00 (arrivée type d'un actif). Demain au plus tôt
// (Navitia refuse le passé) ; on saute samedi/dimanche. Les horaires sont stables
// d'une semaine à l'autre, et le cache fige la valeur — on ne recalcule pas chaque jour.
function whenParam(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T080000`;
}

// Distance orthodromique en km (même formule que lib/geo.js).
export function kmBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLa = rad(b.lat - a.lat), dLo = rad(b.lon - a.lon);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLo / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// Minutes HOME → commune, ou null si indéterminable. IDFM : un retry doux (les quotas
// PRIM peuvent renvoyer un 429 passager). Distance : estimation km / kmPerHour.
async function computeMinutes(nom: string): Promise<number | null> {
  if (COMMUTE_MODE === "none" || !HOME) return null;
  const point = await geocode(nom);
  if (!point) return null;
  if (COMMUTE_MODE === "distance") {
    const km = kmBetween(HOME, { lon: point[0], lat: point[1] });
    return Math.round((km / candidate.search.kmPerHour) * 60);
  }
  const to = `${point[0]};${point[1]}`;
  const url = `${NAVITIA}?from=${HOME.lon};${HOME.lat}&to=${encodeURIComponent(to)}` +
    `&datetime=${whenParam()}&datetime_represents=departure`;
  for (let essai = 0; essai < 2; essai++) {
    try {
      const r = await fetch(url, { headers: { apikey: KEY } });
      if (r.status === 429) { await new Promise((s) => setTimeout(s, 1500)); continue; }
      if (!r.ok) return null;
      const j = await r.json() as any;
      const durs = (j.journeys || [])
        .map((x: any) => x.duration).filter((n: any) => typeof n === "number");
      if (!durs.length) return null;
      return Math.round(Math.min(...durs) / 60);
    } catch { return null; }
  }
  return null;
}

export async function loadCache(): Promise<TrajetCache> {
  const f = Bun.file(CACHE);
  if (await f.exists()) { try { return await f.json(); } catch { /* corrompu → repart vide */ } }
  return {};
}
async function saveCache(c: TrajetCache) { await Bun.write(CACHE, JSON.stringify(c, null, 2)); }

// Lecture SYNCHRONE depuis un cache déjà chargé : le filtre du rapport l'appelle
// pour chaque offre sans refaire de réseau.
export function minutesOf(location: string, cache: TrajetCache): number | null {
  const c = communeOf(location);
  if (!c) return null;
  const v = cache[c];
  return typeof v === "number" ? v : null;
}

// Remplit le cache pour les communes encore inconnues, le sauvegarde, et le renvoie.
// Séquentiel + petite pause : on ménage l'API publique et ses quotas.
export async function refreshMany(locations: string[]): Promise<TrajetCache> {
  const cache = await loadCache();
  if (COMMUTE_MODE === "none") return cache; // pas de fournisseur → rien (fail-open en aval)
  const communes = [...new Set(locations.map(communeOf).filter((x): x is string => !!x))];
  let neuves = 0;
  for (const nom of communes) {
    if (nom in cache) continue;               // déjà connu (même les null : on ne réessaie pas en boucle)
    cache[nom] = await computeMinutes(nom);
    neuves++;
    await new Promise((s) => setTimeout(s, 200));
  }
  if (neuves) await saveCache(cache);
  return cache;
}

export const HAS_KEY = COMMUTE_MODE !== "none";
/** Limite de trajet aller (search.maxCommuteMinutes) ; 0 = pas de limite. */
export const MAX_MINUTES = MAX_COMMUTE_MINUTES || Infinity;
