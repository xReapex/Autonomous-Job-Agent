// L'identité d'une offre — la réponse à « est-ce que je l'ai déjà vue ? »
//
// Le système confondait « identité » et « adresse ». Un id de job board, une URL :
// ça identifie une ANNONCE, pas un POSTE. Or un employeur republie souvent le même
// poste à intervalles réguliers, et le diffuse en parallèle sur plusieurs plateformes :
// sans identité stable, chaque republication passerait pour une découverte et le même
// poste occuperait plusieurs lignes de suivi.
//
// Ici l'identité est l'EMPLOYEUR + LE POSTE. L'URL n'est plus qu'une preuve
// secondaire : utile quand elle correspond, jamais nécessaire.
//
// Les deux normalisateurs (clefBoite, clefPoste) viennent de lib/tri.js, partagé avec le
// tri des offres. Les redéfinir ici les ferait diverger, et deux définitions de « même offre »
// finiraient par se contredire.

// @ts-ignore — module CommonJS sans types
import { clefBoite, clefPoste } from "./lib/tri.js";

export interface OffreIdentifiable {
  company?: string;
  title?: string;
  url?: string;
  id?: string;
}

// ---------------------------------------------------------------------------
// L'adresse
// ---------------------------------------------------------------------------

// Deux URLs qui mènent à la même annonce s'écrivent rarement pareil : paramètres de
// suivi (?trk=, ?utm_source=), sous-domaine de langue (fr.linkedin vs www.linkedin),
// slug encodé ou non. On réduit chaque adresse à ce qui l'identifie vraiment : le
// numéro d'annonce du board, quand il existe.
const ID_PAR_BOARD: Array<{ re: RegExp; prefixe: string }> = [
  { re: /linkedin\.com\/jobs\/view\/(?:[^/?#]*?-)?(\d{6,})/i, prefixe: "linkedin" },
  { re: /linkedin\.com\/jobs\/view\/(\d{6,})/i, prefixe: "linkedin" },
  { re: /hellowork\.com\/[^/]+\/emplois\/(\d+)\.html/i, prefixe: "hellowork" },
  { re: /apec\.fr\/.*?detail-offre\/([a-z0-9-]+)/i, prefixe: "apec" },
  { re: /candidat\.francetravail\.fr\/offres\/recherche\/detail\/([\w-]+)/i, prefixe: "francetravail" },
  { re: /indeed\.[a-z.]+\/(?:viewjob\?jk=|voir-emploi\?jk=)([a-f0-9]+)/i, prefixe: "indeed" },
  { re: /welcometothejungle\.com\/[a-z]{2}\/companies\/([^/]+)\/jobs\/([a-z0-9_-]+)/i, prefixe: "wttj" },
  { re: /jobs\.lever\.co\/([^/]+)\/([a-z0-9-]+)/i, prefixe: "lever" },
  { re: /(?:boards|job-boards)\.greenhouse\.io\/([^/]+)\/jobs\/(\d+)/i, prefixe: "greenhouse" },
  { re: /([a-z0-9-]+)\.teamtailor\.com\/jobs\/(\d+)/i, prefixe: "teamtailor" },
  { re: /jobs\.smartrecruiters\.com\/([^/]+)\/(\d+)/i, prefixe: "smartrecruiters" },
];

export function canonUrl(u?: string): string {
  const brut = (u || "").trim();
  if (!brut) return "";
  for (const { re, prefixe } of ID_PAR_BOARD) {
    const m = re.exec(brut);
    if (m) return `${prefixe}:${m.slice(1).join(":").toLowerCase()}`;
  }
  // Adresse quelconque : on retire le protocole, le www/fr de tête, la query de
  // suivi et la barre finale. Ce qui reste distingue encore deux annonces d'un même
  // site carrières, sans être sensible à la façon dont le lien a été copié.
  let s = brut.toLowerCase();
  try {
    const url = new URL(brut);
    const host = url.hostname.replace(/^(www|fr|m)\./, "");
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm(?:_|$)|trk|tracking|gh_src$|ref$|source$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    s = host + url.pathname.replace(/\/+$/, "") + url.search;
  } catch {
    s = s.replace(/^https?:\/\//, "").replace(/^(www|fr|m)\./, "").split(/[?#]/)[0];
  }
  return s.replace(/\/+$/, "");
}

// ---------------------------------------------------------------------------
// L'identité
// ---------------------------------------------------------------------------

// Un employeur anonyme n'identifie rien : « Développeur PHP » sans nom d'entreprise
// pourrait être n'importe laquelle des quarante annonces du même intitulé. Dans ce
// cas seule l'adresse fait foi, et l'offre ne sera dédoublonnée que contre elle-même.
export function clefOffre(o: OffreIdentifiable): string {
  const boite = clefBoite(o.company || "");
  const poste = clefPoste(o.title || "");
  if (!boite || !poste) return canonUrl(o.url) ? `url:${canonUrl(o.url)}` : "";
  return `${boite}|${poste}`;
}

export const estClefEmployeur = (k: string) => !!k && !k.startsWith("url:");

// « Développeur Backend » et « Développeur Backend - Équipe Paiement » sont la
// même candidature ; « Dev PHP » et « Dev PHP React » ne le sont pas forcément, d'où
// le seuil de 12 caractères, qui empêche un intitulé très court d'avaler tout le
// catalogue d'un employeur. Même règle que tri.js, volontairement.
export function memePoste(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || (a.length >= 12 && b.startsWith(a)) || (b.length >= 12 && a.startsWith(b));
}

// Un même employeur s'écrit rarement deux fois pareil d'un board à l'autre : un sigle
// (« IRSE »), son nom développé (« Institut de Recherche St Exemple ») ou les deux
// ensemble. Sans rapprochement, ce seraient trois clefs, donc trois offres pour le
// radar, alors que c'est un seul poste.
//
// Deux règles, toutes deux exigeant que le POSTE corresponde par ailleurs (c'est
// l'appelant qui le vérifie), ce qui rend un faux positif très improbable :
//   • un sigle court contenu dans le nom long (« irse » dans « irse institut … ») ;
//   • un recouvrement de mots d'au moins 75 %, qui absorbe les variantes d'écriture
//     (« st » contre « saint », un « groupe » en plus, un trait d'union en moins).
const motsSignificatifs = (s: string) => s.split(" ").filter((w) => w.length >= 3);
const MOTS_ENTREPRISE_GENERIQUES = new Set([
  "conseil", "consulting", "digital", "france", "group", "groupe", "international",
  "partners", "recrutement", "services", "software", "solutions", "technologies", "technology",
]);

export function memeBoite(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const ma = motsSignificatifs(a), mb = motsSignificatifs(b);
  if (!ma.length || !mb.length) return false;
  // Sigle : un seul mot court, soit présent tel quel dans l'autre nom, soit formé de
  // ses initiales. Un sigle ne reprend pas toujours exactement les initiales des mots
  // longs (une lettre peut venir d'un « St » ou d'un mot de liaison),
  // donc on cherche les lettres du sigle DANS L'ORDRE parmi toutes les initiales.
  // C'est tolérant aux mots de liaison, et le poste doit correspondre par ailleurs.
  const sousSuite = (court: string, initiales: string) => {
    let i = 0;
    for (const c of initiales) if (c === court[i] && ++i === court.length) return true;
    return i === court.length;
  };
  const sigle = (court: string[], long: string[], longBrut: string) => {
    if (court.length !== 1) return false;
    const s = court[0];
    if (s.length < 3 || s.length > 6) return false;
    if (long.includes(s)) return true;
    const initiales = longBrut.split(" ").filter(Boolean).map((w) => w[0]).join("");
    return initiales.length >= s.length && sousSuite(s, initiales);
  };
  if (sigle(ma, mb, b) || sigle(mb, ma, a)) return true;
  // Recouvrement de mots, mesuré sur le nom le plus court.
  const [petit, grand, petitBrut] = ma.length <= mb.length ? [ma, mb, a] : [mb, ma, b];
  // A board often publishes the parent brand while another publishes the exact
  // subsidiary (e.g. "Brand" / "Brand Protection Juridique"). A long,
  // distinctive single-token brand is safe when the role also matches; generic
  // agency words such as "Digital" or "Consulting" are deliberately excluded.
  if (petit.length === 1 && petitBrut.trim().split(/\s+/).length === 1) {
    const marque = petit[0];
    return marque.length >= 7 && !MOTS_ENTREPRISE_GENERIQUES.has(marque) && grand.includes(marque);
  }
  if (petit.length < 2) return false;
  const ens = new Set(grand);
  const communs = petit.filter((w) => ens.has(w)).length;
  return communs / petit.length >= 0.75;
}

// ---------------------------------------------------------------------------
// Le registre
// ---------------------------------------------------------------------------

export interface Entree {
  clef: string;
  boite: string;
  poste: string;
  urls: Set<string>;
  meta?: any;          // ce que l'appelant veut rattacher (verdict, ligne de suivi…)
}

// Un Set ne suffit pas : la correspondance « même employeur + intitulé qui contient
// l'autre » n'est pas une égalité, elle demande de parcourir les postes du même
// employeur. On indexe donc par employeur, ce qui garde le coût négligeable (une
// poignée de postes par boîte) sans retomber sur une comparaison quadratique.
export class Registre {
  private parBoite = new Map<string, Entree[]>();
  private parUrl = new Map<string, Entree>();

  get taille(): number {
    return this.parUrl.size + [...this.parBoite.values()].reduce((n, l) => n + l.length, 0);
  }

  ajouter(o: OffreIdentifiable, meta?: any): Entree {
    const existante = this.trouver(o);
    if (existante) {
      const cu = canonUrl(o.url);
      if (cu) { existante.urls.add(cu); this.parUrl.set(cu, existante); }
      // Une annonce sans nom d'employeur avait été indexée sur sa seule adresse ;
      // si la même offre revient nommée, elle devient reconnaissable par employeur.
      // Sans cette reprise, la version nommée d'une offre déjà connue passerait pour
      // neuve la prochaine fois qu'elle change d'URL.
      if (!existante.boite) {
        const boite = clefBoite(o.company || "");
        const poste = clefPoste(o.title || "");
        if (boite && poste) {
          existante.boite = boite; existante.poste = poste; existante.clef = `${boite}|${poste}`;
          const l = this.parBoite.get(boite) || [];
          l.push(existante);
          this.parBoite.set(boite, l);
        }
      }
      if (meta !== undefined && existante.meta === undefined) existante.meta = meta;
      return existante;
    }
    const boite = clefBoite(o.company || "");
    const poste = clefPoste(o.title || "");
    const cu = canonUrl(o.url);
    const e: Entree = { clef: clefOffre(o), boite, poste, urls: new Set(cu ? [cu] : []), meta };
    if (boite && poste) {
      const l = this.parBoite.get(boite) || [];
      l.push(e);
      this.parBoite.set(boite, l);
    }
    if (cu) this.parUrl.set(cu, e);
    return e;
  }

  // Recharge une identité déjà décidée dans un cycle précédent. On ne garde sur le
  // disque que la clef (« boite|poste ») et les adresses vues : c'est tout ce qu'il
  // faut pour reconnaître une republication, et ça tient en une ligne par offre.
  restaurer(clef: string, urls: string[] = []) {
    if (!clef) return;
    const dejaVue = urls.map(canonUrl).filter(Boolean).find((u) => this.parUrl.has(u));
    if (dejaVue) { for (const u of urls.map(canonUrl).filter(Boolean)) this.parUrl.set(u, this.parUrl.get(dejaVue)!); return; }
    const url = clef.startsWith("url:");
    const [boite, poste] = url ? ["", ""] : clef.split("|");
    const e: Entree = { clef, boite: boite || "", poste: poste || "", urls: new Set() };
    for (const u of [...(url ? [clef.slice(4)] : []), ...urls].map(canonUrl).filter(Boolean)) {
      e.urls.add(u); this.parUrl.set(u, e);
    }
    if (e.boite && e.poste) {
      const l = this.parBoite.get(e.boite) || [];
      l.push(e);
      this.parBoite.set(e.boite, l);
    }
  }

  // L'adresse d'abord (certitude), l'employeur + poste ensuite (reconnaissance).
  trouver(o: OffreIdentifiable): Entree | null {
    const cu = canonUrl(o.url);
    if (cu) { const e = this.parUrl.get(cu); if (e) return e; }
    const boite = clefBoite(o.company || "");
    const poste = clefPoste(o.title || "");
    if (!boite || !poste) return null;
    for (const e of this.parBoite.get(boite) || []) {
      if (memePoste(e.poste, poste)) return e;
    }
    // Pas de correspondance exacte sur le nom d'employeur : on cherche une variante
    // d'écriture. Le balayage est linéaire sur les employeurs connus (quelques
    // centaines), et il ne se déclenche que quand la voie rapide a échoué.
    for (const [autre, entrees] of this.parBoite) {
      if (autre === boite || !memeBoite(autre, boite)) continue;
      for (const e of entrees) if (memePoste(e.poste, poste)) return e;
    }
    return null;
  }

  // Rattacher une adresse à une identité connue, c'est aussi la rendre trouvable
  // par cette adresse : sans l'entrée dans l'index, une republication qui perd son
  // nom d'employeur n'a plus rien pour se faire reconnaître et repasse pour neuve.
  lier(e: Entree, u?: string) {
    const cu = canonUrl(u);
    if (!cu) return;
    e.urls.add(cu);
    this.parUrl.set(cu, e);
  }

  connait(o: OffreIdentifiable): boolean {
    return this.trouver(o) !== null;
  }
}

// Réduit une liste d'offres à une par identité. `preferer` départage deux annonces
// du même poste : renvoyer un nombre, le plus GRAND gagne. Les perdantes sont
// rendues à part (elles doivent être marquées « vues », pas simplement jetées, sinon
// elles reviennent au cycle suivant).
export function fusionner<T extends OffreIdentifiable>(
  offres: T[],
  preferer: (o: T) => number = () => 0,
): { gardees: T[]; doublons: Array<{ garde: T; doublon: T }> } {
  const reg = new Registre();
  const gardees: T[] = [];
  const doublons: Array<{ garde: T; doublon: T }> = [];
  for (const o of offres) {
    const e = reg.trouver(o);
    if (!e) { reg.ajouter(o, o); gardees.push(o); continue; }
    const tenant = e.meta as T;
    if (preferer(o) > preferer(tenant)) {
      // La nouvelle est meilleure : elle prend la place, l'ancienne devient doublon.
      const i = gardees.indexOf(tenant);
      if (i >= 0) gardees[i] = o;
      e.meta = o;
      reg.lier(e, o.url);
      doublons.push({ garde: o, doublon: tenant });
    } else {
      reg.lier(e, o.url);
      doublons.push({ garde: tenant, doublon: o });
    }
  }
  return { gardees, doublons };
}
