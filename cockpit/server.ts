// Job Cockpit — local web dashboard.
// Runs the linkedin-search CLI (vendor/linkedin-search) and reads/writes the tracker CSV.
// No external dependencies — plain Bun.serve. Paths and settings: config.ts.
//
//   cd cockpit && bun run server.ts        (PORT env, or: bun run server.ts --port 5180)
//
import { basename, join, resolve, sep } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { startJob, getJob, jobView, slugify, type JobKind } from "./agent.ts";
import { startScanner, getScannerState, getRadarOffers, triggerCycle, contratRefuse } from "./scanner.ts";
import { harvest, inZone } from "./sources.ts";
import { startReportScheduler, previewReport, sendReportNow, getDismissedIds, dismissByIds, undismissByIds, recommendationOf, verdictProposable } from "./report.ts";
import { startDiscordBot } from "./discord_bot.ts";
import { fetchJobDescription, robustFetchText } from "./fetcher.ts";
import { handleActionRequest } from "./actions.ts";
import { aPostuler } from "./apostuler.ts";
import {
  COLONNES as TRACKER_COLUMNS, STATUTS, REPONSES, lireSuivi, ecrireSuivi, migrer,
  statistiques, etatRelance, registreSuivi, dedoublonner, aujourdhui, changerStatut, type Ligne,
} from "./suivi.ts";

import { clefOffre, Registre } from "./identite.ts";
import { refreshMany, minutesOf, loadCache } from "./trajet.ts";
import { priorite, parPriorite } from "./priorite.ts";
import { analyzeAutonomousQueue, readApplicationHistory as lireJournalCandidatures } from "./application_history.ts";
import { isLinkedinJobUrl, probeLinkedinSession } from "./automation_queue.ts";
import {
  candidate, COCKPIT_DIR, CRITERIA_MD, CV_PDF, CV_TEX, HOME_LABEL, JC_DATA, LINKEDIN_CLI_DIR, MAX_COMMUTE_MINUTES,
  PROFILE_FACTS_MD, BUN_BIN, paths,
} from "./config.ts";
import { zoneLabel, REGION_NAME } from "./zone.ts";
import { letterTemplatePath } from "./letter_pdf.ts";

const WEBUI_DIR = COCKPIT_DIR;
// Installation neuve : pas encore de journal = aucun historique (pas une panne). Un
// journal présent mais illisible reste une erreur (l'autonomie ne devine pas).
const readApplicationHistory = async () => (existsSync(paths.applications) ? lireJournalCandidatures() : []);
const LINKEDIN_CLI = LINKEDIN_CLI_DIR;
const FIT_STORE = paths.fitResults;   // persisted fit verdicts keyed by job URL
const portArg = process.argv.indexOf("--port");
const PORT = portArg !== -1 ? Number(process.argv[portArg + 1]) : Number(process.env.PORT || 5180);
// LinkedIn geoId of France (public fact): used when the manual search asks for "France".
const LINKEDIN_FRANCE_GEOID = "105015875";

// ---------- Lecture ouverte, action fermée ----------
//
// Tout est protégé par DASH_USER / DASH_PASS. Ce n'est PAS une précaution de principe :
// sans authentification, l'URL publique du dashboard donnerait à n'importe qui
//   PUT /api/tracker           → réécrire le suivi de candidatures
//   DELETE /api/fits           → effacer les verdicts du radar
//   POST /api/assistant/*      → lancer `claude` en headless (calcul arbitraire, facturé)
//   POST /api/report/send      → écrire sur le canal de notification de l'utilisateur
//   POST /a/<action>/<id>      → marquer une offre postulée / l'ignorer / préparer un dossier
//   POST /api/scanner/run      → déclencher des scans
//   GET  /api/file             → lire des fichiers du disque
// Masquer les boutons du dashboard ne fermerait rien : c'est la route qui compte.
//
// Basic Auth n'est sûre que derrière HTTPS (reverse proxy, tunnel) : en HTTP clair sur
// Internet, les identifiants circulent en clair. Sans DASH_PASS, le dashboard est
// ouvert (usage local uniquement) et le démarrage le signale.
const AUTH_USER = process.env.DASH_USER || "admin";
const AUTH_PASS = process.env.DASH_PASS || "";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
function isAuthed(req: Request): boolean {
  if (!AUTH_PASS) return true; // no password configured → open (dev)
  const h = req.headers.get("authorization") || "";
  const m = /^Basic\s+(.+)$/i.exec(h);
  if (!m) return false;
  let dec = "";
  try { dec = Buffer.from(m[1], "base64").toString("utf8"); } catch { return false; }
  const i = dec.indexOf(":");
  if (i < 0) return false;
  return safeEqual(dec.slice(0, i), AUTH_USER) && safeEqual(dec.slice(i + 1), AUTH_PASS);
}
// Les seules routes ouvertes : elles LISENT, et rien d'autre. Toute route ajoutée
// ici doit être vérifiée comme telle — une lecture qui déclenche un scan, un envoi
// ou une écriture n'a rien à y faire.
// Une adresse stable est devinable : l'obscurité ne protège rien. Tout ce qui montre les
// données perso de l'utilisateur (nom, entreprises, lettres) reste derrière le mot de
// passe. Seul le simple état du scanner reste public : il ne révèle rien.
const PUBLIC = new Set([
  "/api/scanner/status",
]);
const estPublic = (req: Request) =>
  req.method === "GET" && PUBLIC.has(new URL(req.url).pathname);

function authChallenge(): Response {
  return new Response("Authentification requise.", {
    status: 401,
    headers: { "www-authenticate": 'Basic realm="Job Cockpit", charset="UTF-8"' },
  });
}

// Le suivi (lecture, écriture, colonnes, statistiques) vit dans suivi.ts : trois
// copies de la logique CSV cohabitaient ici, dans report.ts et dans le navigateur, et
// chacune réécrivait le fichier avec SA liste de colonnes.
const readTrackerAsync = lireSuivi;

// ---------- fit results store (persisted verdicts) ----------
type FitRec = { verdict: string; title?: string; company?: string; date: string };
async function readFits(): Promise<Record<string, FitRec>> {
  const file = Bun.file(FIT_STORE);
  if (!(await file.exists())) return {};
  try { return JSON.parse(await file.text()) as Record<string, FitRec>; } catch { return {}; }
}
async function writeFits(map: Record<string, FitRec>) {
  await Bun.write(FIT_STORE, JSON.stringify(map, null, 2));
}

// ---------- linkedin-search CLI proxy ----------
async function runLinkedin(args: string[]): Promise<{ ok: boolean; data?: any; error?: string }> {
  const proc = Bun.spawn([BUN_BIN, "run", "src/cli.ts", ...args], {
    cwd: LINKEDIN_CLI,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) return { ok: false, error: (err || out || `exit ${code}`).trim() };
  try {
    return { ok: true, data: JSON.parse(out) };
  } catch {
    return { ok: false, error: `Sortie non-JSON du CLI: ${out.slice(0, 200)}` };
  }
}

// ---------- assistant prompts ----------
interface JobPosting {
  title?: string; company?: string; location?: string;
  url?: string; description?: string; contact?: string;
}

function offerBlock(b: JobPosting): string {
  const lines = [
    b.title && `Intitulé : ${b.title}`,
    b.company && `Entreprise : ${b.company}`,
    b.location && `Lieu : ${b.location}`,
    b.url && `URL : ${b.url}`,
    b.contact && `Contact : ${b.contact}`,
    b.description && `Description :\n${b.description}`,
  ].filter(Boolean);
  return lines.join("\n");
}

// Le profil du candidat, lu à chaque tâche dans la configuration (jamais figé dans le code) :
// candidate.json (identité professionnelle), profile_facts.md (faits vérifiés), criteria.md
// (ciblage). L'assistant n'a donc rien à deviner ni à aller chercher.
function lireConfig(path: string, max = 12_000): string {
  try { return existsSync(path) ? readFileSync(path, "utf8").trim().slice(0, max) : ""; } catch { return ""; }
}
export function profileBlock(): string {
  const c = candidate;
  const identite = [
    c.name && `Nom : ${c.name}`,
    c.headline && `Intitulé recherché : ${c.headline}`,
    c.experienceYears && `Expérience totale : ${c.experienceYears} ans`,
    HOME_LABEL && `Domicile : ${HOME_LABEL}`,
    c.availability && `Disponibilité : ${c.availability}`,
  ].filter(Boolean).join("\n");
  const faits = lireConfig(PROFILE_FACTS_MD);
  const criteres = lireConfig(CRITERIA_MD);
  return [
    `PROFIL CANDIDAT (config/candidate.json)\n${identite || "(non renseigné)"}`,
    faits && `FAITS VÉRIFIÉS (config/profile_facts.md, font foi, ne rien inventer au-delà)\n${faits}`,
    criteres && `CRITÈRES DE RECHERCHE (config/criteria.md)\n${criteres}`,
    existsSync(CV_PDF) && `CV (PDF de l'utilisateur, lisible avec pdftotext) : ${CV_PDF}`,
  ].filter(Boolean).join("\n\n");
}

function buildPrompt(kind: JobKind, b: JobPosting, slug: string): string {
  const offer = offerBlock(b);
  const profil = profileBlock();
  const fetchNote = b.url
    ? "Si la description est absente ou incomplète, récupère le détail de l'offre via WebFetch sur l'URL.\n"
    : "";
  // Anti-slop: keep generated Markdown free of the em-dash tell (rendered in the UI).
  const noDash = "Dans tout texte affiché, n'utilise jamais de tiret cadratin (—) ni demi-cadratin (–) : préfère une virgule, deux-points ou une parenthèse.\n";
  if (kind === "fit") {
    return `Tu es l'assistant candidature de ce dépôt. Le profil du candidat est ci-dessous.
${fetchNote}Évalue l'adéquation (fit) entre le profil et cette offre. NE crée AUCUN fichier.

${profil}

OFFRE
${offer}

${noDash}Rends UNIQUEMENT un rapport Markdown en français, concis :
## Verdict : Fort / Moyen / Faible
**Forces** (3 puces reliées à l'offre)
**Écarts** (2 puces honnêtes)
**Recommandation** (1-2 phrases : postuler ou non, comment se positionner).`;
  }
  if (kind === "interview") {
    return `Tu es l'assistant candidature de ce dépôt. Le profil du candidat est ci-dessous.
${fetchNote}Prépare le candidat à un entretien pour cette offre. NE crée AUCUN fichier.

${profil}

OFFRE
${offer}

${noDash}Rends UNIQUEMENT du Markdown français :
## 5 questions probables
Pour chacune : la question + une trame de réponse STAR ancrée sur le profil réel.
## 5 questions à poser
## 3 arguments à mettre en avant`;
  }
  // apply : dossier complet (fit + CV + lettre, compilés en PDF) dans $JC_DATA/drafts.
  const drafts = paths.drafts;
  const cvTexOk = !!CV_TEX && existsSync(CV_TEX);
  const cvConsigne = cvTexOk
    ? `- CV : base = \`${CV_TEX}\` (le gabarit LaTeX de l'utilisateur, compile avec **pdflatex**, garde sa mise en page et son nombre de pages).`
    : `- CV : le PDF de l'utilisateur \`${CV_PDF}\` est joint tel quel. NE le régénère PAS (aucun gabarit LaTeX de CV n'est configuré : config/candidate.json → cvTex).`;
  const cvEtape = cvTexOk
    ? `2. Copie \`${CV_TEX}\` → \`${drafts}/cv_${slug}.tex\`, puis CIBLE-le sur l'offre SANS rien inventer : réécris le résumé pour l'offre, réordonne/ajuste les puces d'expérience et l'ordre des compétences pour mettre en avant ce que l'offre demande (n'ajoute jamais une compétence absente du profil). Compile avec pdflatex dans \`${drafts}\`.`
    : `2. (CV inchangé : rien à produire.)`;
  return `Tu es l'assistant candidature de ce dépôt. Le profil du candidat est ci-dessous.
${fetchNote}
${profil}

OFFRE
${offer}

Utilise IMPÉRATIVEMENT les gabarits existants. NE crée PAS de nouveau design :
${cvConsigne}
- Lettre : base = \`${letterTemplatePath()}\` (compile avec **pdflatex**). Elle contient les marqueurs \`%%NAME%%\`, \`%%HEADLINE%%\`, \`%%CONTACT%%\`, \`%%DATE%%\`, \`%%CORPS%%\` à remplacer (le nom, l'intitulé et les coordonnées viennent du PROFIL CANDIDAT).

Étapes (tous les fichiers dans \`${drafts}\`, crée le dossier s'il manque) :
1. Évalue brièvement le fit (2-3 phrases).
${cvEtape}
3. Copie le gabarit de lettre → \`${drafts}/cover_${slug}.tex\`, remplace les marqueurs : \`%%DATE%%\` (date du jour en français), \`%%CORPS%%\` (formule d'appel, 2-3 paragraphes ciblés reliant le profil réel à l'offre, formule de politesse, signature). Compile avec pdflatex. 1 page.
4. Vérifie : les PDF compilent sans erreur, la lettre tient sur 1 page, aucun marqueur \`%%…%%\` résiduel. Recompile jusqu'à ce que ce soit bon.

${noDash}Termine par un rapport Markdown français : verdict de fit, ce que tu as ciblé, et la liste des fichiers PDF produits (\`cover_${slug}.pdf\`${cvTexOk ? `, \`cv_${slug}.pdf\`` : ""}).`;
}

// Ce que l'interface a besoin de savoir du profil pour se libeller (nom, zone, limites).
// Derrière l'authentification ; ne contient aucun secret.
export function publicConfig() {
  const c = candidate;
  const channels = String(process.env.NOTIFY_CHANNELS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return {
    name: c.name, firstName: c.firstName, lastName: c.lastName,
    email: c.email, phone: c.phone, headline: c.headline,
    homeLabel: HOME_LABEL, zoneLabel: zoneLabel(), regionName: REGION_NAME,
    maxCommuteMinutes: MAX_COMMUTE_MINUTES, salaryFloorEur: c.salaryFloorEur,
    exampleQuery: c.search.queries[0] || c.headline || "",
    defaultLocation: c.search.linkedinLocation || c.search.regionName || "",
    strongKeywords: c.search.strongKeywords.filter((k) => !k.startsWith("/")),
    maxPostingAgeDays: c.search.maxPostingAgeDays,
    notifyChannels: channels,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// ---------- server ----------
const server = Bun.serve({
  port: PORT,
  idleTimeout: 120,
  async fetch(req) {
    if (!estPublic(req) && !isAuthed(req)) return authChallenge();

    const url = new URL(req.url);
    const path = url.pathname;

    // Liens d'action des notifications (Telegram, Slack, e-mail…) : GET affiche une page de
    // confirmation, POST agit (un aperçu de lien ne doit jamais marquer une offre).
    if (path.startsWith("/a/")) return handleActionRequest(req, url);

    // Trois pages, trois gestes, aucun recouvrement :
    //   /          chercher et veiller   (le cockpit)
    //   /suivi     ce que deviennent les candidatures
    //   /postuler  ce qu'il reste à faire à la main
    //
    // UNE seule page. /suivi et /postuler restent des adresses valides (liens des
    // notifications, marque-pages) mais servent la même page : le cockpit ouvre l'onglet demandé.
    if (path === "/" || path === "/index.html" || path === "/classique"
        || path === "/suivi" || path === "/suivi.html"
        || path === "/postuler" || path === "/postuler.html") {
      return new Response(Bun.file(join(WEBUI_DIR, "public/index.html")), {
        headers: { "cache-control": "no-cache, must-revalidate" },
      });
    }
    // --- ce que l'interface affiche du profil (aucun secret : pas de clé, pas de token) ---
    if (path === "/api/config/public" && req.method === "GET") {
      return json(publicConfig());
    }

    // --- lettre générée (PDF), par nom de fichier seul, dans $JC_DATA/letters ---
    if (path === "/api/lettre" && req.method === "GET") {
      const nom = basename(url.searchParams.get("f") || "");
      const abs = resolve(paths.letters, nom);
      if (!/^[\w.-]+\.pdf$/i.test(nom) || !abs.startsWith(paths.letters + sep) || !existsSync(abs)) {
        return new Response("Lettre introuvable", { status: 404 });
      }
      return new Response(Bun.file(abs), {
        headers: { "content-type": "application/pdf", "cache-control": "no-cache" },
      });
    }

    // --- « à postuler » : la liste que l'utilisateur traite à la main ---
    if (path === "/api/postuler") {
      const lignes = await readTrackerAsync();
      const d = aPostuler(registreSuivi(lignes), lignes);
      // Le temps de trajet RÉEL, pas les kilomètres. La Défense et Versailles sont à la
      // même distance à vol d'oiseau et à quarante minutes d'écart ; c'est le trajet
      // qui se paie tous les jours. Le cache IDFM ne rappelle le réseau que pour une
      // commune jamais vue, donc la page reste rapide une fois le cache chaud.
      const toutes = [...d.aFaire, ...d.sansIssue, ...d.envoyees];
      const cache = await refreshMany(toutes.map((o: any) => o.lieu || ""));
      for (const o of toutes as any[]) if (o.minutes == null) o.minutes = minutesOf(o.lieu || "", cache);
      try {
        const history = await readApplicationHistory();
        const selection = analyzeAutonomousQueue(d.aFaire, [...history, ...lignes], getRadarOffers());
        if (url.searchParams.get("autonomous") === "1") {
          const linkedinSession = await probeLinkedinSession(selection.actionable.map((offer: any) =>
            String(offer.employerApplicationUrl || offer.offreUrl || offer.url || offer.source || "")));
          const sessionBlocked = linkedinSession.startsWith("ready:") ? [] : selection.actionable.filter((offer: any) =>
            isLinkedinJobUrl(String(offer.employerApplicationUrl || offer.offreUrl || offer.url || offer.source || "")));
          d.aFaire = selection.actionable.filter((offer: any) => !sessionBlocked.includes(offer));
          (d as any).autonomous = {
            actionable: d.aFaire.length,
            blocked: [
              ...selection.blocked,
              ...sessionBlocked.map((offer: any) => ({ offer, reason: linkedinSession.startsWith("login_required")
                ? "linkedin-login-required" : `linkedin-${linkedinSession}` })),
            ],
            linkedinSession,
          };
        } else {
          // La vue humaine utilisait le backlog brut et appelait donc « à envoyer »
          // des offres déjà abandonnées, ambiguës ou bloquées par un compte. Elle
          // partage maintenant le même arbitre que le worker, sans ouvrir LinkedIn à
          // chaque lecture de l'interface.
          d.aFaire = selection.actionable;
          (d as any).bloquees = selection.blocked.map(({ offer, reason }) => ({ ...offer, blocage: reason }));
          (d as any).autonomous = {
            actionable: selection.actionable.length,
            blocked: selection.blocked.length,
            linkedinSession: "not_checked",
          };
        }
      } catch {
        return Response.json({ error: "application-history-unavailable", aFaire: [], bloquees: [] }, { status: 503 });
      }
      // Ordre de passage : le score de priorité (fraîcheur, trajet, temps que ça va
      // coûter), les annonces fermées en dernier quoi qu'il arrive. Chaque offre porte
      // ses raisons, pour que l'ordre soit lisible et contestable.
      for (const o of d.aFaire as any[]) o.priorite = priorite(o);
      d.aFaire.sort((a: any, b: any) => Number(!!a.morte) - Number(!!b.morte) || parPriorite(a, b));
      const bloquees = (d as any).bloquees || [];
      for (const o of bloquees) o.priorite = priorite(o);
      bloquees.sort((a: any, b: any) => Number(!!a.morte) - Number(!!b.morte) || parPriorite(a, b));
      return Response.json(d);
    }

    // --- search ---
    if (path === "/api/search") {
      const q = url.searchParams.get("q")?.trim() ?? "";
      const location = url.searchParams.get("location")?.trim()
        || candidate.search.linkedinLocation || candidate.search.regionName || "France";
      const remote = url.searchParams.get("remote")?.trim() ?? "";
      const jobage = url.searchParams.get("jobage")?.trim() ?? "";
      const limit = url.searchParams.get("limit")?.trim() ?? "";
      const page = url.searchParams.get("page")?.trim() ?? "";
      // LinkedIn IGNORE le paramètre de lieu en texte : sans `--geoid`, une recherche
      // régionale renvoie des offres de tout le pays. Le radar passe le geoId de la zone
      // (config search.linkedinGeoId) ; la recherche manuelle aussi quand le lieu saisi est
      // celui de la zone configurée (ou « France »).
      const plier = (v: string) => v.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim().replace(/ france$/, "").trim();
      const cleLieu = plier(location);
      const lieuxZone = [candidate.search.linkedinLocation, candidate.search.regionName, ...candidate.search.alwaysAcceptedCities]
        .filter(Boolean).map(plier);
      const geoZone = candidate.search.linkedinGeoId;
      const geoid = geoZone && lieuxZone.includes(cleLieu) ? geoZone
        : cleLieu === "france" ? LINKEDIN_FRANCE_GEOID : "";
      const args = ["search", "--location", location, "--format", "json"];
      if (geoid) args.push("--geoid", geoid);
      if (q) args.push("--query", q);
      if (remote) args.push("--remote", remote);
      if (jobage) args.push("--jobage", jobage);
      if (limit) args.push("--limit", limit);
      if (page) args.push("--page", page);
      const res = await runLinkedin(args);
      if (!res.ok) return json({ error: res.error }, 502);

      // La recherche manuelle n'interrogeait QUE LinkedIn, alors que le radar couvre
      // quatre sources depuis longtemps. Chercher une techno rare ou le nom d'une boîte à la
      // main renvoyait donc une vue amputée de ce que la machine sait faire.
      //
      // LinkedIn reste le socle : lui seul honore les paramètres du formulaire (lieu,
      // télétravail, ancienneté) et la pagination. Les autres boards viennent en
      // complément, sur la PREMIÈRE page seulement, dédoublonnés par identité contre
      // les résultats LinkedIn pour ne pas afficher deux fois le même poste.
      let resultats: any[] = Array.isArray(res.data?.results) ? res.data.results : [];
      for (const r of resultats) r.source = r.source || "linkedin";
      // Filet de sécurité, comme dans le radar : même avec le bon geoId, LinkedIn
      // laisse passer des offres hors zone. On coupe sur le libellé de lieu.
      if (geoid && geoid === geoZone) resultats = resultats.filter((r) => inZone(r.location));
      if (q && (!page || page === "1")) {
        try {
          const reg = new Registre();
          for (const r of resultats) reg.ajouter(r);
          const bySource = await harvest(q);
          const ajouts: any[] = [];
          for (const [nom, bloc] of Object.entries(bySource)) {
            if (nom === "linkedin") continue;
            for (const c of bloc.cards) {
              if (reg.connait(c)) continue;
              // Même règle de contrat que le radar (config search.contracts) : une recherche
              // manuelle n'est pas une raison de resservir un contrat refusé.
              if (contratRefuse(c)) continue;
              reg.ajouter(c);
              ajouts.push(c);
            }
          }
          resultats.push(...ajouts);
          res.data.results = resultats;
          if (res.data.meta) res.data.meta.count = resultats.length;
          res.data.sources = Object.fromEntries(
            Object.entries(bySource).map(([n, b]) => [n, b.count]),
          );
        } catch { /* une source qui plante ne doit pas priver l'utilisateur de LinkedIn */ }
      }
      // Le temps de trajet sur les résultats de recherche aussi. Le radar l'affiche
      // depuis longtemps ; la recherche manuelle aussi, car c'est là que l'utilisateur
      // agit quand le radar est à sec. Le cache des trajets ne rappelle le réseau que
      // pour une commune jamais vue.
      try {
        const cache = await refreshMany(resultats.map((r: any) => r.location || ""));
        for (const r of resultats) r.minutes = minutesOf(r.location || "", cache);
      } catch { /* un trajet inconnu n'empêche pas d'afficher l'offre */ }
      // Le score de priorité est calculé ICI, avec le MÊME code que la file « À
      // postuler ». Le navigateur en avait une copie abrégée : deux définitions de
      // « par quoi commencer » finissent toujours par se contredire, et c'est
      // précisément ce genre de duplication qui a produit les premiers bugs du projet.
      for (const r of resultats) r.priorite = priorite(r);
      return json(res.data);
    }

    // --- job detail ---
    if (path === "/api/detail") {
      const id = url.searchParams.get("id")?.trim() ?? "";
      if (!id) return json({ error: "id manquant" }, 400);
      const res = await runLinkedin(["detail", id, "--format", "json"]);
      return res.ok ? json(res.data) : json({ error: res.error }, 502);
    }

    // --- tracker ---
    // Renvoie aussi ce que le suivi VEUT DIRE (taux, délais, relances dues) : ce
    // calcul dépend des mêmes règles que les relances et les rapports, il n'a rien à
    // faire recopié dans le navigateur.
    if (path === "/api/tracker") {
      if (req.method === "GET") {
        const { lignes, modifiees } = migrer(await readTrackerAsync());
        if (modifiees) await ecrireSuivi(lignes);   // met le fichier à niveau une fois
        return json({
          columns: TRACKER_COLUMNS,
          statuts: STATUTS,
          reponses: REPONSES,
          rows: lignes,
          relances: lignes.map((l) => etatRelance(l)),
          stats: statistiques(lignes),
          today: aujourdhui(),
        });
      }
      if (req.method === "PUT") {
        const body = (await req.json()) as { rows?: Ligne[] };
        if (!Array.isArray(body.rows)) return json({ error: "rows[] requis" }, 400);
        // L'horodatage de modification est posé ici, pas côté client : c'est le
        // serveur qui sait quand l'écriture a eu lieu.
        const avant = await readTrackerAsync();
        const parClef = new Map(avant.map((l) => [(l.source || "") + "|" + (l.company || "") + "|" + (l.role || ""), l]));
        const jour = aujourdhui();
        for (const l of body.rows) {
          const old = parClef.get((l.source || "") + "|" + (l.company || "") + "|" + (l.role || ""));
          const change = !old || TRACKER_COLUMNS.some((c) => c !== "updated_at" && (l[c] ?? "") !== (old[c] ?? ""));
          if (change) l.updated_at = jour;
        }
        const { lignes } = migrer(body.rows);
        await ecrireSuivi(lignes);
        return json({ ok: true, count: lignes.length, stats: statistiques(lignes) });
      }
      return json({ error: "méthode non supportée" }, 405);
    }

    // --- suivi : fusionner les doublons déjà présents ---
    // GET montre ce qui serait fusionné sans rien toucher ; POST applique. Une fusion
    // touche des lignes que l'utilisateur a remplies à la main : il doit la voir avant.
    if (path === "/api/suivi/doublons") {
      const lignes = await readTrackerAsync();
      const { lignes: propres, fusions } = dedoublonner(lignes.map((l) => ({ ...l })));
      const apercu = fusions.map((f) => ({
        garde: { company: f.garde.company, role: f.garde.role, status: f.garde.status, date: f.garde.date, source: f.garde.source },
        doublon: { company: f.doublon.company, role: f.doublon.role, status: f.doublon.status, date: f.doublon.date, source: f.doublon.source },
      }));
      if (req.method === "GET") return json({ fusions: apercu, avant: lignes.length, apres: propres.length });
      if (req.method === "POST") {
        if (fusions.length) await ecrireSuivi(propres);
        return json({ ok: true, fusionnees: fusions.length, fusions: apercu, count: propres.length });
      }
      return json({ error: "méthode non supportée" }, 405);
    }

    // --- suivi : changer le statut d'une candidature en un clic ---
    //
    // La décision se prend depuis « À postuler » : l'API porte aussi bien un envoi
    // réel qu'un abandon. La règle de datation reste centralisée dans le suivi.
    if (path === "/api/suivi/statut" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as
        { url?: string; company?: string; title?: string; status?: string };
      const statut = body.status || "postulé";
      if (!STATUTS.includes(statut as any)) return json({ error: "statut inconnu" }, 400);
      const lignes = await readTrackerAsync();
      const reg = registreSuivi(lignes);
      const e = reg.trouver({ company: body.company, title: body.title, url: body.url });
      const ligne = e?.meta as Ligne | undefined;
      if (!ligne) return json({ error: "candidature introuvable dans le suivi" }, 404);
      const jour = aujourdhui();
      // « abandonné » retire une offre qui ne convient pas sans la compter comme une
      // candidature envoyée. Seuls les vrais statuts post-envoi datent `applied_at`.
      const avant = changerStatut(ligne, statut as (typeof STATUTS)[number], jour);
      await ecrireSuivi(lignes);
      return json({ ok: true, avant, apres: statut, stats: statistiques(lignes) });
    }

    // --- suivi : ce qui est déjà engagé, par IDENTITÉ (anti double candidature) ---
    // Le dashboard demandait « cette URL est-elle suivie ? » ; la bonne question est
    // « ce POSTE est-il déjà engagé ? », sinon une republication passe au travers.
    if (path === "/api/suivi/engage" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { offres?: Array<{ company?: string; title?: string; url?: string }> };
      const reg = registreSuivi(await readTrackerAsync());
      const offres = Array.isArray(body.offres) ? body.offres : [];
      return json({ engage: offres.map((o) => reg.connait(o)), clefs: offres.map((o) => clefOffre(o)) });
    }

    // --- persisted fit verdicts ---
    if (path === "/api/fits") {
      if (req.method === "GET") return json({ fits: await readFits() });
      if (req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as { results?: Array<{ key: string } & Partial<FitRec>> };
        if (!Array.isArray(body.results)) return json({ error: "results[] requis" }, 400);
        const map = await readFits();
        const now = new Date().toISOString().slice(0, 10);
        for (const r of body.results) {
          if (!r.key || !r.verdict) continue;
          map[r.key] = { verdict: r.verdict, title: r.title, company: r.company, date: r.date || now };
        }
        await writeFits(map);
        return json({ ok: true, count: Object.keys(map).length });
      }
      if (req.method === "DELETE") { await writeFits({}); return json({ ok: true }); }
      return json({ error: "méthode non supportée" }, 405);
    }

    // --- background radar: live status + script-selected offers ---
    // Offers dismissed from a notification ("ne plus afficher") are hidden here too (sync).
    if (path === "/api/scanner/status" && req.method === "GET") {
      const dismissed = new Set(await getDismissedIds());
      const offers = getRadarOffers().filter((o) => !dismissed.has(o.id));
      // Le compteur se calcule ICI, sur la liste vraiment renvoyée : le scanner ignore
      // ce que l'utilisateur a mis de côté depuis une notification, et un badge qui compte
      // autre chose que ce qu'on peut cliquer ne sert à rien.
      // Le trajet et le salaire sur les cartes de veille : ce sont deux critères du
      // candidat, et on les connaît déjà. Sans eux il fallait ouvrir chaque annonce pour
      // savoir si elle valait la peine. Lecture du CACHE seulement, jamais de réseau :
      // cette route est sondée toutes les 5 à 8 secondes.
      const cacheTrajets = await loadCache();
      // On n'envoie PAS les rapports de fit complets. Cette route est sondée toutes les
      // 5 à 8 secondes : les rapports pesaient 149 Ko sur 205, soit 68 % de la charge,
      // et 1,8 Mo par minute en onglet actif. Les cartes n'ont besoin que de la
      // recommandation ; le rapport entier se charge à la demande, quand l'utilisateur
      // demande « Pourquoi Fort ? ».
      const enrichies = offers.map(({ report, ...o }) => ({
        ...o,
        minutes: minutesOf(o.location || "", cacheTrajets),
        recommandation: recommendationOf(report || ""),
        aRapport: !!report,
      }));
      const state = { ...getScannerState(), selectedCount: offers.filter((o) => verdictProposable(o.verdict)).length };
      return json({ state, offers: enrichies });
    }

    // --- rapport de fit complet d'une offre, à la demande ---
    // Séparé du sondage d'état : un texte de 1,5 Ko par offre n'a pas à voyager douze
    // fois par minute pour être lu une fois.
    if (path === "/api/radar/rapport" && req.method === "GET") {
      const id = url.searchParams.get("id")?.trim() ?? "";
      const o = getRadarOffers().find((x) => x.id === id);
      if (!o) return json({ error: "offre introuvable" }, 404);
      return json({ id: o.id, title: o.title, company: o.company, verdict: o.verdict, report: o.report || "" });
    }

    // --- dismiss / restore offers (kept in sync with the notified report) ---
    // `offres` (facultatif) porte employeur+intitulé : ignorer une annonce ignore le
    // POSTE, donc aussi ses republications sous un autre id.
    if (path === "/api/report/dismiss" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { ids?: string[]; offres?: any[] };
      if (!Array.isArray(body.ids) || !body.ids.length) return json({ error: "ids[] requis" }, 400);
      const count = await dismissByIds(body.ids, body.offres || []);
      return json({ ok: true, dismissed: count });
    }
    if (path === "/api/report/undismiss" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { ids?: string[]; offres?: any[] };
      if (!Array.isArray(body.ids) || !body.ids.length) return json({ error: "ids[] requis" }, 400);
      const count = await undismissByIds(body.ids, body.offres || []);
      return json({ ok: true, dismissed: count });
    }

    // --- background radar: trigger a harvest cycle on demand ---
    if (path === "/api/scanner/run" && req.method === "POST") {
      const r = triggerCycle();
      return json(r, r.started ? 202 : 409); // 409 = un cycle tourne déjà
    }

    // --- daily report: preview (no send) ---
    if (path === "/api/report" && req.method === "GET") {
      return json(await previewReport());
    }

    // --- daily report: send to the notification channels now ---
    if (path === "/api/report/send" && req.method === "POST") {
      const r: any = await sendReportNow();
      const configured = r.configured ?? r.webhook;
      return json(r, configured === false ? 503 : 200); // 503 = aucun canal de notification configuré
    }

    // --- robust scrape: raw HTTP → stealth browser fallback (bypasses blocks) ---
    if (path === "/api/scrape") {
      const target = url.searchParams.get("url")?.trim() ?? "";
      if (!/^https?:\/\//i.test(target)) return json({ error: "url http(s) requise" }, 400);
      // Job-aware: LinkedIn via guest CLI, everything else via raw→browser fallback.
      const res = url.searchParams.has("raw")
        ? await robustFetchText(target)
        : await fetchJobDescription(target);
      return json(res);
    }

    // --- assistant: fit / apply / interview (spawns claude headless) ---
    if (path.startsWith("/api/assistant/") && req.method === "POST") {
      const kind = path.slice("/api/assistant/".length) as JobKind;
      if (!["fit", "apply", "interview"].includes(kind)) {
        return json({ error: "action inconnue" }, 404);
      }
      const body = (await req.json().catch(() => ({}))) as JobPosting;
      const title = (body.title || "").trim();
      const company = (body.company || "").trim();
      if (!title && !company && !body.url) {
        return json({ error: "offre manquante (title/company/url)" }, 400);
      }
      // Scrape the full description server-side (robust fetcher) so claude never
      // has to WebFetch a blocked page (LinkedIn 999, Cloudflare, JS shells).
      if (body.url && !body.description) {
        try {
          const d = await fetchJobDescription(body.url);
          if (d.text && d.text.length > 120) body.description = d.text;
        } catch { /* claude can still WebFetch as a last resort */ }
      }
      const slug = slugify(company || title);
      const prompt = buildPrompt(kind, body, slug);
      const label = `${title || "poste"}${company ? " · " + company : ""}`;
      const id = startJob(kind, label, prompt, kind === "apply" ? slug : undefined);
      return json({ id });
    }

    // --- poll a running job ---
    if (path === "/api/job") {
      const id = url.searchParams.get("id")?.trim() ?? "";
      const j = id ? getJob(id) : undefined;
      if (!j) return json({ error: "job introuvable" }, 404);
      return json(jobView(j));
    }

    // --- serve a generated file (JC_DATA-guarded: drafts, letters) ---
    if (path === "/api/file") {
      const rel = url.searchParams.get("path")?.trim() ?? "";
      const abs = resolve(JC_DATA, rel);
      if (!abs.startsWith(JC_DATA + sep) || !/\.(pdf|tex)$/i.test(abs)) {
        return json({ error: "chemin refusé" }, 403);
      }
      const f = Bun.file(abs);
      if (!(await f.exists())) return json({ error: "fichier introuvable" }, 404);
      const dl = url.searchParams.has("download");
      const name = rel.split("/").pop() || "fichier";
      return new Response(f, {
        headers: {
          "content-type": abs.endsWith(".pdf") ? "application/pdf" : "text/plain; charset=utf-8",
          ...(dl ? { "content-disposition": `attachment; filename="${name}"` } : {}),
          "cache-control": "no-cache",
        },
      });
    }

    return new Response("Not found", { status: 404 });
  },
});

console.log(`\n  Job Cockpit → http://localhost:${server.port}`);
if (!AUTH_PASS) console.warn("  ⚠ DASH_PASS non défini : dashboard ouvert sans mot de passe (usage local uniquement)");

// Fire up the 24/7 background radar (harvest → pre-filter → LLM fit → selection).
startScanner().catch((e) => console.error("  radar: échec du démarrage", e));

// Daily 08:00 report of new "Fort" offers → notification channels (NOTIFY_CHANNELS).
startReportScheduler();

// Discord bot (optional interactive layer: buttons, replies). Needs the discord channel
// and DISCORD_BOT_TOKEN; it stays idle otherwise.
startDiscordBot().catch((e) => console.error("  bot Discord: échec du démarrage", e));
