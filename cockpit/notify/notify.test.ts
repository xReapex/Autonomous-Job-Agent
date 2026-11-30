// Notification dispatcher and channel formatting. No network: fetch is mocked and the
// SMTP test talks to an in-process server on 127.0.0.1.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import {
  notify, enabledChannels, configuredChannels, missingConfig, resolveAlert, redact, actionUrl, delivered,
  type Notification,
} from "./index.ts";
import { toTelegramHtml, toSlack, toPlain, chunkText } from "./types.ts";
import { telegramMessages } from "./telegram.ts";
import { ntfyRequest } from "./ntfy.ts";
import { discordWebhookUrl, discordPayloads } from "./discord.ts";
import { buildEmail, encodeHeader, smtpSend } from "./email.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "jc-notify-"));

const ENV = {
  NOTIFY_CHANNELS: "discord, telegram,slack,ntfy,webhook,bogus",
  DISCORD_WEBHOOK_URL: "https://discord.test/api/webhooks/1/abcdefsecret",
  TELEGRAM_BOT_TOKEN: "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  TELEGRAM_CHAT_ID: "42",
  SLACK_WEBHOOK_URL: "https://hooks.slack.test/services/T/B/slacksecret",
  NTFY_URL: "https://ntfy.test/job-alerts",
  NTFY_TOKEN: "tk_ntfysecret",
  NOTIFY_WEBHOOK_URL: "https://hooks.example.test/jc",
};

const sample: Notification = {
  kind: "manual",
  title: "Offre à finir à la main",
  text: "**Acme — Développeur <PHP>**\n[Voir l'annonce](https://jobs.example.test/1) & co",
  url: "https://cockpit.example.test/",
  links: [{ label: "✅ Postulé", url: "https://cockpit.example.test/a/done/x1" }, { label: "local", url: "/relative" }],
  offer: { id: "x1", title: "Développeur PHP", company: "Acme" },
};

function recorder(fail: (url: string) => number | null = () => null) {
  const calls: Array<{ url: string; init: any; body: any }> = [];
  const fetch = async (url: string, init: any = {}) => {
    let body: any = init.body;
    try { body = JSON.parse(init.body); } catch { /* raw */ }
    calls.push({ url, init, body });
    const status = fail(url) ?? 200;
    return new Response(status === 200 ? "{}" : "boom", { status });
  };
  return { calls, fetch };
}

describe("channel selection", () => {
  test("NOTIFY_CHANNELS: known names only, order kept, duplicates removed", () => {
    expect(enabledChannels({ NOTIFY_CHANNELS: "slack, discord,slack,matrix" })).toEqual(["slack", "discord"]);
    expect(enabledChannels({})).toEqual([]);
  });
  test("configured = enabled and every required variable set", () => {
    expect(configuredChannels({ NOTIFY_CHANNELS: "telegram,ntfy", TELEGRAM_BOT_TOKEN: "x", NTFY_URL: "https://n/t" })).toEqual(["ntfy"]);
    expect(missingConfig({ NOTIFY_CHANNELS: "telegram,email" })).toEqual({
      telegram: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"], email: ["SMTP_HOST", "SMTP_FROM", "NOTIFY_EMAIL_TO"],
    });
  });
});

describe("dispatcher", () => {
  test("no channel configured: nothing is sent", async () => {
    const r = recorder();
    expect(await notify(sample, { env: {}, fetch: r.fetch })).toEqual([]);
    expect(r.calls.length).toBe(0);
  });

  test("every enabled channel receives the notification in its own format", async () => {
    const dir = tmp();
    const r = recorder();
    const res = await notify(sample, { env: { ...ENV, DISCORD_MANUAL_THREAD_ID: "777" }, fetch: r.fetch, errorLog: join(dir, "e.log"), alertState: join(dir, "a.json") });
    expect(res.map((x) => x.channel)).toEqual(["discord", "telegram", "slack", "ntfy", "webhook"]);
    expect(res.every((x) => x.ok)).toBe(true);

    const by = (prefix: string) => r.calls.filter((c) => c.url.startsWith(prefix));
    const d = by("https://discord.test/")[0];
    expect(d.url).toContain("thread_id=777");
    expect(d.body.content).toContain("**Offre à finir à la main**");

    const t = by("https://api.telegram.org/")[0];
    expect(t.url).toBe(`https://api.telegram.org/bot${ENV.TELEGRAM_BOT_TOKEN}/sendMessage`);
    expect(t.body.parse_mode).toBe("HTML");
    expect(t.body.text).toContain("&lt;PHP&gt;");
    expect(t.body.text).toContain('<a href="https://jobs.example.test/1">');
    // Only absolute http(s) links become buttons.
    expect(t.body.reply_markup.inline_keyboard.flat().map((b: any) => b.url))
      .toEqual(["https://cockpit.example.test/", "https://cockpit.example.test/a/done/x1"]);

    const s = by("https://hooks.slack.test/")[0];
    expect(s.body.text).toContain("<https://jobs.example.test/1|Voir l'annonce>");
    expect(s.body.text).toContain("&amp; co");

    const n = by("https://ntfy.test")[0];
    expect(n.url).toBe("https://ntfy.test");
    expect(n.body.topic).toBe("job-alerts");
    expect(n.init.headers.authorization).toBe("Bearer tk_ntfysecret");
    expect(n.body.click).toBe("https://cockpit.example.test/");

    const w = by("https://hooks.example.test/")[0];
    expect(w.body).toMatchObject({ kind: "manual", title: sample.title, text: sample.text, url: sample.url, offer: { id: "x1" } });
  });

  test("a failing channel never blocks the others and is logged without secrets", async () => {
    const dir = tmp();
    const log = join(dir, "notify-errors.log");
    const r = recorder((url) => (url.includes("slack") ? 500 : null));
    const throwing = async (url: string, init?: any) => {
      if (url.includes("telegram")) throw new Error(`connect failed ${url}`);
      return r.fetch(url, init);
    };
    const res = await notify(sample, { env: ENV, fetch: throwing as any, errorLog: log, alertState: join(dir, "a.json") });
    const ok = Object.fromEntries(res.map((x) => [x.channel, x.ok]));
    expect(ok).toEqual({ discord: true, telegram: false, slack: false, ntfy: true, webhook: true });
    expect(delivered(res)).toBe(true);
    const text = readFileSync(log, "utf8");
    expect(text).toContain("\tslack\tmanual\tSlack HTTP 500");
    expect(text).toContain("\ttelegram\tmanual\t");
    expect(text).not.toContain(ENV.TELEGRAM_BOT_TOKEN);
    expect(text).toContain("<TELEGRAM_BOT_TOKEN>");
  });

  test("an enabled but incomplete channel is reported, the others still go out", async () => {
    const dir = tmp();
    const r = recorder();
    const res = await notify(sample, { env: { NOTIFY_CHANNELS: "email,webhook", NOTIFY_WEBHOOK_URL: ENV.NOTIFY_WEBHOOK_URL }, fetch: r.fetch, errorLog: join(dir, "e.log"), alertState: join(dir, "a.json") });
    expect(res).toEqual([
      { channel: "email", ok: false, error: "configuration manquante : SMTP_HOST, SMTP_FROM, NOTIFY_EMAIL_TO" },
      { channel: "webhook", ok: true },
    ]);
  });

  test("skip leaves a channel out (Discord delivered by the interactive bot)", async () => {
    const dir = tmp();
    const r = recorder();
    const res = await notify({ ...sample, kind: "report" }, { env: ENV, fetch: r.fetch, skip: ["discord"], errorLog: join(dir, "e.log"), alertState: join(dir, "a.json") });
    expect(res.map((x) => x.channel)).not.toContain("discord");
    expect(r.calls.some((c) => c.url.includes("discord"))).toBe(false);
  });

  test("alerts: one message per incident until it is resolved", async () => {
    const dir = tmp();
    const opts = { env: { NOTIFY_CHANNELS: "webhook", NOTIFY_WEBHOOK_URL: ENV.NOTIFY_WEBHOOK_URL }, errorLog: join(dir, "e.log"), alertState: join(dir, "alerts.json") };
    const r = recorder();
    const alert: Notification = { kind: "alert", title: "Évaluation en panne", text: "quota", dedupKey: "fit-down" };
    await notify(alert, { ...opts, fetch: r.fetch });
    const second = await notify(alert, { ...opts, fetch: r.fetch });
    expect(r.calls.length).toBe(1);
    expect(second[0].skipped).toBe(true);
    resolveAlert("fit-down", opts);
    await notify(alert, { ...opts, fetch: r.fetch });
    expect(r.calls.length).toBe(2);
    expect(existsSync(opts.errorLog)).toBe(false);
  });
});

describe("formatting", () => {
  test("markdown subset per channel", () => {
    const md = "**Bold** <x> [lien](https://a.test/?q=1&b=2)";
    expect(toTelegramHtml(md)).toBe('<b>Bold</b> &lt;x&gt; <a href="https://a.test/?q=1&amp;b=2">lien</a>');
    expect(toSlack(md)).toBe("*Bold* &lt;x&gt; <https://a.test/?q=1&b=2|lien>");
    expect(toPlain(md)).toBe("Bold <x> lien (https://a.test/?q=1&b=2)");
  });
  test("long texts are split on line boundaries", () => {
    const text = Array.from({ length: 50 }, (_, i) => `ligne ${i} ${"x".repeat(80)}`).join("\n");
    const chunks = chunkText(text, 1000);
    expect(chunks.length).toBeGreaterThan(4);
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);
    expect(chunks.join("\n")).toBe(text);
    expect(telegramMessages({ ...sample, text }, "1").length).toBe(2);
  });
  test("discord: rich payload override, thread only for sent/manual", () => {
    expect(discordPayloads({ ...sample, discord: [{ content: "riche", embeds: [] }] })).toEqual([{ content: "riche", embeds: [] }]);
    const env = { DISCORD_WEBHOOK_URL: "https://d.test/w", DISCORD_SENT_THREAD_ID: "9" };
    expect(discordWebhookUrl({ ...sample, kind: "sent" }, env)).toBe("https://d.test/w?thread_id=9");
    expect(discordWebhookUrl({ ...sample, kind: "report" }, env)).toBe("https://d.test/w");
  });
  test("ntfy: topic must be present", () => {
    expect(() => ntfyRequest(sample, "https://ntfy.test/")).toThrow();
    expect(ntfyRequest(sample, "https://push.example.test/sub/topic").url).toBe("https://push.example.test/sub");
  });
  test("redaction and action links", () => {
    expect(redact("x https://hooks.slack.test/services/T/B/slacksecret y", ENV)).toBe("x <SLACK_WEBHOOK_URL> y");
    expect(redact("GET /bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ012/x", {})).toBe("GET /bot<TOKEN>/x");
    expect(actionUrl("discard", "radar:a b", "https://c.test")).toBe("https://c.test/a/discard/radar%3Aa%20b");
    expect(actionUrl("done", "x", "")).toBe("");
  });
});

describe("email", () => {
  test("MIME message: encoded subject, text and html parts", () => {
    const raw = buildEmail(sample, "Job Cockpit <bot@example.test>", ["alex.martin@example.com"], new Date("2030-12-02T08:00:00Z"));
    expect(raw).toContain(`Subject: ${encodeHeader(sample.title)}`);
    expect(encodeHeader("plain ascii")).toBe("plain ascii");
    const parts = raw.split(/\r\n\r\n/);
    const plain = Buffer.from(parts[2].split("\r\n--")[0].replace(/\r\n/g, ""), "base64").toString("utf8");
    expect(plain).toContain("Voir l'annonce (https://jobs.example.test/1)");
    expect(plain).toContain("✅ Postulé : https://cockpit.example.test/a/done/x1");
  });

  test("SMTP conversation with a local fake server (AUTH over localhost only)", async () => {
    const received: string[] = [];
    const server = createServer((sock) => {
      sock.setEncoding("utf8");
      let inData = false, buf = "";
      sock.write("220 fake ESMTP\r\n");
      sock.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\r\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          received.push(line);
          if (inData) { if (line === ".") { inData = false; sock.write("250 queued\r\n"); } continue; }
          if (/^EHLO/.test(line)) sock.write("250-fake\r\n250 AUTH PLAIN LOGIN\r\n");
          else if (/^AUTH PLAIN/.test(line)) sock.write("235 ok\r\n");
          else if (/^(MAIL|RCPT)/.test(line)) sock.write("250 ok\r\n");
          else if (line === "DATA") { inData = true; sock.write("354 go\r\n"); }
          else if (line === "QUIT") { sock.write("221 bye\r\n"); sock.end(); }
          else sock.write("500 ?\r\n");
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as any).port;
    try {
      await smtpSend({ host: "127.0.0.1", port, user: "u", pass: "p", from: "bot@example.test", to: ["alex.martin@example.com"], timeoutMs: 5000 },
        buildEmail(sample, "bot@example.test", ["alex.martin@example.com"]));
    } finally { server.close(); }
    expect(received).toContain(`AUTH PLAIN ${Buffer.from("\0u\0p").toString("base64")}`);
    expect(received).toContain("MAIL FROM:<bot@example.test>");
    expect(received).toContain("RCPT TO:<alex.martin@example.com>");
    expect(received.some((l) => l.startsWith("Subject: =?UTF-8?B?"))).toBe(true);
  });

  test("credentials are refused over a clear connection to a remote host", async () => {
    const { PassThrough } = await import("node:stream");
    const fake = new PassThrough() as any;
    fake.setEncoding = () => fake;
    fake.end = () => {};
    const written: string[] = [];
    fake.write = (s: string) => { written.push(s); if (/^EHLO/.test(s)) setTimeout(() => fake.emit("data", "250-x\r\n250 AUTH PLAIN\r\n"), 1); return true; };
    setTimeout(() => fake.emit("data", "220 hi\r\n"), 1);
    await expect(smtpSend({ host: "smtp.example.test", port: 25, user: "u", pass: "p", from: "a@b.test", to: ["c@d.test"], connect: () => fake, timeoutMs: 2000 }, "x"))
      .rejects.toThrow(/STARTTLS/);
    expect(written.some((l) => l.startsWith("AUTH"))).toBe(false);
  });
});
