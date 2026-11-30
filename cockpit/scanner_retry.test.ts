import { test, expect } from "bun:test";
import { runFit, evaluationReplayBlocked, wakeApplicationWorker } from "./scanner.ts";
import { ApplicationHistory } from "./application_history.ts";
import { Registre } from "./identite.ts";
import { PYTHON_BIN, KICK_JOB_AGENT } from "./config.ts";

const card = { id: "test", url: "https://example.org/jobs/test", title: "Développeur PHP", company: "Example", source: "test" };
test("empty job detail cannot receive a fit verdict from title alone", async () => {
  let launches = 0;
  const result = await runFit(card, "  ", { start: () => { launches++; return "job"; }, get: () => ({ status: "done", result: "## Verdict : Fort" }), wait: async () => {}, polls: 1 });
  expect(result.ok).toBe(false);
  expect(launches).toBe(0);
});
test("runner returns sanitized auth reason rather than dropping job.error", async () => {
  const result = await runFit(card, "description", { start: () => "job", get: () => ({ status: "error", result: "", error: "401 authentication expired Bearer PRIVATE" }), wait: async () => {}, polls: 1 });
  expect(result.ok).toBe(false);
  expect(result.error).toContain("authentication");
  expect(result.error).not.toContain("PRIVATE");
});
test("exit-zero authentication text is diagnosed from result without a verdict", async () => {
  const result = await runFit(card, "description", { start: () => "job", get: () => ({ status: "done", result: "401 authentication expired token=PRIVATE" }), wait: async () => {}, polls: 1 });
  expect(result.ok).toBe(false);
  expect(result.error).toContain("authentication");
  expect(result.error).not.toContain("PRIVATE");
});
test("runner handles launch failures, invalid output and timeout without throwing", async () => {
  for (const deps of [
    { start: () => { throw new Error("network unavailable"); }, get: () => undefined },
    { start: () => "job", get: () => ({ status: "done", result: "No verdict" }) },
    { start: () => "job", get: () => ({ status: "running", result: "" }) },
  ]) {
    const result = await runFit(card, "description", { ...deps, wait: async () => {}, polls: 1 });
    expect(result.ok).toBe(false); expect(result.error).toBeTruthy();
  }
  expect((await runFit(card, "description", { start: () => "job", get: () => ({ status: "done", result: "## Verdict : Moyen" }), wait: async () => {}, polls: 1 })).verdict).toBe("moyen");
});
test("replay never evaluates decided identities or submitted aliases", () => {
  const registry = new Registre(); registry.ajouter(card);
  const candidate = { card, description: "Développement PHP", score: 3 };
  expect(evaluationReplayBlocked(candidate, new Set(["test"]), new Registre(), new ApplicationHistory())).toBe(true);
  expect(evaluationReplayBlocked({ ...candidate, card: { ...card, id: "other" } }, new Set(), registry, new ApplicationHistory())).toBe(true);
  expect(evaluationReplayBlocked(candidate, new Set(), new Registre(), new ApplicationHistory([{ ...card, status: "POSTULE" }]))).toBe(true);
  expect(evaluationReplayBlocked({ ...candidate, card: { ...card, applicationUrl: "https://example.org/ats/42" } } as any, new Set(), new Registre(), new ApplicationHistory([{ url: "https://example.org/ats/42", status: "POSTULE" }]))).toBe(true);
  expect(evaluationReplayBlocked(candidate, new Set(), new Registre(), new ApplicationHistory())).toBe(false);
});

test("a newly persisted eligible fit can wake the application worker immediately", async () => {
  let command: string[] = [];
  let observed = false;
  const exited = Promise.resolve(0).then(() => { observed = true; });
  expect(wakeApplicationWorker((next) => { command = next; return { exited }; })).toBe(true);
  await exited;
  expect(command).toEqual([PYTHON_BIN, KICK_JOB_AGENT]);
  expect(observed).toBe(true);
  expect(wakeApplicationWorker(() => { throw new Error("spawn unavailable"); })).toBe(false);
});
