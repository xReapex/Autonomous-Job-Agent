// Dashboard action links used by non-Discord notifications. Dependencies are injected:
// no tracker, report state, LLM or network is touched.
import { expect, test } from "bun:test";
import { handleActionRequest } from "./actions.ts";
import { offerActionLinks, reportNotification } from "./report.ts";

const offer = { n: 1, id: "radar:acme-dev", url: "https://jobs.example.test/acme", title: "Développeur PHP", company: "Acme", location: "Paris" };

function deps(found: any = offer) {
  const calls: string[] = [];
  return {
    calls,
    d: {
      findOffer: async (id: string) => (found && id === found.id ? found : null),
      markApplied: async (items: any[]) => { calls.push(`done:${items[0].id}`); },
      dismiss: async (items: any[]) => { calls.push(`discard:${items[0].id}`); },
      manualRow: async () => undefined,
      generateLetter: async () => { calls.push("letter"); return { pdfPath: "/tmp/lettre_acme.pdf" }; },
    },
  };
}
const req = (path: string, method = "GET") => {
  const url = new URL(`http://cockpit.test${path}`);
  return [new Request(url, { method }), url] as const;
};

test("GET only shows a confirmation page (link previews never mutate)", async () => {
  const { calls, d } = deps();
  for (const action of ["done", "discard", "prepare"]) {
    const res = await handleActionRequest(...req(`/a/${action}/${encodeURIComponent(offer.id)}`), d);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<form method="post">');
    expect(html).toContain("Acme");
  }
  expect(calls).toEqual([]);
});

test("POST performs the action", async () => {
  const { calls, d } = deps();
  expect((await handleActionRequest(...req(`/a/done/${encodeURIComponent(offer.id)}`, "POST"), d)).status).toBe(200);
  expect((await handleActionRequest(...req(`/a/discard/${encodeURIComponent(offer.id)}`, "POST"), d)).status).toBe(200);
  const prep = await handleActionRequest(...req(`/a/prepare/${encodeURIComponent(offer.id)}`, "POST"), d);
  expect(await prep.text()).toContain("/a/letter/lettre_acme.pdf");
  expect(calls).toEqual(["done:radar:acme-dev", "discard:radar:acme-dev", "letter"]);
});

test("prepare on a manual tracker row returns the ready-to-send text, no LLM", async () => {
  const { calls, d } = deps();
  d.manualRow = async () => ({ company: "Acme", role: "Développeur PHP (H/F)", source: offer.url, notes: "[MANUEL] contact rh@acme.example.test" }) as any;
  const res = await handleActionRequest(...req(`/a/prepare/${encodeURIComponent(offer.id)}`, "POST"), d);
  const html = await res.text();
  expect(html).toContain("rh@acme.example.test");
  expect(html).toContain("Candidature – Développeur PHP");
  expect(calls).toEqual([]);
});

test("unknown offer or action, escaped output", async () => {
  const { d } = deps();
  expect((await handleActionRequest(...req("/a/done/nope"), d)).status).toBe(404);
  expect((await handleActionRequest(...req(`/a/explode/${offer.id}`), d)).status).toBe(404);
  const evil = deps({ ...offer, id: "x", title: "<script>alert(1)</script>" });
  const html = await (await handleActionRequest(...req("/a/done/x"), evil.d)).text();
  expect(html).not.toContain("<script>alert");
  expect((await handleActionRequest(...req("/a/letter/..%2F..%2Fetc%2Fpasswd"), d)).status).toBe(404);
});

test("report notification carries per-offer action links to the dashboard", () => {
  expect(offerActionLinks("id1", "")).toBe("");
  const rep = { date: "2030-12-02", newCount: 1, carryCount: 0, offers: [{ ...offer, n: 1, isNew: true, uncertainLoc: false, recommendation: "✅ Actionnable" }] };
  const n = reportNotification(rep as any, "", "https://cockpit.example.test");
  expect(n.kind).toBe("report");
  expect(n.text).toContain("[✅ Postulé](https://cockpit.example.test/a/done/radar%3Aacme-dev)");
  expect(n.text).toContain("[🗑 Ignorer](https://cockpit.example.test/a/discard/radar%3Aacme-dev)");
  expect(n.text).toContain("**[Développeur PHP](https://jobs.example.test/acme)**");
  expect(n.discord?.length).toBe(1);
});
