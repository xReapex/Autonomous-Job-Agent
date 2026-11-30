import { describe, expect, test } from "bun:test";
import { nettoyerIntitule, prepareManualApplication } from "./manual_preparation.ts";

describe("intitulé nettoyé pour l'objet (mêmes règles que compose_email.py)", () => {
  test.each([
    ["Développeur PHP confirmé (H/F) – CDI ou freelance", "Développeur PHP confirmé"],
    ["Développeur Python F/H", "Développeur Python"],
    ["CDI - DEVELOPPEUR/DEVELOPPEUSE PHP/VUE.JS - (F/H/X)", "Developpeur/developpeuse php/vue.js"],
    ["Backend Developer - CDI - Paris", "Backend Developer"],
    ["Développeur Node.js - TypeScript (H-F)", "Développeur Node.js - TypeScript"],
    ["Développeur Web - Équipe Paiement - H/F", "Développeur Web - Équipe Paiement"],
    ["Dev Back End - Paris [CDI]", "Dev Back End"],
    ["[Urgent] Développeur Laravel (H/F) | Exemple Board", "Développeur Laravel"],
    ["Développeur Front - Vue.js - Application Mobile - Paris H/F", "Développeur Front - Vue.js - Application Mobile"],
  ])("%s → %s", (brut, attendu) => {
    expect(nettoyerIntitule(brut)).toBe(attendu);
  });
});

describe("manual application preparation", () => {
  test("builds a complete copy-ready email from a verified recipient", () => {
    const prepared = prepareManualApplication({
      company: "Exemple SA",
      role: "Développeur JavaScript Node.js",
      source: "https://careers.exemple-sa.example/job",
      notes: "[MANUEL] Canal officiel : jobs@exemple-sa.example.",
      cv_file: "/tmp/cv.pdf",
      cover_letter_file: "/tmp/lettre.pdf",
    });
    expect(prepared.mode).toBe("email");
    expect(prepared.recipient).toBe("jobs@exemple-sa.example");
    expect(prepared.subject).toBe("Candidature – Développeur JavaScript Node.js");
    expect(prepared.body).toContain("Madame, Monsieur,");
    expect(prepared.body).toContain("mon CV et ma lettre de motivation");
    expect(prepared.body).toContain("Alex MARTIN");
    expect(prepared.files).toEqual(["/tmp/cv.pdf", "/tmp/lettre.pdf"]);
    expect(prepared.content).not.toMatch(/TODO|TBD|XXX|\[[^\]]+\]|<[^>]+>/i);
  });

  test("does not mistake prose for a job reference", () => {
    const prepared = prepareManualApplication({
      company: "Exemple SA",
      role: "Développeur Node.js",
      source: "https://jobs.example/1",
      notes: "Canal officiel jobs@exemple-sa.example. Note de référence light issue du rapport.",
    });
    expect(prepared.subject).toBe("Candidature – Développeur Node.js");
  });

  test("keeps an explicit alphanumeric job reference containing digits", () => {
    const prepared = prepareManualApplication({
      company: "Exemple Public",
      role: "Développeur Full Stack",
      source: "https://jobs.example/2",
      notes: "Contact recrutement@example.org, réf. ABC_12-00001234.",
    });
    expect(prepared.subject).toBe("Candidature – Développeur Full Stack – réf. ABC_12-00001234");
  });

  test("does not invent an email for a form or CAPTCHA blocker", () => {
    const prepared = prepareManualApplication({
      company: "ACME",
      role: "Développeur Symfony",
      source: "https://jobs.example/form",
      notes: "[MANUEL] Formulaire officiel bloqué par hCaptcha.",
      cv_file: "/tmp/cv.pdf",
      cover_letter_file: "",
    });
    expect(prepared.mode).toBe("form");
    expect(prepared.recipient).toBe("");
    expect(prepared.content).toContain("Dossier prêt pour le formulaire");
    expect(prepared.files).toEqual(["/tmp/cv.pdf"]);
  });

  test("ignores the candidate's own addresses when finding a recruiter", () => {
    const prepared = prepareManualApplication({
      company: "ACME",
      role: "Développeur PHP",
      source: "https://jobs.example/form",
      notes: "Contact candidat alex.martin+jobs@example.com, formulaire officiel.",
    });
    expect(prepared.mode).toBe("form");
    expect(prepared.recipient).toBe("");
  });
});
