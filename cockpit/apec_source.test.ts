import { expect, spyOn, test } from "bun:test";
import { buildApecPublicSearchUrl, createApecSource, parseApecPublicSearch } from "./sources.ts";
import { loadApecSearch } from "./apec_search.ts";

test("APEC access block is reported but not retried for every query in a cycle", async () => {
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response("blocked", { status: 403 }));
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (let i = 0; i < 12; i++) expect(await loadApecSearch({ method: "POST" })).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(12);
    expect(String(warning.mock.calls[11][0])).toContain("HTTP 403");
    expect(String(warning.mock.calls[11][0])).toContain("cooldown");
    clock.mockReturnValue(10_000 + 15 * 60_000);
    fetchSpy.mockImplementation(async () => Response.json({ resultats: [] }));
    expect(await loadApecSearch({ method: "POST" })).toEqual({ resultats: [] });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  } finally { clock.mockRestore(); fetchSpy.mockRestore(); warning.mockRestore(); }
});

// Unit tests keep the real persistent browser out of scope. Dedicated fallback
// tests below inject rendered public HTML explicitly.
const apec = createApecSource({ loadPublicHtml: async () => null });

for (const [name, response] of [
  ["HTML challenge with HTTP 200", () => new Response("<html>challenge</html>")],
  ["changed JSON schema", () => Response.json({ results: [] })],
  ["invalid result array", () => Response.json({ resultats: {} })],
] as const) {
  test(`APEC reports ${name} as unavailable`, async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(response());
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await apec.search("symfony")).toEqual([]);
      expect(warning).toHaveBeenCalledTimes(1);
    } finally { fetchSpy.mockRestore(); warning.mockRestore(); }
  });
}

test("APEC reports transport failure without exposing error details", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("private transport details"));
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await apec.search("symfony")).toEqual([]);
    expect(warning).toHaveBeenCalledWith("[apec] search unavailable: network error, timeout or invalid JSON");
  } finally { fetchSpy.mockRestore(); warning.mockRestore(); }
});

test("APEC keeps successful cards and unchanged query/pagination", async () => {
  // Synthetic contract fixture, not live availability evidence.
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ resultats: [{
    numeroOffre: "123456789W", intitule: "Développeur Symfony", nomCommercial: "Fixture",
    lieuTexte: "Paris (75)", datePublication: "2030-11-02T09:00:00Z",
    texteOffre: "<p>PHP &amp; Symfony</p>", salaireTexte: "40 - 45 k€", indicateurFaibleCandidature: true,
  }] }));
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const cards = await apec.search("développeur Symfony", 2);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: "apec:123456789W", title: "Développeur Symfony", location: "Paris (75)",
      date: "2030-11-02", description: "PHP & Symfony", salary: "40 - 45 k€", peuCandidatures: true,
      url: "https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/123456789W" });
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toEqual({ motsCles: "développeur Symfony",
      pagination: { range: 75, startIndex: 75 }, sorts: [{ type: "DATE", direction: "DESCENDING" }] });
    expect(warning).not.toHaveBeenCalled();
  } finally { fetchSpy.mockRestore(); warning.mockRestore(); }
});

test("APEC preserves genuine empty results without a failure warning", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ resultats: [] }));
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await apec.search("symfony")).toEqual([]);
    expect(warning).not.toHaveBeenCalled();
  } finally { fetchSpy.mockRestore(); warning.mockRestore(); }
});

test("APEC reports HTTP blocking instead of silently claiming an empty search", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response(
    '<html>Please enable JS<script src="https://ct.captcha-delivery.com/c.js"></script></html>',
    { status: 403, headers: { "Content-Type": "text/html" } },
  ));
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await apec.search("symfony")).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith("[apec] search unavailable: HTTP 403 (access blocked); no retry or bypass");
  } finally { fetchSpy.mockRestore(); warning.mockRestore(); }
});

test("APEC public search URL preserves the keyword and uses the site's zero-based page", () => {
  const first = new URL(buildApecPublicSearchUrl("développeur Symfony", 1));
  expect(first.origin + first.pathname).toBe("https://www.apec.fr/candidat/recherche-emploi.html/emploi");
  expect(first.searchParams.get("q")).toBe("développeur Symfony");
  expect(first.searchParams.has("page")).toBe(false);
  expect(new URL(buildApecPublicSearchUrl("React", 3)).searchParams.get("page")).toBe("2");
});

const PUBLIC_APEC_FIXTURE = `
<article class="rod-offre-list-card-wrapper">
  <a class="rod-wrapper-16 rod-offre-list-card" href="/candidat/recherche-emploi.html/emploi/detail-offre/100000001W?q=Symfony&amp;page=0">
    <h2 class="rod-fs-24 rod-offre-list-card-title">Développeur PHP / Symfony F/H</h2>
    <div class="rod-offre-list-card-content-company"><p>Exemple &amp; associés</p></div>
    <p class="rod-offre-list-card-content-location">Paris 08 - 75</p>
    <p class="rod-offre-list-card-description">Développer des API en PHP &amp; Symfony.</p>
    <span class="rod-tags"> CDI </span><span class="rod-tags">A partir de 40 k€ brut annuel</span>
    <span class="rod-tags">Télétravail partiel</span><span class="rod-tags">Minimum 3 ans</span>
    <p class="rod-offre-list-card-tags-qualify">Peu de candidatures</p>
    <p class="rod-color-dark-blue">Il y a 2 jours</p>
  </a>
</article>`;

test("APEC parses rendered public cards without treating the device check as data", () => {
  expect(parseApecPublicSearch('<h1>Verifying the device...</h1>')).toEqual([]);
  expect(parseApecPublicSearch(PUBLIC_APEC_FIXTURE, new Date("2030-11-19T12:00:00Z"))).toEqual([{
    id: "apec:100000001W",
    title: "Développeur PHP / Symfony F/H",
    company: "Exemple & associés",
    location: "Paris 08 - 75",
    date: "2030-11-17",
    url: "https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/100000001W",
    description: "Développer des API en PHP & Symfony.",
    source: "apec",
    contract: "CDI",
    salary: "A partir de 40 k€ brut annuel",
    remote: "Télétravail partiel",
    peuCandidatures: true,
  }]);
});

test("APEC falls back to the normal rendered public page after the JSON endpoint is blocked", async () => {
  const urls: string[] = [];
  const fallback = createApecSource({
    loadSearch: async () => null,
    loadPublicHtml: async (url) => { urls.push(url); return PUBLIC_APEC_FIXTURE; },
  });
  const cards = await fallback.search("développeur Symfony", 2);
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ id: "apec:100000001W", source: "apec", location: "Paris 08 - 75" });
  expect(new URL(urls[0]).searchParams.get("page")).toBe("1");
});
