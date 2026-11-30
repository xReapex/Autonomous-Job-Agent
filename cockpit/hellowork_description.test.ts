import { expect, test } from "bun:test";
import { describe } from "./sources.ts";
import { extractHelloworkDescription } from "./hellowork_description.ts";

const url = "https://www.hellowork.com/fr-fr/emplois/10000001.html";
const ld = (value: unknown) => `<script title="a > b" type="application/ld&#x2B;json">${JSON.stringify(value)}</script>`;
const job = (description: string, jobUrl = url) => ({ "@type": "JobPosting", url: jobUrl, description });

test("selects the exact posting rather than another JobPosting", async () => {
  const wrong = job("Wrong job. ".repeat(30), url.replace("10000001", "11111111"));
  const right = job("Required Symfony developer. ".repeat(30));
  expect(await extractHelloworkDescription(ld({ "@graph": [wrong, right] }), url)).toBe(right.description.trim());
  expect(await extractHelloworkDescription(ld(wrong), url)).toBe("");
});

test("parses quoted > attributes, entities and all requirements after long content", async () => {
  const text = await extractHelloworkDescription(`<nav>${"Déposer mon CV ".repeat(2000)}</nav>` + ld(job(
    `<h2>Les missions</h2><p title="a > b">D&eacute;velopper l&#x27;API &amp; l’interface &oelig;uvre.</p><p>${"Symfony ".repeat(1000)}</p><h2>Le profil</h2><p>Formation Bac +2 requise. &#128187;</p>`,
  )), url);
  expect(text).toContain("Développer l'API & l’interface œuvre.");
  expect(text).toEndWith("Formation Bac +2 requise. 💻");
  expect(text).not.toContain("a > b");
  expect(text).not.toContain("Déposer mon CV");
});

test("fails closed for unavailable or malformed detail, never returning menus or teaser", async () => {
  const original = globalThis.fetch;
  try {
    for (const response of [new Response("denied", { status: 403 }), new Response('<nav>Navigation</nav><script type="application/ld+json">invalid</script>'), new Response(ld({ "@type": "WebSite", description: "teaser ".repeat(50) }))]) {
      globalThis.fetch = (async () => response) as typeof fetch;
      expect(await describe({ id: "hw:10000001", source: "hellowork", url, title: "PHP", description: "Unverified teaser" })).toBe("");
    }
  } finally { globalThis.fetch = original; }
});
// Synthetic page with the traits of a HelloWork detail page: navigation before the
// posting, Stimulus attributes containing a literal ">", and a JSON-LD script type
// written as `application/ld&#x2B;json`.
const fixture = `<!doctype html><html><head>
<script type="application/ld&#x2B;json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", title: "Développeur PHP H/F", url,
  description: "<h2>Les missions du poste</h2><p>Concevoir, développer et maintenir des applications web en PHP pour Exemple SA.</p><ul><li>Écrire des tests</li><li>Relire le code</li></ul><h2>Le profil recherché</h2><p>Formation supérieure en informatique (Bac +2 à Bac +5).</p>" })}</script>
</head><body>
<nav><a href="/stages">Offres de stage</a><button data-controller="menu" data-action="click->menu#open">Déposer mon CV</button></nav>
<section data-controller="offer" data-offer-cond-value="a > b"><h1>Développeur PHP H/F</h1><p>Aperçu tronqué…</p></section>
</body></html>`;

test("describe extracts HelloWork missions and requirements, not navigation", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(fixture)) as typeof fetch;
  try {
    const text = await describe({ id: "hw:10000001", source: "hellowork", url, title: "Développeur PHP H/F" });
    expect(text).toContain("Concevoir, développer et maintenir des applications web en PHP");
    expect(text).toContain("Formation supérieure en informatique (Bac +2 à Bac +5)");
    expect(text).not.toContain("Déposer mon CV");
    expect(text).not.toContain("data-controller");
    expect(text).not.toContain("Offres de stage");
  } finally { globalThis.fetch = original; }
});
