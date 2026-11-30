import { describe, expect, test } from "bun:test";
import { hermesCommand, parseHermesOutput } from "./agent.ts";
import { fitPrompt } from "./scanner.ts";

describe("Hermes-backed dashboard jobs", () => {
  test("removes the CLI session banner but preserves the fit report", () => {
    const raw = "\nsession_id: 20300101_120000_abcdef\n## Verdict : Moyen\n\n**Forces**\n- Symfony";
    expect(parseHermesOutput(raw)).toBe("## Verdict : Moyen\n\n**Forces**\n- Symfony");
  });

  test("fit evaluation uses the working Hermes provider with bounded low reasoning", () => {
    const command = hermesCommand("fit", "Évalue cette offre");
    expect(command[0]).toBe("hermes");
    expect(command[command.indexOf("-m") + 1]).toBe("haiku");
    expect(command).not.toContain("--provider");
    expect(command).toContain("low");
    expect(command).toContain("4");
    expect(command.at(-2)).toBe("-q");
  });

  test("can load writing skills for cover-letter generation", () => {
    const command = hermesCommand("fit", "Rédige", ["job-application-writing", "humanizer"]);
    expect(command).toContain("job-application-writing");
    expect(command).toContain("humanizer");
    expect(command.filter((part) => part === "-s")).toHaveLength(2);
  });

  test("fit classification forbids offensive seniority and mandatory English questions", () => {
    const prompt = fitPrompt({ title: "Développeur Full Stack", company: "ACME", contract: "CDD", url: "https://jobs.example/1" } as any, "Description française");
    expect(prompt).not.toContain("candidature plausible mais offensive");
    expect(prompt).not.toContain("5 ans face à 4+ ans, ne suffit pas seul à déclasser");
    expect(prompt).toContain("Contrat : CDD");
    expect(prompt).toContain("ancienneté minimale exigée supérieure à 6 ans");
    // Relaxations par défaut : Senior ≤ 6 ans, écart par techno, Bac+5, cabinet.
    expect(prompt).toContain("ne sont JAMAIS une cause de Faible");
    expect(prompt).toContain("« Senior » / « Sénior » est recevable");
    expect(prompt).toContain("Bac+5, un master ou un diplôme d'ingénieur demandé, même « obligatoire », n'est pas bloquant");
    expect(prompt).toContain("cabinet de recrutement");
    expect(prompt).not.toContain("niveau Senior/Lead/Expert");
    expect(prompt).not.toContain("Un seuil de 5 ans sur une technologie face à 4 ans démontrés");
    expect(prompt).toContain("question obligatoire de présélection en anglais");
    expect(prompt).toContain("« Email address »");
    // « Ingénieur » se juge au contenu, et un poste non-dev impose Faible.
    expect(prompt).toContain("n'est pas un critère");
    // Neighbouring tech roles accepted, the others stay Faible.
    expect(prompt).toContain("impose Faible");
    expect(prompt).toContain("Métiers voisins");
    expect(prompt).not.toContain("MOA, chef de projet, product owner, consultant, data");
  });
});

describe("claude engine", () => {
  test("fit runs on FIT_MODEL through CLAUDE_BIN when JOB_AGENT_ENGINE=claude", async () => {
    const { claudeCommand, agentCommand } = await import("./agent.ts");
    const cmd = claudeCommand("fit", "Évalue");
    expect(cmd[0]).toBe("claude");
    expect(cmd).toContain("haiku");
    expect(claudeCommand("apply", "x")).toContain("sonnet");
    expect(agentCommand("fit", "x")[0]).toBe("hermes");
    process.env.JOB_AGENT_ENGINE = "claude";
    expect(agentCommand("fit", "x")[0]).toBe("claude");
    delete process.env.JOB_AGENT_ENGINE;
  });

  test("models and provider come from the environment", async () => {
    const { hermesCommand } = await import("./agent.ts");
    process.env.FIT_MODEL = "claude-haiku-5-5";
    process.env.HERMES_PROVIDER = "anthropic";
    const cmd = hermesCommand("fit", "x");
    expect(cmd[cmd.indexOf("-m") + 1]).toBe("claude-haiku-5-5");
    expect(cmd[cmd.indexOf("--provider") + 1]).toBe("anthropic");
    delete process.env.FIT_MODEL;
    delete process.env.HERMES_PROVIDER;
  });

  test("subscription mode strips API keys from the claude child only", async () => {
    const { agentEnv } = await import("./config.ts");
    const base = { ANTHROPIC_API_KEY: "test-key", ANTHROPIC_BASE_URL: "https://proxy.example", PATH: "/usr/bin" };
    expect(agentEnv("claude", base).ANTHROPIC_API_KEY).toBeUndefined();
    expect(agentEnv("claude", base).ANTHROPIC_BASE_URL).toBeUndefined();
    expect(agentEnv("hermes", base).ANTHROPIC_API_KEY).toBe("test-key");
  });
});
