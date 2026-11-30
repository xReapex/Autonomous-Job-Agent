// Telegram channel — Bot API sendMessage (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID).
// HTML parse mode; links become an inline keyboard of URL buttons (dashboard actions).
import { ChannelError, chunkText, escapeHtml, httpLinks, toTelegramHtml, type Channel } from "./types.ts";

const MAX = 3800; // message limit is 4096 characters after entity parsing

export function telegramMessages(n: Parameters<Channel["send"]>[0], chatId: string): Array<Record<string, unknown>> {
  const html = `<b>${escapeHtml(n.title)}</b>\n${toTelegramHtml(n.text)}`;
  const chunks = chunkText(html, MAX);
  // Buttons: at most 8, two per row, on the last message.
  const buttons = httpLinks(n).slice(0, 8).map((l) => ({ text: l.label.slice(0, 60), url: l.url }));
  const rows: Array<typeof buttons> = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return chunks.map((text, i) => ({
    chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true,
    ...(i === chunks.length - 1 && rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
  }));
}

export const telegram: Channel = {
  name: "telegram",
  required: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"],
  async send(n, ctx) {
    const url = `https://api.telegram.org/bot${ctx.env.TELEGRAM_BOT_TOKEN}/sendMessage`;
    for (const msg of telegramMessages(n, ctx.env.TELEGRAM_CHAT_ID || "")) {
      const res = await ctx.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg) });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new ChannelError(`Telegram HTTP ${res.status} ${detail.slice(0, 200)}`);
      }
    }
  },
};
