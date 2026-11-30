// Slack channel — incoming webhook (SLACK_WEBHOOK_URL), mrkdwn text.
import { ChannelError, chunkText, httpLinks, toSlack, type Channel, type Notification } from "./types.ts";

const MAX = 3000; // a section block holds 3000 characters

export function slackPayloads(n: Notification): Array<Record<string, unknown>> {
  const links = httpLinks(n).map((l) => `<${l.url}|${l.label.replace(/[|<>]/g, " ")}>`).join("  ·  ");
  const body = [`*${toSlack(n.title)}*`, toSlack(n.text), links].filter(Boolean).join("\n");
  return chunkText(body, MAX).map((text) => ({ text, mrkdwn: true }));
}

export const slack: Channel = {
  name: "slack",
  required: ["SLACK_WEBHOOK_URL"],
  async send(n, ctx) {
    for (const p of slackPayloads(n)) {
      const res = await ctx.fetch(ctx.env.SLACK_WEBHOOK_URL!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
      if (!res.ok) throw new ChannelError(`Slack HTTP ${res.status}`);
    }
  },
};
