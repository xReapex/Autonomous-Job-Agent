import { buildPdf, extractCvText } from "./letter_pdf.ts";
export { buildPdf, LETTER_OUTPUT_DIR } from "./letter_pdf.ts";
import { basename } from "node:path";
import { fetchJobDescription } from "./fetcher.ts";
import { hermesProviderArgs, parseHermesOutput, runHermesProcess } from "./agent.ts";
import { agentEngine, CLAUDE_BIN, HERMES_BIN, models } from "./config.ts";

export interface GeneratedLetter {
  pdfPath: string;
  company: string;
  role: string;
  sourceUrl: string;
}

export function extractLetterUrl(content: string): string {
  const urls = String(content || "").match(/https:\/\/[^\s<>]+/gi) || [];
  const cleaned = [...new Set(urls.map((url) => url.replace(/[),.;]+$/, "")))];
  if (cleaned.length !== 1) return "";
  try {
    const parsed = new URL(cleaned[0]);
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) return "";
    return parsed.toString();
  } catch { return ""; }
}

export function letterDeleteComponents(pdfBasename = ""): any[] {
  const safe = /^lettre_[a-z0-9]+\.pdf$/i.test(pdfBasename) ? `:${pdfBasename}` : "";
  return [{ type: 1, components: [
    { type: 2, style: 3, custom_id: `letter:delete${safe}`, label: "🟢 Supprimer" },
  ] }];
}

function clearlyEnglish(text: string): boolean {
  const fr = (text.match(/\b(le|la|les|des|une|un|du|de|et|ou|vous|nous|pour|avec|dans|sur|est|sont|aux|par|votre|notre|qui|que|cette|équipe|entreprise|poste|missions?|profil|compétences|expérience|développement)\b/gi) || []).length;
  const en = (text.match(/\b(the|and|you|we|our|your|with|for|are|is|to|of|in|on|as|will|be|have|has|they|their|team|company|role|position|skills|requirements|work|working|join|this|that)\b/gi) || []).length;
  return (text.length > 400 && en >= 25 && en > fr * 2.2)
    || (text.length > 180 && en >= 10 && fr <= 2 && en > fr * 4);
}

export function parseLetterJson(raw: string): { company: string; role: string; body: string } {
  const cleaned = parseHermesOutput(String(raw || "")).replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Réponse Hermes sans objet JSON");
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  const company = String(parsed.company || "").trim();
  const role = String(parsed.role || "").trim();
  const body = String(parsed.body || "").trim().replace(/\r\n/g, "\n");
  const placeholder = /^(entreprise|company|société|développeur web|poste|inconnu|non précisé)$/i;
  if (!company || !role || placeholder.test(company) || placeholder.test(role)) throw new Error("Entreprise ou poste non identifié");
  if (company.length > 120 || role.length > 160) throw new Error("Entreprise ou poste invalide");
  if (!body) throw new Error("Lettre vide");
  if (/\[.+?\]|%%|à compléter|placeholder|lorem ipsum/i.test(`${company}\n${role}\n${body}`)) throw new Error("Placeholder détecté");
  return { company, role, body };
}

// Writing contract: CV + offer only, no writing template.
export function letterPromptFor(jobText: string, cvText: string, _url?: string): string {
  return `Rédige une lettre de motivation basée sur ce CV et ce poste.\n\nCV\n${cvText}\n\nPOSTE\n${jobText}`;
}

// Lettre : un seul tour, sans outil, modèle LETTER_MODEL (défaut opus / claude-opus-5-5 selon AI_AUTH).
export function letterHermesCommand(prompt: string): string[] {
  // context_engine is a shipped empty toolset; safe-mode disables plugin tools.
  // The Hermes watchdog supports this per-process override; a long single turn may
  // think silently longer than the default event-stale threshold.
  return ["env", "HERMES_CODEX_EVENT_STALE_TIMEOUT_SECONDS=180",
    HERMES_BIN, "chat", "-Q", "--source", "tool",
    ...hermesProviderArgs(), "-m", models.letter, "--reasoning", "high",
    "--safe-mode", "--ignore-user-config", "--ignore-rules", "--toolsets", "context_engine",
    "--max-turns", "1", "-q", prompt];
}

export function letterClaudeCommand(prompt: string): string[] {
  return [CLAUDE_BIN, "-p", prompt, "--model", models.letter, "--max-turns", "1",
    "--permission-mode", "bypassPermissions", "--disallowedTools", "AskUserQuestion,Bash,Edit,Write,WebFetch,WebSearch,Task",
    "--output-format", "text"];
}

export function letterCommand(prompt: string): string[] {
  return agentEngine() === "hermes" ? letterHermesCommand(prompt) : letterClaudeCommand(prompt);
}

interface LetterDependencies {
  fetchJob?: typeof fetchJobDescription;
  run?: typeof runHermesProcess;
  cvText?: () => Promise<string>;
  outputDir?: string;
}

export async function generateLetterPdf(url: string, deps: LetterDependencies = {}): Promise<GeneratedLetter> {
  if (!extractLetterUrl(url) || extractLetterUrl(url) !== new URL(url).toString()) throw new Error("Lien HTTPS invalide");
  const fetched = await (deps.fetchJob ?? fetchJobDescription)(url);
  const jobText = String(fetched.text || "");
  if (fetched.blocked || jobText.trim().length < 300) throw new Error("Annonce illisible ou protégée");
  if (clearlyEnglish(jobText)) throw new Error("Annonce en anglais refusée");
  const cvText = await (deps.cvText ?? extractCvText)();
  const result = await (deps.run ?? runHermesProcess)(letterCommand(letterPromptFor(jobText, cvText)), { timeoutMs: 10 * 60_000, engine: agentEngine() });
  if (result.timedOut) throw new Error("Délai de génération Hermes dépassé");
  if (result.code !== 0) throw new Error((result.stderr || `Hermes code ${result.code}`).slice(0, 400));
  const body = parseHermesOutput(result.stdout);
  if (!body) throw new Error("Lettre vide");
  if (/(?:^|\n)\s*(?:[⚠❌]\s*)?(?:error\b|erreur\b|(?:401|403|429|502|503|504)\b)|authentication (?:failed|expired)|(?:api|provider) (?:connection )?(?:error|unavailable)|hermes (?:auth|login)|rate.?limit exceeded|invalid.api.key|credentials? (?:expired|missing|invalid)/i.test(body)) {
    throw new Error("Erreur du fournisseur Hermes : aucune lettre générée");
  }
  const pdfPath = await buildPdf({ body }, { outputDir: deps.outputDir });
  // The free-form writing contract does not request metadata: never guess it.
  return { pdfPath, company: "", role: "", sourceUrl: url };
}

export function letterFilename(company: string): string {
  const clean = company.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "entreprise";
  return `Lettre_de_motivation_${clean}.pdf`;
}

export function generatedPdfBasename(path: string): string {
  return basename(path);
}
