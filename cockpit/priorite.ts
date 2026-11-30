// Par quoi commencer ?
//
// L'utilisateur a vingt-deux candidatures à envoyer et une soirée. Les trier par temps de
// trajet répond à une seule question ; il en pose trois, et elles ne se compensent pas :
//
//   « est-ce que ça vaut encore le coup ? »  → la fraîcheur de l'annonce
//   « est-ce que je veux y aller tous les jours ? » → le trajet
//   « combien de temps ça va me prendre ? »  → le formulaire déjà trouvé, la lettre écrite
//
// Le score n'est PAS une opinion de la machine sur la qualité du poste : le fit a déjà
// été jugé en amont, et toutes les offres qui arrivent ici l'ont passé. C'est un ordre
// de passage, rien de plus. Il est donc borné, décomposé en trois parts rondes, et il
// rend ses raisons : l'utilisateur doit pouvoir dire « non, celle-là d'abord » et avoir raison.

import { isFullRemote } from "./teletravail.ts";
import { SALARY_FLOOR_KE } from "./config.ts";

export interface OffrePriorisable {
  date?: string;          // date de publication de l'annonce
  age?: number | null;    // ou son âge déjà calculé, en jours
  minutes?: number | null; // trajet porte-à-porte
  km?: number | null;
  remote?: string;        // libellé télétravail du board
  teletravailComplet?: boolean; // preuve de 100 % télétravail lue par le scanner
  lienDirect?: boolean;   // l'adresse du formulaire est connue
  lettre?: string;        // une lettre a déjà été écrite
  salary?: string;
  peuCandidatures?: boolean;
  morte?: boolean;
  verdict?: string;
}

export interface Priorite {
  score: number;          // 0 à 100
  raisons: string[];      // ce qui la fait monter, formulé pour être lu
  frein: string;          // ce qui la fait descendre, s'il y a lieu
}

function ageDe(o: OffrePriorisable): number | null {
  if (typeof o.age === "number") return o.age;
  if (!o.date) return null;
  const t = Date.parse(o.date.length === 10 ? o.date + "T12:00:00Z" : o.date);
  return Number.isNaN(t) ? null : Math.floor((Date.now() - t) / 86400000);
}

// Une annonce de trois jours et une annonce d'un mois ne se valent pas : la seconde a
// déjà reçu ses candidatures, et souvent son candidat. C'est le facteur le plus
// décisif, donc la part la plus lourde. Une date inconnue vaut la moyenne : ne pas
// savoir n'est ni une qualité ni un défaut.
function partFraicheur(age: number | null): { pts: number; note: string } {
  if (age === null) return { pts: 20, note: "" };
  // « publiée à l'instant » contredisait la pastille d'âge de la carte, qui affiche
  // « hier » pour une annonce d'un jour. Deux libellés pour la même donnée, à cinq
  // centimètres l'un de l'autre, c'est une incohérence que l'œil attrape tout de suite.
  if (age <= 2) return { pts: 40, note: "annonce toute fraîche" };
  if (age <= 7) return { pts: 34, note: "publiée cette semaine" };
  if (age <= 14) return { pts: 24, note: "" };
  if (age <= 30) return { pts: 12, note: "" };
  return { pts: 4, note: "" };
}

// Le trajet se paie deux fois par jour, cinq jours sur sept, pendant des années. Une
// heure et demie aller, c'est trois heures quotidiennes : ce n'est pas un détail de
// confort, c'est une part de la vie.
function partTrajet(min: number | null | undefined, km: number | null | undefined): { pts: number; note: string; frein: string } {
  if (min == null) {
    if (km == null) return { pts: 15, note: "", frein: "" };
    return { pts: km <= 15 ? 24 : km <= 25 ? 15 : 6, note: "", frein: km > 25 ? "loin" : "" };
  }
  if (min <= 40) return { pts: 30, note: `${min} min de trajet`, frein: "" };
  if (min <= 55) return { pts: 25, note: `${min} min de trajet`, frein: "" };
  if (min <= 70) return { pts: 18, note: "", frein: "" };
  if (min <= 85) return { pts: 9, note: "", frein: "" };
  return { pts: 2, note: "", frein: `${min} min de trajet` };
}

// Ce qui coûte du temps À L'UTILISATEUR, pas à la machine. Retrouver où postuler sur le site
// d'un employeur prend sept minutes ; l'agent l'a parfois déjà fait. Une annonce qui
// affiche son salaire évite en plus un tour de négociation à l'aveugle.
// Le plancher salarial du candidat (config salaryFloorEur, critère validé, jamais à deviner ;
// 0 = aucun plancher, la fourchette n'est alors pas jugée). Une
// annonce qui plafonne en dessous n'est pas une opportunité, c'est une perte de temps ;
// une annonce dont le bas de fourchette dépasse déjà le plancher est un bon signe. Entre
// les deux (« 26 - 45 k€ »), on ne tranche pas : la négociation existe.
const PLANCHER_KE = SALARY_FLOOR_KE;
export function fourchette(s?: string): { bas: number; haut: number } | null {
  const t = String(s || "").replace(/[\u202f\u00a0]/g, " ");
  const n = [...t.matchAll(/(\d[\d ]{1,8})\s*(k)?/gi)]
    .map((m) => ({ v: Number(m[1].replace(/ /g, "")), k: !!m[2] }))
    .map((x) => (x.k ? x.v : x.v >= 1000 ? Math.round(x.v / 1000) : x.v))
    .filter((v) => v >= 10 && v <= 500);
  if (!n.length) return null;
  return { bas: Math.min(...n), haut: Math.max(...n) };
}

function partFacilite(o: OffrePriorisable): { pts: number; notes: string[]; frein: string } {
  const notes: string[] = [];
  let pts = 0, frein = "";
  if (o.lienDirect) { pts += 18; notes.push("formulaire déjà trouvé"); }
  if (o.lettre) { pts += 6; notes.push("lettre déjà écrite"); }
  const f = fourchette(o.salary);
  if (f && PLANCHER_KE > 0) {
    if (f.haut < PLANCHER_KE) { pts -= 12; frein = `plafonne à ${f.haut} k€`; }
    else if (f.bas >= PLANCHER_KE) { pts += 10; notes.push(`démarre à ${f.bas} k€`); }
    else pts += 4;              // fourchette à cheval : ni bon ni mauvais signe
  } else if (f || o.salary) pts += 6;
  // Peu de candidatures reçues : le seul signal qu'on ait sur la concurrence. Rare
  // (3 % des offres APEC), donc il mérite de peser et d'être dit en toutes lettres.
  if (o.peuCandidatures) { pts += 10; notes.unshift("peu de candidatures reçues"); }
  return { pts, notes, frein };
}

export function priorite(o: OffrePriorisable): Priorite {
  // Une annonce fermée ne se classe pas : elle finit la liste, quoi qu'elle vaille.
  if (o.morte) return { score: 0, raisons: [], frein: "annonce fermée" };

  const age = ageDe(o);
  const f = partFraicheur(age);
  // Télétravail complet : aucun trajet quotidien, quelle que soit la
  // ville de rattachement. Il vaut le meilleur trajet, pas le « loin » d'une ville éloignée.
  const t = isFullRemote(o) ? { pts: 30, note: "100 % télétravail", frein: "" } : partTrajet(o.minutes, o.km);
  const e = partFacilite(o);

  const raisons = [f.note, t.note, ...e.notes].filter(Boolean).slice(0, 3);
  return { score: Math.round(f.pts + t.pts + e.pts), raisons, frein: e.frein || t.frein };
}

// Ordre de passage : le score décroît, et à score égal la plus fraîche passe devant
// (deux offres également commodes, autant tenter celle qui vient de sortir).
export function parPriorite(a: OffrePriorisable, b: OffrePriorisable): number {
  return priorite(b).score - priorite(a).score || (ageDe(a) ?? 999) - (ageDe(b) ?? 999);
}
