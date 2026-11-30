// Qu'est-ce qu'une offre digne d'une candidature ?
//
// Une seule réponse, à un seul endroit : la décision et l'affichage partagent ce
// fichier. S'ils avaient chacun leur logique, la page finirait par mentir sur ce
// que la machine fait. (CommonJS : chargeable par require() comme par import.)

const { distance, lireCache } = require("./geo.js");

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

const sansAccent = (s) =>
  (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// Réduit un libellé à sa substance : minuscules, sans accent, conjonctions
// harmonisées, sans ponctuation. « Support & Développement » et « Support et
// Développement » sont le même poste, pas deux candidatures.
const clef = (s) =>
  sansAccent(s).toLowerCase().replace(/&/g, " et ").replace(/[^a-z0-9]+/g, " ").trim();

// Le même poste republié change de mention (« H/F », « (CDI) », « - Paris »)
// sans changer de poste. On retire le bruit avant de comparer.
const clefPoste = (titre) =>
  clef(titre)
    .replace(/\b(h f|f h|h ?f ?d|m f|w m|cdi|cdd|temps plein|full time|permanent|paris|ile de france|idf|remote|teletravail)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// « Exemple Groupe SAS » et « EXEMPLE » sont le même employeur.
const clefBoite = (nom) =>
  clef(nom)
    .replace(/\b(sas|sasu|sarl|sa|eurl|snc|group|groupe|france|inc|ltd|llc|gmbh|corp|technologies|technology|consulting|conseil)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// ---------------------------------------------------------------------------
// Motifs d'écart
// ---------------------------------------------------------------------------

// Ces sites publient les annonces d'autres entreprises sous leur propre nom.
// Le champ « entreprise » est alors faux, et l'agent n'a aucun site employeur où
// aller : il tourne en rond puis abandonne.
const PLATEFORMES = [
  "free work", "freework", "station f", "stationf", "welcome to the jungle",
  "wttj", "indeed", "apec", "hellowork", "talent io", "cadremploi", "monster",
  "jobteaser", "regionsjob", "meteojob", "keljob", "linkedin",
];

// Le candidat cherche un poste salarié. Une mission facturée au jour n'est pas une
// variante du même besoin : c'est un autre métier, avec un autre statut.
const RE_FREELANCE = /\b(freelance|free lance|mission|portage|independant|independent contractor|indep|consultant independant|regie)\b/;

// Profil expérimenté : ces contrats-là ne lui sont pas ouverts.
const RE_JUNIOR = /\b(stage|stagiaire|internship|intern|alternance|alternant|apprentissage|apprenti|contrat pro|vie|volontariat)\b/;

const MOTIFS = {
  "pas-fort": "Verdict pas « Fort »",
  doublon: "Doublon — même poste, même employeur",
  plateforme: "Employeur masqué par une plateforme",
  freelance: "Mission freelance, pas un CDI",
  junior: "Stage ou alternance",
  "deja-suivie": "Déjà dans le suivi",
  "tentee-recemment": "Tentée il y a moins de 24 h",
  "sans-espoir": "Introuvable à deux reprises",
  bloquee: "Bloquée 3 fois",
};

// ---------------------------------------------------------------------------
// Le tri
// ---------------------------------------------------------------------------

/**
 * @param offres  les offres du radar
 * @param ctx     { history: tentatives passées, engaged: Set d'URLs déjà suivies, now: ms,
 *                  communes?: cache commune → km (par défaut $JC_DATA/communes.json) }
 * @returns { retenues, ecartees: [{...offre, motif, motifTexte}] }
 *          `retenues` porte `km` (distance depuis le domicile du candidat, null si
 *          inconnue) et sort de la plus PROCHE à la plus lointaine.
 */
function trier(offres, ctx) {
  const history = ctx.history || [];
  const engaged = ctx.engaged || new Set();
  const now = ctx.now || Date.now();
  const JOUR = 24 * 3600 * 1000;

  const recent = new Set(history.filter((h) => now - h.at < JOUR).map((h) => h.url));

  const sansEspoir = new Set();
  const introuvable = {};
  history.filter((h) => h.status === "OFFRE_INTROUVABLE").forEach((h) => {
    introuvable[h.url] = (introuvable[h.url] || 0) + 1;
    if (introuvable[h.url] >= 2) sansEspoir.add(h.url);
  });

  const bloquee = {};
  history.filter((h) => h.status === "BLOQUE").forEach((h) => {
    bloquee[h.url] = (bloquee[h.url] || 0) + 1;
  });

  // Déjà candidaté chez cet employeur pour ce poste — même si l'URL diffère.
  // C'est ce qui empêche une republication de devenir une seconde candidature.
  const dejaFait = new Set(
    history
      .filter((h) => h.status === "POSTULE" && !h.dryRun)
      .map((h) => clefBoite(h.company) + "|" + clefPoste(h.title)),
  );

  const retenues = [];
  const ecartees = [];
  const ecarter = (o, motif) =>
    ecartees.push(Object.assign({}, o, { motif, motifTexte: MOTIFS[motif] || motif }));

  // Le plus récent d'abord : entre deux republications, on garde la fraîche.
  const parDate = offres
    .slice()
    .sort((a, b) => (b.evaluatedAt || 0) - (a.evaluatedAt || 0));

  // Cache lu UNE fois : trier() est appelé à chaque affichage du tableau de bord.
  const communes = ctx.communes || lireCache();

  const vus = []; // { boite, poste } déjà retenus ce cycle

  for (const o of parDate) {
    const boite = clefBoite(o.company);
    const poste = clefPoste(o.title);
    const titre = clef(o.title);

    if (o.verdict !== "fort") { ecarter(o, "pas-fort"); continue; }
    if (PLATEFORMES.some((p) => boite === p || boite.startsWith(p + " "))) { ecarter(o, "plateforme"); continue; }
    if (RE_FREELANCE.test(titre)) { ecarter(o, "freelance"); continue; }
    if (RE_JUNIOR.test(titre)) { ecarter(o, "junior"); continue; }

    // Même employeur, et l'un des deux intitulés contient l'autre : « Développeur
    // Backend » et « Développeur Backend - Équipe Paiement » sont la
    // même candidature. Le seuil de 12 caractères évite qu'un intitulé très
    // court n'avale tout le catalogue d'un employeur.
    const memePoste = (a, b) =>
      a === b || (a.length >= 12 && b.startsWith(a)) || (b.length >= 12 && a.startsWith(b));

    if (dejaFait.has(boite + "|" + poste)) { ecarter(o, "doublon"); continue; }
    if (vus.some((v) => v.boite === boite && memePoste(v.poste, poste))) { ecarter(o, "doublon"); continue; }

    // Ce poste est désormais traité, quelle que soit la suite : ou bien on le
    // retient, ou bien il est déjà pris en charge par une autre URL. Dans les
    // deux cas il occupe sa place, sinon une republication périmée du même
    // poste passerait derrière lui — et la machine candidaterait deux fois.
    // (Les écarts au-dessus, eux, ne réservent rien : une offre inexploitable
    // via Free-Work ne doit pas empêcher la même offre en direct.)
    vus.push({ boite, poste });

    if (engaged.has(o.url)) { ecarter(o, "deja-suivie"); continue; }
    if (recent.has(o.url)) { ecarter(o, "tentee-recemment"); continue; }
    if (sansEspoir.has(o.url)) { ecarter(o, "sans-espoir"); continue; }
    if ((bloquee[o.url] || 0) >= 3) { ecarter(o, "bloquee"); continue; }

    retenues.push(Object.assign({}, o, { km: distance(o.location, communes) }));
  }

  // Du plus proche au plus loin. La machine a déjà candidaté dans une commune
  // homonyme à l'autre bout de la région, parce que « Île-de-France » était son
  // seul critère de lieu. Le trajet, lui, se paie tous les jours
  // pendant des années — l'antériorité de quelques jours d'une annonce ne pèse rien
  // à côté.
  //
  // On ne rejette RIEN : Versailles (33 km) reste dans la file, simplement en
  // dernier. Le critère du candidat est la région, pas « à moins de 20 km » ;
  // ce n'est pas à ce fichier de le rétrécir en douce.
  //
  // Distance inconnue (annonce qui ne dit que « Île-de-France ») → fin de file,
  // sans exclusion : une ignorance n'est pas un défaut de l'offre.
  retenues.sort((a, b) => (a.km ?? 1e6) - (b.km ?? 1e6));

  return { retenues, ecartees };
}

module.exports = { trier, MOTIFS, clefBoite, clefPoste, PLATEFORMES };
