// Lecture du journal des tentatives de candidature ($JC_DATA/applications.jsonl).
// (Extrait de l'ancien tableau « pilote », non porté : il dépendait d'un pipeline n8n retiré.)

export interface Tentative {
  at: number;
  url: string;
  title: string;
  company: string;
  status: string;
  dryRun: boolean;
  report: string;
  lettre?: string;
  appliedUrl?: string;
}

// Le journal a eu deux auteurs et deux formats de date : des millisecondes epoch et de
// l'ISO-8601 (l'agent). Le lecteur les ramène tous les deux à un nombre, ICI, à la
// frontière — c'est le seul endroit où on peut encore le faire sans que la suite ait à
// s'en soucier. Une date illisible vaut 0 : la tentative reste visible, mais ne peut
// plus prétendre être récente.
export function horodatageMs(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const t = Date.parse(String(v ?? ""));
  return Number.isNaN(t) ? 0 : t;
}

export function normaliserJournal(brut: string): Tentative[] {
  return brut
    .split("\n")
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l) as Tentative; } catch { return null; } })
    .filter((x): x is Tentative => x !== null)
    .map((t) => ({ ...t, at: horodatageMs(t.at) }));
}
