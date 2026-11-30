import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import type { Card } from "./sources.ts";
import { Registre } from "./identite.ts";

export const EVALUATION_BACKOFF_MINUTES = [5, 15, 30, 60, 120, 240, 480, 1440] as const;
export function evaluationBackoffMs(attempts: number): number {
  const index = Math.max(0, Math.min(EVALUATION_BACKOFF_MINUTES.length - 1, Math.trunc(attempts) - 1));
  return EVALUATION_BACKOFF_MINUTES[index] * 60_000;
}
// Fixed diagnostic vocabulary, never persist arbitrary model/provider payloads.
export function sanitizedEvaluationError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || "");
  if (/401|403|auth|credential|login|token|session.*expir/i.test(message)) return "authentication indisponible ou expirée";
  if (/429|rate.?limit|quota/i.test(message)) return "limite fournisseur (quota / 429)";
  if (/timeout|timed out|délai/i.test(message)) return "délai d'évaluation dépassé";
  if (/verdict|parse|invalid.*output/i.test(message)) return "verdict absent ou illisible";
  if (/empty|vide/i.test(message)) return "réponse d'évaluation vide";
  if (/network|fetch|connect|ECONN|ENOTFOUND|502|503|504/i.test(message)) return "connexion / fournisseur indisponible";
  if (/history|historique/i.test(message)) return "historique de candidatures illisible";
  return "échec du processus d'évaluation (diagnostic non sensible indisponible)";
}

export interface EvaluationCandidate { card: Card; description: string; score: number }
export interface EvaluationRetry { candidate: EvaluationCandidate; attempts: number; nextAttemptAt: number; lastError: string }

/** Separate atomic spool: persist BEFORE evaluation, never infer a verdict from failure. */
export class EvaluationRetryQueue {
  private pending: EvaluationRetry[];
  private draining = false;
  constructor(private path: string) {
    this.pending = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
    if (!Array.isArray(this.pending)) throw new Error("Invalid evaluation retry queue");
  }
  entries(): EvaluationRetry[] { return structuredClone(this.pending); }
  private save() {
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.pending, null, 2), { mode: 0o600 });
    renameSync(`${this.path}.tmp`, this.path);
  }
  enqueue(candidates: EvaluationCandidate[], now = Date.now()) {
    const identities = new Registre();
    for (const entry of this.pending) identities.ajouter(entry.candidate.card);
    for (const candidate of candidates) {
      if (!identities.connait(candidate.card) && !this.pending.some(e => e.candidate.card.id === candidate.card.id)) {
        this.pending.push({ candidate: structuredClone(candidate), attempts: 0, nextAttemptAt: now, lastError: "" });
        identities.ajouter(candidate.card);
      }
    }
    this.save();
  }
  async drain(options: {
    now: number; limit: number;
    blocked: (candidate: EvaluationCandidate) => Promise<boolean>;
    onBlocked?: (candidate: EvaluationCandidate) => void | Promise<void>;
    evaluate: (candidate: EvaluationCandidate) => Promise<void>;
  }) {
    if (this.draining) return 0;
    this.draining = true;
    try {
    let attempted = 0, failures = 0;
    for (const entry of [...this.pending].sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)) {
      if (await options.blocked(entry.candidate)) {
        await options.onBlocked?.(entry.candidate);
        this.pending = this.pending.filter(e => e !== entry); this.save(); continue;
      }
      if (entry.nextAttemptAt > options.now || attempted >= Math.min(12, options.limit) || failures >= 2) continue;
      attempted++;
      entry.attempts++;
      entry.nextAttemptAt = options.now + evaluationBackoffMs(entry.attempts);
      this.save();
      try {
        await options.evaluate(entry.candidate);
        this.pending = this.pending.filter(e => e !== entry);
      } catch (error) { failures++; entry.lastError = sanitizedEvaluationError(error); }
      this.save();
    }
    return attempted;
    } finally { this.draining = false; }
  }
}
