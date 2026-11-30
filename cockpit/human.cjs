// Navigation « réaliste » pour l'agent de candidature, face aux protections anti-robot
// (DataDome, Cloudflare). Risque à accepter par l'utilisateur : un site qui détecte ce
// maquillage peut bannir le compte.
//
//  - rebrowser-playwright-core remplace playwright-core : mêmes API, sans les traces CDP connues
//    (Runtime.enable, scripts « __playwright_evaluation_script__ ») que DataDome/Cloudflare repèrent.
//  - Souris : trajectoires en courbes de Bézier avec léger tremblement et vitesse variable
//    (implémentation locale : ghost-cursor-playwright n'est pas compatible avec rebrowser).
//  - Frappe au clavier avec délais irréguliers, pauses de lecture entre les actions.
//
// Usage dans un script de l'agent (Node, pas Bun) :
//   const h = require(process.env.JC_ROOT + '/cockpit/human.cjs');
//   const { browser, page } = await h.openPage('https://…');   // nouvel onglet dans le Chromium persistant
//   await h.click(page, 'button:has-text("Postuler")');
//   await h.type(page, 'input[name="email"]', 'alex.martin+jobs@example.com');
//   await h.read(page);                                          // pause « lecture »
//   await page.close(); process.exit(0);                         // jamais browser.close()
"use strict";
const { chromium } = require("rebrowser-playwright-core");

const CDP = process.env.BROWSER_CDP_URL || "http://127.0.0.1:9222";
const rand = (a, b) => a + Math.random() * (b - a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const positions = new WeakMap();

async function connect() {
  return chromium.connectOverCDP(CDP, { timeout: 15_000 });
}

async function moveTo(page, x, y) {
  const from = positions.get(page) || { x: rand(80, 400), y: rand(80, 300) };
  const dist = Math.hypot(x - from.x, y - from.y);
  const steps = Math.max(12, Math.min(60, Math.round(dist / rand(8, 14))));
  // Deux points de contrôle décalés de la droite : courbe naturelle, jamais rectiligne.
  const c1 = { x: from.x + (x - from.x) * rand(0.2, 0.4) + rand(-80, 80), y: from.y + (y - from.y) * rand(0.2, 0.4) + rand(-60, 60) };
  const c2 = { x: from.x + (x - from.x) * rand(0.6, 0.8) + rand(-50, 50), y: from.y + (y - from.y) * rand(0.6, 0.8) + rand(-40, 40) };
  for (let i = 1; i <= steps; i++) {
    const u = i / steps, e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; // accélère puis freine
    const px = (1 - e) ** 3 * from.x + 3 * (1 - e) ** 2 * e * c1.x + 3 * (1 - e) * e * e * c2.x + e ** 3 * x;
    const py = (1 - e) ** 3 * from.y + 3 * (1 - e) ** 2 * e * c1.y + 3 * (1 - e) * e * e * c2.y + e ** 3 * y;
    await page.mouse.move(px + rand(-0.8, 0.8), py + rand(-0.8, 0.8));
    await sleep(rand(6, 18));
  }
  positions.set(page, { x, y });
}

async function read(page, min = 2500, max = 6000) {
  // Une personne lit la page avant d'agir ; un petit défilement aléatoire de temps en temps.
  await sleep(rand(min * 0.4, max * 0.4));
  if (Math.random() < 0.6) await page.mouse.wheel(0, rand(120, 520)).catch(() => {});
  await sleep(rand(min * 0.6, max * 0.6));
}

async function openPage(url, { context } = {}) {
  const browser = await connect();
  const ctx = context || browser.contexts()[0];
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await read(page);
  return { browser, page };
}

async function click(page, selector) {
  const el = page.locator(selector).first();
  await el.waitFor({ state: "visible", timeout: 20_000 });
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(rand(200, 700));
  const box = await el.boundingBox();
  if (!box) { await el.click(); return; }
  // Point au hasard dans la zone centrale de l'élément, pas pile au centre.
  const x = box.x + box.width * rand(0.3, 0.7), y = box.y + box.height * rand(0.35, 0.65);
  await moveTo(page, x, y);
  await sleep(rand(80, 300));
  await page.mouse.down(); await sleep(rand(40, 130)); await page.mouse.up();
  await sleep(rand(600, 1600));
}

async function type(page, selector, text) {
  await click(page, selector);
  for (const ch of String(text)) {
    await page.keyboard.type(ch);
    // ~150-300 ms par caractère, parfois une hésitation plus longue.
    await sleep(Math.random() < 0.06 ? rand(400, 900) : rand(60, 190));
  }
  await sleep(rand(300, 900));
}

async function goto(page, url) {
  await sleep(rand(1500, 4000));
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await read(page);
}

module.exports = { connect, openPage, click, type, read, goto, moveTo, sleep, rand };
