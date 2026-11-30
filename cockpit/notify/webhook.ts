// Generic webhook channel — NOTIFY_WEBHOOK_URL receives
//   POST application/json {"kind","title","text","url","offer"?, "links"?}
// to plug n8n, Zapier, Home Assistant, Matrix bridges…
import { ChannelError, type Channel, type Notification } from "./types.ts";

export function webhookBody(n: Notification): Record<string, unknown> {
  return {
    kind: n.kind, title: n.title, text: n.text, url: n.url || "",
    ...(n.offer ? { offer: n.offer } : {}),
    ...(n.links?.length ? { links: n.links } : {}),
  };
}

export const webhook: Channel = {
  name: "webhook",
  required: ["NOTIFY_WEBHOOK_URL"],
  async send(n, ctx) {
    const res = await ctx.fetch(ctx.env.NOTIFY_WEBHOOK_URL!, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(webhookBody(n)),
    });
    if (!res.ok) throw new ChannelError(`webhook HTTP ${res.status}`);
  },
};
