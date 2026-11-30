import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvaluationRetryQueue, evaluationBackoffMs, sanitizedEvaluationError } from "./evaluation_retry.ts";

const candidate = (id: string) => ({ card: { id, url: `https://example.org/jobs/${id}`, title: `Développeur PHP ${id}`, company: "Example", source: "test" }, description: "Description complète", score: 3 });

test("transient evaluation failures retry in minutes before backing off to one day", () => {
  expect([1, 2, 3, 4, 5, 6, 7, 8, 99].map((attempt) => evaluationBackoffMs(attempt) / 60_000))
    .toEqual([5, 15, 30, 60, 120, 240, 480, 1440, 1440]);
});

test("outage circuit bounds attempts; sequential replay excludes newly decided offers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fit-retry-"));
  try {
    const queue = new EvaluationRetryQueue(join(dir, "queue.json"));
    queue.enqueue([candidate("a"), candidate("b"), candidate("c"), candidate("decided")], 0);
    let calls = 0, active = 0, peak = 0;
    const options = { now: 0, limit: 12, blocked: async c => c.card.id === "decided", evaluate: async () => {
      calls++; active++; peak = Math.max(peak, active); await Promise.resolve(); active--; throw new Error("401 auth expired");
    } };
    await queue.drain(options);
    expect(calls).toBe(2);
    expect(peak).toBe(1);
    expect(queue.entries().some(e => e.candidate.card.id === "decided")).toBe(false);
    expect(queue.entries().find(e => e.candidate.card.id === "c")?.attempts).toBe(0);
    await queue.drain({ ...options, now: 1, limit: 1 });
    expect(calls).toBe(3);
    // Backoff is capped, not lifetime attempts: a long outage must recover automatically.
    for (let i = 1; i <= 30; i++) await queue.drain({ ...options, now: i * 86400000 });
    expect(queue.entries().every(e => e.attempts > 8)).toBe(true);
    expect(queue.entries().every(e => e.nextAttemptAt <= 31 * 86400000)).toBe(true);
    const restarted = new EvaluationRetryQueue(join(dir, "queue.json"));
    let recovered = 0;
    await restarted.drain({ ...options, now: 99 * 86400000, evaluate: async () => { recovered++; } });
    expect(recovered).toBe(3);
    expect(restarted.entries()).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("discarded replay blockers notify the scanner so the same listing is not rediscovered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fit-retry-"));
  try {
    const queue = new EvaluationRetryQueue(join(dir, "queue.json"));
    queue.enqueue([candidate("blocked")], 0);
    const discarded: string[] = [];
    await queue.drain({
      now: 0,
      limit: 12,
      blocked: async () => true,
      onBlocked: item => { discarded.push(item.card.id); },
      evaluate: async () => { throw new Error("must not evaluate"); },
    });
    expect(discarded).toEqual(["blocked"]);
    expect(queue.entries()).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("health errors identify the failure without echoing credentials or payloads", () => {
  const message = sanitizedEvaluationError(new Error("401 authentication expired Bearer secret-value token=abc https://user:pass@host/path?key=secret\n" + "x".repeat(2000)));
  expect(message).toContain("authentication");
  for (const secret of ["secret-value", "abc", "user:pass", "key=secret"]) expect(message).not.toContain(secret);
  expect(message.length).toBeLessThanOrEqual(240);
});

test("overlapping drains cannot launch concurrent fits or bypass an identity retry budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fit-retry-"));
  try {
    const queue = new EvaluationRetryQueue(join(dir, "queue.json"));
    queue.enqueue([candidate("a"), { ...candidate("alias"), card: { ...candidate("alias").card, title: candidate("a").card.title } }], 0);
    expect(queue.entries()).toHaveLength(1);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const options = { now: 0, limit: 12, blocked: async () => false, evaluate: async () => { calls++; await gate; } };
    const first = queue.drain(options);
    await Promise.resolve();
    const second = queue.drain({ ...options, now: 86400000 });
    await Promise.resolve();
    expect(calls).toBe(1);
    release(); await Promise.all([first, second]);
    expect(queue.entries()).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("failed evaluation survives restart and rotated search disappearance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fit-retry-"));
  try {
    const path = join(dir, "queue.json");
    const candidate = { card: { id: "a", url: "https://example.org/jobs/a", title: "Développeur PHP", company: "Example", source: "test" }, description: "Description complète", score: 3 };
    let queue = new EvaluationRetryQueue(path);
    queue.enqueue([candidate], 100);
    await queue.drain({ now: 100, limit: 12, blocked: async () => false, evaluate: async () => { throw new Error("authentication expired"); } });
    queue = new EvaluationRetryQueue(path);
    expect(queue.entries()[0].candidate).toEqual(candidate);
    expect(queue.entries()[0].attempts).toBe(1);
    let replayed = 0;
    await queue.drain({ now: 100 + 5 * 60_000, limit: 12, blocked: async () => false, evaluate: async c => { expect(c).toEqual(candidate); replayed++; } });
    expect(replayed).toBe(1);
    expect(new EvaluationRetryQueue(path).entries()).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
