// Manual smoke test of every board (network!): bun cockpit/test_sources.ts "<query>"
// Prints raw/in-zone counts and three sample cards per source. Read-only.
import { SOURCES, inZone, sourceSelected } from "./sources.ts";
import { candidate } from "./config.ts";

const query = process.argv[2] || candidate.search.queries[0] || candidate.headline || "développeur";
for (const s of SOURCES) {
  if (!s.enabled() || !sourceSelected(s.name)) { console.log(`\n### ${s.name}: DISABLED (config/creds)`); continue; }
  const t0 = Date.now();
  let cards: any[] = [];
  try { cards = await s.search(query); } catch (e) { console.log(`\n### ${s.name}: THREW`, (e as Error).message); continue; }
  const zone = cards.filter((c) => inZone(c.location));
  console.log(`\n### ${s.name}: ${cards.length} brut, ${zone.length} dans la zone, ${Date.now() - t0}ms`);
  for (const c of zone.slice(0, 3)) {
    console.log(`  - [${c.id}] ${c.title} | ${c.company || "?"} | ${c.location || "?"} | desc=${(c.description || "").length}`);
    console.log(`    ${c.url}`);
  }
}
process.exit(0);
