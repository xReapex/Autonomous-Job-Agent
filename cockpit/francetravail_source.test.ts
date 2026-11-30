import { describe, expect, test } from "bun:test";
import {
  buildFranceTravailPublicSearchUrl,
  fetchFranceTravailDescription,
  harvestFreshSources,
  parseFranceTravailPublicSearch,
  searchFranceTravailPublic,
  verifierLien,
  verifierOffreFranceTravail,
} from "./sources.ts";

const RESULT = `
<ul class="result-list">
  <li data-id-offre="100AAAA" class="result">
    <a href="/offres/recherche/detail/100AAAA">
      <div class="media-body">
        <h2><span class="media-heading-title">Développeur .NET &amp; Angular (H/F)</span></h2>
        <p translate="no" class="subtext">
          ACME-Tech&nbsp;-&nbsp;<span>75 - Paris 9e Arrondissement</span>
        </p>
        <p class="description">Concevoir les API et maintenir la plateforme.</p>
        <p class="contrat visible-xs">CDI&nbsp;-&nbsp;Temps plein</p>
        <p class="date">Publié il y a 2 jours</p>
      </div>
    </a>
  </li>
</ul>`;

describe("France Travail public fallback", () => {
  test("builds newest-first Île-de-France pages without overlap", () => {
    const first = new URL(buildFranceTravailPublicSearchUrl("développeur PHP", 1));
    const second = new URL(buildFranceTravailPublicSearchUrl("développeur PHP", 2));

    expect(first.origin + first.pathname).toBe("https://candidat.francetravail.fr/offres/recherche");
    expect(first.searchParams.get("motsCles")).toBe("développeur PHP");
    expect(first.searchParams.get("lieux")).toBe("11R");
    expect(first.searchParams.get("offresPartenaires")).toBe("true");
    expect(first.searchParams.get("tri")).toBe("1");
    expect(first.searchParams.get("range")).toBe("0-24");
    expect(second.searchParams.get("range")).toBe("25-49");
  });

  test("normalizes a server-rendered result card", () => {
    const cards = parseFranceTravailPublicSearch(RESULT);

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: "ft:100AAAA",
      title: "Développeur .NET & Angular (H/F)",
      company: "ACME-Tech",
      location: "75 - Paris 9e Arrondissement",
      url: "https://candidat.francetravail.fr/offres/recherche/detail/100AAAA",
      description: "Concevoir les API et maintenir la plateforme.",
      source: "francetravail",
      contract: "CDI - Temps plein",
    });
    expect(cards[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("passes the requested page to the public loader", async () => {
    let requested = "";
    const cards = await searchFranceTravailPublic("Symfony", 3, async (url) => {
      requested = url;
      return RESULT;
    });

    expect(new URL(requested).searchParams.get("range")).toBe("50-74");
    expect(cards.map((card) => card.id)).toEqual(["ft:100AAAA"]);
  });

  test("loads the complete description from the public detail API", async () => {
    let requested = "";
    const description = await fetchFranceTravailDescription(
      "https://candidat.francetravail.fr/offres/recherche/detail/100AAAA",
      async (url) => {
        requested = url;
        return { descriptif: "Développer <b>les API</b> et les tests automatisés." };
      },
    );

    expect(requested).toBe("https://candidat.francetravail.fr/api-descriptifoffre/offre/100AAAA");
    expect(description).toBe("Développer les API et les tests automatisés.");
  });

  test("fails closed on unrelated URLs or a broken public response", async () => {
    expect(await fetchFranceTravailDescription("https://example.com/job/100AAAA")).toBe("");
    expect(await searchFranceTravailPublic("Symfony", 1, async () => null)).toEqual([]);
    expect(parseFranceTravailPublicSearch("<html>layout changed</html>")).toEqual([]);
  });

  test("uses the exact detail API instead of the misleading generic HTML footer", async () => {
    const url = "https://candidat.francetravail.fr/offres/recherche/detail/1000001";
    const active = async () => new Response(JSON.stringify({
      numeroOffre: "Offre n° 1000001",
      intituleOffre: "Développeur Full Stack Junior (H/F)",
      descriptif: "Développer la plateforme.",
    }), { status: 200, headers: { "content-type": "application/json" } });
    const gone = async () => new Response("", { status: 410 });
    const misleadingHtml = "Pour tout signalement concernant une offre déjà pourvue, contactez-nous.";

    expect(await verifierOffreFranceTravail(url, active)).toEqual({ vivante: true, motif: "" });
    expect(await verifierLien(url, "francetravail", active)).toEqual({ vivante: true, motif: "" });
    expect(await verifierOffreFranceTravail(url, gone)).toEqual({ vivante: false, motif: "retirée de France Travail" });
    expect(misleadingHtml).toContain("offre déjà pourvue");
  });

  test("does not declare a France Travail offer active on mismatched or malformed API data", async () => {
    const url = "https://candidat.francetravail.fr/offres/recherche/detail/1000001";
    const mismatch = async () => new Response(JSON.stringify({
      numeroOffre: "Offre n° OTHER",
      intituleOffre: "Autre poste",
      descriptif: "Description",
    }), { status: 200 });
    const blocked = async () => new Response("blocked", { status: 429 });

    expect(await verifierOffreFranceTravail(url, mismatch)).toEqual({ vivante: null, motif: "" });
    expect(await verifierOffreFranceTravail(url, blocked)).toEqual({ vivante: null, motif: "" });
  });

  test("joins the two-minute express lane and keeps only Île-de-France cards", async () => {
    const linkedInCard = {
      id: "4000000001", title: "Développeur Symfony", location: "Paris",
      url: "https://www.linkedin.com/jobs/view/4000000001/", source: "linkedin",
    };
    const franceTravailCard = parseFranceTravailPublicSearch(RESULT)[0];
    const outside = { ...franceTravailCard, id: "ft:outside", location: "Lyon 69" };
    const wttjCard = { ...franceTravailCard, id: "wttj:fresh", source: "wttj" };
    const meteojobCard = { ...franceTravailCard, id: "meteojob:fresh", source: "meteojob" };
    const lesjeudisCard = { ...franceTravailCard, id: "lesjeudis:fresh", source: "lesjeudis" };
    const jobijobaCard = { ...franceTravailCard, id: "jobijoba:fresh", source: "jobijoba" };
    const talentCard = { ...franceTravailCard, id: "talent:fresh", source: "talent" };
    const freeworkCard = { ...franceTravailCard, id: "freework:fresh", source: "freework" };
    const dogfinanceCard = { ...franceTravailCard, id: "dogfinance:fresh", source: "dogfinance" };
    const lesJoiesCard = { ...franceTravailCard, id: "lesjoiesducode:fresh", source: "lesjoiesducode" };
    const weLoveDevsCard = { ...franceTravailCard, id: "welovedevs:fresh", source: "welovedevs" };
    const leverCard = { ...franceTravailCard, id: "lever:acme:fresh", source: "lever" };
    const result = await harvestFreshSources("Symfony", {
      linkedin: async () => ({ linkedin: { count: 1, cards: [linkedInCard] } }),
      franceTravail: async () => [franceTravailCard, outside],
      wttj: async () => [wttjCard, { ...wttjCard, id: "wttj:outside", location: "Lyon" }],
      meteojob: async () => [meteojobCard, { ...meteojobCard, id: "meteojob:outside", location: "Lyon" }],
      lesjeudis: async () => [lesjeudisCard, { ...lesjeudisCard, id: "lesjeudis:outside", location: "Lyon" }],
      jobijoba: async () => [
        jobijobaCard,
        { ...jobijobaCard, id: "jobijoba:outside", location: "Lyon" },
        { ...jobijobaCard, id: "jobijoba:mislabeled", location: "Paris", title: "Développeur PHP - Rouen - CDI" },
      ],
      talent: async () => [talentCard, { ...talentCard, id: "talent:outside", location: "Lyon" }],
      freework: async () => [freeworkCard, { ...freeworkCard, id: "freework:outside", location: "Lyon" }],
      dogfinance: async () => [dogfinanceCard, { ...dogfinanceCard, id: "dogfinance:outside", location: "Lyon" }],
      lesjoiesducode: async () => [lesJoiesCard, { ...lesJoiesCard, id: "lesjoiesducode:outside", location: "Lyon" }],
      welovedevs: async () => [weLoveDevsCard, { ...weLoveDevsCard, id: "welovedevs:outside", location: "Lyon" }],
      lever: async () => [leverCard, { ...leverCard, id: "lever:acme:outside", location: "Lyon" }],
    });

    expect(result.linkedin.count).toBe(1);
    expect(result.francetravail.count).toBe(1);
    expect(result.francetravail.cards.map((card) => card.id)).toEqual(["ft:100AAAA"]);
    expect(result.wttj.count).toBe(1);
    expect(result.wttj.cards.map((card) => card.id)).toEqual(["wttj:fresh"]);
    expect(result.meteojob.cards.map((card) => card.id)).toEqual(["meteojob:fresh"]);
    expect(result.lesjeudis.cards.map((card) => card.id)).toEqual(["lesjeudis:fresh"]);
    expect(result.jobijoba.cards.map((card) => card.id)).toEqual(["jobijoba:fresh"]);
    expect(result.talent.cards.map((card) => card.id)).toEqual(["talent:fresh"]);
    expect(result.freework.cards.map((card) => card.id)).toEqual(["freework:fresh"]);
    expect(result.dogfinance.cards.map((card) => card.id)).toEqual(["dogfinance:fresh"]);
    expect(result.lesjoiesducode.cards.map((card) => card.id)).toEqual(["lesjoiesducode:fresh"]);
    expect(result.welovedevs.cards.map((card) => card.id)).toEqual(["welovedevs:fresh"]);
    expect(result.lever.cards.map((card) => card.id)).toEqual(["lever:acme:fresh"]);
  });
});

// Les pages Jobijoba portent toutes du code et des commentaires mentionnant une offre
// expirée : seule une mention VISIBLE peut fermer une annonce.
describe("clôture lue uniquement dans le texte visible", () => {
  const url = "https://www.jobijoba.com/fr/annonce/100/00000000000000000000000000000def";
  const page = (body: string) => async () => new Response(`<html><head><style>.x{content:"offre expirée"}</style>
    <script>var adblock5 = { 'channel': '0000000000' }; // pub sur la page d'offre expirée
    var adblock6 = {};</script></head><body><!-- annonce clôturée (gabarit) --><h1>Developpeur Fullstack</h1>
    <p>Publiée il y a 11 h</p>${body}</body></html>`, { status: 200, headers: { "content-type": "text/html" } });

  test("un script, un style ou un commentaire HTML ne ferment pas une annonce ouverte", async () => {
    expect(await verifierLien(url, "jobijoba", page("<p>Exemple SA recrute un développeur fullstack.</p>"))).toEqual({ vivante: true, motif: "" });
  });
  test("une mention de clôture visible ferme toujours l'annonce, avec sa preuve", async () => {
    const r = await verifierLien(url, "jobijoba", page("<div class=\"alert\">Cette offre a expiré : l'annonce est clôturée.</div>"));
    expect(r.vivante).toBe(false);
    expect(r.motif).toBe("annonce clôturée");
    expect(r.preuve).toMatch(/clôturée/);
  });
  test("texteVisible retire scripts, styles, noscript, template et commentaires", async () => {
    const { texteVisible } = await import("./sources.ts");
    expect(texteVisible("<script>x = 'offre expirée'</script><noscript>offre expirée</noscript><template>offre pourvue</template><!-- poste pourvu --><p>Ouvert</p>")).toBe("Ouvert");
  });
});
