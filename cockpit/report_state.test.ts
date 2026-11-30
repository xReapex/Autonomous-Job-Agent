import { expect, test } from "bun:test";
import {
  applyManualTrackerDecision, dismissManualTrackerDecision, manualApplicationStatus, manualReportItems, pendingItems,
  reportMessageIdsOf,
} from "./report.ts";
import { lignesDepuis, parseCsv, serialiserSuivi, synchroniserEnvoisJournal } from "./suivi.ts";

test("migrates the former single Discord report message id", () => {
  expect(reportMessageIdsOf({ messageId: "old-id" })).toEqual(["old-id"]);
  expect(reportMessageIdsOf({ messageId: "old-id", messageIds: ["new-1", "new-2"] })).toEqual(["new-1", "new-2"]);
  expect(reportMessageIdsOf({ messageId: "", messageIds: [] })).toEqual([]);
});

test("a Discord check records a real manual application, not an automatic queue", () => {
  expect(manualApplicationStatus()).toBe("postulé");
});

test("manual browser blockers stay in the morning report", () => {
  const rows: any[] = [
    { status: "à postuler", notes: "[MANUEL] CAPTCHA", source: "https://jobs.example/1", company: "A", role: "Dev React", location: "Paris", job_key: "a|dev" },
    { status: "à postuler", notes: "Autonome", source: "https://jobs.example/2", company: "B", role: "Dev PHP" },
    { status: "postulé", notes: "[MANUEL] terminé", source: "https://jobs.example/3", company: "C", role: "Dev" },
  ];
  const items = manualReportItems(rows as any);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ url: "https://jobs.example/1", manual: true });
  expect(items[0].recommendation).toContain("À faire manuellement");
});

test("a manual completion updates the existing tracker row", () => {
  const rows: any[] = [
    { status: "à postuler", notes: "[MANUEL] CAPTCHA", source: "https://jobs.example/1", applied_at: "", updated_at: "" },
  ];
  expect(applyManualTrackerDecision(rows as any, "https://jobs.example/1", "2030-08-31")).toBe(true);
  expect(rows[0]).toMatchObject({ status: "postulé", applied_at: "2030-08-31", updated_at: "2030-08-31" });
});

test("a confirmed manual application survives a CSV write, read and journal reconciliation", () => {
  const url = "https://jobs.example/confirmed";
  const rows: any[] = [{
    status: "à postuler", notes: "[MANUEL] CAPTCHA", source: url, applied_at: "", updated_at: "",
  }];
  const manualPreparation = [{
    at: "2030-08-31T09:00:00+02:00", url, status: "MANUEL", dryRun: false,
  }];

  expect(applyManualTrackerDecision(rows as any, url, "2030-08-31")).toBe(true);
  const reloaded = lignesDepuis(parseCsv(serialiserSuivi(rows as any)));
  synchroniserEnvoisJournal(reloaded, manualPreparation);

  expect(reloaded[0]).toMatchObject({
    status: "postulé",
    applied_at: "2030-08-31",
    application_proof: "confirmation-manuelle",
  });
});

test("a QUESTION blocker can also be completed from the manual thread", () => {
  const rows: any[] = [
    { status: "à postuler", notes: "[QUESTION] Réponse libre", source: "https://jobs.example/question", applied_at: "", updated_at: "" },
  ];
  expect(applyManualTrackerDecision(rows as any, "https://jobs.example/question", "2030-08-31")).toBe(true);
  expect(rows[0]).toMatchObject({ status: "postulé", applied_at: "2030-08-31", updated_at: "2030-08-31" });
});

test("discarding a manual blocker removes it from the future morning list", () => {
  const rows: any[] = [{ status: "à postuler", notes: "[MANUEL] CAPTCHA", source: "https://jobs.example/1", updated_at: "" }];
  expect(dismissManualTrackerDecision(rows as any, "https://jobs.example/1", "2030-08-31")).toBe(true);
  expect(rows[0]).toMatchObject({ status: "abandonné", updated_at: "2030-08-31" });
});

test("the pending report shows one card per job identity", async () => {
  const state = {
    lastReportDate: "2030-09-04",
    reported: [],
    dismissed: [],
    dismissedKeys: [],
    messageId: "",
    messageIds: [],
    items: [
      { n: 10, id: "manual:exemple sa|developpeur php symfony", url: "https://jobs.example/board-a/1", title: "Développeur PHP - Symfony H/F", company: "Exemple SA", manual: true },
      { n: 11, id: "manual:exemple sa|developpeur php symfony", url: "https://jobs.example/board-b/1", title: "Développeur(euse) PHP / Symfony F/H", company: "Exemple SA", manual: true },
    ],
  };
  const file = Bun.file;
  (Bun as any).file = (path: string) => {
    const name = String(path);
    if (name.endsWith("/report_state.json")) return { exists: async () => true, text: async () => JSON.stringify(state) };
    if (name.endsWith("/job_search_tracker.csv") || name.endsWith("/applications.jsonl")) {
      return { exists: async () => false, text: async () => "" };
    }
    return file(path);
  };

  try {
    const items = await pendingItems();
    expect(items).toHaveLength(1);
    expect(items[0].url).toBe("https://jobs.example/board-a/1");
  } finally {
    (Bun as any).file = file;
  }
});
