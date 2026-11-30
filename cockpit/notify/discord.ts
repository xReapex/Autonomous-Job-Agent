// Discord channel — incoming webhook (DISCORD_WEBHOOK_URL).
// `sent` and `manual` notifications go to their thread when DISCORD_SENT_THREAD_ID /
// DISCORD_MANUAL_THREAD_ID are set. Interactive features (buttons, paginated report,
// replies) live in ../discord_bot.ts and need DISCORD_BOT_TOKEN as well.
import { ChannelError, chunkText, type Channel, type ChannelContext, type Notification } from "./types.ts";

const MAX = 1900; // content limit is 2000

export function discordPayloads(n: Notification): Array<{ content?: string; embeds?: unknown[] }> {
  if (n.discord?.length) return n.discord;
  const links = (n.links || []).map((l) => `[${l.label}](${l.url})`).join(" · ");
  const body = [`**${n.title}**`, n.text, n.url ? n.url : "", links].filter(Boolean).join("\n");
  return chunkText(body, MAX).map((content) => ({ content }));
}

export function discordWebhookUrl(n: Notification, env: ChannelContext["env"]): string {
  const base = env.DISCORD_WEBHOOK_URL || "";
  const thread = n.kind === "sent" ? env.DISCORD_SENT_THREAD_ID : n.kind === "manual" ? env.DISCORD_MANUAL_THREAD_ID : "";
  if (!thread) return base;
  return `${base}${base.includes("?") ? "&" : "?"}thread_id=${encodeURIComponent(thread)}`;
}

async function post(url: string, payload: unknown, ctx: ChannelContext): Promise<void> {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
  let res = await ctx.fetch(url, init);
  if (res.status === 429) {
    const info = await res.json().catch(() => ({} as any)) as { retry_after?: number };
    await new Promise((r) => setTimeout(r, Math.min(5000, Math.round((info.retry_after || 1) * 1000))));
    res = await ctx.fetch(url, init);
  }
  if (!res.ok) throw new ChannelError(`Discord HTTP ${res.status}`);
}

export const discord: Channel = {
  name: "discord",
  required: ["DISCORD_WEBHOOK_URL"],
  async send(n, ctx) {
    const url = discordWebhookUrl(n, ctx.env);
    const payloads = discordPayloads(n);
    for (const [i, p] of payloads.entries()) {
      if (i) await new Promise((r) => setTimeout(r, 400)); // stay under the webhook rate limit
      await post(url, p, ctx);
    }
  },
};
