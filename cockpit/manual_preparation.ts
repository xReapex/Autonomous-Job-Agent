export interface ManualTrackerRow {
  company?: string;
  role?: string;
  source?: string;
  notes?: string;
  contact_email?: string;
  cv_file?: string;
  cover_letter_file?: string;
}

export interface ManualPreparation {
  mode: "email" | "form";
  recipient: string;
  subject: string;
  body: string;
  content: string;
  files: string[];
}

import { candidate, CANDIDATE_EMAILS } from "./config.ts";

// Les adresses du candidat lui-même (config/candidate.json : email, applicationEmail) ne sont
// jamais prises pour celle d'un recruteur.

function verifiedRecipient(row: ManualTrackerRow): string {
  const text = `${row.contact_email || ""} ${row.notes || ""}`;
  const emails = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  return emails.map((email) => email.toLowerCase())
    .find((email) => !CANDIDATE_EMAILS.has(email)) || "";
}

function referenceFrom(notes: string): string {
  const match = /(?:réf(?:érence)?\.?|reference)\s*[:#]?\s*([A-Z0-9][A-Z0-9_-]{3,})/i.exec(notes || "");
  return match && /\d/.test(match[1]) ? match[1] : "";
}

function clean(value: string | undefined, fallback: string): string {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text || fallback;
}

// Même nettoyage que agent/compose_email.py : l'objet du mail reprend l'intitulé sans
// le bruit (genre, contrat, lieu, balises). Modifier l'une sans l'autre casse la
// cohérence des objets.
const GENRE = /[(\[]?\s*(?:h\s*\/\s*f(?:\s*\/\s*(?:x|nb|d|n))?|f\s*\/\s*h(?:\s*\/\s*(?:x|nb|d|n))?|h-f|f-h|m\s*\/\s*f|m\/w\/d|x\/f\/h)\s*[)\]]?/gi;
const CONTRAT = /\b(?:cdi|cdd|freelance|free-lance|ind[ée]pendant|portage|stage|alternance|apprentissage|int[ée]rim|temps\s+plein|temps\s+partiel|full[\s-]?time|part[\s-]?time|permanent|internship)\b(?:\s+(?:ou|or|\/|&|et)\s+(?:cdi|cdd|freelance|free-lance|ind[ée]pendant|portage|stage|alternance))*/gi;
const BRUIT = /\[[^\]]*\]|\((?:urgent|nouveau|new|hot|top)[^)]*\)|\b(?:urgent|nouveau|new)\b\s*[!:]?|[⭐🔥🚀✨💼🎯]+/gi;
const LIEU = /\s*[-–—|/]\s*(?:paris(?:\s*\d{1,2}(?:e|er|ème)?)?|île-de-france|ile-de-france|idf|la\s+d[ée]fense|boulogne(?:-billancourt)?|levallois(?:-perret)?|neuilly(?:-sur-seine)?|issy(?:-les-moulineaux)?|montreuil|nanterre|saint-denis|st-denis|puteaux|courbevoie|clichy|pantin|malakoff|ivry(?:-sur-seine)?|vincennes|cr[ée]teil|versailles|massy|remote|t[ée]l[ée]travail|hybride|full\s+remote)(?:\s*[-–—(]\s*\d{2,5}\s*\)?)?(?=\s*(?:[-–—|/(,]|$))/gi;
const SEPARATEURS = /\s*[-–—|/,:]\s*(?=[-–—|/,:]|$)|^\s*[-–—|/,:]\s*/g;

export function nettoyerIntitule(titre: string): string {
  let t = String(titre || "").split("|")[0];
  t = t.replace(BRUIT, " ").replace(GENRE, " ").replace(CONTRAT, " ");
  for (let i = 0; i < 3; i++) t = t.replace(LIEU, " ");
  t = t.replace(/\(\s*\)|\[\s*\]/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) {
    t = t.replace(SEPARATEURS, " ").replace(/\s+/g, " ").replace(/^[\s\-–—|/,:]+|[\s\-–—|/,:]+$/g, "");
  }
  t = t.replace(/\s+([,)])/g, "$1");
  if (t && t === t.toUpperCase() && t.length > 6) t = t[0] + t.slice(1).toLowerCase();
  return t.trim();
}

export function objetCandidature(titreNettoye: string, reference = ""): string {
  const ref = String(reference || "").trim();
  return `Candidature – ${titreNettoye}${ref ? ` – réf. ${ref}` : ""}`;
}

export function corpsCandidature(titreNettoye: string, contrat = "", lettre = false): string {
  const c = String(contrat || "").trim().toUpperCase();
  const en = c === "CDI" || c === "CDD" ? `en ${c} ` : "";
  const pj = lettre ? "mon CV et ma lettre de motivation en pièces jointes" : "mon CV en pièce jointe";
  return `Madame, Monsieur,\n\nJe vous soumets ma candidature ${en}au poste de ${titreNettoye} et vous prie de trouver ${pj}.\n\n${disponibilite()}\n\nBien cordialement,\n${signature()}`;
}

// config/candidate.json → availability (« immédiate », « à partir du 1er mars »…).
function disponibilite(c = candidate): string {
  const dispo = String(c.availability || "").trim();
  if (/^imm[ée]diat/i.test(dispo)) return "Disponible immédiatement, je me tiens à votre disposition pour un entretien.";
  if (dispo) return `Disponible ${dispo}, je me tiens à votre disposition pour un entretien.`;
  return "Je me tiens à votre disposition pour un entretien.";
}

// « Prénom NOM » (usage français des courriers), sinon le nom complet tel que configuré.
export function signature(c = candidate): string {
  if (c.firstName && c.lastName) return `${c.firstName} ${c.lastName.toUpperCase()}`;
  return c.name;
}

export function prepareManualApplication(row: ManualTrackerRow): ManualPreparation {
  const company = clean(row.company, "Entreprise");
  const role = nettoyerIntitule(clean(row.role, "")) || "Candidature";
  const source = String(row.source || "").trim();
  const files = [row.cv_file, row.cover_letter_file].filter((path): path is string => !!String(path || "").trim());
  const recipient = verifiedRecipient(row);
  const reference = referenceFrom(row.notes || "");
  const subject = objetCandidature(role, reference);

  if (recipient) {
    const body = corpsCandidature(role, "", !!row.cover_letter_file);
    const content = `**${company} — ${role}**\n${source}\n\n✉️ **E-mail prêt à envoyer manuellement**\n**À :** ${recipient}\n**Objet :** ${subject}\n\n\`\`\`text\n${body}\n\`\`\`\n📎 ${files.length ? files.map((path) => path.split("/").pop()).join(" · ") : "Aucune pièce jointe disponible"}\n\n_Aucun envoi n’a été effectué._`;
    return { mode: "email", recipient, subject, body, content, files };
  }

  const blocker = String(row.notes || "")
    .replace(/\[(?:MANUEL|QUESTION)\]\s*/gi, "")
    .replace(/\s+/g, " ").trim().slice(0, 700);
  const content = `**${company} — ${role}**\n${source}\n\n🧰 **Dossier prêt pour le formulaire**\n${blocker || "Ouvrir le formulaire officiel et terminer la candidature manuellement."}\n\n📎 ${files.length ? files.map((path) => path.split("/").pop()).join(" · ") : "Aucun document préparé pour le moment"}\n\n_Aucune candidature n’a été envoyée._`;
  return { mode: "form", recipient: "", subject: "", body: "", content, files };
}
