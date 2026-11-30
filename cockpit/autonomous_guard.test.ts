import { describe, expect, test } from "bun:test";
import { autonomousBlockReason, autonomousQueueItems, isAutonomousOfferAllowed } from "./autonomous_guard.ts";

describe("autonomous application guard", () => {
  test.each([
    ["Développeur Symfony confirmé", 64, ""],
    // « Senior » seul n'est pas exclu par défaut.
    ["Senior Développeur PHP", 64, ""],
    ["Développeur Senior PHP", 64, ""],
    ["Développeur Sénior Symfony", 64, ""],
    ["Tech Lead Fullstack", 64, "niveau lead/expert exclu"],
    ["Lead dev PHP", 64, "niveau lead/expert exclu"],
    ["Développeur Senior / Lead PHP", 64, "niveau lead/expert exclu"],
    ["Architecte Solution", 64, "niveau lead/expert exclu"],
    ["Expert PHP", 64, "niveau lead/expert exclu"],
    ["Engineering Manager", 64, "niveau lead/expert exclu"],
    ["Staff Engineer", 64, "niveau lead/expert exclu"],
    ["Principal Engineer", 64, "niveau lead/expert exclu"],
    ["Head of Engineering", 64, "niveau lead/expert exclu"],
    ["Responsable développement", 64, "niveau lead/expert exclu"],
    ["Développeur référent", 64, "niveau lead/expert exclu"],
    ["CTO", 64, "niveau lead/expert exclu"],
    ["Ingénieur Développeur Full Stack", 64, ""],
    ["Full Stack Software Engineer", 64, ""],
    ["Développeur React / Node.js", 64, ""],
    ["Développeur Front-End Vue.js", 64, ""],
    ["Technicien – Développement d’application logicielle Symfony", 64, ""],
    ["Ingénieur Support & Développement Applicatif", 64, "poste non developpeur"],
    ["Rédacteur MOA (maîtrise d'ouvrage)", 64, "poste non developpeur"],
    ["Ingénieur Administration applicative", 64, "poste non developpeur"],
    ["Développeur DevOps & Intégration IA", 64, "poste non developpeur"],
    ["Développeur Java Fullstack H/F", 64, "stack principale absente du CV"],
    ["Développeur .NET / C#", 64, "stack principale absente du CV"],
    ["Développeur Python Django", 64, "stack principale absente du CV"],
    ["Développeur Java / Symfony", 64, ""],
    ["Développeur Fullstack Symfony & React", 64, ""],
    ["Développeur Full Stack", 104, "trajet supérieur à 90 min"],
    ["Développeur Full Stack", null, "trajet non vérifié"],
  ])("guards %s at %s minutes", (title, minutes, expected) => {
    const offer = { title, minutes };
    expect(autonomousBlockReason(offer)).toBe(expected);
    expect(isAutonomousOfferAllowed(offer)).toBe(!expected);
  });

  test("filters an existing mixed backlog before autonomous execution", () => {
    const backlog = [
      { title: "Développeur Symfony", minutes: 64 },
      { title: "Tech Lead PHP", minutes: 64 },
      { title: "Développeur Full Stack", minutes: 104 },
      { title: "Développeur React", minutes: null },
      { title: "Développeur Senior PHP", minutes: 64 },
    ];
    expect(autonomousQueueItems(backlog)).toEqual([backlog[0], backlog[4]]);
  });

  test("filters an existing backlog from its persisted audit narrative", () => {
    const eligible = { title: "Développeur Symfony", minutes: 64, recit: "3 ans demandés, expérience démontrée." };
    const excessive = { title: "Back-End Software Engineer", minutes: 64, recit: "L’offre demande environ 8 ans de backend." };

    expect(autonomousQueueItems([eligible, excessive])).toEqual([eligible]);
  });

  test("refuses an experience requirement above the six years in the profile", () => {
    const reason = autonomousBlockReason({
      title: "Back-End Software Engineer",
      minutes: 64,
      evidenceText: "L’offre demande environ 8 ans de backend et d’architectures cloud.",
    });

    expect(reason).toContain("ancienneté exigée");
  });

  test.each([
    ["Le niveau demandé, de 3 à 7 ans en full stack, est compatible avec les 6 ans d’expérience.", ""],
    ["L’offre demande généralement 4 à 7 ans en développement frontend.", ""],
    ["L’offre exige 3-7 ans en développement.", ""],
    ["L’offre exige 7 à 10 ans en développement.", "ancienneté exigée supérieure au profil"],
    ["L’offre demande 3 à 7 ans en développement. Elle exige au moins 8 ans au total.", "ancienneté exigée supérieure au profil"],
  ])("uses the lower bound of required experience: %s", (evidenceText, expected) => {
    expect(autonomousBlockReason({ title: "Développeur Full Stack", minutes: 64, evidenceText })).toBe(expected);
  });

  // Un écart d'années sur UNE technologie présente dans le CV ne bloque pas. Seul un seuil supérieur aux 6 ans d'expérience totale bloque.
  test.each([
    ["Développeur Front-End Vue.js", "Écart : 3 ans de Vue.js contre 4 ans ou plus demandés."],
    ["Développeur Fullstack Symfony & React", "Le seuil de 4 ans en contexte e-commerce n'est pas entièrement démontré."],
    ["Développeur Node.js TypeScript", "3 ans d'expérience Node.js requis, 2 ans établis dans le profil."],
    ["Développeur React", "4 ans d'expérience React requis, 2 ans établis dans le profil."],
    ["Développeur React", "Écarts : les 4 ans de React requis ne sont pas démontrés (2 ans établis)."],
  ])("no longer refuses a technology-specific year gap: %s", (title, evidenceText) => {
    expect(autonomousBlockReason({ title, minutes: 64, evidenceText })).toBe("");
  });

  test.each([
    ["Écart : 3 ans de Vue.js contre 8 ans ou plus demandés."],
    ["Le seuil de 7 ans en contexte e-commerce n'est pas entièrement démontré."],
    ["8 ans d'expérience PHP/Symfony requis, 6 ans établis dans le profil."],
    ["Profil Senior, 8 ans minimum d’expérience."],
    ["7+ ans requis en développement PHP."],
  ])("still refuses a threshold above the six years in total: %s", (evidenceText) => {
    expect(autonomousBlockReason({ title: "Développeur Senior PHP", minutes: 64, evidenceText }))
      .toBe("ancienneté exigée supérieure au profil");
  });

  test("a Senior offer requiring five years passes, eight years is blocked", () => {
    expect(autonomousBlockReason({ title: "Développeur Senior PHP", minutes: 64,
      evidenceText: "L’offre demande 5 ans d’expérience en PHP/Symfony, compatible avec les 6 ans du profil." })).toBe("");
    expect(autonomousBlockReason({ title: "Développeur Senior PHP", minutes: 64,
      evidenceText: "L’offre exige au moins 8 ans d’expérience." })).toBe("ancienneté exigée supérieure au profil");
    // La borne haute d'une fourchette n'est pas le minimum.
    expect(autonomousBlockReason({ title: "Développeur Senior PHP", minutes: 64,
      evidenceText: "Expérience : 3 à 8 ans minimum." })).toBe("");
  });

  test("a mandatory Bac+5 / engineering degree no longer blocks", () => {
    for (const evidenceText of [
      "Bac+5 ou diplôme d’ingénieur obligatoire, absent du profil (Bac+3).",
      "Le diplôme d'ingénieur requis n'est pas démontré : licence professionnelle seulement.",
      "Master informatique exigé, manquant dans le CV.",
    ]) expect(autonomousBlockReason({ title: "Ingénieur développeur PHP", minutes: 64, evidenceText })).toBe("");
  });

  test("a recruitment agency or confidential client no longer blocks", () => {
    for (const evidenceText of [
      "Le cabinet recrute pour le compte de son client confidentiel ; employeur réel non nommé, absent de l’annonce.",
      "Notre client, éditeur SaaS, n'est pas nommé : l'employeur final est manquant.",
      "Annonce anonyme sur HelloWork, entreprise confidentielle.",
    ]) expect(autonomousBlockReason({ title: "Développeur PHP Symfony", company: "Cabinet Exemple", minutes: 64, evidenceText })).toBe("");
    expect(autonomousBlockReason({ title: "Développeur PHP Symfony", company: "", minutes: 64 })).toBe("");
  });

  test("an absent technology stays blocking even when the clause cites a duration", () => {
    expect(autonomousBlockReason({ title: "Développeur Full Stack", minutes: 64,
      evidenceText: "NestJS, indispensable (3 ans), est absent du CV." })).toBe("compétence indispensable non démontrée");
  });

  test("refuses indispensable technologies that the CV does not demonstrate when no CV axis is in the role", () => {
    const reason = autonomousBlockReason({
      title: "Développeur Full Stack",
      minutes: 64,
      evidenceText: "TypeScript et NestJS, présentés comme indispensables, ne sont pas démontrés dans le CV.",
    });

    expect(reason).toBe("compétence indispensable non démontrée");
  });

  // Un axe du CV dans l'intitulé (Node.js) suffit, NestJS « indispensable » n'est qu'un
  // écart secondaire.
  test("an indispensable extra technology no longer blocks once a CV axis is part of the role", () => {
    expect(autonomousBlockReason({
      title: "Développeur Full Stack Node.js / TypeScript",
      minutes: 64,
      evidenceText: "TypeScript et NestJS, présentés comme indispensables, ne sont pas démontrés dans le CV.",
    })).toBe("");
  });

  test("refuses a mandatory application question written in English", () => {
    const reason = autonomousBlockReason({
      title: "AI Software Engineer",
      minutes: 64,
      evidenceText: "Le formulaire impose la réponse personnelle obligatoire « Can you tell us why you want to join us? »",
    });

    expect(reason).toBe("formulaire obligatoire en anglais");
  });

  test("reads seniority in the title only, never in the company name or URL", () => {
    expect(autonomousBlockReason({
      title: "Développeur back-end confirmé (H/F)",
      minutes: 64,
      company: "Lead Partners Exemple",
      url: "https://jobs.example/lead-partners/developpeur-back-end-123",
    })).toBe("");
    expect(autonomousBlockReason({ title: "Développeur back-end senior", minutes: 64 })).toBe("");
    expect(autonomousBlockReason({ title: "Développeur back-end lead", minutes: 64 })).toBe("niveau lead/expert exclu");
  });
});

describe("employer blacklist", () => {
  // config employerBlacklist (fixture persona: a fake recruiter selling training courses).
  test("a blacklisted employer is never actionable", () => {
    const base = { title: "Developpeur Web (H/F)", location: "Paris", minutes: 30 };
    expect(autonomousBlockReason({ ...base, company: "Example Training Corp" })).toMatch(/liste noire/);
    expect(autonomousBlockReason({ ...base, company: "EXAMPLE TRAINING CORP" })).toMatch(/liste noire/);
    expect(autonomousBlockReason({ ...base, company: "X", lien: "https://jobs.example.org/fake-recruiter-example/AB12/apply" })).toMatch(/liste noire/);
  });
  test("unrelated employers are untouched", () => {
    expect(autonomousBlockReason({ title: "Développeur PHP Symfony", location: "Paris", company: "Hiring Partners", minutes: 30 })).toBe("");
  });
});


describe("métiers tech voisins du développement", () => {
  test.each([
    "Animateur transformation numérique et IA",
    "Chef de projet digital",
    "Chef de projet web H/F",
    "Chef de projet technique",
    "Chef de projet IA",
    "Consultant IA générative",
    "Consultant automatisation n8n",
    "Consultant No-Code / Low-Code",
    "Intégrateur IA",
    "Intégrateur web",
    "Ingénieur IA appliquée",
    "AI Engineer",
    "Product Owner technique",
    "Webmaster technique",
    "Consultant développeur PHP",
    "Développeur PHP",
  ])("%s passe", (title) => {
    expect(autonomousBlockReason({ title, location: "Paris", minutes: 30 })).toBe("");
  });

  test.each([
    ["Technicien support N2", "poste non developpeur"],
    ["Technicien informatique", "poste non developpeur"],
    ["Data Analyst", "poste non developpeur"],
    ["Business Developer", "poste non developpeur"],
    ["Head of Digital", "niveau lead/expert exclu"],
    ["Directeur de la transformation numérique", "niveau lead/expert exclu"],
    ["Responsable transformation digitale", "niveau lead/expert exclu"],
    ["Chef de projet", "poste non developpeur"],
    ["Product Owner", "poste non developpeur"],
    ["Chef de projet data IA", "poste non developpeur"],
    ["Consultant fonctionnel SAP", "poste non developpeur"],
    ["Consultant SAP", "poste non developpeur"],
    ["Administrateur système", "poste non developpeur"],
    ["DevOps Engineer IA", "poste non developpeur"],
    ["Formateur IA", "poste non developpeur"],
    ["Consultant cybersécurité", "poste non developpeur"],
    ["Testeur QA", "poste non developpeur"],
    ["Ingénieur commercial IA", "poste non developpeur"],
  ])("%s est refusé", (title, expected) => {
    expect(autonomousBlockReason({ title, location: "Paris", minutes: 30 })).toBe(expected);
  });

  test("l'IA ou l'automatisation compte comme axe du CV pour un métier voisin", () => {
    // Python dans l'intitulé ne rend pas « sans stack » un métier voisin d'IA appliquée…
    expect(autonomousBlockReason({ title: "Ingénieur IA appliquée Python", location: "Paris", minutes: 30 })).toBe("");
    // … mais un poste de développeur Python LLM reste hors CV.
    expect(autonomousBlockReason({ title: "Développeur Python LLM", location: "Paris", minutes: 30 })).toBe("stack principale absente du CV");
    // Une compétence « indispensable » absente n'écarte plus un métier voisin sur l'axe IA.
    expect(autonomousBlockReason({ title: "Animateur transformation numérique et IA", location: "Paris", minutes: 30,
      evidenceText: "Python indispensable : absent du CV." })).toBe("");
  });
});

test("métiers voisins : senior admis, chef de projet jugé sur la fiche", () => {
  expect(autonomousBlockReason({ title: "Chef de projet digital senior", location: "Paris" } as any)).not.toMatch(/senior|non developpeur/);
  expect(autonomousBlockReason({ title: "Chef de projet", location: "Paris", evidenceText: "Pilotage de la refonte du site web et intégration d'outils IA." } as any)).not.toBe("poste non developpeur");
  expect(autonomousBlockReason({ title: "Chef de projet", location: "Paris", evidenceText: "Chantier de construction, gros œuvre." } as any)).toBe("poste non developpeur");
});
