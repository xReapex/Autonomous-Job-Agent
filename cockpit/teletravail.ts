// Télétravail complet : la preuve qu'un poste se fait à 100 % à distance.
//
// Règle de zone (configurable via
// search.fullRemoteAnywhereInFrance) : un poste annoncé en 100 % télétravail (« full remote »,
// « télétravail complet », « 100 % remote ») est accepté partout en France, quelle que soit la
// ville de rattachement, sans calcul de trajet. Un hybride hors zone reste écarté ;
// déplacements ponctuels (séminaire, quelques jours par trimestre) acceptés ; présence
// hebdomadaire hors zone = écarté. Détection en français : module propre au marché français.
//
// Règle de lecture : SEULE une formule explicite prouve le télétravail complet, et toute
// formule de présence ou de télétravail partiel l'emporte (fail closed). Le filtre « remote »
// de LinkedIn n'est pas une preuve : il rend aussi des annonces « Télétravail
// partiel » ou « 2 jours de télétravail ».

export interface RemoteEvidence {
  title?: string;
  remote?: string;               // libellé télétravail du board (« Télétravail complet », « Hybride »…)
  teletravailComplet?: boolean;  // verdict déjà calculé par le scanner sur la fiche complète
  description?: string;
  evidenceText?: string;         // rapport d'évaluation, notes
  recit?: string;
}

function normaliser(value: string): string {
  return (value || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[’`]/g, "'").replace(/[  ]/g, " ")
    .replace(/(\d)\s*%/g, "$1 %").replace(/\s+/g, " ").trim();
}

// Valeurs brutes de board qui signifient « 100 % à distance » (WTTJ `fulltime`, WeLoveDevs
// `fullTime`, Free-Work `full`). Lues seulement dans le champ `remote`, jamais dans la prose.
const LIBELLE_COMPLET = /^(?:full|fulltime|full[ _-]time|full[ _-]?remote|fully remote|remote total)$/;

const POSITIFS: RegExp[] = [
  /\b100 % (?:de |en )?(?:teletravail|remote|a distance|distanciel|full remote)\b/g,
  /\b(?:teletravail|remote|full remote)\s*(?::|a|en|de)?\s*100 %/g,
  /\bteletravail (?:complet|total|integral)\b/g,
  /\bfull[- ]?remote\b/g,
  /\bfully remote\b/g,
  /\b(?:entierement|totalement|integralement|exclusivement) (?:en |a )?(?:teletravail|remote|distanciel|a distance)\b/g,
  /\bremote[- ]first\b[^.\n]{0,60}\bsans (?:obligation de |aucune )?presence\b/g,
];

// Formules neutres retirées avant de chercher une présence : elles disent le contraire d'une
// obligation de venir (« sans présence sur site ») ou décrivent un déplacement ponctuel
// accepté (séminaire, quelques jours par trimestre). « Hybride » au sens technique
// (cloud hybride, application hybride) ne parle pas du lieu de travail.
const NEUTRES: RegExp[] = [
  /\b(?:sans|aucune|pas de|nul besoin de|aucun besoin de) (?:obligation de )?(?:presence|presentiel|deplacement)s?(?: (?:sur site|au bureau|physique|obligatoire|requise))?\b/g,
  /\bdeplacements? (?:ponctuels?|occasionnels?|rares?)\b/g,
  /\b(?:seminaires?|offsites?)(?: (?:annuels?|trimestriels?|d'equipe|d'entreprise))?\b/g,
  /\b(?:pas|nul|aucun) besoin de (?:venir|se deplacer)\b/g,
  /\b(?:quelques jours|\d+ (?:a \d+ )?jours?|une fois|1 fois|deux fois|2 fois) par (?:trimestre|semestre|an|annee)\b/g,
  /\b(?:cloud|application|applications|app|mobile|vehicules?|architecture|infrastructure|services?(?: digitaux| numeriques)?|solutions?|offres?|moteurs?|approche|methode|cursus|formation)s? hybrides?\b/g,
];

const NEGATIFS: RegExp[] = [
  /\bhybrid(?:e|es|s)?\b/,
  /\b(?:teletravail|remote)\s*(?::\s*)?(?:partiel|partielle|partiellement|possible|occasionnel|ponctuel|flexible|negociable|autorise|ouvert|selon|jusqu'a|jusqu a|\d+ (?:jours?|j)\b)/,
  /\b(?:\d+|un|une|deux|trois|quatre)(?: a \d+)? (?:jours?|j)(?: par semaine| \/ ?semaine| hebdo\w*)? (?:de |en )?(?:teletravail|remote)\b/,
  /\b(?:\d+|un|une|deux|trois|quatre)(?: a \d+)? (?:jours?|j)\b[^.\n]{0,25}\b(?:sur site|au bureau|en agence|de presence|en presentiel|de presentiel|dans (?:nos|les) (?:locaux|bureaux))\b/,
  /\bjours? de (?:presence|presentiel)\b/,
  /\b(?:presence|presentiel|sur site|au bureau|dans (?:nos|les) (?:locaux|bureaux))\b[^.\n]{0,50}\b(?:par semaine|chaque semaine|\/ ?semaine|hebdomadaire|par mois|chaque mois|mensuel(?:le)?|par quinzaine)\b/,
  /\b(?:par semaine|chaque semaine|hebdomadaire|par mois|chaque mois)\b[^.\n]{0,40}\b(?:presence|presentiel|sur site|au bureau|dans (?:nos|les) (?:locaux|bureaux))\b/,
  /\b(?:presence|presentiel) (?:sur site )?(?:obligatoire|requise?|reguliere?|hebdomadaire|imposee?)\b/,
  /\bpas de teletravail\b|\bteletravail (?:non autorise|non possible|impossible|refuse|exclu)\b|\bsans teletravail\b/,
  /\b100 % (?:sur site|presentiel|en presentiel|au bureau)\b|\bsur site\b|\ben presentiel\b|\bon[- ]site\b/,
  /\bpartial(?:ly)? remote\b|\bremote partiel\b|\b\d+ days? (?:per|a) week (?:in|at) the office\b|\bin[- ]office\b/,
];

// Une formule positive niée (« pas en full remote », « non 100 % télétravail », « sans
// télétravail complet ») est une preuve CONTRAIRE, pas une preuve.
const NEGATION_AVANT = /\b(?:pas|non|aucun|aucune|sans|ni|jamais|plus|n'est pas|ne sont pas)\b[^.\n,;]{0,20}$/;

interface Lecture { positif: boolean; negatif: boolean }

function lire(texte: string): Lecture {
  let reste = normaliser(texte);
  if (!reste) return { positif: false, negatif: false };
  let positif = false;
  let negatif = false;
  for (const motif of POSITIFS) {
    reste = reste.replace(motif, (match, ...args) => {
      const offset = args[args.length - 2] as number;
      const source = args[args.length - 1] as string;
      if (NEGATION_AVANT.test(source.slice(Math.max(0, offset - 30), offset))) negatif = true;
      else positif = true;
      return " ";
    });
  }
  for (const motif of NEUTRES) reste = reste.replace(motif, " ");
  if (NEGATIFS.some((motif) => motif.test(reste))) negatif = true;
  return { positif, negatif };
}

/** Le texte prouve-t-il un télétravail complet, sans aucune présence imposée ? */
export function texteTeletravailComplet(...textes: Array<string | undefined>): boolean {
  let positif = false;
  for (const texte of textes) {
    const lu = lire(texte || "");
    if (lu.negatif) return false;
    positif ||= lu.positif;
  }
  return positif;
}

/**
 * Le helper partagé par le scanner, le rapport, la file autonome et l'historique.
 * Vrai seulement si une preuve explicite existe (libellé du board, verdict du scanner
 * sur la fiche, ou prose) ET qu'aucun texte disponible ne mentionne une présence ou un
 * télétravail partiel. Dans le doute : faux.
 */
export function isFullRemote(offer: RemoteEvidence | null | undefined): boolean {
  if (!offer) return false;
  const remote = String(offer.remote || "");
  const libelle = LIBELLE_COMPLET.test(normaliser(remote));
  const textes = [offer.title, libelle ? "" : remote, offer.description, offer.evidenceText, offer.recit];
  for (const texte of textes) if (lire(texte || "").negatif) return false;
  return libelle || offer.teletravailComplet === true || texteTeletravailComplet(...textes);
}

// La règle vaut « partout en France ». Un lieu explicitement étranger reste hors zone même
// en télétravail complet (contrat, fuseau, droit du travail). Liste volontairement courte :
// les recherches nationales sont déjà bornées à la France côté board.
const ETRANGER = /\b(?:belgique|belgium|bruxelles|brussels|suisse|switzerland|geneve|geneva|lausanne|zurich|luxembourg|monaco|canada|quebec|montreal|espagne|spain|madrid|barcelone|barcelona|portugal|lisbonne|lisbon|italie|italy|milan|milano|allemagne|germany|berlin|munich|royaume-uni|united kingdom|london|londres|irlande|ireland|dublin|pays-bas|netherlands|amsterdam|pologne|poland|warsaw|varsovie|maroc|morocco|tunisie|tunisia|senegal|etats-unis|united states|usa|emea|europe)\b/;

export function lieuEnFrance(location: string | undefined): boolean {
  const lieu = normaliser(location || "");
  if (!lieu) return false;
  return !ETRANGER.test(lieu);
}

// Lieu français explicitement HORS de la zone configurée (région ou département nommés).
// Sert à donner un motif lisible ; l'absence de correspondance ne prouve rien.
export { lieuHorsZone } from "./zone.ts";
