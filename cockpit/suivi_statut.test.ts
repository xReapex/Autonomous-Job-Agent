import { expect, test } from "bun:test";
import { changerStatut, lignesDepuis, parseCsv, serialiserSuivi, synchroniserEnvoisJournal, type Ligne } from "./suivi.ts";

test("dashboard manual confirmation survives refresh and MANUEL journal reconciliation", () => {
  const l = { ...ligne("à postuler"), source: "https://example.org/job/1" };
  changerStatut(l, "postulé", "2030-11-05");
  const rows = lignesDepuis(parseCsv(serialiserSuivi([l])));
  synchroniserEnvoisJournal(rows, [{ url: l.source, status: "MANUEL", dryRun: false }]);
  expect(rows[0].status).toBe("postulé");
  expect(rows[0].application_proof).toBe("confirmation-manuelle");
  expect(rows[0].applied_at).toBe("2030-11-05");
});

test("any durable submission proof survives an older site-block event", () => {
  const l = {
    ...ligne("postulé", "2030-10-17T00:48:28Z"),
    source: "https://jobs.example/board/2001",
    application_proof: "HTTP 200 et confirmation visible sur le formulaire employeur",
  };
  synchroniserEnvoisJournal([l], [{ url: l.source, status: "BLOQUE", dryRun: false }]);
  expect(l).toMatchObject({ status: "postulé", applied_at: "2030-10-17T00:48:28Z" });
});

const ligne = (status: string, applied_at = "") => ({ status, applied_at, updated_at: "" } as Ligne);

test("écarter une offre à postuler ne la compte pas comme envoyée", () => {
  const l = ligne("à postuler");
  expect(changerStatut(l, "abandonné", "2030-11-04")).toBe("à postuler");
  expect(l).toMatchObject({ status: "abandonné", applied_at: "", updated_at: "2030-11-04" });
});

test("un vrai envoi date la candidature", () => {
  const l = ligne("à postuler");
  changerStatut(l, "postulé", "2030-11-04");
  expect(l.applied_at).toBe("2030-11-04");
});

test("abandonner plus tard conserve la date d'un envoi réel", () => {
  const l = ligne("postulé", "2030-11-01");
  changerStatut(l, "abandonné", "2030-11-04");
  expect(l.applied_at).toBe("2030-11-01");
});

test("later status changes retain historical manual submission proof", () => {
  const l = ligne("à postuler");
  changerStatut(l, "postulé", "2030-11-05");
  changerStatut(l, "abandonné", "2030-11-05");
  expect(l.application_proof).toBe("confirmation-manuelle");
  expect(l.applied_at).toBe("2030-11-05");
  changerStatut(l, "à postuler", "2030-11-05");
  expect(l.application_proof).toBe("confirmation-manuelle");
});

test("annuler remet proprement l'offre à postuler", () => {
  const l = ligne("postulé", "2030-11-04");
  changerStatut(l, "à postuler", "2030-11-04");
  expect(l.applied_at).toBe("");
});
