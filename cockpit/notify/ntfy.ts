// ntfy channel — NTFY_URL = https://<server>/<topic> (e.g. https://ntfy.sh/my-job-alerts),
// optional NTFY_TOKEN (access token). Uses JSON publishing so titles stay UTF-8.
import { ChannelError, httpLinks, type Channel, type Notification } from "./types.ts";

const MAX = 3900; // ntfy truncates messages above 4096 bytes

export function ntfyRequest(n: Notification, ntfyUrl: string): { url: string; body: Record<string, unknown> } {
  const u = new URL(ntfyUrl);
  const parts = u.pathname.split("/").filter(Boolean);
  const topic = parts.pop() || "";
  if (!topic) throw new ChannelError("NTFY_URL doit se terminer par le topic (https://ntfy.sh/<topic>)");
  u.pathname = "/" + parts.join("/");
  const links = httpLinks(n);
  const message = n.text.length > MAX ? n.text.slice(0, MAX - 1) + "…" : n.text;
  return {
    url: u.toString().replace(/\/$/, ""),
    body: {
      topic, title: n.title, message, markdown: true,
      tags: [n.kind === "alert" ? "warning" : n.kind === "sent" ? "white_check_mark" : "briefcase"],
      priority: n.kind === "alert" ? 4 : 3,
      ...(links[0] ? { click: links[0].url } : {}),
      ...(links.length ? { actions: links.slice(0, 3).map((l) => ({ action: "view", label: l.label.slice(0, 40), url: l.url })) } : {}),
    },
  };
}

export const ntfy: Channel = {
  name: "ntfy",
  required: ["NTFY_URL"],
  async send(n, ctx) {
    const { url, body } = ntfyRequest(n, ctx.env.NTFY_URL!);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (ctx.env.NTFY_TOKEN) headers.authorization = `Bearer ${ctx.env.NTFY_TOKEN}`;
    const res = await ctx.fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) throw new ChannelError(`ntfy HTTP ${res.status}`);
  },
};
