import { describe, expect, test } from "bun:test";
import {
  buildJobijobaSearchUrl,
  buildDogfinanceSearchUrl,
  buildFreeWorkSearchUrl,
  buildLesJeudisSearchUrl,
  buildLesJoiesDuCodeSearchUrl,
  buildMeteojobSearchUrl,
  buildTalentSearchUrl,
  buildWeLoveDevsSearchUrl,
  buildWttjFreshSearchRequest,
  buildWttjJobsUrl,
  cardInRegion,
  dateDepuisTexte,
  fetchWttjDescription,
  fetchFreeWorkDescription,
  fetchDogfinanceDescription,
  enabledSources,
  normalizeWttjJob,
  parseJobijobaSearch,
  parseDogfinanceSearch,
  parseFreeWorkSearch,
  parseLesJeudisSearch,
  parseLesJoiesDuCodeSearch,
  parseMeteojobSearch,
  parseTalentSearch,
  parseWeLoveDevsSearch,
  searchWttjFreshJobs,
  searchWttjJobs,
  searchDogfinance,
  searchLesJoiesDuCode,
  searchWeLoveDevs,
  sourceHealthSignal,
} from "./sources.ts";

describe("additional French tech job boards", () => {
  test("normalizes abbreviated and yearless French publication dates", () => {
    const now = new Date("2030-01-02T09:00:00Z");
    expect(dateDepuisTexte("Il y a 10 h", now)).toBe("2030-01-02");
    expect(dateDepuisTexte("31 décembre", now)).toBe("2029-12-31");
  });

  test("enables working boards and keeps blocked Indeed fail-closed", () => {
    const names = enabledSources().map((source) => source.name);
    expect(names).toContain("meteojob");
    expect(names).toContain("lesjeudis");
    expect(names).toContain("jobijoba");
    expect(names).toContain("talent");
    expect(names).toContain("freework");
    expect(names).toContain("dogfinance");
    expect(names).toContain("lesjoiesducode");
    expect(names).toContain("welovedevs");
    expect(names).not.toContain("indeed");
  });

  test("normalizes Les Joies du Code developer cards and bounded archive pages", async () => {
    const html = `<div data-jx="10001" data-jx-ctx="region" class="job-card block">
      <article>
        <a href="https://lesjoiesducode.fr/entreprises/exemple-sa"><img alt="Exemple SA"></a>
        <a href="https://lesjoiesducode.fr/emploi/junior-fullstack-developer-exemple-sa-paris-1001" class="job-card__link">Junior FullStack Developer</a>
        <a href="https://lesjoiesducode.fr/entreprises/exemple-sa">Exemple SA</a>
        <div class="text-sm text-gray-800 font-inter font-medium"><span class="font-semibold">Paris</span><span>CDI</span><span>Hybride</span></div>
        <span class="rounded-full">Node.js</span><span class="rounded-full">Vue.js</span>
        <p class="text-sm line-clamp-2">Faire évoluer une plateforme fictive et ses API.</p>
        <span>il y a 2 jours</span>
      </article>
    </div>
    <div data-jx="10002" data-jx-ctx="region" class="job-card block">
      <a href="https://lesjoiesducode.fr/entreprises/acme">Acme</a>
      <a href="https://lesjoiesducode.fr/emploi/developpeur-acme-lyon-1300" class="job-card__link">Développeur hors zone</a>
      <div class="text-sm font-inter font-medium"><span>Lyon</span><span>CDI</span></div>
      <span>il y a 1 jour</span>
    </div>`;
    expect(parseLesJoiesDuCodeSearch(html, new Date("2030-11-18T09:00:00Z"))).toEqual([{
      id: "lesjoiesducode:10001", title: "Junior FullStack Developer", company: "Exemple SA",
      location: "Paris", date: "2030-11-16", contract: "CDI", remote: "Hybride", salary: "",
      url: "https://lesjoiesducode.fr/emploi/junior-fullstack-developer-exemple-sa-paris-1001",
      description: "Faire évoluer une plateforme fictive et ses API.\nNode.js, Vue.js",
      source: "lesjoiesducode",
    }]);
    expect(buildLesJoiesDuCodeSearchUrl(1)).toBe("https://lesjoiesducode.fr/emplois/ile-de-france");
    expect(buildLesJoiesDuCodeSearchUrl(3)).toBe("https://lesjoiesducode.fr/emplois/ile-de-france/page/3/");
    const requested: string[] = [];
    const cards = await searchLesJoiesDuCode("développeur Node.js", 2, 30, async (url) => {
      requested.push(url);
      return html;
    });
    expect(requested).toEqual([buildLesJoiesDuCodeSearchUrl(2)]);
    expect(cards.map((card) => card.id)).toEqual(["lesjoiesducode:10001"]);
    expect(sourceHealthSignal("lesjoiesducode")).toBe(true);
  });

  test("normalizes WeLoveDevs public developer results and exact query pages", async () => {
    const payload = { public_jobs: { results: [{ hits: [{
      id: "-WldPublicJob_123", objectID: "-WldPublicJob_123",
      title: "Développeur PHP Symfony", seoAlias: "developpeur-php-symfony-acme",
      status: "JOB_PUBLISHED", publishDate: Date.parse("2030-11-18T08:30:00Z"),
      smallCompany: { companyName: "Acme Tech" },
      formattedPlaces: ["Lyon, France", "Paris, France"], contractTypes: ["permanent"],
      mdDescription: "<p>Construire les API Symfony et les tests.</p>",
      skillsList: [{ name: "Symfony" }, { name: "PHP" }],
      details: { salary: { min: 42, max: 55, currency: "€", recurrence: "year" }, remotePolicy: { frequency: "hybrid", daysPerWeek: 3 } },
    }, {
      id: "outside_12345", title: "Développeur PHP Lyon", seoAlias: "developpeur-php-lyon",
      status: "JOB_PUBLISHED", publishDate: Date.parse("2030-11-18T08:00:00Z"),
      smallCompany: { companyName: "Outside" }, formattedPlaces: ["Lyon, France"],
    }] }] } };
    const html = `<script>window[Symbol.for("InstantSearchInitialResults")] = ${JSON.stringify(payload)};</script>`;
    expect(parseWeLoveDevsSearch(html)).toEqual([{
      id: "welovedevs:-WldPublicJob_123", title: "Développeur PHP Symfony", company: "Acme Tech",
      location: "Paris, France", date: "2030-11-18",
      url: "https://welovedevs.com/fr/app/job/developpeur-php-symfony-acme",
      description: "Construire les API Symfony et les tests.\nSymfony, PHP", source: "welovedevs",
      contract: "CDI", salary: "42–55 k€ / an", remote: "Hybride · 3 j/sem.",
    }]);
    const first = new URL(buildWeLoveDevsSearchUrl("développeur PHP", 1));
    const second = new URL(buildWeLoveDevsSearchUrl("développeur PHP", 2));
    expect(first.searchParams.get("query")).toBe("développeur PHP");
    expect(first.searchParams.has("page")).toBe(false);
    expect(second.searchParams.get("page")).toBe("2");
    let requested = "";
    const cards = await searchWeLoveDevs("développeur PHP", 2, 1, async (url) => { requested = url; return html; });
    expect(requested).toBe(second.toString());
    expect(cards.map((card) => card.id)).toEqual(["welovedevs:-WldPublicJob_123"]);
    expect(sourceHealthSignal("welovedevs")).toBe(true);
  });

  test("normalizes Free-Work's salaried IdF API and rejects freelance-only rows", async () => {
    const payload = { "hydra:member": [{
      id: 100002, title: "Développeur Node.JS &amp; Vue", slug: "developpeur-node-js-vue",
      job: { slug: "developpeur-front-end-javascript-node-react-angular-vue" },
      company: { name: "Acme Tech" }, location: { label: "Paris, Île-de-France" },
      publishedAt: "2030-11-17T22:26:53+01:00", contracts: ["contractor", "permanent"],
      annualSalary: "45k-52k €", remoteMode: "partial",
    }, {
      id: 999, title: "Mission PHP", slug: "mission-php", job: { slug: "developpeur-php" },
      location: { label: "Paris, Île-de-France" }, contracts: ["contractor"],
    }] };
    expect(parseFreeWorkSearch(payload)).toEqual([{
      id: "freework:100002", title: "Développeur Node.JS & Vue", company: "Acme Tech",
      location: "Paris, Île-de-France", date: "2030-11-17",
      url: "https://www.free-work.com/fr/tech-it/job-mission/developpeur-front-end-javascript-node-react-angular-vue/developpeur-node-js-vue",
      source: "freework", contract: "CDI", salary: "45k-52k €", remote: "Télétravail partiel",
    }]);

    const fresh = new URL(buildFreeWorkSearchUrl("développeur Node.js", 1, 1));
    expect(fresh.pathname).toBe("/api/job_postings");
    expect(fresh.searchParams.get("searchKeywords")).toBe("développeur Node.js");
    expect(fresh.searchParams.get("locationKeys")).toBe("fr~ile-de-france~~");
    expect(fresh.searchParams.get("contracts")).toBe("permanent,fixed-term");
    expect(fresh.searchParams.get("publishedSince")).toBe("less_than_24_hours");
    expect(new URL(buildFreeWorkSearchUrl("PHP", 3, 30)).searchParams.get("page")).toBe("3");

    const card = parseFreeWorkSearch(payload)[0];
    const description = await fetchFreeWorkDescription(card.url, async () => ({
      published: true, status: "published", slug: "developpeur-node-js-vue",
      job: { slug: "developpeur-front-end-javascript-node-react-angular-vue" },
      description: "<p>Développer les API Node.js.</p>", candidateProfile: "<p>Vue.js et SQL.</p>",
    }));
    expect(description).toBe("Développer les API Node.js. Vue.js et SQL.");
  });

  test("normalizes Dogfinance's public Next data and reads the exact current detail", async () => {
    const next = (data: unknown) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
    const published = Math.floor(Date.parse("2030-11-18T08:30:00Z") / 1000);
    const html = next({ props: { initialProps: { pageProps: { data: { offres: [{
      id: 100001, titre: "Développeur IA F/H",
      urlSexy: "/offre/exemple-sa/developpeur-ia-fh",
      auteur: { nom: "Exemple SA" }, ville: { nom: "Puteaux" },
      departement: { code: "92" }, region: { nom: "Île-de-France" },
      contrat: "CDI", datePub: published,
    }, {
      id: 12, titre: "Développeur hors zone", urlSexy: "/offre/acme/developpeur-hors-zone",
      auteur: { nom: "Acme" }, ville: { nom: "Lyon" }, departement: { code: "69" },
      region: { nom: "Auvergne-Rhône-Alpes" }, contrat: "CDI", datePub: published,
    }] } } } } });
    expect(parseDogfinanceSearch(html)).toEqual([{
      id: "dogfinance:100001", title: "Développeur IA F/H", company: "Exemple SA",
      location: "Puteaux (92) - Île-de-France", date: "2030-11-18",
      url: "https://dogfinance.com/offre/exemple-sa/developpeur-ia-fh",
      source: "dogfinance", contract: "CDI",
    }]);
    const search = new URL(buildDogfinanceSearchUrl("développeur IA", 3));
    expect(search.hostname).toBe("dogfinance.com");
    expect(search.searchParams.get("search")).toBe("développeur IA");
    expect(search.searchParams.get("page")).toBe("3");

    const detail = next({ props: { initialProps: { pageProps: { offreSSR: {
      status: 1, urlSexy: "/offre/exemple-sa/developpeur-ia-fh",
      descEntreprise: "<p>Éditeur fictif.</p>", missions: "<p>Construire des agents IA.</p>",
      profil: "<p>JavaScript, API et tests.</p>",
    } } } } });
    expect(await fetchDogfinanceDescription(
      "https://dogfinance.com/offre/exemple-sa/developpeur-ia-fh",
      async () => detail,
    )).toBe("Éditeur fictif. Construire des agents IA. JavaScript, API et tests.");

    let requested = "";
    await searchDogfinance("développeur PHP API REST", 2, 30, async (url) => {
      requested = url;
      return html;
    });
    const broad = new URL(requested);
    expect(broad.searchParams.get("search")).toBe("Développeur");
    expect(broad.searchParams.get("page")).toBe("2");
    expect(sourceHealthSignal("dogfinance")).toBe(true);
    expect(sourceHealthSignal("talent")).toBeNull();
  });

  test("normalizes Talent's exact public cards and verified freshness/paging filters", () => {
    const html = `<div data-job-id="0000aaaa1111" data-new-id="1000000000000001" data-rank="1">
      <article class="JobCard_card__TSiPB">
        <h2 class="JobCard_title__X32Qk">Développeur PHP &amp; Symfony</h2>
        <span class="JobCard_company__NmRol">Acme Tech</span>
        <span class="JobCard_location__nmTtw">Asnières-sur-Seine, Île-de-France, France</span>
        <p class="JobCard_snippet__rqX60">Construire les API Symfony et les interfaces React. <a href="/view?id=1000000000000001">Voir plus</a></p>
        <time class="JobCard_timeText__wyyGm" dateTime="2030-11-17T10:56:46Z">Il y a 1 jour</time>
      </article></div>
      <div data-job-id="duplicate" data-new-id="1000000000000001"><h2 class="JobCard_title__other">Doublon</h2></div>`;
    expect(parseTalentSearch(html)).toEqual([{
      id: "talent:1000000000000001", title: "Développeur PHP & Symfony", company: "Acme Tech",
      location: "Asnières-sur-Seine, Île-de-France, France", date: "2030-11-17",
      url: "https://fr.talent.com/view?id=1000000000000001", source: "talent",
      description: "Construire les API Symfony et les interfaces React. Voir plus",
    }]);
    const fresh = new URL(buildTalentSearchUrl("développeur PHP", 1, 1));
    expect(fresh.searchParams.get("k")).toBe("développeur PHP");
    expect(fresh.searchParams.get("l")).toBe("Paris");
    expect(fresh.searchParams.get("date")).toBe("1");
    expect(fresh.searchParams.has("p")).toBe(false);
    expect(new URL(buildTalentSearchUrl("Node.js", 3, 30)).searchParams.get("p")).toBe("3");
  });

  test("normalizes exact Jobijoba detail cards and supports its AJAX deep pages", () => {
    const html = `<div class="offer" data-id="ad_00000000000000000000000000000abc">
      <div class="offer-header"><h3 class="offer-header-title">Développeur PHP - Symfony Full Stack</h3>
        <div class="offer-features">
          <span class="feature"><span class="iconwrap"><span class="icon-map-marker"></span></span><span>Cergy</span></span>
          <span class="feature"><span class="iconwrap"><span class="icon-register"></span></span><span>CDI</span></span>
          <span class="feature"><span class="iconwrap"><span class="icon-apartment"></span></span><span>Acme Tech</span></span>
          <div class="feature"><span class="iconwrap"><span class="icon-banknot"></span></span>De 40 000 € à 48 000 € par an</div>
          <div class="feature"><span class="iconwrap"><span class="icon-home"></span></span>Télétravail partiel</div>
        </div></div>
      <a class="permalink-link" href="https://www.jobijoba.com/fr/annonce/100/00000000000000000000000000000abc"></a>
      <span class="text-primary publication_date">14 novembre</span>
    </div>
    <div class="offer" data-id="ad_deadbeefdeadbeef"><h3 class="offer-header-title">Sponsor sans fiche</h3></div>`;
    expect(parseJobijobaSearch(html, new Date("2030-11-18T09:00:00Z"))).toEqual([{
      id: "jobijoba:00000000000000000000000000000abc",
      title: "Développeur PHP - Symfony Full Stack", company: "Acme Tech",
      location: "Cergy", date: "2030-11-14", contract: "CDI",
      salary: "De 40 000 € à 48 000 € par an", remote: "Télétravail partiel",
      url: "https://www.jobijoba.com/fr/annonce/100/00000000000000000000000000000abc",
      source: "jobijoba",
    }]);

    expect(buildJobijobaSearchUrl("développeur PHP", 1))
      .toBe("https://www.jobijoba.com/fr/emploi/developpeur%2BPHP/Ile-de-france");
    const deep = new URL(buildJobijobaSearchUrl("développeur PHP", 3));
    expect(deep.pathname).toBe("/fr/ajax_pagination");
    expect(deep.searchParams.get("page")).toBe("3");
    expect(JSON.parse(deep.searchParams.get("whats") || "null").unknown).toEqual(["développeur PHP"]);

    expect(cardInRegion({
      source: "jobijoba", location: "Paris, Île-de-France",
      title: "Développeur PHP (F/H) - Rouen - 35 000 € par an",
    })).toBe(false);
    expect(cardInRegion({
      source: "jobijoba", location: "Versailles - 78",
      title: "Développeur PHP Symfony",
    })).toBe(true);
  });

  test("normalizes Meteojob's public server state with the full French description", () => {
    const payload = {
      "app:search:offers": { content: [{
        id: "10000001", title: "Développeur web fullstack H/F",
        publicationDate: "2030-11-17T08:30:00.000Z", locality: "Paris (75) - Île-de-France",
        recruiter: "Exemple SA", contractTypes: ["CDI"],
        description: "<p>Développer les API PHP et Node.js.</p>",
        profileDescription: "<p>React et SQL.</p>",
        salary: { from: 42_000, to: 50_000, currency: "EUR", period: "ANNUM" },
        labels: { telework: { value: "Télétravail partiel" } },
      }] },
    };
    const html = `<script id="candidate-front-state" type="application/json">${JSON.stringify(payload)}</script>`;

    expect(parseMeteojobSearch(html)).toEqual([{
      id: "meteojob:10000001", title: "Développeur web fullstack H/F", company: "Exemple SA",
      location: "Paris (75) - Île-de-France", date: "2030-11-17",
      url: "https://www.meteojob.com/jobs/10000001", source: "meteojob", contract: "CDI",
      salary: "42 - 50 k€ / an", remote: "Télétravail partiel",
      description: "Développer les API PHP et Node.js. React et SQL.",
    }]);
    const url = new URL(buildMeteojobSearchUrl("développeur PHP", 2));
    expect(url.searchParams.get("what")).toBe("développeur PHP");
    expect(url.searchParams.get("where")).toBe("Île-de-France");
    expect(url.searchParams.get("page")).toBe("2");
  });

  test("parses LesJeudis cards and selects a query-specific Île-de-France page", () => {
    const html = `<div class="group relative flex flex-col sm:flex-row items-stretch">
      <a aria-label="Développeur Full Stack PHP" href="/offers/developpeur-full-stack-php-ab12cd34"></a>
      <a href="/offers/developpeur-full-stack-php-ab12cd34">
        <h3>Développeur Full Stack PHP</h3><div>Acme Tech</div>
        <svg class="lucide-map-pin"></svg>Paris (75)</span>
        <svg class="lucide-briefcase"></svg>CDI</span>
        <svg class="lucide-wifi"></svg>Hybride</span>
        <div>Publiée aujourd'hui</div>
      </a></div>`;
    const cards = parseLesJeudisSearch(html, new Date("2030-11-17T12:00:00Z"));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: "lesjeudis:developpeur-full-stack-php-ab12cd34", title: "Développeur Full Stack PHP",
      company: "Acme Tech", location: "Paris (75)", date: "2030-11-17", contract: "CDI",
      remote: "Hybride", source: "lesjeudis",
      url: "https://lesjeudis.com/offers/developpeur-full-stack-php-ab12cd34",
    });
    expect(buildLesJeudisSearchUrl("développeur IA", 1)).toBe("https://lesjeudis.com/emploi/intelligence-artificielle/ile-de-france");
    expect(buildLesJeudisSearchUrl("développeur full stack", 2)).toContain("developpeur-full-stack/ile-de-france?page=2");
  });
});

describe("Welcome to the Jungle public source", () => {
  test("loads the full job description from the official public detail API", async () => {
    const postingUrl = "https://www.welcometothejungle.com/fr/companies/acme/jobs/developpeur-php-symfony_paris";
    let requestedUrl = "";

    const description = await fetchWttjDescription(postingUrl, async (url) => {
      requestedUrl = url;
      return {
        job: {
          description: "<p>Développer les API Symfony et PHP.</p>",
          profile: "<p>Expérience avec PostgreSQL et Docker.</p>",
        },
      };
    });

    expect(requestedUrl).toBe("https://api.welcometothejungle.com/api/v1/organizations/acme/jobs/developpeur-php-symfony_paris");
    expect(description).toBe("Développer les API Symfony et PHP.\n\nExpérience avec PostgreSQL et Docker.");
  });

  test("builds the public jobs request with the verified Île-de-France location", () => {
    const url = new URL(buildWttjJobsUrl("php symfony", 2));

    expect(`${url.origin}${url.pathname}`).toBe("https://api.welcometothejungle.com/api/v3/public/jobs");
    expect(url.searchParams.get("job_title")).toBe("php symfony");
    expect(url.searchParams.get("page")).toBe("2");
    expect(JSON.parse(url.searchParams.get("locations") || "null")).toEqual([
      {
        label: "Île-de-France, France",
        state: "Île-de-France",
        city: null,
        country: "France",
        external_id: 3012874,
        latitude: 48.7,
        longitude: 2.5,
        country_code: "FR",
        district: null,
      },
    ]);
  });

  test("normalizes a public API job fixture into a radar card", () => {
    const card = normalizeWttjJob({
      name: "Développeur PHP / Symfony",
      reference: "00000000-0000-4000-8000-00000000abcd",
      slug: "developpeur-php-symfony_paris",
      organization: {
        name: "Acme Tech",
        website_organization: { slug: "acme-tech" },
      },
      contract_type: "full_time",
      published_at: "2030-08-27T09:15:00Z",
      offices: [{ city: "Paris" }, { city: "Boulogne-Billancourt" }],
      remote: "partial",
      salary_period: "yearly",
      salary_min: 45000,
      salary_max: 55000,
      salary_currency: "EUR",
    });

    expect(card).toEqual({
      id: "wttj:00000000-0000-4000-8000-00000000abcd",
      title: "Développeur PHP / Symfony",
      company: "Acme Tech",
      location: "Paris, Boulogne-Billancourt, Île-de-France",
      date: "2030-08-27",
      url: "https://www.welcometothejungle.com/fr/companies/acme-tech/jobs/developpeur-php-symfony_paris",
      source: "wttj",
      contract: "CDI",
      salary: "45 - 55 k€ / an",
      remote: "Télétravail partiel",
    });
  });

  test("builds one anonymous public-index request for the fast lane", () => {
    const request = buildWttjFreshSearchRequest("développeur PHP");
    const body = JSON.parse(String(request.init.body));
    const params = new URLSearchParams(body.requests[0].params);

    expect(new URL(request.url).hostname).toBe("csekhvms53-dsn.algolia.net");
    expect(body.requests[0].indexName).toBe("wk_cms_jobs_production");
    expect(params.get("query")).toBe("développeur PHP");
    expect(params.get("hitsPerPage")).toBe("100");
    expect(JSON.parse(params.get("facetFilters") || "null")).toEqual([
      ["offices.state:Ile-de-France", "offices.state:Île-de-France"],
      ["language:fr"],
    ]);
  });

  test("fast WTTJ search keeps only recent Île-de-France jobs", async () => {
    const fresh = {
      name: "Développeur PHP / Symfony", reference: "fresh-ref", slug: "developpeur-php_paris",
      organization: { name: "Acme", slug: "acme" }, contract_type: "FULL_TIME",
      published_at: "2030-11-16T15:00:00+01:00", offices: [{ city: "Paris", state: "Ile-de-France" }],
      salary_period: "yearly", salary_minimum: 45_000, salary_maximum: 55_000, salary_currency: "EUR",
    };
    const stale = { ...fresh, reference: "stale-ref", slug: "stale", published_at: "2030-11-14T10:00:00+01:00" };
    const outside = { ...fresh, reference: "lyon-ref", slug: "lyon", offices: [{ city: "Lyon", state: "Auvergne-Rhône-Alpes" }] };

    const cards = await searchWttjFreshJobs("PHP", {
      now: new Date("2030-11-17T14:00:00Z"),
      load: async () => ({ results: [{ hits: [fresh, stale, outside] }] }),
    });

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: "wttj:fresh-ref", company: "Acme", location: "Paris, Île-de-France",
      date: "2030-11-16", contract: "CDI", salary: "45 - 55 k€ / an",
    });
  });

  test("follows API metadata but bounds one search to three pages", async () => {
    const pages: number[] = [];
    const load = async (url: string) => {
      const page = Number(new URL(url).searchParams.get("page"));
      pages.push(page);
      return {
        metadata: { page, page_count: 8, per_page: 10, total: 80 },
        data: [
          {
            name: `Développeur Symfony page ${page}`,
            reference: `ref-${page}`,
            slug: `developpeur-symfony-${page}_paris`,
            organization: { name: "Acme", website_organization: { slug: "acme" } },
            published_at: "2030-08-28T10:00:00Z",
            offices: [{ city: "Paris" }],
          },
        ],
      };
    };

    const cards = await searchWttjJobs("symfony", 1, load);

    expect(pages.sort()).toEqual([1, 2, 3]);
    expect(cards.map((card) => card.id)).toEqual(["wttj:ref-1", "wttj:ref-2", "wttj:ref-3"]);
  });

  test("scanner pages cover disjoint WTTJ batches instead of refetching pages 2 and 3", async () => {
    // Synthetic paginated API: isolate request planning from live ranking changes.
    const pages: number[] = [];
    const load = async (url: string) => {
      const page = Number(new URL(url).searchParams.get("page"));
      pages.push(page);
      return { metadata: { page_count: 12 }, data: [{
        name: "Développeur JavaScript", reference: `ref-${page}`,
        slug: `dev-${page}`, organization: { slug: "fixture" },
        offices: [{ city: "Paris" }],
      }] };
    };
    const surface = await searchWttjJobs("JavaScript", 1, load);
    const deep = await searchWttjJobs("JavaScript", 2, load);
    expect(pages).toEqual([1, 2, 3, 4, 5, 6]);
    expect(deep.every(card => !surface.some(previous => previous.id === card.id))).toBe(true);
    expect(deep.map(card => card.id)).toEqual(["wttj:ref-4", "wttj:ref-5", "wttj:ref-6"]);
    const third = await searchWttjJobs("JavaScript", 3, load);
    const fourth = await searchWttjJobs("JavaScript", 4, load);
    expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(new Set([...surface, ...deep, ...third, ...fourth].map(card => card.id)).size).toBe(12);
  });

  test("deep batches stop at API metadata rather than fetching past the last page", async () => {
    const pages: number[] = [];
    const cards = await searchWttjJobs("JavaScript", 2, async url => {
      const page = Number(new URL(url).searchParams.get("page"));
      pages.push(page);
      return { metadata: { page_count: 4 }, data: [] };
    });
    expect(pages).toEqual([4]);
    expect(cards).toEqual([]);
  });

  test("times out an unresponsive API without throwing", async () => {
    const neverResponds = async () => await new Promise<any | null>(() => {});
    const startedAt = Date.now();

    const cards = await searchWttjJobs("symfony", 1, neverResponds, 5);

    expect(cards).toEqual([]);
    expect(Date.now() - startedAt).toBeLessThan(100);
  }, 150);

  test("keeps successful pages when a later API page errors", async () => {
    const load = async (url: string) => {
      const page = Number(new URL(url).searchParams.get("page"));
      if (page === 2) throw new Error("public API unavailable");
      return {
        metadata: { page: 1, page_count: 2, per_page: 10, total: 11 },
        data: [
          {
            name: "Développeur Symfony",
            reference: "ref-success",
            slug: "developpeur-symfony_paris",
            organization: { name: "Acme", website_organization: { slug: "acme" } },
            published_at: "2030-08-28T10:00:00Z",
            offices: [{ city: "Paris" }],
          },
        ],
      };
    };

    const cards = await searchWttjJobs("symfony", 1, load);

    expect(cards.map((card) => card.id)).toEqual(["wttj:ref-success"]);
  });

  test("normalizes a daily freelance rate without multiplying it by a thousand", () => {
    const card = normalizeWttjJob({
      name: "Développeur Symfony freelance",
      reference: "ref-daily",
      slug: "developpeur-symfony-freelance_paris",
      organization: { name: "Acme", website_organization: { slug: "acme" } },
      offices: [{ city: "Paris" }],
      contract_type: "freelance",
      salary_period: "daily",
      salary_min: 450,
      salary_max: 550,
      salary_currency: "EUR",
    });

    expect(card?.salary).toBe("450 - 550 € / jour");
  });

  test("omits an unavailable zero salary", () => {
    const card = normalizeWttjJob({
      name: "Développeur Symfony stage",
      reference: "ref-zero-salary",
      slug: "developpeur-symfony-stage_paris",
      organization: { name: "Acme", website_organization: { slug: "acme" } },
      offices: [{ city: "Paris" }],
      salary_period: "yearly",
      salary_min: 0,
      salary_max: 0,
      salary_currency: "EUR",
    });

    expect(card?.salary).toBe("");
  });
});
