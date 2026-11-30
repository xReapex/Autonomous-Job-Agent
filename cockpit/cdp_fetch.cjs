#!/usr/bin/env node
"use strict";

// rebrowser-playwright-core : même API que playwright-core, sans les traces CDP repérées par les anti-robots.
const { chromium } = require("rebrowser-playwright-core");

async function main() {
  const url = process.argv[2] || "";
  const settleMode = process.argv[3] || "default";
  if (!/^https?:\/\//i.test(url)) throw new Error("http(s) URL required");
  const browser = await chromium.connectOverCDP(process.env.BROWSER_CDP_URL || "http://127.0.0.1:9222", { timeout: 15_000 });
  const context = browser.contexts()[0];
  if (!context) throw new Error("persistent Chromium context unavailable");
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (settleMode === "apec-public-search") {
      // APEC's normal public page can briefly show its automatic DataDome device
      // verification before rendering the results.  Wait for the public result
      // cards; do not click a challenge, modify the browser or spoof its identity.
      await page.waitForFunction(() =>
        document.querySelectorAll("a.rod-offre-list-card[href*='detail-offre']").length > 0
        || /aucune offre|0 offre/i.test(document.body?.innerText || ""),
      null, { timeout: 12_000 }).catch(() => {});
      await page.waitForTimeout(300);
    } else {
      await page.waitForTimeout(1_200);
    }
    const html = await page.content();
    const text = await page.locator("body").innerText().catch(() => "");
    process.stdout.write(JSON.stringify({ html, text }));
  } finally {
    await page.close().catch(() => {});
  }
}

main().then(() => process.exit(0)).catch((error) => {
  process.stderr.write(String(error && error.message || error));
  process.exit(1);
});
