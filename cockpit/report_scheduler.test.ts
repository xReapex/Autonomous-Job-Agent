import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

// Execute real delivery/scheduler code with isolated persisted JSON and fake transport.
// Never start live timers, read live state, or send any notification.
const source = await Bun.file(new URL("./report.ts", import.meta.url)).text();
function harness(saved?: any) {
  let state: any = saved || { lastReportDate: "", reported: [], items: [], dismissed: [], dismissedKeys: [], messageId: "", messageIds: [] };
  let now = Date.parse("2030-11-05T08:00:00Z");
  let calls = 0;
  let delivery: any = false;
  let rep: any = { date: "2030-11-05", offers: [], health: "degraded", newCount: 0, carryCount: 0 };
  let tick: any;
  const context: any = {
    REPORT_HOUR: 8, TZ: "Europe/Paris", Date: { now: () => now },
    // Notification layer: only the (fake) interactive bot is configured here.
    configuredChannels: () => [], enabledChannels: () => [], notify: async () => [],
    delivered: (r: any[]) => r.some((x) => x.ok), reportNotification: () => ({}), rappelsTexte: async () => "",
    dashboardBase: () => "",
    parisParts: () => ({ ymd: rep.date, hour: 9 }),
    REPORT_STATE: "isolated.json", reportMessageIdsOf: (s: any) => s.messageIds || [],
    Bun: { file: () => ({ exists: async () => true, text: async () => JSON.stringify(state) }) },
    saveReportState: async (s: any) => { state = structuredClone(s); },
    buildReport: async () => structuredClone(rep),
    lireSuivi: async () => [], manualReportItems: () => [],
    console: { log() {}, error() {} },
    setInterval: (fn: any) => { tick = fn; }, setTimeout() {},
  };
  const code = source.slice(source.indexOf("async function loadReportState()"), source.indexOf("export async function getReportMessageId()"))
    + source.slice(source.indexOf("export async function reportDate()"), source.indexOf("function headerLine("))
    + source.slice(source.indexOf("let botDeliver:"), source.indexOf("// ---------- Discord-only confirmations")) + source.slice(source.indexOf("let started = false;"));
  runInNewContext(new Bun.Transpiler({ loader: "ts" }).transformSync(code.replaceAll("export ", "")), context);
  context.registerBotDelivery(async () => {
    calls++;
    if (typeof delivery === "function") return delivery(state);
    return delivery;
  });
  context.startReportScheduler();
  return { context, tick: () => tick(), state: () => state, calls: () => calls,
    advance: () => { now += 30 * 60 * 1000; },
    delivery: (v: any) => { delivery = v; }, report: (v: any) => { rep = v; } };
}

test("degraded empty delivery permits just one recovered update, not repeated empty alerts", async () => {
  const h = harness();
  h.delivery(true);
  await h.tick();
  expect(h.state().degradedEmptyDate).toBe("2030-11-05");
  h.advance(); await h.tick();
  expect(h.calls()).toBe(1);
  expect(h.state().attemptCount).toBe(0);
  h.report({ date: "2030-11-05", offers: [{ id: "recovered", n: 1, url: "https://example.test/job" }], newCount: 1, carryCount: 0 });
  h.delivery((state: any) => {
    expect(state.items[0].id).toBe("recovered");
    expect(state.reported).toEqual([]);
    state.messageId = "bot-updated";
    return true;
  });
  await h.tick();
  expect(h.calls()).toBe(2);
  expect(h.state().recoveredDate).toBe("2030-11-05");
  expect(h.state().reported).toEqual(["recovered"]);
  expect(h.state().messageId).toBe("bot-updated");
  h.advance(); await h.tick();
  expect(h.calls()).toBe(2);
});

test("bot sees the current items date before delivery without falsifying yesterday's receipt", async () => {
  const h = harness({ lastReportDate: "2030-11-04", reported: [], items: [] });
  h.delivery(async () => {
    expect(await h.context.reportDate()).toBe("2030-11-05");
    expect(h.state().lastReportDate).toBe("2030-11-04");
    return true;
  });
  // Direct call propagates assertions instead of scheduler's deliberate error capture.
  await h.context.sendReportNow();
});

test("restart preserves cooldown and retry budget, next Paris day resets it", async () => {
  const first = harness();
  await first.tick();
  const restarted = harness(JSON.parse(JSON.stringify(first.state())));
  await restarted.tick();
  expect(restarted.calls()).toBe(0);
  restarted.advance(); await restarted.tick();
  expect(restarted.calls()).toBe(1);
  expect(restarted.state().attemptCount).toBe(2);
  restarted.advance(); await restarted.tick();
  const capped = harness(restarted.state());
  capped.advance(); capped.advance(); capped.advance(); await capped.tick();
  expect(capped.calls()).toBe(0);
  capped.report({ date: "2030-11-06", offers: [], newCount: 0, carryCount: 0 });
  await capped.tick();
  expect(capped.calls()).toBe(1);
  expect(capped.state().attemptCount).toBe(1);
});

test("thrown transport error never stamps a receipt and releases the in-flight guard", async () => {
  const h = harness();
  h.delivery(() => { throw new Error("transport offline"); });
  await h.tick();
  expect(h.state().lastReportDate).toBe("");
  expect(h.state().reported).toEqual([]);
  await h.tick();
  expect(h.calls()).toBe(1);
  h.advance(); h.delivery(true); await h.tick();
  expect(h.calls()).toBe(2);
  expect(h.state().lastReportDate).toBe("2030-11-05");
});

test("healthy empty and legacy delivered reports are not automatically repeated", async () => {
  const h = harness();
  h.report({ date: "2030-11-05", offers: [], newCount: 0, carryCount: 0 });
  h.delivery(true); await h.tick(); h.advance(); await h.tick();
  expect(h.calls()).toBe(1);
  const legacy = harness({ lastReportDate: "2030-11-05" });
  await legacy.tick(); expect(legacy.calls()).toBe(0);
});

test("concurrent ticks do not duplicate an in-flight report", async () => {
  const h = harness();
  let finish!: (value: boolean) => void;
  let entered!: () => void;
  const delivering = new Promise<void>((resolve) => { entered = resolve; });
  h.delivery(() => new Promise<boolean>((resolve) => { finish = resolve; entered(); }));
  const first = h.tick();
  await delivering;
  await h.tick();
  expect(h.calls()).toBe(1);
  finish(true); await first;
});

test("failed recovery retains the empty receipt but retries only up to its own cap", async () => {
  const h = harness(); h.delivery(true); await h.tick();
  h.report({ date: "2030-11-05", offers: [{ id: "new", n: 1 }], newCount: 1, carryCount: 0 });
  h.delivery(false);
  for (let i = 0; i < 5; i++) { h.advance(); await h.tick(); }
  expect(h.calls()).toBe(4);
  expect(h.state().recoveredDate).not.toBe("2030-11-05");
  expect(h.state().lastReportDate).toBe("2030-11-05");
  expect(h.state().reported).toEqual([]);
});

test("failed delivery preserves novelty and confirmed date, retries after persisted cooldown, stops at three", async () => {
  const h = harness();
  // Direct request exercises delivery even before the scheduler supports bot-only transport.
  await h.context.sendReportNow();
  expect(h.state().lastReportDate).toBe("");
  expect(h.state().reported).toEqual([]);
  expect(h.state().attemptCount).toBe(1);
  await h.tick();
  expect(h.calls()).toBe(1);
  h.advance(); await h.tick();
  expect(h.calls()).toBe(2);
  h.advance(); await h.tick();
  h.advance(); await h.tick();
  expect(h.calls()).toBe(3);
});
