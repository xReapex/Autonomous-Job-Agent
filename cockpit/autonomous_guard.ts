// Garde-fou déterministe de la file de candidature AUTONOME. Les règles viennent de
// config/candidate.json (section `search`, compilée par rules.ts) et de la zone (zone.ts) ;
// config/criteria.md en est la version lisible. Aucune stack, aucun métier, aucune région
// n'est codé ici : une liste vide laisse passer, le verdict du LLM tranche.
//
// Règles par défaut :
// - un poste en télétravail complet peut être accepté partout en France
//   (search.fullRemoteAnywhereInFrance), sans calcul de trajet ;
// - « Senior » seul ne bloque pas (search.seniorityWords ne le contient pas par défaut) ;
//   un écart d'années sur UNE technologie, un Bac+5 ou diplôme d'ingénieur « obligatoire »
//   ne bloquent pas ; une offre de cabinet ou de client confidentiel n'est pas écartée
//   (c'est le cabinet qu'on vérifie). Seule une ancienneté exigée supérieure à
//   search.maxRequiredYears (sinon experienceYears) bloque ;
// - le contrat se juge dans scanner.ts/contratRefuse, ce garde-fou n'a aucune règle de
//   contrat ; une offre est postulable dès qu'UN axe du CV est une vraie partie du poste, les
//   autres technos demandées (même « indispensables ») ne bloquent pas ; des métiers VOISINS
//   (search.adjacentRoles) sont acceptés, ceux de search.excludedRoles restent exclus.
import { candidate, MAX_COMMUTE_MINUTES, TOTAL_EXPERIENCE_YEARS } from "./config.ts";
import { rules } from "./rules.ts";
import { REGION_NAME } from "./zone.ts";
import { COMMUTE_MODE, isAlwaysAcceptedCity } from "./trajet.ts";
import { isFullRemote, lieuEnFrance, lieuHorsZone } from "./teletravail.ts";

/** 0 = no commute limit configured. */
export const MAX_AUTONOMOUS_COMMUTE_MINUTES = MAX_COMMUTE_MINUTES;

export interface AutonomousOffer {
  title?: string;
  location?: string;
  minutes?: number | null;
  remote?: string;
  teletravailComplet?: boolean;
  description?: string;
  evidenceText?: string;
  recit?: string;
  url?: string;
  source?: string;
  lien?: string;
  offreUrl?: string;
  company?: string;
  employer?: string;
  organization?: string;
  applicationUrl?: string;
}

// Liste noire d'employeurs (config employerBlacklist, motif = regex testée sans casse sur le
// texte normalisé : minuscules, sans accents). Vide par défaut ; sert par exemple à écarter
// un faux recruteur repéré qui publie des offres clonées. Ne jamais y postuler.
const EMPLOYER_BLACKLIST: { name: string; pattern: RegExp }[] = candidate.employerBlacklist
  .map((e) => ({ name: e.name, pattern: new RegExp(e.pattern, "i") }));

// Niveaux exclus (search.seniorityWords), lus dans l'INTITULÉ seulement.
const SENIORITY = rules.seniority;
// Deux listes de métiers :
// - NON_TECH_TITLE (search.excludedRoles) : métiers TOUJOURS exclus, même à côté d'un mot de
//   la cible dans l'intitulé (« Développeur DevOps », « Business Developer »).
// - NON_DEV_TITLE (search.conditionalRoles) : métiers exclus SAUF s'ils sont un métier voisin
//   accepté (search.adjacentRoles) : « Chef de projet » seul non, « Chef de projet digital » oui.
const NON_TECH_TITLE = rules.excludedRoles;
const NON_DEV_TITLE = rules.conditionalRoles;
const ADJACENT_TECH_ROLE = rules.adjacentRoles;
// Technologie principale absente du CV nommée dans l'intitulé (search.excludedTitleTech).
const FOREIGN_STACK_TITLE = rules.excludedTitleTech;
// Pour un métier voisin, les axes « voisins » du CV (search.adjacentAxisKeywords) sont un axe
// à part entière : « Chargé de transformation numérique » n'est pas « sans stack ».
const ADJACENT_AXIS = rules.adjacentAxis;
// Axes du CV bornés en mots, pour compter dans une description (search.cvKeywords).
const CV_AXIS = rules.cvAxis;
const EXPLICIT_DO_NOT_APPLY = /\bne\s+pas\s+postuler\s+en\s+l[’']etat\b/;
// Clause de rapport qui parle de diplôme ou d'employeur/cabinet, et non d'une compétence
// technique (texte déjà normalisé : minuscules, sans accents).
const NON_COMPETENCE_CLAUSE = /bac\s*\+\s*\d|\bdiplome|\bmaster\b|ecole d'ingenieur|titre d'ingenieur|\bemployeur|notre client|client (?:final|confidentiel)|pour le compte d|\bcabinet\b|\bconfidentiel|\bnon nomme|\banonyme/;
// Clause qui ne parle que d'une durée (« les 4 ans de React requis ne sont pas démontrés ») :
// écart d'années par technologie, plus bloquant. Une technologie « absente » ou « manquante »
// reste bloquante même si la clause cite une durée.
const DUREE_SEULE_CLAUSE = { test: (clause: string) => /\d{1,2}\s*ans\b/.test(clause) && !/\b(?:absent|manquant)/.test(clause) };

function normalized(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// Un axe du CV est une vraie partie du poste s'il figure dans l'intitulé, ou s'il revient au
// moins deux fois dans la fiche (une mention de passage ne compte pas, même seuil que le
// déclassement de stack du scanner).
// Métier voisin accepté, jamais un métier toujours exclu.
export function adjacentTechRole(title: string): boolean {
  const t = normalized(title || "");
  return ADJACENT_TECH_ROLE.test(t) && !NON_TECH_TITLE.test(t);
}

export function cvAxisInOffer(offer: Pick<AutonomousOffer, "title" | "description">): boolean {
  const title = offer.title || "";
  if (rules.strong.test(title) || CV_AXIS.test(title)) return true;
  if (adjacentTechRole(title) && ADJACENT_AXIS.test(title)) return true;
  return CV_AXIS.count(offer.description || "") >= 2;
}

export function blacklistedEmployer(offer: AutonomousOffer): string {
  const fields = normalized([offer.company, offer.employer, offer.organization, offer.title,
    offer.url, offer.lien, offer.offreUrl, offer.applicationUrl, offer.evidenceText, offer.recit]
    .filter(Boolean).join("\n"));
  return EMPLOYER_BLACKLIST.find(entry => entry.pattern.test(fields))?.name || "";
}

export function autonomousBlockReason(offer: AutonomousOffer): string {
  const banned = blacklistedEmployer(offer);
  if (banned) return `employeur en liste noire : ${banned}`;
  const title = normalized((offer.title || "").trim());
  if (!title) return "intitulé non vérifié";
  // Le niveau se lit dans l'INTITULÉ seulement : appliqué à l'URL ou au nom de société, le
  // filtre écarterait une société dont le nom contient « manager » ou « lead ».
  if (SENIORITY.test(title)) return "niveau lead/expert exclu";
  // Un mot de métier non-dev l'emporte même à côté de « développeur » : « Développeur DevOps »
  // ou « Ingénieur Support & Développement » ne sont pas des postes de développeur.
  if (NON_TECH_TITLE.test(title)) return "poste non developpeur";
  // Le « technicien » qui développe reste admis (« Technicien – Développement d'application
  // Symfony ») ; les autres mots ne passent que pour un métier tech voisin accepté.
  const voisin = adjacentTechRole(title);
  const technicienDev = /technicien/.test(title) && /developp/.test(title) && !/(?:^|[^a-z0-9])(?:chef(?:fe)? de projet|product|consultant|scrum|redacteur|deploiement)/.test(title);
  // « Chef de projet » / « Product Owner » / « Consultant » sans qualificatif : l'annonce tranche
  // (axes voisins ou stack du CV dans la fiche), pas l'intitulé seul. Les métiers de
  // NON_TECH_TITLE restent exclus.
  const fiche = normalized([offer.evidenceText, offer.recit, (offer as any).description].filter(Boolean).join("\n"));
  const ficheTech = !NON_TECH_TITLE.test(title) && /(?:^|[^a-z0-9])(?:chef(?:fe)? de projet|product owner|consultant)/.test(title)
    && (ADJACENT_AXIS.test(fiche) || CV_AXIS.count(fiche) >= 2);
  if (NON_DEV_TITLE.test(title) && !voisin && !technicienDev && !ficheTech) return "poste non developpeur";
  // Métier voisin « Senior » / « confirmé » : même règle que le développement,
  // seule l'ancienneté totale exigée au-delà du profil bloque (contrôlée plus bas).
  // Une stack hors CV dans l'intitulé ne bloque que si aucun axe du CV n'est une vraie partie du
  // poste (intitulé ou fiche) : « Développeur Java / React » passe, « Développeur Java Spring Boot » non.
  const axeCv = cvAxisInOffer(offer);
  if (FOREIGN_STACK_TITLE.test(title) && !axeCv) return "stack principale absente du CV";
  const evidence = normalized(offer.evidenceText || offer.recit || "");
  if (EXPLICIT_DO_NOT_APPLY.test(evidence)) return "consigne explicite de ne pas postuler";
  // Une question obligatoire rédigée en anglais dans le formulaire ne s'invente pas en français.
  if (/(?:impose|obligatoire)[^\n]{0,180}\b(?:can you|when could|do you|what(?:'s| is)|why|please|tell us)\b/.test(evidence)) {
    return "formulaire obligatoire en anglais";
  }
  // Consume the whole range so its upper bound cannot become the minimum.
  // Inspect every requirement: a compatible first range must not hide a later gap.
  const requiredYears = evidence.matchAll(/(?:demande|exige|requiert|minimum|au moins|plus de|environ)[^.\n]{0,80}?(\d{1,2})\s*(?:(?:a|[-–—])\s*\d{1,2}\s*)?ans/g);
  if ([...requiredYears].some(match => Number(match[1]) > TOTAL_EXPERIENCE_YEARS)) {
    return "ancienneté exigée supérieure au profil";
  }
  // Même seuil quand le mot-clé suit la durée (« Senior, 8 ans minimum », « 7+ ans requis »).
  // La borne haute d'une fourchette (« 3 à 8 ans minimum ») n'est pas le minimum.
  const yearsThenKeyword = evidence.matchAll(/(?<!\d\s*(?:a|[-–—])\s*)(?<!\d)(\d{1,2})\s*\+?\s*ans(?:\s+d['’]experience)?[^.\n\d]{0,30}?\b(?:minimum|requis|exiges?|obligatoires?|ou plus)\b/g);
  if ([...yearsThenKeyword].some(match => Number(match[1]) > TOTAL_EXPERIENCE_YEARS)) {
    return "ancienneté exigée supérieure au profil";
  }
  // Un écart d'années sur UNE technologie (« 4 ans de React
  // requis, 2 ans établis ») ne bloque plus. Ces formulations ne bloquent que si le seuil
  // exigé dépasse l'expérience totale retenue pour le profil (TOTAL_EXPERIENCE_YEARS).
  const specificGap = evidence.match(/(\d{1,2})\s*ans[^\n]{0,100}\bcontre\s+(\d{1,2})\s*ans[^\n]{0,50}\bdemand/);
  if (specificGap && Number(specificGap[2]) > TOTAL_EXPERIENCE_YEARS) {
    return "ancienneté exigée supérieure au profil";
  }
  // Formulation produite par le déclassement déterministe du scanner : le premier
  // nombre est le seuil de l'offre, le second celui établi par le CV.
  const requiredThenEstablished = evidence.match(/(\d{1,2})\s*ans[^\n]{0,140}?\brequis[^\n]{0,100}?(\d{1,2})\s*ans[^\n]{0,60}?\betabli/);
  if (requiredThenEstablished && Number(requiredThenEstablished[1]) > TOTAL_EXPERIENCE_YEARS) {
    return "ancienneté exigée supérieure au profil";
  }
  const notReached = evidence.match(/(\d{1,2})\s*ans[^\n]{0,100}\b(?:n'est|ne sont)[^\n]{0,50}\b(?:demontr|atteint)/);
  if (notReached && Number(notReached[1]) > TOTAL_EXPERIENCE_YEARS) {
    return "ancienneté exigée supérieure au profil";
  }
  // Un score global ne doit jamais rendre autonome une offre dont une compétence
  // explicitement indispensable est absente du CV.
  // Ne compte que les compétences : un diplôme « obligatoire » (Bac+5, école d'ingénieur),
  // une durée d'expérience ou un employeur non nommé ne sont pas des motifs de blocage.
  // Les années au-delà du profil ont déjà été traitées ci-dessus.
  // Une compétence « indispensable » absente du CV n'est qu'un écart
  // secondaire dès qu'un axe du CV est une vraie partie du poste (Kubernetes à côté du cœur de
  // stack). Elle ne bloque plus que les postes sans aucun axe du CV.
  const competences = axeCv ? "" : evidence.split(/(?:[.;!?](?:\s|$)|\n)+/).filter(clause => !NON_COMPETENCE_CLAUSE.test(clause) && !DUREE_SEULE_CLAUSE.test(clause)).join("\n");
  if (/\b(?:indispensables?|obligatoires?|requis(?:e|es|s)?)\b[^.\n]{0,180}\b(?:absent|manquant|non demontr|n'est pas demontr|ne sont pas demontr)/.test(competences)
    || /\b(?:absent|manquant|non demontr|n'est pas demontr|ne sont pas demontr)[^.\n]{0,180}\b(?:indispensables?|obligatoires?|requis(?:e|es|s)?)\b/.test(competences)) {
    return "compétence indispensable non démontrée";
  }
  // « Ingénieur » / « Engineer » ne bloque pas : l'agent juge au cas par cas.
  // Les villes de search.alwaysAcceptedCities sont toujours dans la zone, même si le
  // calculateur de trajet est momentanément indisponible. Ailleurs, on conserve le
  // fail-closed autonome : une commune connue sans durée n'est pas une preuve.
  if (isAlwaysAcceptedCity(offer.location || "")) return "";
  // Un poste en télétravail complet est accepté partout
  // en France, sans calcul de trajet. La preuve doit être explicite et aucune mention de
  // présence ou d'hybride ne doit la contredire (isFullRemote, fail closed). Un lieu
  // explicitement étranger reste hors zone.
  // Sans lieu du tout, rien ne prouve la France : on retombe sur la règle du trajet.
  if (candidate.search.fullRemoteAnywhereInFrance && isFullRemote(offer) && (offer.location || "").trim()) {
    return lieuEnFrance(offer.location) ? "" : "télétravail complet hors de France";
  }
  if (lieuHorsZone(offer.location)) return `hors ${REGION_NAME || "zone"} sans télétravail complet`;
  // Sans limite de trajet configurée, ou sans aucun moyen de la calculer (ni PRIM_KEY ni
  // domicile), la zone seule tranche.
  if (!MAX_AUTONOMOUS_COMMUTE_MINUTES || COMMUTE_MODE === "none") return "";
  if (typeof offer.minutes !== "number" || !Number.isFinite(offer.minutes)) return "trajet non vérifié";
  if (offer.minutes > MAX_AUTONOMOUS_COMMUTE_MINUTES) return `trajet supérieur à ${MAX_AUTONOMOUS_COMMUTE_MINUTES} min`;
  return "";
}

export function isAutonomousOfferAllowed(offer: AutonomousOffer): boolean {
  return autonomousBlockReason(offer) === "";
}

export function autonomousQueueItems<T extends AutonomousOffer>(offers: T[]): T[] {
  return offers.filter(isAutonomousOfferAllowed);
}
