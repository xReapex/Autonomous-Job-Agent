import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const { hasLiveLinkedinCookie, runWatcher } = require("./linkedin_auth_watch.cjs");
const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function statePath() {
  const directory = await mkdtemp(join(tmpdir(), "linkedin-auth-watch-"));
  temporary.push(directory);
  return join(directory, "state.json");
}

describe("LinkedIn authentication watcher", () => {
  test("recognizes only a non-empty, unexpired li_at cookie", () => {
    const now = Date.parse("2030-11-19T14:00:00Z");
    expect(hasLiveLinkedinCookie([{ name: "li_at", value: "secret", expires: now / 1000 + 60 }], now)).toBe(true);
    expect(hasLiveLinkedinCookie([{ name: "li_at", value: "", expires: now / 1000 + 60 }], now)).toBe(false);
    expect(hasLiveLinkedinCookie([{ name: "li_at", value: "secret", expires: now / 1000 - 1 }], now)).toBe(false);
    expect(hasLiveLinkedinCookie([{ name: "li_at", value: "secret", domain: ".evil.test", expires: -1 }], now)).toBe(false);
    expect(hasLiveLinkedinCookie([{ name: "JSESSIONID", value: "x", expires: -1 }], now)).toBe(false);
  });

  test("wakes the existing launcher exactly once on logged-out to logged-in transition", async () => {
    const stateFile = await statePath();
    let kicks = 0;
    const first = await runWatcher({ stateFile, detect: async () => true, kick: async () => { kicks += 1; return 0; } });
    const second = await runWatcher({ stateFile, detect: async () => true, kick: async () => { kicks += 1; return 0; } });
    expect(first).toMatchObject({ ready: true, transitioned: true, exitCode: 0 });
    expect(second).toMatchObject({ ready: true, transitioned: false });
    expect(kicks).toBe(1);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toMatchObject({ ready: true });
  });

  test("re-arms after logout and retries a failed kick", async () => {
    const stateFile = await statePath();
    let exitCode = 1;
    let kicks = 0;
    const kick = async () => { kicks += 1; return exitCode; };
    expect(await runWatcher({ stateFile, detect: async () => true, kick })).toMatchObject({ transitioned: false, exitCode: 1 });
    exitCode = 0;
    expect(await runWatcher({ stateFile, detect: async () => true, kick })).toMatchObject({ transitioned: true });
    await runWatcher({ stateFile, detect: async () => false, kick });
    expect(await runWatcher({ stateFile, detect: async () => true, kick })).toMatchObject({ transitioned: true });
    expect(kicks).toBe(3);
  });

  test("a temporary CDP outage preserves the previous state and never wakes the worker", async () => {
    const stateFile = await statePath();
    let kicks = 0;
    const result = await runWatcher({
      stateFile,
      detect: async () => { throw new Error("CDP unavailable"); },
      kick: async () => { kicks += 1; return 0; },
    });
    expect(result).toMatchObject({ ready: false, transitioned: false, unavailable: true, diagnostic: "CDP unavailable" });
    expect(kicks).toBe(0);
  });
});
