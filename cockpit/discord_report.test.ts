import { describe, expect, test } from "bun:test";
import {
  discordRetryAfterMs, offerLine, renderPaginatedReport, settleOfferButtons, urlListFile,
  reportMultipartForm, manualBlockerUrl, manualBlockerComponents, matchManualTrackerLine,
  isSettledManualTrackerLine, manualAgentMessagePolicy, manualCardComponentIds,
} from "./discord_bot.ts";
import * as reports from "./report.ts";
import type { ReportItem } from "./report.ts";

test("degraded scan is not reported as an empty healthy market", () => {
  expect(typeof reports.reportHealthText).toBe("function");
  const health = reports.reportHealthText({ evaluation: { enPanne: true }, lastRunEnd: Date.now() });
  const page = renderPaginatedReport([], 0, "2030-01-15", "", "", health);
  expect(page.embeds[0].description).toContain("Évaluation indisponible");
  expect(page.embeds[0].description).not.toContain("Aucune nouvelle");
  expect(page.embeds[0].description).not.toContain("Rien en attente");
});

test("healthy and incomplete scan summaries remain distinct", () => {
  const now = Date.UTC(2030, 0, 15, 8);
  expect(reports.reportHealthText({ lastRunEnd: now, evaluation: { enPanne: false } }, now)).toBe("");
  expect(reports.reportHealthText({ lastRunEnd: 0 }, now)).toContain("Veille incomplète");
  expect(reports.reportHealthText({ lastRunEnd: now - 25 * 3600000 }, now)).toContain("Veille incomplète");
  expect(reports.reportHealthText({ lastRunEnd: now, sources: [{ abimee: true }] }, now)).toContain("Veille partielle");
  expect(reports.reportHealthText({ lastRunEnd: now, sources: [{ muette: true }] }, now)).toContain("Veille partielle");
  const health = reports.reportHealthText({ evaluation: { enPanne: true } }, now);
  const page = renderPaginatedReport([item(1)], 0, "2030-01-15", "", "Rappel", health);
  expect(page.embeds[0].description).toContain(item(1).url);
  expect(page.embeds[0].description).toContain(health);
});

function item(n: number): ReportItem {
  return {
    n,
    id: `id-${n}`,
    title: `Développeur PHP ${n}`,
    company: `Entreprise ${n}`,
    location: "Paris",
    url: `https://jobs.example.com/offres/${n}`,
    age: n,
  };
}

describe("Discord full job report", () => {
  test("honours Discord's rate-limit retry delay", () => {
    expect(discordRetryAfterMs({ retry_after: 1.25 })).toBe(1250);
    expect(discordRetryAfterMs({})).toBe(1000);
  });

  test("manual blocker messages expose a guarded done-or-keep choice", () => {
    const url = "https://jobs.example.com/offres/42";
    expect(manualBlockerUrl(`**Offre**\n${url}\n\nAction`)).toBe(url);
    expect(manualBlockerUrl("aucun lien")).toBe("");
    const buttons = manualBlockerComponents()[0].components;
    expect(buttons).toEqual([
      expect.objectContaining({ custom_id: "mb:done", label: "✅ Fait", style: 3 }),
      expect.objectContaining({ custom_id: "mb:delete", label: "🗑 Supprimer", style: 4 }),
      expect.objectContaining({ custom_id: "mb:prepare", label: "✉️ Préparer", style: 1 }),
    ]);
  });

  test("extracts legacy manual button ids before reconciliation", () => {
    const components = [{ components: [
      { custom_id: "mb:done" }, { custom_id: "mb:keep" }, { custom_id: "other" },
    ] }];
    expect(manualCardComponentIds(components)).toEqual(["mb:done", "mb:keep"]);
  });

  test("rejects outcome cards that do not identify a real offer", () => {
    const content = "@Alex **Agent Hermes emploi — QUESTION**\nOUTCOME: QUESTION\nAucun terme d'automatisation n'est utilisable.";
    expect(manualAgentMessagePolicy(content)).toEqual({ action: "delete", content });
  });

  test("removes terminal escape sequences and internal CUA warnings", () => {
    const content = "OUTCOME: MANUEL\nOffre : Exemple SAS — Développeur Full Stack\nURL officielle : https://example.com/jobs/42\n\n"
      + "\u001b[2m2030-01-15Z\u001b[0m \u001b[33m WARN\u001b[0m platform_linux::overlay: X11 channel rejected command\nAction manuelle.";
    expect(manualAgentMessagePolicy(content)).toEqual({
      action: "patch",
      content: "OUTCOME: MANUEL\nOffre : Exemple SAS — Développeur Full Stack\nURL officielle : https://example.com/jobs/42\n\nAction manuelle.",
    });
  });

  test("keeps compact historical cards without an outcome marker", () => {
    const content = "**Exemple SAS — Développeur Full Stack**\nhttps://example.com/jobs/42";
    expect(manualAgentMessagePolicy(content)).toEqual({ action: "keep", content });
  });

  test("matches a manual card when the official URL differs from the tracker URL", () => {
    const rows = [{
      status: "à postuler", company: "Exemple SA",
      role: "Développeur Front React / Intégrateur React",
      source: "https://jobs.example/board/1001", notes: "[QUESTION] Offre ouverte",
    }];
    const content = "Offre : Exemple SA — Développeur Front React\nhttps://careers.exemple-sa.example/front-react";
    expect(matchManualTrackerLine(rows as any, content)).toBe(rows[0]);
  });

  test("finds an already applied manual card so it can still be removed", () => {
    const rows = [{
      status: "postulé", company: "Exemple SA", role: "Développeur PHP H/F",
      source: "https://jobs.example/board/1002", notes: "",
    }];
    const content = "Offre : Développeur PHP H/F — Exemple SA\nhttps://jobs.example/board/1002";
    expect(matchManualTrackerLine(rows as any, content)).toBe(rows[0]);
  });

  test("removes only applied or abandoned cards from the manual queue", () => {
    expect(isSettledManualTrackerLine({ status: "postulé" } as any)).toBe(true);
    expect(isSettledManualTrackerLine({ status: "abandonné" } as any)).toBe(true);
    expect(isSettledManualTrackerLine({ status: "à postuler" } as any)).toBe(false);
  });

  test("bounds a large reminders block to Discord embed limits", () => {
    const items = [{
      n: 1, id: "one", url: "https://jobs.example.com/one", title: "Développeur Symfony",
      company: "ACME", location: "Paris", uncertainLoc: false, recommendation: "Candidater",
      isNew: true, minutes: 20, posted: "2030-01-15", age: 0, salary: "", source: "test",
    }];
    const rendered = renderPaginatedReport(items as any, 0, "2030-01-15", "", "\n\n" + "Rappel manuel très long. ".repeat(500));
    const embed = rendered.embeds[0];
    const totalChars = String(embed.title || "").length + String(embed.description || "").length + String(embed.footer?.text || "").length;
    expect(embed.description.length).toBeLessThanOrEqual(4096);
    expect(totalChars).toBeLessThanOrEqual(6000);
    expect(embed.description).toContain("Rappels abrégés");
  });

  test("prints every offer URL on its own line", () => {
    const url = "https://jobs.example.com/offres/1";
    const lines = offerLine(item(1)).split("\n");
    expect(lines).toContain(url);
    expect(lines.filter((line) => line === url)).toHaveLength(1);
  });

  test("puts every offer URL in the attached text file, one per line", () => {
    const items = Array.from({ length: 6 }, (_, i) => item(i + 1));
    expect(urlListFile(items).trim().split("\n")).toEqual(items.map((it) => it.url));
  });

  test("renders one five-offer page with pagination controls", () => {
    const items = Array.from({ length: 6 }, (_, i) => item(i + 1));
    const first = renderPaginatedReport(items, 0, "2030-01-14", "", "");
    const second = renderPaginatedReport(items, 1, "2030-01-14", "", "");

    for (const it of items.slice(0, 5)) expect(first.embeds[0].description).toContain(`\n${it.url}`);
    expect(first.embeds[0].description).not.toContain(`\n${items[5].url}`);
    expect(second.embeds[0].description).toContain(`\n${items[5].url}`);

    const customIds = first.components.flatMap((row: any) => row.components)
      .map((button: any) => button.custom_id);
    expect(customIds.filter((id: string) => id.startsWith("pg:"))).toHaveLength(2);
    expect(customIds.filter((id: string) => id.startsWith("ap:"))).toHaveLength(5);
    expect(customIds.filter((id: string) => id.startsWith("dm:"))).toHaveLength(5);
    expect(first.embeds[0].footer.text).toContain("✅ = j’ai postulé");
  });

  test("an empty report never attaches a zero-byte URL file", () => {
    const page = renderPaginatedReport([], 0, "2030-01-15", "", "");
    const form = reportMultipartForm(page, [], "2030-01-15");
    expect(form.get("files[0]")).toBeNull();
    expect(JSON.parse(String(form.get("payload_json"))).embeds[0].description).toContain("Aucune");
  });

  test("attaches the complete URL file to the paginated report", async () => {
    const items = Array.from({ length: 6 }, (_, i) => item(i + 1));
    const page = renderPaginatedReport(items, 0, "2030-01-14", "", "");
    const form = reportMultipartForm(page, items, "2030-01-14");
    const payload = JSON.parse(String(form.get("payload_json")));
    const file = form.get("files[0]") as File;
    expect(payload.components).toHaveLength(3);
    expect(file.name).toBe("urls-offres-2030-01-14.txt");
    expect(await file.text()).toBe(urlListFile(items));
  });

  test("keeps the offer visible and disables both actions after a manual decision", () => {
    const message = renderPaginatedReport([item(1), item(2)], 0, "2030-01-14", "", "");
    const components = settleOfferButtons(message.components, 1, "applied");
    const buttons = components.flatMap((row: any) => row.components);
    expect(buttons.find((b: any) => b.custom_id === "ap:1:0")).toMatchObject({ disabled: true, label: "✅ Postulé 1" });
    expect(buttons.find((b: any) => b.custom_id === "dm:1:0").disabled).toBe(true);
    expect(buttons.find((b: any) => b.custom_id === "ap:2:0").disabled).not.toBe(true);
  });
});
