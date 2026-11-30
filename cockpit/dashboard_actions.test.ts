import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

const html = await Bun.file(new URL("./public/index.html", import.meta.url)).text();
const cardCode = html.slice(html.indexOf("const BLOCAGE_DIT ="), html.indexOf("function visibles(list)"));
const decisionCode = html.slice(html.indexOf("const supprimer = (liste, i, btn) => decider"), html.indexOf("let tid = null;", html.indexOf("const supprimer = (liste, i, btn) => decider")));

test("pending and blocked dashboard cards expose their source list, sent history does not", () => {
  const context: any = { ICON: { trash: "TRASH", check: "CHECK" }, esc: String, chipTrajet: () => "" };
  runInNewContext(cardCode, context);
  const offer = { title: "Dev Symfony", company: "Example" };
  expect(context.carte(offer, 0, false)).toContain('data-supprimer="0"');
  expect(context.carte(offer, 0, false)).toContain("TRASHSupprimer");
  expect(context.carte(offer, 0, false)).toContain('data-postule="0"');
  expect(context.carte({ ...offer, blocage: "blocked" }, 0, false, "bloquees")).toContain('data-liste="bloquees"');
  expect(context.carte(offer, -1, true)).not.toContain("data-supprimer");
});

for (const status of ["postulé", "abandonné"]) {
  test(`dashboard ${status} persists its exact decision before removing the card`, async () => {
    const calls: any[] = [];
    const offer = { title: "Dev Symfony", company: "Example", offreUrl: "https://example.org/jobs/1" };
    const context: any = {
      data: { aFaire: [offer], bloquees: [] }, empreinte: "", rendre: () => {}, window: {}, toast: () => {},
      fetch: async (url: string, options: any) => { calls.push([url, JSON.parse(options.body)]); return { ok: true }; },
    };
    runInNewContext(decisionCode, context);
    await context.decider("aFaire", 0, { disabled: false }, status);
    expect(calls).toEqual([["/api/suivi/statut", { url: offer.offreUrl, company: offer.company, title: offer.title, status }]]);
    expect(context.data.aFaire).toHaveLength(0);
  });
}

test("a failed dashboard decision leaves the pending offer visible", async () => {
  const context: any = {
    data: { aFaire: [{ offreUrl: "https://example.org/jobs/1" }], bloquees: [] }, toast: () => {},
    fetch: async () => ({ ok: false }),
  };
  runInNewContext(decisionCode, context);
  const button = { disabled: false };
  await context.decider("aFaire", 0, button, "abandonné");
  expect(context.data.aFaire).toHaveLength(1);
  expect(button.disabled).toBe(false);
});
