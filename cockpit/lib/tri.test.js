// Tests du tri des offres.  bun test cockpit/lib/tri.test.js
import { test, expect } from "bun:test";
import assert from "node:assert";
import { trier } from "./tri.js";

// Cache de distances figé (km depuis le domicile de la persona de test) : le test ne
// dépend ni du réseau ni du cache $JC_DATA/communes.json.
const COMMUNES = { "Versailles": 26.5, "Montreuil": 5.2, "Saint-Denis": 11.8 };

const T0 = 1_752_000_000_000; // instant fixe : un test ne dépend pas de l'heure
const j = (n) => T0 - n * 24 * 3600 * 1000;

let n = 0;
const cas = (nom, fn) => { n++; test(nom, () => { fn(); expect(true).toBe(true); }); };
const offre = (o) => Object.assign({ verdict: "fort", evaluatedAt: T0, url: "u" + n }, o);
const motifDe = (r, url) => (r.ecartees.find((e) => e.url === url) || {}).motif;
const retenue = (r, url) => r.retenues.some((o) => o.url === url);


cas("une republication périmée ne passe pas derrière la fraîche déjà tentée", () => {
  // La fraîche, écartée car tentée récemment, doit quand même réserver sa place :
  // sinon la vieille annonce du même poste deviendrait candidate (deux candidatures).
  const r = trier(
    [
      offre({ url: "ex-neuve", company: "Exemple Web", title: "Développeur Full Stack PHP", evaluatedAt: T0 }),
      offre({ url: "ex-vieille", company: "Exemple Web", title: "Développeur Full Stack PHP (H/F)", evaluatedAt: j(14) }),
    ],
    { history: [{ url: "ex-neuve", at: T0 - 3600_000, status: "BLOQUE" }], now: T0 },
  );
  assert.equal(motifDe(r, "ex-neuve"), "tentee-recemment");
  assert.equal(motifDe(r, "ex-vieille"), "doublon");
  assert.equal(r.retenues.length, 0, "aucune des deux ne doit être retenue");
});

cas("un poste déjà obtenu chez le même employeur ne revient pas sous une autre URL", () => {
  const r = trier([offre({ url: "ex-2", company: "Exemple Groupe SAS", title: "Développeur PHP/Symfony H/F" })], {
    history: [{ url: "ex-1", at: j(1), status: "POSTULE", dryRun: false, company: "EXEMPLE", title: "Développeur PHP/Symfony" }],
    now: T0,
  });
  assert.equal(motifDe(r, "ex-2"), "doublon");
});

cas("une simulation ne vaut pas candidature : le poste reste ouvert", () => {
  const r = trier([offre({ url: "x-2", company: "Acme", title: "Développeur Symfony" })], {
    history: [{ url: "x-1", at: j(9), status: "POSTULE", dryRun: true, company: "Acme", title: "Développeur Symfony" }],
    now: T0,
  });
  assert.ok(retenue(r, "x-2"));
});

cas("un intitulé plus précis est le même poste", () => {
  const r = trier(
    [
      offre({ url: "w-court", company: "Exemple Santé", title: "Développeur Backend", evaluatedAt: T0 }),
      offre({ url: "w-long", company: "Exemple Santé", title: "Développeur Backend - Équipe Paiement (H/F)", evaluatedAt: j(7) }),
    ],
    { now: T0, communes: COMMUNES },
  );
  assert.ok(retenue(r, "w-court"));
  assert.equal(motifDe(r, "w-long"), "doublon");
});

cas("un intitulé court n'avale pas le catalogue de l'employeur", () => {
  const r = trier(
    [
      offre({ url: "d-1", company: "Acme", title: "Dev", evaluatedAt: T0 }),
      offre({ url: "d-2", company: "Acme", title: "Dev Ops Kubernetes", evaluatedAt: j(1) }),
    ],
    { now: T0, communes: COMMUNES },
  );
  assert.ok(retenue(r, "d-2"), "« Dev » (3 car.) ne doit pas absorber « Dev Ops Kubernetes »");
});

cas("une plateforme masque l'employeur", () => {
  const r = trier([offre({ url: "sf", company: "STATION F", title: "Développeur PHP" })], { now: T0, communes: COMMUNES });
  assert.equal(motifDe(r, "sf"), "plateforme");
});

cas("une plateforme n'empêche pas la même offre en direct", () => {
  // L'écart « plateforme » ne réserve pas la place : sinon l'annonce Free-Work,
  // plus récente, condamnerait l'annonce directe de la même entreprise.
  const r = trier(
    [
      offre({ url: "fw", company: "Free-Work", title: "Développeur Symfony", evaluatedAt: T0 }),
      offre({ url: "direct", company: "Exemple Industrie", title: "Développeur Symfony", evaluatedAt: j(1) }),
    ],
    { now: T0, communes: COMMUNES },
  );
  assert.equal(motifDe(r, "fw"), "plateforme");
  assert.ok(retenue(r, "direct"));
});

cas("une mission freelance n'est pas un CDI", () => {
  const r = trier([offre({ url: "f", company: "Acme", title: "Développeur PHP Symfony Senior (H/F) (IT) / Freelance" })], { now: T0, communes: COMMUNES });
  assert.equal(motifDe(r, "f"), "freelance");
});

cas("stage et alternance sont hors sujet", () => {
  const r = trier([offre({ url: "s", company: "Acme", title: "Développeur Symfony — alternance" })], { now: T0, communes: COMMUNES });
  assert.equal(motifDe(r, "s"), "junior");
});

cas("« Mission » dans un nom d'entreprise ne déclenche pas le filtre freelance", () => {
  // Le filtre lit le titre du poste, pas la raison sociale.
  const r = trier([offre({ url: "m", company: "Mission Locale", title: "Développeur Symfony" })], { now: T0, communes: COMMUNES });
  assert.ok(retenue(r, "m"));
});

cas("les retenues sortent de la plus PROCHE à la plus lointaine", () => {
  // Le trajet se paie tous les jours pendant des années ; l'antériorité de
  // quelques jours d'une annonce ne pèse rien à côté. Montreuil (11 km) passe
  // donc devant Versailles (33 km), même publiée après.
  const r = trier(
    [
      offre({ url: "loin", company: "A", title: "Dev Symfony", location: "Versailles, Île-de-France, France", evaluatedAt: T0 }),
      offre({ url: "pres", company: "B", title: "Dev Symfony", location: "Montreuil, Île-de-France, France", evaluatedAt: j(5) }),
    ],
    { now: T0, communes: COMMUNES },
  );
  assert.deepEqual(r.retenues.map((o) => o.url), ["pres", "loin"]);
  assert.ok(r.retenues[0].km < r.retenues[1].km, "km doit être porté sur chaque retenue");
});

cas("un lieu inconnu passe en fin de file, sans être écarté", () => {
  // « Île-de-France » sans commune n'est pas un défaut de l'offre : c'est une
  // ignorance de notre part. On ne la punit pas, on la sert en dernier.
  const r = trier(
    [
      offre({ url: "flou", company: "A", title: "Dev Symfony", location: "Île-de-France, France" }),
      offre({ url: "situe", company: "B", title: "Dev Symfony", location: "Montreuil, Île-de-France, France" }),
    ],
    { now: T0, communes: COMMUNES },
  );
  assert.deepEqual(r.retenues.map((o) => o.url), ["situe", "flou"]);
  assert.equal(r.retenues[1].km, null);
});

cas("« St.-Denis » n'est pas Saint-Denis de La Réunion", () => {
  // Un géocodage naïf de l'abréviation tombe sur l'homonyme d'outre-mer, à des milliers
  // de km. Un filtre de distance qui gobe ça est pire qu'inutile.
  const r = trier([offre({ url: "sd", company: "A", title: "Dev Symfony", location: "St.-Denis, Île-de-France, France" })], { now: T0, communes: COMMUNES });
  assert.ok(r.retenues[0].km !== null && r.retenues[0].km < 40, "St.-Denis (93) doit être à moins de 40 km");
});

cas("verdict « moyen » écarté", () => {
  const r = trier([offre({ url: "m2", verdict: "moyen", company: "A", title: "Dev" })], { now: T0, communes: COMMUNES });
  assert.equal(motifDe(r, "m2"), "pas-fort");
});

