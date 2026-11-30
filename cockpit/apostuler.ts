// « À postuler » — la liste que le candidat traite à la main.
//
// Beaucoup de candidatures butent sur des murs qu'un humain franchit en cinq minutes :
// créer un compte candidat, répondre « oui » à une question sur soi, écrire un message
// libre, cliquer un mail de vérification, ne pas être un bot. Ce ne sont pas des défauts
// de l'agent — ce sont des choses qu'on n'a pas le droit de faire à la place de quelqu'un.
//
// Donc on inverse les rôles. Le robot garde ce qu'il fait mieux que le candidat :
// trouver les offres, juger l'adéquation, classer par distance, écrire la lettre, et
// SURTOUT retrouver l'URL de candidature réelle sur le site de l'employeur (le vrai
// travail de fouille). Le candidat fait le dernier mètre : il clique.
//
// Rien n'est codé en dur ici. Tout se dérive du journal des tentatives : l'URL vient
// du compte-rendu de l'agent, le mur aussi. Une liste écrite à la main deviendrait
// fausse dès la nuit suivante.

import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
// @ts-ignore — module JS sans types
import { distance, lireCache } from "./lib/geo.js";
import { paths } from "./config.ts";
import { Registre, canonUrl, clefOffre } from "./identite.ts";
import { normaliserJournal } from "./journal.ts";
import { contratRefuse } from "./scanner.ts";
import { careerRouteFields } from "./career_routes.ts";

const JOURNAL = paths.applications;
const RADAR = paths.radar;

interface Tentative {
  at: number; url: string; title: string; company: string;
  status: string; dryRun: boolean; report: string; lettre?: string;
}

function lireJournal(): Tentative[] {
  if (!existsSync(JOURNAL)) return [];
  // Même lecteur que journal.ts : sans quoi les deux pages compteraient le même
  // journal de deux façons différentes.
  return normaliserJournal(readFileSync(JOURNAL, "utf8")) as Tentative[];
}

// L'agent termine son rapport par l'adresse qu'il a utilisée. C'est la donnée la plus
// précieuse de tout le système : elle a coûté ~7 min de fouille, et elle épargne à
// au candidat de chercher lui-même où postuler.
//
// Deux formes, parce que l'agent écrit en prose : une phrase dédiée (« URL de la page
// de candidature : … ») ou, à défaut, la première URL d'apparence ATS du rapport.
// Une URL LinkedIn peut désormais être traitée dans le navigateur persistant via
// linkedin_apply.cjs. On préfère toujours une route employeur exacte déjà vérifiée.
function extraireUrl(rapport: string): string | null {
  const phrase = rapport.match(
    /URL (?:de (?:la )?(?:page de )?candidature|de candidature utilisée)[^:]*:\s*(\S+)/i,
  );
  const brute = phrase
    ? phrase[1]
    : rapport.match(
        /https?:\/\/(?!\S*linkedin\.com)\S*(?:jobs|career|recrut|apply|emploi|offers|missions|vacancy)\S*/i,
      )?.[0];
  if (!brute) return null;
  // L'agent écrit en Markdown : les ** et les ` collent aux URLs.
  const propre = brute.replace(/[.,;)»`*\]]+$/, "");
  return /^https?:\/\//.test(propre) ? propre : null;
}

// Ce que le candidat doit faire, dérivé du verdict de l'agent — pas d'une table écrite à la
// main qui mentirait dès demain.
const ACTION: Record<string, string> = {
  BLOQUE: "L'agent a trouvé le formulaire et s'est arrêté devant une exigence qu'il ne pouvait pas satisfaire à ta place.",
  ECHEC: "L'agent a échoué en cours de route. Le détail est dans son compte-rendu.",
  OFFRE_INTROUVABLE: "L'agent n'a pas trouvé l'offre sur le site de l'employeur. À vérifier, ou à abandonner.",
  DEJA_POSTULE: "Le site indique que tu as déjà postulé.",
};

// `suivi` = ce que le candidat a déjà engagé, reconnu par identité. Cette page proposait
// « à postuler » des offres qu'il avait déjà traitées : elle ne regardait que le
// journal de l'agent, jamais le suivi. Une candidature envoyée à la main, ou marquée
// ✅ sur Discord, était donc invisible ici.
export function aPostuler(suivi?: Registre, rows: Array<Record<string, string>> = [], snapshot?: { journal: Tentative[]; radar: Record<string, any> }) {
  const journal = snapshot?.journal ?? lireJournal();
  const communes = lireCache();

  const radar: Record<string, any> = snapshot?.radar ?? (existsSync(RADAR)
    ? JSON.parse(readFileSync(RADAR, "utf8"))
    : {});
  const parUrl = new Map<string, any>(
    Object.values(radar).map((o: any) => [o.url, o]),
  );
  // Le suivi peut porter une AUTRE adresse que le radar (offre entrée depuis LinkedIn,
  // revue depuis HelloWork) : sans index par identité, on perdrait ce que le radar sait
  // de l'offre, à commencer par le fait que l'annonce est fermée.
  const parClef = new Map<string, any>(
    Object.values(radar).map((o: any) => [clefOffre(o), o]),
  );

  // Une seule ligne par offre : la tentative la PLUS RÉCENTE fait foi. Sinon une offre
  // retentée trois fois apparaîtrait trois fois, et le candidat postulerait trois fois.
  const derniere = new Map<string, Tentative>();
  for (const t of journal) {
    if (t.dryRun) continue; // une simulation n'a rien tenté : elle ne prouve rien
    const vue = derniere.get(t.url);
    if (!vue || t.at > vue.at) derniere.set(t.url, t);
  }

  const lignes = [...derniere.values()].map((t) => {
    const o = parUrl.get(t.url) || {};
    // « Envoyé » ne veut plus dire seulement « l'agent a réussi » : si l'offre est dans
    // le suivi, le candidat s'en est occupé, d'une façon ou d'une autre. La laisser sous
    // « à faire » revient à lui demander de postuler deux fois.
    const dejaSuivie = !!suivi?.connait({ company: t.company, title: t.title, url: t.url });
    const envoye = t.status === "POSTULE" || dejaSuivie;
    return {
      company: t.company || "",
      title: t.title || "",
      lieu: o.location || "",
      km: distance(o.location, communes),
      // Ce qui rend la ligne actionnable : l'adresse exacte où cliquer.
      lien: extraireUrl(t.report || ""),
      lettre: t.lettre ? basename(t.lettre) : "",
      statut: dejaSuivie && t.status !== "POSTULE" ? "AU_SUIVI" : t.status,
      envoye,
      // Le contrat se rejuge ici aussi : le journal peut dater d'avant la règle, et
      // contenir des missions freelance que l'agent avait tenté d'attraper.
      contratRefuse: contratRefuse({ title: t.title, company: t.company }) || "",
      action: envoye ? "" : ACTION[t.status] || "",
      // Le témoignage intégral : c'est lui qui dit CE qui bloque, précisément.
      recit: t.report || "",
      at: t.at,
      offreUrl: t.url,
    };
  });

  // Le plus proche d'abord — le trajet se paie tous les jours, pendant des années.
  // Distance inconnue en fin de liste : une ignorance n'est pas un défaut de l'offre.
  const parDistance = (a: any, b: any) => (a.km ?? 1e6) - (b.km ?? 1e6);

  // Le statut décide, PAS la simple présence d'une URL. Un rapport OFFRE_INTROUVABLE
  // contient bien une adresse — mais c'est la page carrières que l'agent a fouillée
  // pour CONCLURE que le poste n'y est pas. La présenter sous un bouton « Postuler »
  // enverrait le candidat sur une liste d'offres qui ne le concernent pas. Une adresse
  // n'est un lien de candidature que si l'agent a atteint le formulaire.
  const atteintLeFormulaire = (l: any) => l.statut === "BLOQUE" || l.statut === "ECHEC";

  // ── La vraie file : le SUIVI, pas le journal du robot ─────────────────────────
  //
  // Les seules offres tentées par le robot ne sont pas la file : la trace d'un robot
  // arrêté n'est pas une file de travail, c'est un historique.
  //
  // La file de travail, c'est le suivi : toute ligne au statut « à postuler ». Le
  // journal ne sert qu'à ENRICHIR ces lignes de ce qu'il a de précieux, l'adresse
  // exacte du formulaire que l'agent a trouvée.
  const parIdentite = new Map<string, any>();
  for (const l of lignes) parIdentite.set(clefOffre({ company: l.company, title: l.title, url: l.offreUrl }), l);

  const backlog = (rows || [])
    .filter((r) => (r.status || "") === "à postuler")
    .map((r) => {
      const trace = parIdentite.get(clefOffre({ company: r.company, title: r.role, url: r.source }));
      const exactRadar = parUrl.get(r.source);
      const o = exactRadar || parClef.get(clefOffre({ company: r.company, title: r.role, url: r.source })) || {};
      // A pending identity can be refreshed to a new board URL. Do not project the
      // old listing's blocked/verified route onto that republish unless the radar
      // explicitly linked the new URL as an alias. The worker must inspect the live
      // listing, not inherit stale evidence merely because company+title still match.
      const linkedUrls = [o.url, o.listingUrl, ...(Array.isArray(o.applicationAliases) ? o.applicationAliases : [])]
        .map((url) => canonUrl(url)).filter(Boolean);
      const routeOwner = exactRadar || linkedUrls.includes(canonUrl(r.source)) ? o : { url: r.source };
      const traceMatchesListing = !trace?.offreUrl || canonUrl(trace.offreUrl) === canonUrl(r.source);
      const lieu = r.location || o.location || "";
      return {
        ...careerRouteFields(routeOwner),
        company: r.company || "",
        title: r.role || "",
        lieu,
        km: distance(lieu, communes),
        minutes: r.minutes ? Number(r.minutes) : null,
        // Le lien de candidature trouvé par l'agent s'il existe, sinon l'annonce.
        lien: (traceMatchesListing ? trace?.lien : "") || r.source || "",
        lienDirect: traceMatchesListing && !!trace?.lien,
        lettre: trace?.lettre || "",
        statut: trace?.statut || "",
        envoye: false,
        contratRefuse: contratRefuse({ title: r.role, company: r.company }) || "",
        // Une annonce fermée ne se retire pas de la file : le candidat a peut-être encore
        // envie de tenter le site carrière de l'employeur. Elle se signale, et passe
        // en fin de liste plutôt que de disparaître sans explication.
        morte: !!o.morte,
        motifMort: o.motifMort || "",
        // Date de la vérification qui a conclu à la clôture : un REOUVERT plus récent l'emporte
        // (application_history.ts/closedOfferEvidence). Le radar passé en métadonnées
        // exclut les offres mortes, cette date n'existe donc que sur la ligne de la file.
        lienVuLe: typeof o.lienVuLe === "number" ? o.lienVuLe : undefined,
        // Les PDF déjà produits pour cette candidature : un dossier généré une fois ne
        // doit pas se regénérer, il doit se retélécharger.
        cvPdf: r.cv_file || "",
        lettrePdf: r.cover_letter_file || "",
        salary: r.salary || o.salary || "",
        email: r.contact_email || o.email || "",
        fit_rating: r.fit_rating || "",
        verdict: o.verdict || r.fit_rating || "",
        // Le télétravail complet dispense du trajet : la file doit
        // porter la preuve lue par le scanner, sinon le garde-fou la croit à 0 min de rien.
        remote: o.remote || "",
        teletravailComplet: o.teletravailComplet === true,
        langue: o.langue || "",
        // La date de PUBLICATION de l'annonce, pas celle de l'entrée au suivi. Le score
        // de priorité pèse la fraîcheur : sans cette ligne il jugeait l'âge de la ligne
        // du tableur, ce qui n'a aucun rapport. L'enrichissement est fait ICI pour que
        // le dashboard et la notification classent dans le même ordre.
        date: o.date || "",
        peuCandidatures: !!o.peuCandidatures,
        action: trace?.action || "",
        // Tracker notes are the current evidence after a cross-board refresh. The
        // journal remains the fallback for rows that have not been refreshed.
        recit: r.notes || trace?.recit || "",
        at: Date.parse(r.date || "") || 0,
        offreUrl: r.source || "",
      };
    })
    .filter((l) => !l.contratRefuse)
    .sort((a, b) => Number(a.morte) - Number(b.morte) || parDistance(a, b));

  return {
    // Ce qui attend vraiment le candidat : sa file de candidatures à envoyer, la plus
    // proche d'abord, avec l'adresse directe quand l'agent l'avait déjà trouvée.
    aFaire: backlog,
    // Vérifiées, sans issue : poste absent du site, offre retirée, délai dépassé. On les
    // montre quand même — l'agent peut se tromper, et son récit permet de le contredire.
    sansIssue: lignes.filter((l) => !l.envoye && !(l.lien && atteintLeFormulaire(l))).sort(parDistance),
    envoyees: lignes.filter((l) => l.envoye).sort((a, b) => b.at - a.at),
  };
}
