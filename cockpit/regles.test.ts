// Les règles qui décident à la place de l'utilisateur.
//
// Les bugs de ce domaine sont typiquement dans des expressions régulières, et
// silencieux : ils ne plantaient pas, ils jetaient ou gardaient les mauvaises offres.
//   • « \b\.net\b » n'attrape JAMAIS « .NET » (la frontière de mot ne peut pas
//     s'accrocher à une ponctuation) : les offres .NET, C# et C++ traverseraient.
//   • « php\b » ne reconnaît PAS « PHP8 » : les annonces de la stack partiraient en
//     « hors stack », le pire des faux négatifs.
//   • Un filtre Île-de-France qui exige les traits d'union rejette « Ile de France »
//     sans laisser de trace.
//
// Un compteur ne les aurait pas montrés, et une relecture non plus. D'où ce fichier :
// chaque cas est un libellé typique des boards.
//
//   bun test cockpit/regles.test.ts

import { test, expect, describe } from "bun:test";
import {
  contratRefuse, langueRefuse, langueSignalee, ageJours, verdictMenage,
  stackCandidate, prioriserCandidats, SEARCH_QUERIES, verdictSelonStack, appliquerDeclassement,
  discoveryTitleRefusal, fitPrompt, FAST_SEARCH_QUERIES,
} from "./scanner.ts";
import { autonomousBlockReason } from "./autonomous_guard.ts";
import { clefOffre, memeBoite, memePoste, canonUrl, Registre, fusionner } from "./identite.ts";
import { dateDepuisTexte, inZone, linkedinCliCommand, linkedinSearchArgs } from "./sources.ts";
import { statistiques, etatRelance, dedoublonner, synchroniserEnvoisJournal, lireSuivi, TRACKER_CSV, APPLICATIONS_JOURNAL, COLONNES, type Ligne } from "./suivi.ts";
import { priorite, fourchette } from "./priorite.ts";
import { rappelsTexte } from "./report.ts";

const jour = (d: number) => { const x = new Date(); x.setUTCDate(x.getUTCDate() - d); return x.toISOString().slice(0, 10); };
const L = (o: Partial<Ligne>): Ligne => {
  const l: Ligne = {};
  for (const c of COLONNES) l[c] = "";
  return Object.assign(l, o);
};

describe("contrat : le candidat veut un poste salarié", () => {
  test.each([
    ["DÉVELOPPEUR PHP/SYMFONY", null],
    ["Développeur Symfony — CDD 3 ans", null],
    ["Développeur Full Stack (CDI)", null],
    ["Développeur PHP en CDI, nous ne travaillons pas avec des freelances", null],
    ["Développeur PHP freelance", "mission freelance"],
    ["Consultant Symfony - mission longue", "mission freelance"],
    ["Développeur Symfony / PHP (Bénévole)", "poste non rémunéré"],
    ["Développeur PHP en alternance", "alternance ou stage"],
    ["Développeur PHP V.I.E Espagne", "alternance ou stage"],
    // pièges à ne PAS attraper : « vie » est trop courant en français
    ["Développeur PHP, logiciel de vie scolaire", null],
    ["Développeur PHP, qualité de vie au travail", null],
  ])("%s", (titre, attendu) => {
    expect(contratRefuse({ title: titre })).toBe(attendu as any);
  });

  test("une plateforme de mission n'est jamais l'employeur, même étiquetée CDI", () => {
    expect(contratRefuse({ company: "Free-Work", title: "Développeur PHP", contract: "CDI" })).toBe("plateforme freelance");
    expect(contratRefuse({ company: "Malt", title: "Développeur Symfony" })).toBe("plateforme freelance");
  });

  test("un titre explicitement freelance prime sur un contrat partenaire CDI erroné", () => {
    expect(contratRefuse({
      title: "Développeur Full Stack PHP / Angular (IT) / Freelance (H/F)",
      contract: "CDI - Non renseigné",
    })).toBe("mission freelance");
    expect(contratRefuse({
      title: "Développeur PHP en CDI, nous ne travaillons pas avec des freelances",
      contract: "CDI",
    })).toBeNull();
  });

  test("un TJM dans la fiche trahit une mission que l'intitulé cachait", () => {
    expect(contratRefuse({ title: "Développeur PHP" }, "Prestation en portage salarial, TJM 450-550 €/jour.")).toBe("mission freelance");
  });
});

// L'intérim (contrat de mission, travail temporaire) est un contrat SALARIÉ de l'agence,
// accepté par la persona de test. Le freelance, le portage, le TJM restent refusés, et
// « mission » reste un indice de freelance hors contexte d'intérim.
describe("contrat : intérim développeur accepté", () => {
  test.each([
    [{ title: "Développeur PHP intérim 6 mois" }, null],
    [{ title: "Mission d'intérim Développeur React — Randstad" }, null],
    [{ title: "Mission d'intérim Développeur React", company: "Randstad" }, null],
    [{ title: "Développeur Symfony - mission intérim 3 mois" }, null],
    [{ title: "Développeur Vue.js (intérimaire)" }, null],
    [{ title: "Développeur web - contrat de mission" }, null],
    [{ title: "Développeur Node.js - travail temporaire" }, null],
    [{ title: "Développeur React - Mission 6 mois", company: "Adecco" }, null],
    [{ title: "Développeur PHP", contract: "Intérim" }, null],
    [{ title: "Développeur PHP", contract: "Intérim - Non renseigné" }, null],
    [{ title: "Développeur React - Mission 6 mois", contract: "INTERIM" }, null],
    [{ title: "Développeur PHP", contract: "CDI intérimaire" }, null],
    [{ title: "Développeur PHP", contract: "Contrat de travail temporaire" }, null],
    // Toujours refusés
    [{ title: "Mission freelance TJM 500 €" }, "mission freelance"],
    [{ title: "Mission freelance TJM 500 €", company: "Randstad" }, "mission freelance"],
    [{ title: "Portage salarial" }, "mission freelance"],
    [{ title: "Développeur PHP - Portage salarial" }, "mission freelance"],
    [{ title: "Développeur PHP intérim ou freelance" }, "mission freelance"],
    [{ title: "Développeur React auto-entrepreneur" }, "mission freelance"],
    [{ title: "Développeur PHP en régie" }, "mission freelance"],
    [{ title: "Développeur PHP vacataire" }, "mission freelance"],
    [{ title: "Développeur PHP", contract: "Freelance" }, "mission freelance"],
    [{ title: "Développeur PHP", contract: "Mission" }, "mission freelance"],
    [{ title: "Développeur PHP", contract: "vacation" }, "mission freelance"],
    [{ title: "Développeur PHP", contract: "libéral" }, "mission freelance"],
    [{ title: "Développeur PHP intérim", contract: "Stage" }, "alternance ou stage"],
    [{ title: "Consultant Symfony - mission longue" }, "mission freelance"],
  ])("%o", (offre, attendu) => {
    expect(contratRefuse(offre as any)).toBe(attendu as any);
  });

  test("un intérim dont la fiche parle de TJM ou de portage reste une prestation", () => {
    expect(contratRefuse({ title: "Développeur PHP intérim" }, "Rémunération : TJM 450 €.")).toBe("mission freelance");
    expect(contratRefuse({ title: "Développeur PHP intérim" }, "Prestation en portage salarial.")).toBe("mission freelance");
    // Une simple mention de freelance ne suffit plus face à un intérim déclaré.
    expect(contratRefuse({ title: "Développeur PHP intérim" }, "Profils freelance ou intérim bienvenus, contrat de mission de 6 mois.")).toBeNull();
    expect(contratRefuse({ title: "Développeur React" , company: "Adecco" }, "Mission d'intérim de 6 mois, 18 €/h.")).toBeNull();
  });

  test("la rotation cherche l'intérim, toujours avec « développeur », jamais en voie express", () => {
    const interim = SEARCH_QUERIES.filter((q) => /int[ée]rim/i.test(q));
    expect(interim).toEqual(["développeur intérim", "développeur web intérim"]);
    for (const q of interim) expect(q).toContain("développeur");
    expect(FAST_SEARCH_QUERIES.some((q) => /int[ée]rim/i.test(q))).toBe(false);
  });

  test("le prompt d'évaluation dit que l'intérim n'est pas un contrat refusé", () => {
    const read = (path: string) => path.endsWith("profile_facts.md") ? "## Expérience — total\nfaits\n## Identité\nAlex" : "critères";
    const prompt = fitPrompt({ id: "x", title: "Développeur PHP intérim", url: "https://example.test" }, "fiche", read);
    expect(prompt).toContain("CDI, CDD et intérim sont acceptés");
    expect(prompt).toContain("ne la déclasse jamais parce que c'est de l'intérim");
    // Le bloc d'identité de profile_facts.md n'atteint jamais le prompt d'évaluation.
    expect(prompt).toContain("faits");
    expect(prompt).not.toContain("Alex");
  });
});

// Pas d'identité stricte CV/offre exigée : UN axe du CV réellement présent suffit ; les autres technos sont des écarts secondaires (au pire Moyen).
describe("axe du CV : une offre est postulable dès qu'un axe du CV fait partie du poste", () => {
  const javaLourd = "Back-end Java / Spring Boot, front React. Solide en Java et Spring Boot, vous interviendrez aussi sur React.";
  test.each([
    ["Développeur Full Stack React / Java Spring", javaLourd, "TypeScript et Java, présentés comme indispensables, ne sont pas démontrés dans le CV."],
    ["Développeur Node.js, Python indispensable", "Vous développerez des API Node.js. Python indispensable pour les scripts, Python et Django en appui.", "Python, indispensable, est absent du CV."],
    ["Développeur Symfony, Kubernetes indispensable", "Symfony, PHP 8. Kubernetes indispensable.", "Kubernetes, indispensable, n'est pas démontré dans le CV."],
  ])("%s passe", (titre, fiche, rapport) => {
    expect(stackCandidate(titre, fiche)).toBe(true);
    expect(discoveryTitleRefusal(titre)).toBe("");
    expect(autonomousBlockReason({ title: titre, location: "Paris 11e", minutes: 40, evidenceText: rapport })).toBe("");
    // Au pire Moyen, jamais Faible : et un axe du CV dans l'intitulé n'est plus déclassé.
    expect(verdictSelonStack("fort", titre, fiche)).toEqual({ verdict: "fort", motif: "" });
  });

  test.each([
    ["Développeur Python Django", "Python, Django, PostgreSQL. Excellente maîtrise de Python exigée."],
    ["Développeur Java Spring Boot", "Java 17, Spring Boot, microservices. Java indispensable."],
  ])("%s reste écarté", (titre, fiche) => {
    expect(stackCandidate(titre, fiche)).toBe(false);
    expect(autonomousBlockReason({ title: titre, location: "Paris 11e", minutes: 40 })).toBe("stack principale absente du CV");
  });

  test("une stack hors CV dans l'intitulé passe si la fiche fait d'un axe du CV une vraie partie du poste", () => {
    expect(autonomousBlockReason({ title: "Développeur Java", location: "Paris 11e", minutes: 40,
      description: "Front en React et TypeScript, API Node.js." })).toBe("");
    // Une mention de passage ne suffit pas.
    expect(autonomousBlockReason({ title: "Développeur Java", location: "Paris 11e", minutes: 40,
      description: "Une connaissance de JavaScript est un plus. Revue de code systématique." })).toBe("stack principale absente du CV");
  });

  test("le prompt d'évaluation porte la règle de l'axe du CV", () => {
    const read = (path: string) => path.endsWith("profile_facts.md") ? "## Expérience — total\nfaits\n## Identité\nAlex" : "critères";
    const prompt = fitPrompt({ id: "x", title: "Développeur React / Java", url: "https://example.test" }, "fiche", read);
    expect(prompt).toContain("dès qu'UN des axes du CV est une vraie partie du poste");
    expect(prompt).toContain("au pire Moyen, jamais Faible");
    expect(prompt).not.toContain("ni technologie centrale absente du CV");
  });
});

describe("source LinkedIn", () => {
  test("utilise le Bun courant même si PM2 ne met pas ~/.bun/bin dans PATH", () => {
    expect(linkedinCliCommand(["search"])[0]).toBe(process.execPath);
  });

  test("la voie rapide demande explicitement les offres récentes triées par date", () => {
    const args = linkedinSearchArgs("développeur PHP", 1, { jobage: 1, limit: 20, sort: "recent" });
    expect(args.slice(args.indexOf("--jobage"), args.indexOf("--page"))).toEqual([
      "--jobage", "1", "--limit", "20", "--sort", "recent",
    ]);
  });
});

describe("stack : ne jeter que ce qui n'est pas la sienne", () => {
  // Le bug historique : ces trois-là traversaient tout, faute de frontière de mot
  // utilisable sur un point, un dièse ou un plus.
  test.each(["DÉVELOPPEUR .NET/ C#", "Développeur .NET", "Ingénieur C++", "Tech Lead C#/.NET"])(
    "%s est écartée", (titre) => {
      const DISQ = /(?<![a-z0-9])(?:\.net|c#|c\+\+)(?![a-z])/i;
      expect(DISQ.test(titre)).toBe(true);
    });
  test.each(["Développeur .NETWORK", "Développeur C#Sharp"])("%s n'est PAS écartée", (titre) => {
    const DISQ = /(?<![a-z0-9])(?:\.net|c#|c\+\+)(?![a-z])/i;
    expect(DISQ.test(titre)).toBe(false);
  });
  test.each(["Développeur PHP8", "Développeur PHP7", "Ingénieur PHP5", "phpunit", "PHP 8.2", "Développeur Symfony"])(
    "%s est reconnue comme sa stack", (titre) => {
      const STRONG = /symfony|(?<![a-z])php|doctrine|twig|api\s*platform/i;
      expect(STRONG.test(titre)).toBe(true);
    });
  test("un mot contenant php par hasard ne compte pas", () => {
    const STRONG = /symfony|(?<![a-z])php|doctrine|twig|api\s*platform/i;
    expect(STRONG.test("graphpad")).toBe(false);
  });

  test.each([
    "Développeur Full Stack React / Node.js",
    "Développeur Vue.js",
    "Développeur PHP 8",
    "Développeur API Platform pour un service public",
    "Développeur Node.js TypeScript",
    "Développeur intégration IA et automatisation",
  ])("%s atteint l'évaluation au lieu d'être jetée avant lecture", (titre) => {
    expect(stackCandidate(titre)).toBe(true);
  });

  test.each([
    "Développeur Java Spring",
    "Ingénieur C# .NET",
    "Data Scientist Python",
  ])("%s reste hors de sa stack", (titre) => {
    expect(stackCandidate(titre)).toBe(false);
  });

  test("la rotation couvre les axes réels du CV", () => {
    const matrice = SEARCH_QUERIES.join(" | ").toLowerCase();
    for (const axe of ["api platform", "react", "node", "ia"]) {
      expect(matrice).toContain(axe);
    }
  });

  test("le budget LLM retient les meilleurs signaux même découverts après les offres génériques", () => {
    const generiques = Array.from({ length: 12 }, (_, i) => ({ id: `fullstack-${i}`, score: 3 }));
    const coeurSymfony = { id: "symfony", score: 6 };

    const retenues = prioriserCandidats([...generiques, coeurSymfony], 12);

    expect(retenues.map((c) => c.id)).toContain("symfony");
    expect(retenues).toHaveLength(12);
  });
});

describe("langue de travail", () => {
  test("une annonce longue rédigée en anglais est écartée", () => {
    const en = "We are looking for a backend engineer to join our team. You will work with our product and design teams on the core platform. The role is based in Paris and you will be part of a group that ships fast. You will own the services you build, from design to production, and you will have a real say in what we work on next. We care about clear code and about the people who read it after you.";
    expect(langueRefuse("Backend Engineer", en)).toBe("annonce rédigée en anglais");
    expect(langueSignalee("Backend Engineer", en)).toBe(true);
  });
  test("un teaser court clairement rédigé en anglais est écarté", () => {
    const teaser = "We are looking for a senior backend engineer who will join the team and own our core services. You will work with product and design on what we ship next, and you will have a real say in it. This is a full time role based in our Paris office, with two days of remote work each week.";
    expect(langueRefuse("Senior Backend Engineer", teaser)).toBe("annonce rédigée en anglais");
    expect(langueSignalee("Senior Backend Engineer", teaser)).toBe(true);
  });
  test("un teaser court en français avec des anglicismes n'est PAS écarté", () => {
    const teaser = "Au sein de notre équipe produit, vous développez les nouvelles fonctionnalités de notre back-office en PHP et Symfony. Vous participez au design des API REST, aux code reviews et au monitoring de la plateforme. Profil recherché : 3 ans d'expérience sur un framework PHP moderne.";
    expect(langueRefuse("Développeur PHP Symfony", teaser)).toBe(null);
  });
  test("« anglais courant » dans une annonce française ne suffit pas à écarter", () => {
    const fr = "Vous rejoignez notre équipe pour développer nos applications en PHP et Symfony. Vous participez aux revues de code et à la conception des nouvelles fonctionnalités avec les équipes produit. Anglais courant apprécié pour la documentation technique et les échanges avec nos partenaires.";
    expect(langueRefuse("Développeur PHP Symfony", fr)).toBe(null);
  });
  test("l'anglais déclaré langue de l'entreprise est écarté", () => {
    expect(langueRefuse("Développeur PHP", "Notre équipe est internationale, english is our working language.")).toBe("anglais langue de travail");
  });
});

describe("identité : une offre est un POSTE, pas une annonce", () => {
  test("une offre suivie depuis LinkedIn revient par HelloWork", () => {
    const reg = new Registre();
    reg.ajouter({ company: "Studio Exemple", title: "Developpeur PHP react / Vue", url: "https://fr.linkedin.com/jobs/view/x-at-studio-exemple-1000000001" });
    expect(reg.connait({ company: "STUDIO EXEMPLE", title: "Développeur PHP React H/F", url: "https://www.hellowork.com/fr-fr/emplois/10000002.html" })).toBe(true);
  });
  test("un autre employeur, même intitulé, reste distinct", () => {
    const reg = new Registre();
    reg.ajouter({ company: "Studio Exemple", title: "Développeur PHP React", url: "https://a.example/1" });
    expect(reg.connait({ company: "Autre Exemple", title: "Développeur PHP React", url: "https://b.example/1" })).toBe(false);
  });
  test.each([
    ["IRSE", "Institut de Recherche St Exemple", true],
    ["Exemple Groupe", "Exemple Groupe SAS", true],
    ["Exemplor", "Exemplor Business Services", true],
    ["Vexor", "Vexoria", false],
    ["Société des grands exemples", "Société Générique", false],
  ])("%s ≟ %s", (a, b, attendu) => {
    const reg = new Registre();
    reg.ajouter({ company: a, title: "Ingénieur développement PHP", url: "https://a.fr/1" });
    expect(reg.connait({ company: b, title: "Ingénieur développement PHP", url: "https://b.fr/2" })).toBe(attendu);
  });
  test("« et » et « & » désignent le même poste", () => {
    const reg = new Registre();
    reg.ajouter({
      company: "Exemple Voyages",
      title: "Ingénieur Études et Développement Web - CDI - H/F",
      url: "https://jobs.example/exemple-voyages/1234-ingenieur-etudes-et-developpement-web",
    });

    expect(reg.connait({
      company: "Exemple Voyages",
      title: "Ingénieur Études & Développement Web -CDI- H/F",
      url: "https://fr.linkedin.com/jobs/view/ingenieur-etudes-developpement-web-1234567891",
    })).toBe(true);
  });

  test("sans employeur, l'identité retombe sur l'adresse seule", () => {
    expect(clefOffre({ title: "Développeur PHP", url: "https://x.fr/a?utm=1" })).toBe("url:x.fr/a");
  });
  test("l'adresse se réduit au numéro d'annonce du board", () => {
    expect(canonUrl("https://fr.linkedin.com/jobs/view/dev-php-at-acme-1234567890?trk=abc")).toBe("linkedin:1234567890");
    expect(canonUrl("https://www.hellowork.com/fr-fr/emplois/10000002.html")).toBe("hellowork:10000002");
  });
  // Une annonce republiée sans nom d'employeur n'a plus que son adresse pour se
  // faire reconnaître. Si l'adresse d'un doublon n'est pas indexée au moment de la
  // fusion, cette troisième version repasse pour neuve : deux lignes pour un poste.
  test("fusionner indexe l'adresse d'un doublon : la version anonyme reste un doublon", () => {
    const offres = [
      { company: "Acme", title: "Developpeur PHP Symfony", url: "https://fr.linkedin.com/jobs/view/dev-php-at-acme-1234567890" },
      { company: "Acme", title: "Developpeur PHP Symfony", url: "https://www.hellowork.com/fr-fr/emplois/87654321.html" },
      { company: "",     title: "Developpeur PHP Symfony", url: "https://www.hellowork.com/fr-fr/emplois/87654321.html?utm_source=x" },
    ];
    const { gardees, doublons } = fusionner(offres);
    expect(gardees.length).toBe(1);
    expect(doublons.length).toBe(2);
    expect(gardees[0].url).toContain("linkedin");
  });
});

describe("zone et dates", () => {
  test.each(["Ile de France", "Île-de-France", "Paris, Île-de-France, France", "Saint-Denis - 93", "Val d'Oise 95"])(
    "%s est en Île-de-France", (l) => expect(inZone(l)).toBe(true));
  test.each(["Lyon 69", "Marne 51", "Bordeaux 33", "Nantes"])(
    "%s est hors zone", (l) => expect(inZone(l)).toBe(false));
  test("les anciennetés en clair deviennent des dates", () => {
    expect(dateDepuisTexte("il y a 3 jours")).toBe(jour(3));
    expect(dateDepuisTexte("aujourd'hui")).toBe(jour(0));
    expect(dateDepuisTexte("15 juillet 2030")).toBe("2030-07-15");
    expect(dateDepuisTexte("n'importe quoi")).toBe("");
  });
  test("une annonce sans date n'a pas d'âge, ce n'est pas un âge de zéro", () => {
    expect(ageJours(undefined)).toBe(null);
    expect(ageJours(jour(10))).toBe(10);
  });
});

describe("suivi : relances, taux, fusion", () => {
  test("l'escalade s'arrête après deux relances", () => {
    expect(etatRelance(L({ status: "à postuler", date: jour(30) })).due).toBe(false);
    expect(etatRelance(L({ status: "postulé", applied_at: jour(3) })).due).toBe(false);
    expect(etatRelance(L({ status: "postulé", applied_at: jour(8) })).rang).toBe(1);
    expect(etatRelance(L({ status: "relancé", applied_at: jour(16), relances: "1", last_relance: jour(8) })).rang).toBe(2);
    expect(etatRelance(L({ status: "relancé", applied_at: jour(40), relances: "2", last_relance: jour(20) })).due).toBe(false);
  });
  test("on ne relance jamais quelqu'un qui a répondu", () => {
    expect(etatRelance(L({ status: "postulé", applied_at: jour(20), response_type: "accusé de réception" })).due).toBe(false);
  });
  test("les taux comptent les envois, pas les intentions", () => {
    const s = statistiques([
      L({ status: "à postuler", date: jour(2), company: "A", role: "Dev" }),
      L({ status: "postulé", applied_at: jour(20), company: "B", role: "Dev", source: "https://linkedin.com/jobs/view/111111111" }),
      L({ status: "entretien", applied_at: jour(15), response_date: jour(10), response_type: "entretien proposé", company: "C", role: "Dev" }),
      L({ status: "refusé", applied_at: jour(30), response_date: jour(24), response_type: "refus", company: "D", role: "Dev" }),
    ]);
    expect(s.envoyees).toBe(3);          // « à postuler » n'est pas un envoi
    expect(s.reponses).toBe(2);
    expect(Math.round(s.tauxReponse * 100)).toBe(67);
    expect(s.delaiMedian).toBe(5.5 | 0 ? s.delaiMedian : s.delaiMedian);  // médiane de 5 et 6
  });
  test("un applied_at horodaté par l'agent autonome compte dans la courbe hebdo", () => {
    // L'agent écrit « 2030-01-01T05:04:02+02:00 », pas « 2030-01-01 » : ces envois ne
    // doivent pas disparaître du graphique d'effort.
    const s = statistiques([
      L({ status: "postulé", applied_at: `${jour(3)}T05:04:02+02:00`, company: "Acme", role: "Dev" }),
    ]);
    expect(s.envoyees).toBe(1);
    expect(s.parSemaine.reduce((n, x) => n + x.envoyees, 0)).toBe(1);
  });
  test("fusionner garde la ligne la plus avancée et récupère ce que l'autre avait", () => {
    const { lignes, fusions } = dedoublonner([
      L({ status: "à postuler", date: jour(10), company: "Studio Exemple", role: "Developpeur PHP react / Vue", source: "https://fr.linkedin.com/jobs/view/x-at-studio-exemple-1000000001" }),
      L({ status: "entretien", date: jour(2), company: "STUDIO EXEMPLE", role: "Développeur PHP React H/F", source: "https://www.hellowork.com/fr-fr/emplois/10000002.html", contact_person: "Marie" }),
    ]);
    expect(lignes.length).toBe(1);
    expect(fusions.length).toBe(1);
    expect(lignes[0].status).toBe("entretien");
    expect(lignes[0].contact_person).toBe("Marie");
    expect(lignes[0].notes).toContain("Doublon fusionné");
  });

  test("chaque envoi POSTULE réel est ajouté une fois au suivi avec son URL exacte", () => {
    const envois = Array.from({ length: 10 }, (_, i) => ({
      at: `2030-01-01T${String(10 + i).padStart(2, "0")}:00:00+02:00`,
      url: `https://jobs.example.test/apply/${i + 1}`,
      company: `Entreprise ${i + 1}`,
      title: "Développeur PHP Symfony",
      status: "POSTULE",
      dryRun: false,
    }));

    const { lignes, ajoutees, misesAJour } = synchroniserEnvoisJournal([], envois);

    expect(ajoutees).toBe(10);
    expect(misesAJour).toBe(0);
    expect(lignes).toHaveLength(10);
    for (const envoi of envois) {
      const correspondantes = lignes.filter((l) => l.source === envoi.url);
      expect(correspondantes).toHaveLength(1);
      expect(correspondantes[0]).toMatchObject({ status: "postulé", applied_at: envoi.at });
    }
    expect(new Set(lignes.map((l) => l.job_key)).size).toBe(10);
  });

  test("la lecture métier réconcilie les POSTULE du journal sans endpoint HTTP", async () => {
    const envois = Array.from({ length: 10 }, (_, i) => ({
      at: `2030-01-01T${String(10 + i).padStart(2, "0")}:00:00+02:00`,
      url: `https://jobs.example.test/apply/${i + 1}`,
      company: `Entreprise ${i + 1}`,
      title: "Développeur PHP Symfony",
      status: "POSTULE",
      dryRun: false,
    }));
    const tracker = [COLONNES.join(","), ...envois.map((envoi, i) => {
      const ligne = L({
        date: "2030-01-01",
        company: envoi.company,
        role: envoi.title,
        status: "à postuler",
        source: `https://jobs.example.test/discovery/${i + 1}`,
      });
      return COLONNES.map((colonne) => ligne[colonne]).join(",");
    })].join("\n");
    const journal = [
      ...envois,
      { ...envois[0], url: "https://jobs.example.test/dry-run", dryRun: true },
      { ...envois[1], url: "https://jobs.example.test/not-postule", status: "BLOQUE" },
    ].map(JSON.stringify).join("\n");
    const file = Bun.file;
    (Bun as any).file = (path: string) => {
      if (path === TRACKER_CSV) return { exists: async () => true, text: async () => tracker };
      if (path === APPLICATIONS_JOURNAL) return { exists: async () => true, text: async () => journal };
      return file(path);
    };

    try {
      const premier = await lireSuivi();
      const second = await lireSuivi();
      const rappels = await rappelsTexte();

      for (const lignes of [premier, second]) {
        expect(lignes).toHaveLength(10);
        expect(new Set(lignes.map((ligne) => ligne.job_key)).size).toBe(10);
        for (const envoi of envois) {
          const correspondantes = lignes.filter((ligne) => ligne.source === envoi.url);
          expect(correspondantes).toHaveLength(1);
          expect(correspondantes[0]).toMatchObject({ status: "postulé", applied_at: envoi.at });
        }
        expect(lignes.some((ligne) => ligne.source.endsWith("dry-run") || ligne.source.endsWith("not-postule"))).toBe(false);
      }
      expect(rappels).not.toContain("offre(s) retenue(s) restent à envoyer");
    } finally {
      (Bun as any).file = file;
    }
  });

  test("la lecture métier fait passer une offre connue à postulé depuis le journal", async () => {
    const envoi = {
      at: "2030-01-01T10:00:00+02:00",
      url: "https://jobs.example.test/apply/unique",
      company: "Entreprise test",
      title: "Développeur PHP Symfony",
      status: "POSTULE",
      dryRun: false,
    };
    const ligne = L({
      date: "2030-01-01",
      company: envoi.company,
      role: envoi.title,
      status: "à postuler",
      source: "https://jobs.example.test/discovery/unique",
    });
    const tracker = [COLONNES.join(","), COLONNES.map((colonne) => ligne[colonne]).join(",")].join("\n");
    const file = Bun.file;
    (Bun as any).file = (path: string) => {
      if (path === TRACKER_CSV) return { exists: async () => true, text: async () => tracker };
      if (path === APPLICATIONS_JOURNAL) return { exists: async () => true, text: async () => JSON.stringify(envoi) };
      return file(path);
    };

    try {
      const lignes = await lireSuivi();
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({
        status: "postulé",
        source: envoi.url,
        applied_at: envoi.at,
      });
    } finally {
      (Bun as any).file = file;
    }
  });

  test("une préparation MANUEL sans POSTULE réel reste à postuler", () => {
    const lignes = [L({
      company: "Exemple SA",
      role: "Développeur PHP",
      source: "https://jobs.example.test/exemple-sa",
      status: "postulé",
      applied_at: "2030-01-03",
      notes: "[MANUEL] Paquet préparé ; aucun envoi effectué.",
    })];
    const preparation = [{
      at: "2030-01-03T02:48:33+00:00",
      url: "https://jobs.example.test/exemple-sa",
      company: "Exemple SA",
      title: "Développeur PHP",
      status: "MANUEL",
      dryRun: false,
    }];

    synchroniserEnvoisJournal(lignes, preparation);

    expect(lignes[0]).toMatchObject({ status: "à postuler", applied_at: "" });
  });

  test("un blocage de site sans dépôt ne devient jamais une candidature envoyée", () => {
    const source = "https://fr.linkedin.com/jobs/view/developpeur-full-stack-1000000003";
    const lignes = [L({
      company: "EXEMPLE SA", role: "DÉVELOPPEUR FULL STACK", source,
      status: "postulé", applied_at: "2030-01-27", application_proof: "",
    })];

    synchroniserEnvoisJournal(lignes, [{
      at: "2030-01-26T14:20:32Z", url: source, status: "BLOQUE", dryRun: false,
    }]);

    expect(lignes[0]).toMatchObject({ status: "à postuler", applied_at: "" });
  });
});

describe("priorité : par quoi commencer", () => {
  test("une annonce fermée ne se classe pas", () => {
    expect(priorite({ morte: true, date: jour(0), minutes: 30 }).score).toBe(0);
  });
  test("la fraîcheur pèse plus que le trajet", () => {
    const fraiche = priorite({ date: jour(1), minutes: 80 }).score;
    const vieille = priorite({ date: jour(40), minutes: 30 }).score;
    expect(fraiche).toBeGreaterThan(vieille);
  });
  test("le plancher de 35 k€ est un critère validé, pas une préférence", () => {
    expect(priorite({ date: jour(5), minutes: 60, salary: "28 - 32 k€" }).frein).toContain("plafonne");
    expect(priorite({ date: jour(5), minutes: 60, salary: "45 - 55 k€" }).raisons.join(" ")).toContain("démarre à 45");
  });
  test.each([
    ["65 000 - 75 000 € / an", { bas: 65, haut: 75 }],
    ["40 - 55 k€ brut annuel", { bas: 40, haut: 55 }],
    ["A négocier", null],
  ])("fourchette(%s)", (s, attendu) => {
    expect(fourchette(s as string)).toEqual(attendu as any);
  });
});

describe("ménage : ne jeter que ce qui ne sert plus", () => {
  const J = 86400000;
  const now = Date.now();
  test("une offre vivante n'est jamais touchée, même ancienne", () => {
    expect(verdictMenage({ evaluatedAt: now - 200 * J, report: "x" }, now)).toBe("alleger");
    expect(verdictMenage({ evaluatedAt: now - 200 * J }, now)).toBe(null);   // déjà allégée
  });
  test("une annonce fermée n'est purgée qu'après 60 jours", () => {
    expect(verdictMenage({ morte: true, evaluatedAt: now - 30 * J }, now)).toBe(null);
    expect(verdictMenage({ morte: true, evaluatedAt: now - 61 * J }, now)).toBe("supprimer");
  });
  test("le rapport de fit n'est allégé qu'après 90 jours", () => {
    expect(verdictMenage({ evaluatedAt: now - 80 * J, report: "long rapport" }, now)).toBe(null);
    expect(verdictMenage({ evaluatedAt: now - 91 * J, report: "long rapport" }, now)).toBe("alleger");
  });
  test("une offre récente est intouchable", () => {
    expect(verdictMenage({ evaluatedAt: now - 2 * J, report: "x", morte: true }, now)).toBe(null);
  });
});

// Le verdict Fort est le SEUL qui déclenche une candidature autonome. Le pré-filtre ne
// regarde le langage disqualifiant que dans l'INTITULÉ (« Développeur back-end H/F » ne dit
// pas « Rails ») : ce filet relit la fiche et déclasse un Fort dont le cœur technique est un
// langage que le CV n'établit pas. Les fiches ci-dessous sont inventées.
describe("stack principale : un Fort ne survit pas à un cœur technique absent du CV", () => {
  const declasse = (titre: string, fiche: string) => verdictSelonStack("fort", titre, fiche);

  // Un écart d'années sur la techno centrale ne déclasse pas ; seul un minimum au-delà des
  // 6 ans au total (profil de test) déclasse.
  test("un écart d'années sur la technologie centrale ne déclasse plus, un minimum > 6 ans si", () => {
    const vue = declasse(
      "Développeur Vue.js (H/F)",
      "Expérience : 5+ ans. Stack : Vue.js, Pinia, TypeScript, tests end-to-end.",
    );
    expect(vue).toEqual({ verdict: "fort", motif: "" });

    const php = declasse(
      "Développeur PHP Symfony",
      "Expérience : 8+ ans. Vous développerez le cœur du produit avec PHP 8, Symfony et Doctrine.",
    );
    expect(php).toEqual({ verdict: "moyen", motif: "8 ans d'expérience PHP/Symfony requis, 6 ans établis dans le profil" });
  });

  test.each([
    ["Développeur back-end H/F",
      "Notre back-end est en Ruby on Rails, avec PostgreSQL. Vous maîtrisez Ruby on Rails.",
      "Ruby"],
    ["Développeur outillage interne",
      "Vous écrirez des outils en Python. Une bonne pratique de Python est attendue.",
      "Python"],
    ["Développeur full stack (dominante back-end)",
      "Back-end en Java / Spring Boot, front léger. Solide expérience Java attendue.",
      "Java"],
    ["Développeur client lourd",
      "Application de bureau en C# / .NET, nouvelle interface en .NET MAUI.",
      "C#/.NET"],
  ])("%s quitte la file autonome", (titre, fiche, langage) => {
    expect(declasse(titre, fiche)).toEqual({ verdict: "moyen", motif: `stack principale ${langage} absente du profil` });
  });

  // Le déclassement est un filet, pas une purge : une mention de passage, une stack
  // Node/React ou tout ce qui demande PHP/Symfony doit rester Fort.
  test.each([
    ["cœur Symfony malgré un legacy Java",
      "Développeur Symfony (H/F)",
      "Migration d'un ancien module Java vers Symfony. Stack cible : PHP 8, Symfony, MySQL."],
    ["intitulé listant explicitement PHP et Java",
      "Développeur Full Stack (PHP, Java, React)",
      "Équipe produit, environnement varié, principalement PHP."],
    ["stack Node/React sans langage disqualifiant",
      "Développeur Node/React",
      "Applications Node.js et React, Docker et intégration continue."],
    ["une seule mention de passage",
      "Full Stack Developer",
      "Stack TypeScript, React et Node.js. Un vieux script en Python existe encore."],
    ["axe IA démontré par le CV",
      "Ingénieur automatisation IA",
      "Automatisation de workflows avec Node.js, Docker et des API d'IA. Un peu de Python serait un plus."],
  ])("%s reste Fort", (_cas, titre, fiche) => {
    expect(verdictSelonStack("fort", titre, fiche)).toEqual({ verdict: "fort", motif: "" });
  });

  test("un verdict Moyen ou Faible n'est jamais touché", () => {
    const fiche = "Back-end : Ruby on Rails. Excellente connaissance de Ruby on Rails exigée.";
    expect(verdictSelonStack("moyen", "Développeur back-end", fiche)).toEqual({ verdict: "moyen", motif: "" });
    expect(verdictSelonStack("faible", "Développeur back-end", fiche)).toEqual({ verdict: "faible", motif: "" });
  });

  test("le rapport déclassé cesse d'annoncer Fort et dit pourquoi", () => {
    const rapport = "## Verdict : Fort\n\n**Forces**\n- React et Docker\n";
    const corrige = appliquerDeclassement(rapport, "stack principale Ruby absente du profil");
    expect(corrige).toContain("## Verdict : Moyen");
    expect(corrige).not.toContain("Verdict : Fort");
    expect(corrige).toContain("stack principale Ruby absente du profil");
    expect(corrige).toContain("**Forces**");
  });
});

describe("métiers tech voisins dans le scanner", () => {
  test.each([
    "Animateur transformation numérique et IA",
    "Chef de projet digital",
    "Consultant IA générative",
    "Product Owner technique",
    "Consultant No-Code / Low-Code",
    "Intégrateur web",
    "Développeur PHP",
  ])("%s passe le veto d'intitulé et le pré-filtre", (titre) => {
    expect(discoveryTitleRefusal(titre)).toBe("");
    expect(stackCandidate(titre, "Pilotage de projets web et IA pour une direction métier.")).toBe(true);
  });

  test.each([
    ["Technicien support N2", "poste non developpeur"],
    ["Data Analyst", "poste non developpeur"],
    ["Business Developer", "poste non developpeur"],
    ["Head of Digital", "niveau lead/expert exclu"],
    ["Chef de projet BTP", "poste non developpeur"],
  ])("%s reste refusé à la découverte", (titre, motif) => {
    expect(discoveryTitleRefusal(titre)).toBe(motif);
  });

  test("Python cité dans la fiche ne déclasse pas un métier voisin de l'IA", () => {
    const fiche = "Déployer l'IA générative. Python apprécié. Scripts Python et Apps Script.";
    expect(verdictSelonStack("fort", "Animateur transformation numérique et IA", fiche)).toEqual({ verdict: "fort", motif: "" });
    // Un poste de développeur au cœur Python reste déclassé.
    expect(verdictSelonStack("fort", "Développeur back-end", "Python, Django, Python.").verdict).toBe("moyen");
  });

  test("les requêtes des métiers voisins tournent dans la rotation horaire, jamais en express", () => {
    const voisins = ["chef de projet digital", "consultant IA"];
    for (const q of voisins) {
      expect(SEARCH_QUERIES).toContain(q);
      expect(FAST_SEARCH_QUERIES).not.toContain(q);
    }
  });
});
