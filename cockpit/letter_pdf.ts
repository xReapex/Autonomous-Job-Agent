import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { candidate, configPath, CV_PDF, COCKPIT_DIR, paths, TZ } from "./config.ts";

const exec = promisify(execFile);
export { CV_PDF };
export const LETTER_OUTPUT_DIR = paths.letters;
// Mise en page de la lettre : config/letter_template.tex si l'utilisateur en fournit une,
// sinon le gabarit générique livré avec le cockpit (en-tête rempli depuis candidate.json).
export function letterTemplatePath(): string {
  const custom = configPath("letter_template.tex");
  return existsSync(custom) ? custom : join(COCKPIT_DIR, "templates", "letter_template.tex");
}

export async function extractCvText(): Promise<string> {
  if (!existsSync(CV_PDF)) throw new Error(`CV introuvable : déposez votre CV dans ${CV_PDF}`);
  const { stdout } = await exec("pdftotext", ["-layout", CV_PDF, "-"], { timeout: 10000 });
  const text = stdout.trim();
  if (!text) throw new Error("CV sans texte extractible");
  return text;
}

function escapeLatex(text: string): string {
  const escapes: Record<string, string> = {
    "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "&": "\\&", "%": "\\%",
    "$": "\\$", "#": "\\#", "_": "\\_", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}",
  };
  return text.replace(/[\\{}&%$#_~^]/g, (char) => escapes[char]);
}

// « +33 6 … | alex@example.com | Vincennes » : seuls les champs renseignés.
function contactLine(): string {
  const email = candidate.email || candidate.applicationEmail;
  const parts = [
    candidate.phone ? escapeLatex(candidate.phone) : "",
    email ? `\\href{mailto:${escapeLatex(email)}}{\\underline{${escapeLatex(email)}}}` : "",
    escapeLatex(candidate.city || candidate.search.regionName || ""),
  ].filter(Boolean);
  return parts.join(" \\enspace$|$\\enspace ");
}

export async function buildPdf(
  letter: { body: string; company?: string; role?: string },
  options: { outputDir?: string; date?: string } = {},
): Promise<string> {
  if (!letter.body.trim()) throw new Error("Lettre vide");
  const dir = await mkdtemp(join(tmpdir(), "letter-build-"));
  try {
    const template = await Bun.file(letterTemplatePath()).text();
    // Typography/header/margins only: the free-form body carries its own salutation.
    const tex = template
      .replace("%%NAME%%", () => escapeLatex(candidate.name))
      .replace("%%HEADLINE%%", () => escapeLatex(candidate.headline))
      .replace("%%CONTACT%%", () => contactLine())
      .replace("%%DATE%%", () => escapeLatex(options.date ?? new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: TZ })))
      .replace("%%CORPS%%", () => escapeLatex(letter.body.trim().replace(/\r\n?/g, "\n"))
        .split(/\n\s*\n/).map((paragraph) => paragraph.replace(/\n/g, "\\newline{}\n")).join("\n\n"))
      .replace("%%OBJET%%", "").replace("%%POLITESSE%%", "");
    await Bun.write(join(dir, "letter.tex"), tex);
    await exec("pdflatex", ["-halt-on-error", "-interaction=nonstopmode", "-no-shell-escape", "letter.tex"], { cwd: dir, timeout: 30000, maxBuffer: 2_000_000 });
    const pdf = join(dir, "letter.pdf");
    const { stdout: info } = await exec("pdfinfo", [pdf], { timeout: 10000 });
    if (!/^Pages:\s+1\s*$/m.test(info) || !/^Page size:.*\(A4\)/m.test(info)) throw new Error("Le PDF doit tenir sur une page A4");
    const outputDir = options.outputDir ?? LETTER_OUTPUT_DIR;
    await mkdir(outputDir, { recursive: true });
    const target = join(outputDir, `lettre_${randomUUID().replaceAll("-", "")}`);
    await copyFile(join(dir, "letter.tex"), `${target}.tex`);
    await copyFile(pdf, `${target}.pdf`);
    return `${target}.pdf`;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
