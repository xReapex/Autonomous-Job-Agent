// Validate the user's config/ and dry-run the filters on sample job titles.
// Used by the onboarding agent after it writes the profile, and by humans after an edit.
//
//   bun scripts/check_config.ts                         # validate everything
//   bun scripts/check_config.ts "Développeur React" "Data engineer Python" ...
//                                                       # + show what the radar would do with these titles
// Exit code 1 when something blocks (invalid JSON/regex, missing file, placeholders left).
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const { JC_CONFIG, ConfigError, normalizeCandidate } = await import("../cockpit/config.ts").catch((e) => {
  console.error(`FAIL config: ${e?.message || e}`); process.exit(1);
}) as any;

let fails = 0;
const ok = (m: string) => console.log(`OK   ${m}`);
const warn = (m: string) => console.log(`WARN ${m}`);
const fail = (m: string) => { console.log(`FAIL ${m}`); fails++; };

// 1. candidate.json: present, valid JSON, valid types and regexes, not the example persona.
const candPath = join(JC_CONFIG, "candidate.json");
let cand: any = null;
if (!existsSync(candPath)) fail(`config/candidate.json missing`);
else {
  try {
    cand = normalizeCandidate(JSON.parse(readFileSync(candPath, "utf8")), candPath);
    ok("candidate.json valid");
  } catch (e: any) { fail(`candidate.json: ${e?.message || e}`); }
}
if (cand) {
  if (/example\.com$/i.test(cand.email || "")) warn("candidate.json still uses the example persona's e-mail");
  if (!cand.name) fail("candidate.json: name is empty");
  if (!cand.search?.queries?.length) fail("candidate.json: search.queries is empty (the radar would search nothing)");
  if (!cand.search?.strongKeywords?.length) warn("candidate.json: search.strongKeywords empty (no stack pre-filter)");
  if (!cand.salaryFloorEur) warn("candidate.json: salaryFloorEur is 0");
  const s = cand.search || {};
  console.log(`     zone: ${s.regionName || "(no zone filter)"} · commute ${s.commuteProvider} ≤ ${s.maxCommuteMinutes} min · remote anywhere: ${s.fullRemoteAnywhereInFrance}`);
  console.log(`     ${s.queries?.length || 0} queries · contracts: ${Object.entries(s.contracts || {}).filter(([, v]) => v).map(([k]) => k).join(", ")}`);
  console.log(`     sources: ${(cand.sources?.enabled || []).join(", ") || "(all)"}`);
}

// 2. Markdown files: present, no <placeholder> left.
for (const f of ["criteria.md", "profile_facts.md"]) {
  const p = join(JC_CONFIG, f);
  if (!existsSync(p)) { fail(`config/${f} missing`); continue; }
  const text = readFileSync(p, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const left = text.match(/`?<[A-Za-z][^<>\n]{0,60}>`?/g) || [];
  left.length ? fail(`config/${f}: ${left.length} placeholder(s) left, e.g. ${left.slice(0, 3).join(" ")}`) : ok(`config/${f}`);
}

// 3. CV readable.
const cv = join(JC_CONFIG, cand?.cvPdf || "cv.pdf");
if (!existsSync(cv)) fail(`CV missing: ${cv}`);
else {
  const r = spawnSync("pdftotext", [cv, "-"], { encoding: "utf8" });
  (r.status === 0 && (r.stdout || "").trim().length > 200) ? ok(`CV readable (${cv})`) : warn(`CV ${cv} has little or no extractable text (scanned PDF?)`);
}

// 4. Optional: dry-run the radar filters on sample titles.
const titles = process.argv.slice(2);
if (titles.length && cand) {
  const { stackCandidate } = await import("../cockpit/scanner.ts");
  const { autonomousBlockReason } = await import("../cockpit/autonomous_guard.ts");
  console.log("\nSample titles (pre-filter → evaluated by the LLM or dropped; guard → reason the agent would refuse):");
  for (const t of titles) {
    const kept = stackCandidate(t, "");
    const reason = autonomousBlockReason({ title: t, minutes: 30 } as any);
    console.log(`  ${kept ? "KEEP" : "DROP"}  ${t}${reason ? `   (guard: ${reason})` : ""}`);
  }
}

console.log(fails ? `\n${fails} blocking problem(s).` : "\nConfig OK.");
process.exit(fails ? 1 : 0);
