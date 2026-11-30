// Email channel — minimal SMTP client, no dependency.
//   SMTP_HOST, SMTP_PORT (465 = implicit TLS; anything else = STARTTLS when offered),
//   SMTP_USER, SMTP_PASS (optional: no AUTH when empty), SMTP_FROM, NOTIFY_EMAIL_TO
//   (comma-separated recipients).
// Credentials are never sent over a clear connection, except to localhost (relays such
// as a local Postfix, and the test server).
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { hostname } from "node:os";
import { ChannelError, escapeHtml, toPlain, type Channel, type Notification } from "./types.ts";

export interface SmtpOptions {
  host: string; port: number; user?: string; pass?: string;
  from: string; to: string[];
  /** test hook: open the raw socket */
  connect?: (host: string, port: number, tls: boolean) => Socket | TLSSocket;
  timeoutMs?: number;
}

const isLocal = (h: string) => /^(localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(h);
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const wrap76 = (s: string) => s.replace(/(.{76})/g, "$1\r\n");
/** RFC 2047 encoded word when the header is not plain ASCII. */
export const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const addr = (s: string) => (/<([^>]+)>/.exec(s)?.[1] || s).trim();

export function buildEmail(n: Notification, from: string, to: string[], date = new Date()): string {
  const plain = [toPlain(n.text), n.url ? `\n${n.url}` : "", ...(n.links || []).map((l) => `${l.label} : ${l.url}`)]
    .filter(Boolean).join("\n");
  const linksHtml = (n.links || []).map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`).join(" · ");
  const bodyHtml = escapeHtml(n.text)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/\n/g, "<br>\n");
  const html = `<!doctype html><html><body style="font-family:sans-serif"><h3>${escapeHtml(n.title)}</h3><p>${bodyHtml}</p>`
    + `${n.url ? `<p><a href="${escapeHtml(n.url)}">${escapeHtml(n.url)}</a></p>` : ""}${linksHtml ? `<p>${linksHtml}</p>` : ""}</body></html>`;
  const boundary = `jc-${date.getTime().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const domain = addr(from).split("@")[1] || "localhost";
  return [
    `From: ${from}`,
    `To: ${to.join(", ")}`,
    `Subject: ${encodeHeader(n.title)}`,
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${date.getTime()}.${Math.random().toString(36).slice(2)}@${domain}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(plain)),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(html)),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

/** Line-oriented SMTP conversation over a (possibly upgraded) socket. */
class Conversation {
  private buf = "";
  private waiters: Array<() => void> = [];
  private closed: Error | null = null;
  constructor(public sock: Socket | TLSSocket, private timeoutMs: number) { this.attach(sock); }
  attach(sock: Socket | TLSSocket) {
    this.sock = sock;
    sock.setEncoding("utf8");
    sock.on("data", (d: string) => { this.buf += d; this.wake(); });
    sock.on("error", (e: Error) => { this.closed = e; this.wake(); });
    sock.on("close", () => { this.closed ??= new ChannelError("SMTP: connexion fermée"); this.wake(); });
  }
  private wake() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
  /** Read one complete (possibly multi-line) reply. */
  async reply(): Promise<{ code: number; lines: string[] }> {
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      const lines = this.buf.split("\r\n");
      const done = lines.findIndex((l) => /^\d{3} /.test(l) || /^\d{3}$/.test(l));
      if (done >= 0) {
        const block = lines.slice(0, done + 1);
        this.buf = lines.slice(done + 1).join("\r\n");
        return { code: Number(block[done].slice(0, 3)), lines: block.map((l) => l.slice(4)) };
      }
      if (this.closed) throw this.closed;
      if (Date.now() > deadline) throw new ChannelError("SMTP: délai dépassé");
      await new Promise<void>((r) => { this.waiters.push(r); setTimeout(r, 200); });
    }
  }
  async cmd(line: string, expect: number[], label = line.split(" ")[0]): Promise<string[]> {
    this.sock.write(line + "\r\n");
    const r = await this.reply();
    if (!expect.includes(r.code)) throw new ChannelError(`SMTP ${label} → ${r.code} ${r.lines.join(" ").slice(0, 200)}`);
    return r.lines;
  }
}

function defaultConnect(host: string, port: number, tls: boolean): Socket | TLSSocket {
  return tls ? tlsConnect({ host, port, servername: host }) : netConnect({ host, port });
}

export async function smtpSend(opts: SmtpOptions, message: string): Promise<void> {
  const open = opts.connect || defaultConnect;
  const implicitTls = opts.port === 465;
  const c = new Conversation(open(opts.host, opts.port, implicitTls), opts.timeoutMs ?? 20000);
  const helo = hostname() || "localhost";
  try {
    const greet = await c.reply();
    if (greet.code !== 220) throw new ChannelError(`SMTP accueil ${greet.code}`);
    let caps = await c.cmd(`EHLO ${helo}`, [250]);
    let secure = implicitTls;
    if (!secure && caps.some((l) => /^STARTTLS\b/i.test(l))) {
      await c.cmd("STARTTLS", [220]);
      const upgraded = tlsConnect({ socket: c.sock as Socket, servername: opts.host });
      await new Promise<void>((res, rej) => { upgraded.once("secureConnect", () => res()); upgraded.once("error", rej); });
      c.attach(upgraded);
      secure = true;
      caps = await c.cmd(`EHLO ${helo}`, [250]);
    }
    if (opts.user) {
      if (!secure && !isLocal(opts.host)) throw new ChannelError("SMTP: le serveur ne propose pas STARTTLS, identifiants non envoyés");
      const auth = caps.find((l) => /^AUTH\b/i.test(l)) || "";
      if (/\bPLAIN\b/i.test(auth) || !/\bLOGIN\b/i.test(auth)) {
        await c.cmd(`AUTH PLAIN ${b64(`\0${opts.user}\0${opts.pass || ""}`)}`, [235], "AUTH");
      } else {
        await c.cmd("AUTH LOGIN", [334], "AUTH");
        await c.cmd(b64(opts.user), [334], "AUTH");
        await c.cmd(b64(opts.pass || ""), [235], "AUTH");
      }
    }
    await c.cmd(`MAIL FROM:<${addr(opts.from)}>`, [250]);
    for (const rcpt of opts.to) await c.cmd(`RCPT TO:<${addr(rcpt)}>`, [250, 251]);
    await c.cmd("DATA", [354]);
    // Dot-stuffing (our bodies are base64, headers never start with "." — kept for safety).
    const data = message.replace(/\r\n\./g, "\r\n..");
    await c.cmd(`${data}\r\n.`, [250], "DATA(body)");
    try { await c.cmd("QUIT", [221]); } catch { /* the message is accepted already */ }
  } finally {
    try { c.sock.end(); } catch { /* */ }
  }
}

export const email: Channel = {
  name: "email",
  required: ["SMTP_HOST", "SMTP_FROM", "NOTIFY_EMAIL_TO"],
  async send(n, ctx) {
    const e = ctx.env;
    const to = (e.NOTIFY_EMAIL_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
    const port = Number(e.SMTP_PORT || 587);
    if (!Number.isInteger(port) || port <= 0) throw new ChannelError("SMTP_PORT invalide");
    await smtpSend({ host: e.SMTP_HOST!, port, user: e.SMTP_USER || "", pass: e.SMTP_PASS || "", from: e.SMTP_FROM!, to },
      buildEmail(n, e.SMTP_FROM!, to));
  },
};
