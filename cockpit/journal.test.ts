// Le journal des tentatives est écrit par deux mains : l'ancien workflow n8n, qui
// datait en millisecondes epoch, et l'agent, qui peut écrire en ISO-8601.
//
// Le type déclaré dit `at: number`, et le lecteur le croyait sur parole. Une chaîne
// traversait donc jusqu'à l'arithmétique des plafonds : `now - "2030-01-15T…"` vaut
// NaN, `NaN < HEURE` vaut false, et l'envoi disparaissait du compteur horaire. Le
// garde-fou ne plantait pas : il sous-comptait, en silence, un envoi bien réel.
//
//   bun test cockpit/journal.test.ts

import { test, expect } from "bun:test";
import { normaliserJournal } from "./journal.ts";

const HEURE = 3600_000;

test("un horodatage ISO au journal compte dans le plafond horaire comme un epoch", () => {
  const now = Date.UTC(2030, 0, 15, 9, 19, 32);
  const brut = [
    // L'envoi de l'agent : ISO-8601 avec fuseau, 17 min avant `now`.
    JSON.stringify({ at: "2030-01-15T10:02:27+01:00", url: "u-iso", status: "POSTULE", dryRun: false }),
    // Les lignes n8n historiques : epoch ms.
    JSON.stringify({ at: now - 30 * 60_000, url: "u-num", status: "POSTULE", dryRun: false }),
    JSON.stringify({ at: now - 5 * HEURE, url: "u-vieux", status: "POSTULE", dryRun: false }),
    "{ceci n'est pas du JSON",
  ].join("\n");

  const journal = normaliserJournal(brut);

  // La ligne illisible est jetée, les trois autres restent.
  expect(journal).toHaveLength(3);
  // Au sortir du lecteur, plus aucune chaîne : l'arithmétique en aval est sûre.
  for (const t of journal) expect(Number.isFinite(t.at)).toBe(true);
  expect(journal[0].at).toBe(Date.UTC(2030, 0, 15, 9, 2, 27));

  // Le vrai dégât : le compteur horaire qui autorise — ou non — un envoi de plus.
  const envois = journal.filter((t) => t.status === "POSTULE" && !t.dryRun);
  expect(envois.filter((t) => now - t.at < HEURE).length).toBe(2);
});
