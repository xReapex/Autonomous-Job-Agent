// Hermes-agent runner for the dashboard.
// Spawns Hermes (or Claude Code, JOB_AGENT_ENGINE=claude) inside the repo so the dashboard can trigger the
// project's real capabilities: fit evaluation, CV + cover-letter generation
// (LaTeX → PDF), and interview prep. Each call is an async "job" the frontend
// polls: it exposes a live log (streamed from claude's stream-json events),
// a final result and any generated files.

import { relative } from "node:path";
import { agentEngine, agentEnv, CLAUDE_BIN, HERMES_BIN, hermesProvider, JC_ROOT, models, paths } from "./config.ts";

export type JobKind = "fit" | "apply" | "interview";
export interface Job {
  id: string;
  kind: JobKind;
  title: string;      // job posting title, for display
  status: "running" | "done" | "error";
  startedAt: number;
  endedAt?: number;
  log: string[];      // human-readable progress lines
  result: string;     // final markdown / text from Hermes
  files: string[];    // JC_DATA-relative paths of generated artifacts (drafts/)
  error?: string;
}

const jobs = new Map<string, Job>();

// Monotonic id without Date.now()/Math.random() (kept deterministic-ish).
let seq = 0;
function newId(): string {
  seq += 1;
  return `job_${seq}_${process.pid.toString(36)}`;
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

// A trimmed public view (avoid leaking huge internals).
export function jobView(j: Job) {
  return {
    id: j.id, kind: j.kind, title: j.title, status: j.status,
    startedAt: j.startedAt, endedAt: j.endedAt,
    elapsedMs: (j.endedAt ?? Date.now()) - j.startedAt,
    log: j.log, result: j.result, files: j.files, error: j.error,
  };
}

// Summarize one stream-json event into a short progress line (or null to skip).
function eventToLine(ev: any): string | null {
  if (!ev || typeof ev !== "object") return null;
  if (ev.type === "assistant" && ev.message?.content) {
    for (const block of ev.message.content) {
      if (block.type === "tool_use") {
        const name = block.name;
        const inp = block.input ?? {};
        if (name === "Bash") return `🔧 ${String(inp.command ?? "").slice(0, 90)}`;
        if (name === "Write") return `📝 écrit ${inp.file_path ?? ""}`;
        if (name === "Edit") return `✏️  modifie ${inp.file_path ?? ""}`;
        if (name === "Read") return `📖 lit ${inp.file_path ?? ""}`;
        if (name === "WebFetch" || name === "WebSearch") return `🌐 ${name}`;
        return `🔧 ${name}`;
      }
      if (block.type === "text" && block.text?.trim()) {
        const t = block.text.trim().replace(/\s+/g, " ");
        if (t.length > 4) return `💬 ${t.slice(0, 120)}`;
      }
    }
  }
  return null;
}

// Discover artifacts produced for a given slug: the apply job writes them in
// $JC_DATA/drafts (cv_<slug>.*, cover_<slug>.*). Paths are JC_DATA-relative.
export const DRAFTS_DIR = paths.drafts;
async function findArtifacts(slug: string): Promise<string[]> {
  const out: string[] = [];
  try {
    const glob = new Bun.Glob(`*${slug}*.{pdf,tex}`);
    for await (const f of glob.scan({ cwd: DRAFTS_DIR })) {
      const rel = relative(paths.data, `${DRAFTS_DIR}/${f}`);
      if (!out.includes(rel)) out.push(rel);
    }
  } catch { /* no drafts yet */ }
  return out.sort();
}

export function slugify(s: string): string {
  return (s || "poste")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
    .slice(0, 40) || "poste";
}

// Launch a Hermes job. Returns immediately with the job id; runs in background.
export function startJob(kind: JobKind, title: string, prompt: string, slug?: string): string {
  const id = newId();
  const job: Job = {
    id, kind, title, status: "running",
    startedAt: Date.now(), log: [], result: "", files: [],
  };
  jobs.set(id, job);
  run(job, prompt, slug).catch((e) => {
    job.status = "error";
    job.error = String(e?.message ?? e);
    job.endedAt = Date.now();
  });
  return id;
}

export function parseHermesOutput(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter((line) => !/^session_id:\s*[a-z0-9_-]+$/i.test(line.trim()))
    .filter((line) => !/^⚠️?\s+Normalized model .+ for openai-codex\.$/.test(line.trim()))
    .join("\n")
    .trim();
}

// Modèle par étape : le fit est une classification courte sur une
// description fournie, le petit modèle suffit (FIT_MODEL) ; CV et lettre gardent JOB_AGENT_MODEL.
// Les modèles et le fournisseur viennent de l'environnement (config.ts, AI_AUTH) : rien n'est figé ici.
export const fitModel = () => models.fit;
export const defaultModel = () => models.job;

/** `--provider X` only when HERMES_PROVIDER is set; otherwise Hermes uses its config.yaml default. */
export function hermesProviderArgs(): string[] {
  const provider = hermesProvider();
  return provider ? ["--provider", provider] : [];
}

export function hermesCommand(kind: JobKind, prompt: string, skills: string[] = []): string[] {
  const fit = kind === "fit";
  const skillArgs = skills.flatMap((skill) => ["-s", skill]);
  return [
    HERMES_BIN, "chat", "-Q",
    "--source", "tool",
    ...hermesProviderArgs(),
    "-m", fit ? fitModel() : defaultModel(),
    "--reasoning", fit ? "low" : "high",
    "--max-turns", fit ? "4" : "60",
    "--accept-hooks",
    ...skillArgs,
    "-q", prompt,
  ];
}

// JOB_AGENT_ENGINE=claude : Claude Code en mode non interactif (abonnement ou clé API selon
// AI_AUTH, voir agentEnv). Fit : FIT_MODEL ; CV et lettre : JOB_AGENT_MODEL.
export function claudeCommand(kind: JobKind, prompt: string): string[] {
  const fit = kind === "fit";
  return [
    CLAUDE_BIN, "-p", prompt,
    "--model", fit ? fitModel() : defaultModel(),
    "--max-turns", fit ? "4" : "60",
    "--permission-mode", "bypassPermissions",
    "--disallowedTools", "AskUserQuestion",
    "--output-format", "text",
  ];
}

export function agentCommand(kind: JobKind, prompt: string, skills: string[] = []): string[] {
  return agentEngine() === "hermes"
    ? hermesCommand(kind, prompt, skills)
    : claudeCommand(kind, prompt);
}

/** Engine of a command line built above (for the child's environment). */
function engineOf(command: string[]): "hermes" | "claude" {
  return command[0] === CLAUDE_BIN ? "claude" : "hermes";
}

export async function runHermesProcess(command: string[], options: { timeoutMs: number; engine?: "hermes" | "claude" }) {
  const proc = Bun.spawn(command, {
    cwd: JC_ROOT,
    env: agentEnv(options.engine ?? engineOf(command)),
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, options.timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    return { stdout, stderr, code, timedOut };
  } finally { clearTimeout(timer); }
}

async function run(job: Job, prompt: string, slug?: string) {
  job.log.push(`▶ démarrage de l'assistant (${agentEngine()})…`);
  // Stop the actual child before the scanner's polling deadline; an orphaned
  // evaluator otherwise continues consuming resources after a retry is queued.
  const execution = await runHermesProcess(agentCommand(job.kind, prompt), {
    timeoutMs: job.kind === "fit" ? 8 * 60_000 : 25 * 60_000,
  });
  const { stdout: outText, stderr: errText, code } = execution;
  job.result = parseHermesOutput(outText);

  if (slug) job.files = await findArtifacts(slug);

  if (code !== 0 || !job.result) {
    job.status = "error";
    job.error = execution.timedOut ? "Hermes evaluation timeout" : errText.trim() || `Hermes exited ${code} without a result`;
    job.log.push(`✖ échec (${job.error.slice(0, 200)})`);
  } else {
    job.status = "done";
    job.log.push(job.files.length ? `✓ terminé — ${job.files.length} fichier(s)` : "✓ terminé");
  }
  job.endedAt = Date.now();
}
