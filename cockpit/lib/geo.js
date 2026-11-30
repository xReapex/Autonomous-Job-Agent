// Distance domicile → lieu de travail.
//
// Le radar ne connaissait que « Île-de-France » — 12 000 km². Il a donc déjà
// candidaté dans une commune homonyme à l'autre bout de la région : même nom,
// traversée complète de Paris. Le domicile vient de config/candidate.json (`home`).
//
// Deux fichiers, deux rôles :
//   · geo.js (ici)      remplit le cache — appels réseau, asynchrone
//   · communes.json     le cache ($JC_DATA) — lu SYNCHRONEMENT par tri.js
// Sans ce découpage, tri.js devrait faire du réseau ; le tableau de bord ne peut
// pas se le permettre.
//
// Rafraîchir : bun cockpit/lib/geo.js

const fs = require("fs");
const path = require("path");

// Module CommonJS synchrone : il ne peut pas require() config.ts (module ESM chargé de
// façon asynchrone par Bun). Il applique donc la même résolution, en plus court :
// JC_DATA / JC_CONFIG de l'environnement (config.ts y a déjà chargé .env quand le
// serveur tourne), sinon <racine du dépôt>/data et /config.
const JC_ROOT = process.env.JC_ROOT || path.resolve(__dirname, "..", "..");
const JC_DATA = process.env.JC_DATA || path.join(JC_ROOT, "data");
const JC_CONFIG = process.env.JC_CONFIG || path.join(JC_ROOT, "config");
function lireCandidat() {
  for (const nom of ["candidate.json", "candidate.example.json"]) {
    try { return JSON.parse(fs.readFileSync(path.join(JC_CONFIG, nom), "utf8")); } catch { /* suivant */ }
  }
  return {};
}
const candidat = lireCandidat();

const CACHE = path.join(JC_DATA, "communes.json");
const RADAR = path.join(JC_DATA, "radar.json");
// Domicile du candidat [lon, lat] (config/candidate.json → home), null si non renseigné.
const home = candidat.home || null;
const CHEZ = home && Number.isFinite(Number(home.lat)) && Number.isFinite(Number(home.lon))
  ? [Number(home.lon), Number(home.lat)] : null;
// Codes postaux acceptés : départements de la zone (search.departments) ; aucun = tous.
const depts = Array.isArray(candidat.search?.departments)
  ? candidat.search.departments.map(String).filter((d) => /^(\d{2,3}|2[ab])$/i.test(d)) : [];
const DEPTS = depts.length ? new RegExp(`^(${depts.join("|")})`, "i") : /^/;

const rad = (d) => (d * Math.PI) / 180;

// Distance orthodromique. C'est un ORDRE DE GRANDEUR, pas un temps de trajet :
// en Île-de-France le RER décide, pas les kilomètres. Paris est à 18 km et se
// fait en 35 min par le RER A ; Versailles est à 33 km et coûte 1 h 30. On ne
// prétend donc jamais annoncer une durée.
function km(a, b) {
  const [lo1, la1] = a, [lo2, la2] = b;
  const dLa = rad(la2 - la1), dLo = rad(lo2 - lo1);
  const h = Math.sin(dLa / 2) ** 2 +
    Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// « Boulogne-Billancourt, Île-de-France, France » → « Boulogne-Billancourt ».
// « St.-Denis » → « Saint-Denis » : sans ça l'API rendait Saint-Denis de LA
// RÉUNION, à 9352 km. Une annonce qui ne nomme aucune commune rend null : c'est
// une inconnue, pas un zéro.
function commune(location) {
  const c = (location || "").split(",")[0].trim();
  if (!c) return null;
  if (/^(île-de-france|ile-de-france|france|remote|télétravail)$/i.test(c)) return null;
  return c.replace(/^St\.?-/i, "Saint-").replace(/^Ste\.?-/i, "Sainte-");
}

async function geocoder(nom) {
  // lat/lon biaisent le classement vers le domicile ; le contrôle du code
  // postal refuse ce qui n'est pas dans la zone. Un résultat à 9000 km est un bug, pas une offre.
  const biais = CHEZ ? `&lat=${CHEZ[1]}&lon=${CHEZ[0]}` : "";
  const u = `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(nom)}` +
    `&type=municipality&limit=1${biais}`;
  const r = await fetch(u);
  if (!r.ok) return null;
  const f = (await r.json()).features?.[0];
  if (!f) return null;
  const cp = f.properties?.postcode || "";
  if (!DEPTS.test(cp)) return null;
  return f.geometry.coordinates;
}

function lireCache() {
  try { return JSON.parse(fs.readFileSync(CACHE, "utf8")); } catch { return {}; }
}

async function majCache() {
  const cache = lireCache();
  if (!CHEZ) return { neuves: 0, total: Object.keys(cache).length };
  const offres = Object.values(JSON.parse(fs.readFileSync(RADAR, "utf8")));
  const noms = [...new Set(offres.map((o) => commune(o.location)).filter(Boolean))];
  let neuves = 0;
  for (const n of noms) {
    if (cache[n] !== undefined) continue;
    const g = await geocoder(n);
    cache[n] = g ? Math.round(km(CHEZ, g) * 10) / 10 : null;
    neuves++;
    // L'API de l'État est gratuite et sans clé : on ne la martèle pas.
    await new Promise((r) => setTimeout(r, 150));
  }
  fs.writeFileSync(CACHE, JSON.stringify(cache, null, 2));
  return { neuves, total: Object.keys(cache).length };
}

// Ce que tri.js appelle : lecture seule, synchrone, jamais de réseau.
// Une commune absente du cache rend null — l'offre n'est pas écartée pour autant,
// elle passe simplement en fin de file.
function distance(location, cache) {
  const c = commune(location);
  if (!c) return null;
  const d = (cache || lireCache())[c];
  return typeof d === "number" ? d : null;
}

module.exports = { distance, commune, lireCache, majCache, km, CHEZ };

if (require.main === module) {
  majCache().then(({ neuves, total }) =>
    console.log(`communes.json : ${neuves} nouvelle(s), ${total} au total`),
  );
}
