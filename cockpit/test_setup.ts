// Preloaded by `bun test` (bunfig.toml) BEFORE any test file imports config.ts.
// Tests run against the fake persona in fixtures/config and a throw-away JC_DATA:
// they never read the real .env, never touch real runtime data, never need secrets.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.JC_DOTENV = "0";
process.env.JC_CONFIG = join(import.meta.dir, "fixtures", "config");
process.env.JC_DATA = mkdtempSync(join(tmpdir(), "jc-test-data-"));
process.env.TZ = "Europe/Paris";
for (const key of [
  "DISCORD_WEBHOOK_URL", "DISCORD_BOT_TOKEN", "DISCORD_AUTHORIZED_USER_ID", "DISCORD_CHANNEL_ID",
  "DISCORD_SENT_THREAD_ID", "DISCORD_MANUAL_THREAD_ID", "DISCORD_LETTER_THREAD_ID",
  "PRIM_KEY", "FT_CLIENT_ID", "FT_CLIENT_SECRET", "FRANCE_TRAVAIL_CLIENT_ID", "FRANCE_TRAVAIL_CLIENT_SECRET",
  "JOB_AGENT_ENGINE", "JOB_AGENT_MODEL", "FIT_MODEL", "LETTER_MODEL", "REVIEW_MODEL", "AI_AUTH",
  "HERMES_PROVIDER", "HERMES_BIN", "CLAUDE_BIN", "DASH_USER", "DASH_PASS", "DASHBOARD_URL",
  "BROWSER_CDP_URL", "LINKEDIN_AUTH_WATCH_STATE", "NOTIFY_CHANNELS", "DASHBOARD_URL", "REPORT_HOUR",
  "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "SLACK_WEBHOOK_URL", "NTFY_URL", "NTFY_TOKEN", "NOTIFY_WEBHOOK_URL",
  "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "NOTIFY_EMAIL_TO",
]) delete process.env[key];
