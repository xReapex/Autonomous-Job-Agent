import { expect, test, spyOn } from "bun:test";
const ats: any = await import("./ats_discovery_source.ts").catch(() => ({}));
import smart from "./ats_discovery_source_fixtures/smart-detail.json";
import lever from "./ats_discovery_source_fixtures/lever-detail.json";

test("SmartRecruiters rejects unverified geography, closed/incomplete jobs and noncanonical URLs", () => {
  for (const patch of [
    { active: false }, { visibility: "INTERNAL" }, { id: "" }, { name: "" },
    { postingUrl: "https://evil.example/job" }, { company: { identifier: "other" } },
    { location: { city: "Paris", country: "us" } }, { location: { city: "Remote", country: "fr" } },
    { jobAd: {} }, { location: { city: "Lyon", region: "Auvergne-Rhône-Alpes", country: "fr" } },
  ]) expect(ats.normalizeSmartPosting({ ...smart, ...patch }, "ExempleSA")).toBeNull();
  const suburbs = ats.normalizeSmartPosting({ ...smart, location: { city: "Montreuil", region: "IDF", country: "fr" } }, "ExempleSA");
  expect(suburbs.location).toBe("Montreuil, Île-de-France, France");
});

test("SmartRecruiters preserves actual contract/experience and leaves unknown metadata unknown", () => {
  const raw = { ...smart, typeOfEmployment: { id: "permanent", label: "Full-time" },
    customField: [{fieldLabel: "Type de contrat", valueLabel: "CDI"}, {fieldLabel: "Niveau d’expérience", valueLabel: "Senior"}] };
  const card = ats.normalizeSmartPosting(raw, "ExempleSA");
  expect(card.contract).toBe("CDI");
  expect(card.description).toContain("Senior");
  const unknown = ats.normalizeSmartPosting({...raw, customField: [], releasedDate: "not a date", location: {...smart.location, hybrid: undefined, remote: undefined}}, "ExempleSA");
  expect(unknown.contract).toBe("Full-time"); // NEVER turn full-time into CDI
  expect(unknown.remote).toBeUndefined();
  expect(unknown.date).toBeUndefined();
  const bare = ats.normalizeSmartPosting({...raw, customField: [], typeOfEmployment: {}, releasedDate: undefined, applyUrl: "https://evil.example/form"}, "ExempleSA");
  expect(bare.contract).toBeUndefined();
  expect(bare.applyUrl).toBeUndefined();
});

test("Lever preserves full description, lists, closing text and real form without inventing publication date", () => {
  expect(typeof ats.normalizeLeverPosting).toBe("function");
  const raw = {...lever, lists: [{text: "Exigences", content: "<li>React &amp; Node.js</li>"}], additionalPlain: "Dernière exigence " + "longue description ".repeat(500)};
  const card = ats.normalizeLeverPosting(raw, "exemple-sa", "Exemple SA");
  expect(card.id).toBe(`lever:exemple-sa:${lever.id}`);
  expect(card.url).toBe(lever.hostedUrl);
  expect(card.applyUrl).toBe(lever.applyUrl);
  expect(card.contract).toBe("CDI");
  expect(card.location).toBe("Paris, Île-de-France, France");
  expect(card.description).toContain("Exigences\nReact & Node.js");
  expect(card.description).toContain(raw.additionalPlain.trim());
  expect(card.description.length).toBeGreaterThan(6000);
  expect(card.date).toBeUndefined(); // createdAt is creation, not publication
  for (const patch of [{id: "bad"}, {country: "US"}, {country: null}, {categories: {location: "Remote"}}, {hostedUrl: "https://evil.example/"}, {descriptionPlain: "", description: ""}])
    expect(ats.normalizeLeverPosting({...raw, ...patch}, "exemple-sa", "Exemple SA")).toBeNull();
});

test("SmartRecruiters search fetches canonical full detail with offset paging and deduplication", async () => {
  expect(typeof ats.createAtsSources).toBe("function");
  const urls: string[] = [];
  const sources = ats.createAtsSources({tenants: [{ats: "smartrecruiters", tenant: "ExempleSA", company: "ExempleSA"}], fetch: async (url: string, init: RequestInit) => {
    urls.push(url);
    expect(init.method).toBe("GET");
    if (new URL(url).pathname.endsWith(`/postings/${smart.id}`)) return Response.json(smart);
    expect(new URL(url).searchParams.get("country")).toBe("fr");
    expect(new URL(url).searchParams.get("q")).toBe("react");
    expect(new URL(url).searchParams.get("offset")).toBe("25");
    return Response.json({content: [smart, smart], totalFound: 40});
  }});
  const cards = await sources.find((s: any) => s.name === "smartrecruiters").search("développeur React", 2);
  expect(cards.map((c: any) => c.id)).toEqual([`smartrecruiters:ExempleSA:${smart.id}`]);
  expect(cards[0].description).toContain("Qualifications");
  expect(urls.length).toBe(2);
});

test("Lever searches cached tenant inventory, paginates matched jobs and excludes spontaneous channels", async () => {
  const calls: string[] = [];
  const row = (n: number) => {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    return {...lever, id, hostedUrl: `https://jobs.lever.co/exemple-sa/${id}`};
  };
  const sources = ats.createAtsSources({tenants: [{ats: "lever", tenant: "exemple-sa", company: "Exemple SA"}], fetch: async (url: string) => {
    calls.push(url);
    expect(new URL(url).searchParams.get("location")).toBe("Paris");
    const skip = Number(new URL(url).searchParams.get("skip"));
    return Response.json(skip === 0 ? Array.from({length: 100}, (_, n) => row(n)) : [row(100), {...row(101), text: "Candidature spontanée Symfony"}]);
  }});
  const source = sources.find((s: any) => s.name === "lever");
  expect(source).toBeDefined();
  const page1 = await source.search("développeur Symfony", 1);
  const page2 = await source.search("développeur Symfony", 2);
  expect(page1.length).toBe(25);
  expect(page2.length).toBe(25);
  expect(new Set([...page1, ...page2].map((c: any) => c.id)).size).toBe(50);
  const last = await source.search("développeur Symfony", 5);
  expect(last.length).toBe(1);
  expect(calls.length).toBe(2); // cache across queries AND pages
  await source.search("développeur PHP", 1);
  expect(calls.length).toBe(2);
});

test("ATS isolates network/shape failures and times out without favorable fallback cards", async () => {
  for (const fetcher of [async () => {throw Error("offline");}, async () => Response.json({content: {}, offers: []}), async () => new Response("limited", {status: 429}), async () => new Response("not json"), async () => new Promise<Response>(() => {})]) {
    const sources = ats.createAtsSources({tenants: [{ats: "smartrecruiters", tenant: "ExempleSA", company: "ExempleSA"}, {ats: "lever", tenant: "exemple-sa", company: "Exemple SA"}], fetch: fetcher, timeoutMs: 5});
    for (const s of sources) expect(await s.search("php")).toEqual([]);
  }
}, 1000);

test("cache coalesces in-flight requests and expires without reusing stale postings", async () => {
  let now = 0, calls = 0;
  const source = ats.createAtsSources({tenants: [{ats: "lever", tenant: "exemple-sa", company: "Exemple SA"}], now: () => now, cacheTtlMs: 50, fetch: async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 5));
    return Response.json(now < 50 ? [lever] : []);
  }}).find((s: any) => s.name === "lever");
  const [a,b] = await Promise.all([source.search("symfony"), source.search("symfony")]);
  expect(a.length).toBe(1); expect(b.length).toBe(1); expect(calls).toBe(1);
  now = 51;
  expect(await source.search("symfony")).toEqual([]);
  expect(calls).toBe(2);
});

test("Smart search has a whole-search deadline and preserves completed detail results", async () => {
  let calls = 0, now = 1000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const source = ats.createAtsSources({tenants: [{ats: "smartrecruiters", tenant: "ExempleSA", company: "ExempleSA"}], budgetMs: 20, timeoutMs: 5000, fetch: async (url: string) => {
      calls++;
      if (url.includes("?")) return Response.json({content: [smart, {...smart, id: "2"}, {...smart, id: "3"}]});
      if (url.endsWith(smart.id)) return Response.json(smart);
      // Exhaust the search budget only after the first detail has completed.
      // A loaded host must not consume a real 20ms budget before that fixture runs.
      now += 20;
      return new Promise<Response>(() => {});
    }}).find((s: any) => s.name === "smartrecruiters");
    expect((await source.search("react")).length).toBe(1);
    expect(calls).toBe(3);
  } finally { clock.mockRestore(); }
}, 1500);

test("malformed list entries cannot fetch arbitrary details or suppress another tenant", async () => {
  const urls: string[] = [];
  const source = ats.createAtsSources({tenants: [{ats: "smartrecruiters", tenant: "bad", company: "Bad"}, {ats: "smartrecruiters", tenant: "ExempleSA", company: "ExempleSA"}], fetch: async (url: string) => {
    urls.push(url);
    if (url.includes("/bad/")) return Response.json({content: [null, {id: "../admin", location: smart.location}]});
    return Response.json(url.includes("?") ? {content: [smart]} : smart);
  }}).find((s: any) => s.name === "smartrecruiters");
  expect((await source.search("react")).length).toBe(1);
  expect(urls.length).toBe(3);
});

test("cache has a bounded entry count", async () => {
  let calls = 0;
  const source = ats.createAtsSources({tenants: [{ats: "smartrecruiters", tenant: "ExempleSA", company: "ExempleSA"}], fetch: async () => {calls++; return Response.json({content: []});}})[0];
  for (let n = 0; n < 65; n++) await source.search(`term${n}`);
  await source.search("term0");
  expect(calls).toBe(66);
});

test("enabled registry includes two tenant-scoped public ATS sources backed by verified employers", async () => {
  const {enabledSources} = await import("./sources.ts");
  const names = enabledSources().map(s => s.name);
  expect(names).toContain("smartrecruiters");
  expect(names).toContain("lever");
  expect(ats.VERIFIED_ATS_TENANTS.map((t: any) => `${t.ats}:${t.tenant}`)).toEqual([
    "smartrecruiters:ExempleSA", "lever:exemple-sa",
  ]);
  for (const t of ats.VERIFIED_ATS_TENANTS) {
    expect(t.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(t.careerUrl).toMatch(/^https:\/\//);
  }
});

test("scanner queries match the technology rather than requiring a whole phrase", async () => {
  const source = ats.createAtsSources({tenants: [{ats: "lever", tenant: "exemple-sa", company: "Exemple SA"}], fetch: async () => Response.json([{...lever, descriptionPlain: "Services TypeScript et APIs web"}])}).find((s: any) => s.name === "lever");
  expect((await source.search("développeur typescript")).length).toBe(1);
});

test("ATS queries bridge full stack/fullstack and French IA/English AI", async () => {
  const fullstack = { ...lever, text: "Fullstack Developer", descriptionPlain: "React et Node.js" };
  const aiId = "00000000-0000-4000-8000-000000000002";
  const ai = { ...lever, id: aiId, text: "AI Developer", descriptionPlain: "LLM products",
    hostedUrl: `https://jobs.lever.co/exemple-sa/${aiId}`, applyUrl: `https://jobs.lever.co/exemple-sa/${aiId}/apply` };
  const source = ats.createAtsSources({tenants: [{ats: "lever", tenant: "exemple-sa", company: "Exemple SA"}], fetch: async () => Response.json([fullstack, ai])}).find((s: any) => s.name === "lever");
  expect((await source.search("développeur full stack")).map((card: any) => card.title)).toEqual(["Fullstack Developer"]);
  expect((await source.search("développeur IA")).map((card: any) => card.title)).toEqual(["AI Developer"]);
});

test("Lever express pages round-robin employers instead of letting one tenant hide the next", async () => {
  const row = (tenant: string, n: number) => {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    return { ...lever, id, text: `Node.js Developer ${n}`, descriptionPlain: "Node.js API",
      hostedUrl: `https://jobs.lever.co/${tenant}/${id}`, applyUrl: `https://jobs.lever.co/${tenant}/${id}/apply` };
  };
  const source = ats.createAtsSources({tenants: [
    {ats: "lever", tenant: "alpha", company: "Alpha"},
    {ats: "lever", tenant: "beta", company: "Beta"},
  ], fetch: async (url: string) => {
    const tenant = new URL(url).pathname.split("/").filter(Boolean).at(-1)!;
    return Response.json(Array.from({length: 30}, (_, n) => row(tenant, n + 1)));
  }}).find((s: any) => s.name === "lever");
  const first = await source.search("développeur Node.js", 1);
  expect(first).toHaveLength(25);
  expect(new Set(first.map((card: any) => card.company))).toEqual(new Set(["Alpha", "Beta"]));
});

test("WTTJ retains every unique job from its already bounded three fetched pages", async () => {
  const {searchWttjJobs} = await import("./sources.ts");
  const requests: number[] = [];
  const cards = await searchWttjJobs("symfony", 1, async url => {
    const page = Number(new URL(url).searchParams.get("page")); requests.push(page);
    return {metadata: {page_count: 8}, data: Array.from({length: 25}, (_, i) => ({name: "Développeur Symfony", reference: `p${page}-${i}`, slug: `p${page}-${i}`, organization: {slug: "acme"}, offices: [{city: "Paris"}]}))};
  });
  expect(requests.sort()).toEqual([1,2,3]);
  expect(cards.length).toBe(75);
  expect(new Set(cards.map(c => c.id)).size).toBe(75);
});

test("SmartRecruiters locally checks the query because the API search can return postings without the term", async () => {
  const source = ats.createAtsSources({tenants: [{ats: "smartrecruiters", tenant: "ExempleSA", company: "ExempleSA"}], fetch: async (url: string) => Response.json(url.includes("?") ? {content: [smart]} : smart)})[0];
  expect(await source.search("développeur typescript")).toEqual([]);
});

test("malformed optional description sections cannot break otherwise complete postings", () => {
  expect(() => ats.normalizeSmartPosting({...smart, customField: [null], jobAd: {sections: {...smart.jobAd.sections, extra: null}}}, "ExempleSA")).not.toThrow();
  expect(() => ats.normalizeLeverPosting({...lever, lists: [null]}, "exemple-sa", "Exemple SA")).not.toThrow();
});

// Synthetic detail shaped like the public Posting API. Network is injected only
// at the transport boundary; normalisation and pagination run as production code.
test("normalises a SmartRecruiters detail with every description section and canonical form", () => {
  expect(typeof ats.normalizeSmartPosting).toBe("function");
  const card = ats.normalizeSmartPosting(smart, "ExempleSA");
  expect(card?.id).toBe(`smartrecruiters:ExempleSA:${smart.id}`);
  expect(card?.url).toBe(smart.postingUrl);
  expect(card?.applyUrl).toBe(smart.applyUrl);
  expect(card?.sourceTenant).toBe("ExempleSA");
  expect(card?.sourceId).toBe(smart.id);
  expect(card?.location).toContain("Paris");
  expect(card?.date).toBe(smart.releasedDate.slice(0, 10));
  expect(card?.description).toContain("React");
  expect(card?.description).toContain("Qualifications");
  expect(card?.description).toContain("Informations supplémentaires");
  expect(card?.description).not.toContain("<p>");
});
