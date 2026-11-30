// Official public search only: never retry access blocks or use session cookies.
// A block applies to this origin, not to a keyword. Suppress the other queries
// in the same cycle, while still reporting unavailable (never a healthy empty).
const ACCESS_BLOCK_COOLDOWN_MS = 15 * 60_000;
let accessBlock: { status: number; until: number } | null = null;

export async function loadApecSearch(init: RequestInit): Promise<any | null> {
  if (accessBlock && Date.now() < accessBlock.until) {
    console.warn(`[apec] search unavailable: HTTP ${accessBlock.status} (access blocked); cooldown active, no request`);
    return null;
  }
  accessBlock = null;
  try {
    const response = await fetch("https://www.apec.fr/cms/webservices/rechercheOffre", {
      ...init,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const blocked = [401, 403, 429].includes(response.status);
      if (blocked) accessBlock = { status: response.status, until: Date.now() + ACCESS_BLOCK_COOLDOWN_MS };
      console.warn(`[apec] search unavailable: HTTP ${response.status}${blocked ? " (access blocked); no retry or bypass" : ""}`);
      return null;
    }
    const data = await response.json();
    if (!Array.isArray(data?.resultats)) {
      console.warn("[apec] search unavailable: invalid response schema");
      return null;
    }
    return data;
  } catch {
    // Never log response bodies, cookies, or transport exception details.
    console.warn("[apec] search unavailable: network error, timeout or invalid JSON");
    return null;
  }
}
