import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { verdictSelonStack, fitPrompt } from "./scanner.ts";
import { CRITERIA_MD, PROFILE_FACTS_MD } from "./config.ts";

// Synthetic description: company history, not candidate experience.
const histoire = "Forte de plus de 40 ans d’expertise, Exemple Distribution exploite un entrepôt automatisé et développe ses propres outils web.";

test("company age is not years of required PHP experience", () => {
  expect(verdictSelonStack("fort", "Développeur PHP / Symfony (H/F)", histoire))
    .toEqual({ verdict: "fort", motif: "" });
});

// Un écart d'années sur UNE technologie présente dans le CV ne déclasse pas. Seul un
// minimum > 6 ans (expérience totale du profil de test) déclasse.
test.each(["React", "Node.js"])("%s: a per-technology year gap no longer downgrades", (technology) => {
  expect(verdictSelonStack("fort", `Développeur ${technology}`, `Expérience : 4+ ans en ${technology}.`))
    .toEqual({ verdict: "fort", motif: "" });
  expect(verdictSelonStack("fort", `Développeur ${technology}`, `Expérience : 7+ ans en ${technology}.`))
    .toEqual({ verdict: "moyen", motif: `7 ans d'expérience ${technology} requis, 6 ans établis dans le profil` });
});

test.each([
  "Entreprise forte de plus de 50 ans d'expérience.",
  "Forte de plus de 50 ans d'expérience, notre société recrute.",
  "Notre groupe compte au moins 50 ans d'expérience.",
  "Exemple Distribution dispose de plus de 50 ans d’expérience dans la logistique.",
  "Vous rejoignez notre entreprise forte de plus de 50 ans d’expérience.",
])("company experience is not candidate experience: %s", (text) => {
  expect(verdictSelonStack("fort", "Développeur PHP", text)).toEqual({ verdict: "fort", motif: "" });
  expect(verdictSelonStack("fort", "Développeur PHP", `${text} Vous avez au moins 6 ans d'expérience en PHP.`))
    .toEqual({ verdict: "fort", motif: "" });
  expect(verdictSelonStack("fort", "Développeur PHP", `${text} Vous avez au moins 8 ans d'expérience en PHP.`))
    .toEqual({ verdict: "moyen", motif: "8 ans d'expérience PHP/Symfony requis, 6 ans établis dans le profil" });
});

test.each([
  "Pour rejoindre notre équipe, au moins 8 ans d’expérience en PHP sont requis.",
  "Pour rejoindre notre entreprise, au moins 8 ans d’expérience en PHP sont requis.",
  "Pour rejoindre notre équipe au moins 8 ans d’expérience en PHP sont requis.",
  "Notre entreprise recherche un candidat disposant d’au moins 8 ans d’expérience en PHP.",
  "Le candidat dispose de plus de 8 ans d’expérience en PHP.",
  "Notre entreprise compte plus de 50 ans d’expérience, vous avez au moins 8 ans d’expérience en PHP.",
])("candidate minimum above six years survives employer context: %s", (text) => {
  expect(verdictSelonStack("fort", "Développeur PHP", text))
    .toEqual({ verdict: "moyen", motif: "8 ans d'expérience PHP/Symfony requis, 6 ans établis dans le profil" });
  // Le même minimum à 5 ans (au-delà des 4 ans de PHP, mais ≤ 6 au total) ne déclasse plus.
  expect(verdictSelonStack("fort", "Développeur PHP", text.replace(/\b8 ans/g, "5 ans")))
    .toEqual({ verdict: "fort", motif: "" });
});

test.each([
  ["PHP", 5],
  ["React", 4],
  ["Vue.js", 5],
  ["Node.js", 6],
] as const)("a %s year gap within six years in total is tolerated", (tech, required) => {
  expect(verdictSelonStack("fort", `Développeur ${tech}`, `Vous avez au moins ${required} ans d'expérience en ${tech}.`))
    .toEqual({ verdict: "fort", motif: "" });
});

test("general web experience is compared with total experience, not the title's React years", () => {
  expect(verdictSelonStack("fort", "Développeur React", "Vous avez au moins 4 ans d'expérience en développement web."))
    .toEqual({ verdict: "fort", motif: "" });
});

test.each([
  "Vous avez au moins 5 ans d'expérience en développement full stack. Elle n’exige toutefois pas 5 ans sur chaque technologie.",
  "Vous avez au moins 5 ans d'expérience en développement full-stack, avec une maîtrise de React.",
  "Vous avez au moins 6 ans d'expérience en développement fullstack.",
])("fullstack experience is total experience: %s", (text) => {
  expect(verdictSelonStack("fort", "Développeur Fullstack React / Node.js", text))
    .toEqual({ verdict: "fort", motif: "" });
});

test("general fullstack experience does not hide a separate React requirement above six years", () => {
  expect(verdictSelonStack("fort", "Développeur React", "Vous avez au moins 5 ans d'expérience en développement full stack, dont au moins 3 ans d'expérience en React."))
    .toEqual({ verdict: "fort", motif: "" });
  expect(verdictSelonStack("fort", "Développeur React", "Vous avez au moins 5 ans d'expérience en développement full stack, dont au moins 7 ans d'expérience en React."))
    .toEqual({ verdict: "moyen", motif: "7 ans d'expérience React requis, 6 ans établis dans le profil" });
});

test("fullstack minimum above six years still blocks", () => {
  expect(verdictSelonStack("fort", "Développeur React", "Vous avez au moins 7 ans d'expérience en développement full stack."))
    .toEqual({ verdict: "moyen", motif: "7 ans d'expérience développement web requis, 6 ans établis dans le profil" });
});

test("fit refuses missing or empty profile sources instead of grading an unknown candidate", () => {
  const card = { title: "Développeur PHP" } as any;
  for (const source of ["profile_facts.md", "criteria.md"]) {
    expect(() => fitPrompt(card, histoire, (path) => path.endsWith(source) ? "" : readFileSync(path, "utf8"))).toThrow();
    expect(() => fitPrompt(card, histoire, (path) => {
      if (path.endsWith(source)) throw new Error("unreadable source");
      return readFileSync(path, "utf8");
    })).toThrow();
  }
});

test("fit receives verified profile contents without needing Hermes file tools", () => {
  const prompt = fitPrompt({ title: "Développeur PHP", company: "Exemple Distribution" } as any, histoire);
  // Fixture config (fake persona): config/profile_facts.md + config/criteria.md.
  const facts = readFileSync(PROFILE_FACTS_MD, "utf8")
    .split("## Expérience — total")[1].split("## Formation")[0].trim();
  const criteria = readFileSync(CRITERIA_MD, "utf8").trim();
  expect(prompt).toContain(facts);
  expect(prompt).toContain(criteria);
  // Identity facts (name, e-mail) never reach the evaluation prompt.
  expect(prompt).not.toContain("alex.martin@example.com");
  expect(prompt).toContain("N'utilise aucun outil");
});
