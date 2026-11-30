// Send a notification from the command line (setup check, scripts):
//   bun cockpit/notify/cli.ts test                       # one test message to every channel
//   bun cockpit/notify/cli.ts send <kind> <title> [text] [url]
// Prints one line per channel; exit code 1 when no channel delivered.
import { notify, enabledChannels, missingConfig } from "./index.ts";
import { NOTIFY_KINDS as NOTIFY_KINDS_LIST } from "./types.ts";

const [cmd, ...args] = process.argv.slice(2);
if (!cmd || !["test", "send"].includes(cmd)) {
  console.log("usage: bun cockpit/notify/cli.ts test | send <kind> <title> [text] [url]");
  process.exit(2);
}
if (!enabledChannels().length) {
  console.log("NOTIFY_CHANNELS est vide : aucun canal activé (voir docs/cockpit.md).");
  process.exit(1);
}
for (const [ch, keys] of Object.entries(missingConfig())) console.log(`  ${ch}: variables manquantes ${keys.join(", ")}`);
const kind = (cmd === "test" ? "review" : args[0]) as any;
if (!NOTIFY_KINDS_LIST.includes(kind)) { console.log(`kind inconnu : ${kind} (${NOTIFY_KINDS_LIST.join(", ")})`); process.exit(2); }
const results = await notify(cmd === "test"
  ? { kind, title: "Job Cockpit — test de notification", text: "Si tu lis ce message, ce canal est bien configuré." }
  : { kind, title: args[1] || "Job Cockpit", text: args[2] || "", url: args[3] || undefined });
for (const r of results) console.log(`  ${r.channel}: ${r.ok ? "ok" : `ÉCHEC — ${r.error}`}`);
process.exit(results.some((r) => r.ok) ? 0 : 1);
