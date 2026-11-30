import { describe, expect, test } from "bun:test";
import {
  extractLetterUrl, letterPromptFor, parseLetterJson, letterDeleteComponents,
} from "./letter_generator.ts";

import * as generator from "./letter_generator.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

 test("generator uses the local CV and free-form response through the claude engine (LETTER_MODEL)", async () => {
  expect(typeof generator.letterHermesCommand).toBe("function");
  process.env.JOB_AGENT_ENGINE = "claude"; // chemin Claude ; Hermes reste le moteur par défaut
  const dir = await mkdtemp(join(tmpdir(), "letter-generator-test-"));
  const offer = "Poste de développeur Symfony chez ACME. " + "Vous développez et maintenez des applications avec notre équipe. ".repeat(6);
  try {
    let called = false;
    const result = await generator.generateLetterPdf("https://jobs.example/offre", {
      fetchJob: async () => ({ text: offer, blocked: false, method: "fixture" }),
      run: async (command, options) => {
        called = true;
        // Claude Code, LETTER_MODEL (défaut abonnement : opus), un seul tour, sans outil d'écriture.
        expect(command[0]).toBe("claude");
        expect(command[command.indexOf("--model") + 1]).toBe("opus");
        expect(command[command.indexOf("--max-turns") + 1]).toBe("1");
        expect(command[command.indexOf("--disallowedTools") + 1]).toContain("Bash");
        expect(options.timeoutMs).toBeGreaterThan(0);
        const prompt = command[command.indexOf("-p") + 1];
        expect(prompt).toContain("alex.martin@example.com");
        expect(prompt).toContain("Symfony");
        expect(prompt).toEndWith(offer);
        return { stdout: "Madame, Monsieur,\n\nJe vous propose mon expérience Symfony.\n\nAlex Martin\nsession_id: test_123", stderr: "", code: 0, timedOut: false };
      },
      cvText: async () => "Alex Martin — Développeur Full Stack PHP/Symfony\nalex.martin@example.com\nSymfony, React, TypeScript",
      outputDir: dir,
    });
    expect(called).toBe(true);
    expect(await Bun.file(result.pdfPath).exists()).toBe(true);
    expect(result.sourceUrl).toBe("https://jobs.example/offre");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

describe("Discord cover-letter generator", () => {
  test("accepts exactly one public HTTPS job URL", () => {
    expect(extractLetterUrl("https://jobs.example/offre/42")).toBe("https://jobs.example/offre/42");
    expect(extractLetterUrl("voici https://jobs.example/offre/42 merci")).toBe("https://jobs.example/offre/42");
    expect(extractLetterUrl("http://jobs.example/offre/42")).toBe("");
    expect(extractLetterUrl("https://a.example/1 https://b.example/2")).toBe("");
  });

  test("accepts free-form JSON compatibility input without obsolete paragraph/word limits", () => {
    for (const body of ["Une lettre libre.", "Premier.\n\nDeuxième.", "Phrase. ".repeat(300)]) {
      expect(parseLetterJson(JSON.stringify({ company: "ACME", role: "Développeur Symfony", body })).body).toBe(body.trim());
    }
    expect(() => parseLetterJson('{"company":"Entreprise","role":"Développeur Web","body":"Texte"}')).toThrow();
    expect(() => parseLetterJson('{"company":"ACME","role":"Développeur Symfony","body":""}')).toThrow();
    expect(() => parseLetterJson("pas du json")).toThrow();
  });

  test("Oct25: only the exact instruction and complete CV and offer", () => {
    const offer = "Annonce française\n" + "mission ".repeat(1100);
    const cv = "CV factuel\n" + "expérience ".repeat(700);
    expect(letterPromptFor(offer, cv, "https://jobs.example/offre/42"))
      .toBe(`Rédige une lettre de motivation basée sur ce CV et ce poste.\n\nCV\n${cv}\n\nPOSTE\n${offer}`);
  });

  test("renders one green deletion button", () => {
    expect(letterDeleteComponents()).toEqual([{ type: 1, components: [
      expect.objectContaining({ style: 3, custom_id: "letter:delete", label: "🟢 Supprimer" }),
    ] }]);
    expect(letterDeleteComponents("lettre_ab12cd34.pdf")[0].components[0].custom_id)
      .toBe("letter:delete:lettre_ab12cd34.pdf");
  });
});

test("exit-zero provider errors are never published as letters", async () => {
  const dir = await mkdtemp(join(tmpdir(), "letter-provider-error-test-"));
  try {
    for (const stdout of ["401 authentication expired token=PRIVATE", "Error: rate limit exceeded (429)", "API connection error: provider unavailable", "Please run hermes login to authenticate."]) {
      await expect(generator.generateLetterPdf("https://jobs.example/offre", {
        fetchJob: async () => ({ text: "Développement Symfony pour notre entreprise. ".repeat(12), blocked: false, method: "fixture" }),
        run: async () => ({ stdout, stderr: "", code: 0, timedOut: false }),
        cvText: async () => "CV de test",
        outputDir: dir,
      })).rejects.toThrow("fournisseur");
    }
    expect(await Array.fromAsync(new Bun.Glob("*").scan(dir))).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test("blocked or missing description never launches the writer", async () => {
  let launches = 0;
  for (const fetched of [{ text: "Développement Symfony. ".repeat(30), blocked: true }, { text: "", blocked: false }]) {
    await expect(generator.generateLetterPdf("https://jobs.example/offre", {
      fetchJob: async () => ({ ...fetched, method: "fixture" }),
      run: async () => { launches++; throw new Error("must not run"); },
    })).rejects.toThrow("Annonce illisible");
  }
  expect(launches).toBe(0);
});

describe("AI auth and provider are configuration, not code", () => {
  test("hermes letter command passes --provider only when HERMES_PROVIDER is set", () => {
    delete process.env.HERMES_PROVIDER;
    expect(generator.letterHermesCommand("x")).not.toContain("--provider");
    process.env.HERMES_PROVIDER = "openrouter";
    process.env.LETTER_MODEL = "anthropic/claude-opus-5-5";
    const cmd = generator.letterHermesCommand("x");
    expect(cmd[cmd.indexOf("--provider") + 1]).toBe("openrouter");
    expect(cmd[cmd.indexOf("-m") + 1]).toBe("anthropic/claude-opus-5-5");
    delete process.env.HERMES_PROVIDER;
    delete process.env.LETTER_MODEL;
  });
});
