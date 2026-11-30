#!/usr/bin/env python3
"""Pluggable notifications for the Python side (job agent, morning review). Standard library only.

Same env schema and message kinds as cockpit/notify/ (TypeScript):

  NOTIFY_CHANNELS  comma list among discord,telegram,slack,ntfy,webhook,email (empty = none:
                   everything stays visible in the dashboard only)
  discord   DISCORD_WEBHOOK_URL and/or DISCORD_BOT_TOKEN + DISCORD_CHANNEL_ID,
            DISCORD_SENT_THREAD_ID, DISCORD_MANUAL_THREAD_ID, DISCORD_AUTHORIZED_USER_ID
  telegram  TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
  slack     SLACK_WEBHOOK_URL (incoming webhook)
  ntfy      NTFY_URL (e.g. https://ntfy.sh/<topic>), optional NTFY_TOKEN
  webhook   NOTIFY_WEBHOOK_URL -> POST JSON {"kind","title","text","url","offer"?}
  email     SMTP_HOST, SMTP_PORT (465 = SSL, otherwise STARTTLS when offered), SMTP_USER,
            SMTP_PASS, SMTP_FROM, NOTIFY_EMAIL_TO (comma list)

Kinds: report (daily digest), sent (application sent / simulated), manual (offer to finish by
hand, or a QUESTION), alert (failure; one alert per persisting failure, see `alert`), review
(morning review).

Interactive Discord buttons (✅ / 🗑 / ✉️ on `manual` cards) exist only when the discord channel
has a bot token: the cockpit bot owns those interactions. Every other channel gets the same
text plus links to the dashboard (DASHBOARD_URL), where the same actions live.

A failing channel never blocks the others; failures go to $JC_DATA/notify-errors.log (redacted).
"""
from __future__ import annotations

import html
import json
import os
import re
import smtplib
import ssl
import sys
import time
import urllib.parse
import urllib.request
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path
from typing import Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jc_config as cfg  # noqa: E402

CHANNELS = ("discord", "telegram", "slack", "ntfy", "webhook", "email")
KINDS = ("report", "sent", "manual", "alert", "review")
USER_AGENT = "JobCockpitAgent/1.0"
DISCORD_LIMIT = 1900
TELEGRAM_LIMIT = 3900
NTFY_LIMIT = 3900

Opener = Callable[..., object]


# ----------------------------------------------------------------------------- helpers
def errors_path() -> Path:
    return cfg.data_dir() / "notify-errors.log"


def alert_state_path() -> Path:
    return cfg.data_dir() / ".last-failure-alert.json"


def redact(text: str) -> str:
    text = re.sub(r"https://(?:\w+\.)?discord(?:app)?\.com/api/webhooks/\S+", "[REDACTED]", text or "")
    text = re.sub(r"https://hooks\.slack\.com/\S+", "[REDACTED]", text)
    text = re.sub(r"api\.telegram\.org/bot[^/\s]+", "api.telegram.org/bot[REDACTED]", text)
    text = re.sub(r"\b\d{6,}:[A-Za-z0-9_-]{30,}\b", "[REDACTED]", text)  # Telegram bot token
    text = re.sub(r"\b[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{5,}\.[A-Za-z\d_-]{20,}\b", "[REDACTED]", text)
    text = re.sub(r"\bsk-[A-Za-z0-9_-]{16,}", "[REDACTED]", text)
    text = re.sub(r"(?i)(authorization|bearer|token|password)(\s*[:=]\s*)\S+", r"\1\2[REDACTED]", text)
    return text


def log_error(channel: str, kind: str, reason: str, message: str = "") -> None:
    try:
        path = errors_path()
        line = (f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} channel={channel} kind={kind} "
                f"{redact(reason)[:300]} | {redact(message).replace(chr(10), ' ')[:300]}\n")
        with path.open("a", encoding="utf-8") as handle:
            handle.write(line)
        os.chmod(path, 0o600)
    except Exception:
        pass


def enabled_channels() -> list[str]:
    raw = cfg.env("NOTIFY_CHANNELS")
    out: list[str] = []
    for name in (part.strip().lower() for part in raw.split(",")):
        if not name:
            continue
        if name not in CHANNELS:
            log_error(name, "-", "unknown channel in NOTIFY_CHANNELS")
            continue
        if name not in out:
            out.append(name)
    return out


def discord_buttons_enabled() -> bool:
    """Interactive cards only when discord is a channel AND a bot token is set."""
    return "discord" in enabled_channels() and bool(cfg.env("DISCORD_BOT_TOKEN"))


def dashboard_link(kind: str) -> str:
    base = cfg.dashboard_url()
    return f"{base}/suivi" if kind in {"sent", "manual"} else base


def _is_public_url(url: str) -> bool:
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    return bool(host) and host not in {"localhost", "127.0.0.1", "::1", "0.0.0.0"} and not host.endswith(".local")


def chunks(text: str, limit: int) -> list[str]:
    """Split on line boundaries when possible; never returns an empty list."""
    text = text or ""
    out: list[str] = []
    while len(text) > limit:
        cut = text.rfind("\n", 0, limit)
        cut = cut if cut > limit // 2 else limit
        out.append(text[:cut])
        text = text[cut:].lstrip("\n")
    out.append(text)
    return out


def send_request_with_retry(request, opener: Opener = urllib.request.urlopen,
                            sleeper: Callable[[float], None] = time.sleep, attempts: int = 3) -> bool:
    for attempt in range(attempts):
        try:
            with opener(request, timeout=20):
                return True
        except Exception:
            if attempt + 1 >= attempts:
                return False
            sleeper(attempt + 1)
    return False


def _json_request(url: str, payload: dict, headers: dict | None = None) -> urllib.request.Request:
    return urllib.request.Request(
        url, data=json.dumps(payload).encode(), method="POST",
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT, **(headers or {})},
    )


class NotConfigured(RuntimeError):
    pass


# ----------------------------------------------------------------------------- discord
MANUAL_BUTTONS = [{"type": 1, "components": [
    {"type": 2, "style": 3, "label": "✅ Fait", "custom_id": "mb:done"},
    {"type": 2, "style": 4, "label": "🗑 Supprimer", "custom_id": "mb:delete"},
    {"type": 2, "style": 1, "label": "✉️ Préparer", "custom_id": "mb:prepare"},
]}]


def discord_content(title: str, text: str, mention: bool = False) -> str:
    user = cfg.env("DISCORD_AUTHORIZED_USER_ID")
    prefix = f"<@{user}> " if mention and user else ""
    head = f"**{title}**\n" if title else ""
    return f"{prefix}{head}{text}".strip()


def discord_payload(content: str, buttons: bool = False) -> dict:
    payload: dict = {"content": content[:DISCORD_LIMIT], "allowed_mentions": {"parse": []}}
    user = cfg.env("DISCORD_AUTHORIZED_USER_ID")
    if user and f"<@{user}>" in payload["content"]:
        payload["allowed_mentions"] = {"parse": [], "users": [user]}
    if buttons:
        payload["components"] = MANUAL_BUTTONS
    return payload


def discord_requests(kind: str, title: str, text: str, *, offer: dict | None = None,
                     mention: bool = False, **_) -> list[urllib.request.Request]:
    token, webhook = cfg.env("DISCORD_BOT_TOKEN"), cfg.env("DISCORD_WEBHOOK_URL")
    thread = {"sent": cfg.env("DISCORD_SENT_THREAD_ID"), "manual": cfg.env("DISCORD_MANUAL_THREAD_ID")}.get(kind, "")
    target = thread or cfg.env("DISCORD_CHANNEL_ID")
    # The manual card goes through the bot so its buttons belong to the cockpit bot.
    use_bot = bool(token and target and (kind == "manual" or not webhook))
    if not use_bot and not webhook:
        raise NotConfigured("set DISCORD_WEBHOOK_URL, or DISCORD_BOT_TOKEN with DISCORD_CHANNEL_ID")
    content = discord_content(title, text, mention)
    with_buttons = use_bot and kind == "manual" and bool(offer)
    # A card with buttons is one message; other kinds are split, never cut.
    parts = [content[:DISCORD_LIMIT]] if with_buttons else chunks(content, DISCORD_LIMIT)
    requests = []
    for index, part in enumerate(parts):
        payload = discord_payload(part, buttons=with_buttons and index == len(parts) - 1)
        if use_bot:
            requests.append(_json_request(f"https://discord.com/api/v10/channels/{target}/messages", payload,
                                          {"Authorization": f"Bot {token}"}))
        else:
            url = webhook
            if thread:
                url += ("&" if "?" in url else "?") + "thread_id=" + urllib.parse.quote(thread)
            requests.append(_json_request(url, payload))
    return requests


# ----------------------------------------------------------------------------- telegram
def _telegram_html(text: str) -> str:
    escaped = html.escape(text or "", quote=False)
    return re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)


def telegram_requests(kind: str, title: str, text: str, *, url: str = "", **_) -> list[urllib.request.Request]:
    token, chat = cfg.env("TELEGRAM_BOT_TOKEN"), cfg.env("TELEGRAM_CHAT_ID")
    if not token or not chat:
        raise NotConfigured("set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID")
    buttons = []
    if url.startswith(("https://", "http://")):
        buttons.append({"text": "Ouvrir l'offre", "url": url})
    dash = dashboard_link(kind)
    dash_inline = ""
    if _is_public_url(dash):  # Telegram refuses loopback URLs in buttons
        buttons.append({"text": "Job Cockpit", "url": dash})
    elif kind in {"sent", "manual"}:
        dash_inline = f"\n\nTableau de bord : {dash}"
    parts = chunks((text or "") + dash_inline, TELEGRAM_LIMIT)
    out = []
    for index, part in enumerate(parts):
        body = _telegram_html(part)
        if index == 0 and title:
            body = f"<b>{html.escape(title, quote=False)}</b>\n{body}"
        payload: dict = {"chat_id": chat, "text": body, "parse_mode": "HTML", "disable_web_page_preview": True}
        if buttons and index == len(parts) - 1:
            payload["reply_markup"] = {"inline_keyboard": [buttons]}
        out.append(_json_request(f"https://api.telegram.org/bot{token}/sendMessage", payload))
    return out


# ----------------------------------------------------------------------------- slack
def _slack_escape(text: str) -> str:
    text = (text or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return re.sub(r"\*\*(.+?)\*\*", r"*\1*", text)


def slack_requests(kind: str, title: str, text: str, *, url: str = "", **_) -> list[urllib.request.Request]:
    hook = cfg.env("SLACK_WEBHOOK_URL")
    if not hook:
        raise NotConfigured("set SLACK_WEBHOOK_URL")
    lines = [f"*{_slack_escape(title)}*"] if title else []
    lines.append(_slack_escape(text))
    links = []
    if url.startswith(("https://", "http://")):
        links.append(f"<{url}|Offre>")
    links.append(f"<{dashboard_link(kind)}|Job Cockpit>")
    lines.append(" · ".join(links))
    return [_json_request(hook, {"text": "\n".join(lines)})]


# ----------------------------------------------------------------------------- ntfy
def ntfy_requests(kind: str, title: str, text: str, *, url: str = "", **_) -> list[urllib.request.Request]:
    raw = cfg.env("NTFY_URL").rstrip("/")
    if not raw:
        raise NotConfigured("set NTFY_URL (e.g. https://ntfy.sh/<topic>)")
    parsed = urllib.parse.urlparse(raw)
    path, _, topic = parsed.path.rpartition("/")
    if not topic or not parsed.scheme or not parsed.netloc:
        raise NotConfigured("NTFY_URL must look like https://ntfy.example/<topic>")
    server = f"{parsed.scheme}://{parsed.netloc}{path}"
    # JSON publishing keeps UTF-8 titles intact (HTTP headers would not).
    payload: dict = {"topic": topic, "title": title or "Job Cockpit", "message": (text or "")[:NTFY_LIMIT],
                     "priority": 4 if kind in {"alert", "manual"} else 3, "tags": [kind]}
    actions = []
    if url.startswith(("https://", "http://")):
        payload["click"] = url
        actions.append({"action": "view", "label": "Offre", "url": url})
    actions.append({"action": "view", "label": "Job Cockpit", "url": dashboard_link(kind)})
    payload["actions"] = actions
    headers = {"Authorization": f"Bearer {cfg.env('NTFY_TOKEN')}"} if cfg.env("NTFY_TOKEN") else {}
    return [_json_request(server, payload, headers)]


# ----------------------------------------------------------------------------- generic webhook
def webhook_requests(kind: str, title: str, text: str, *, url: str = "", offer: dict | None = None,
                     **_) -> list[urllib.request.Request]:
    hook = cfg.env("NOTIFY_WEBHOOK_URL")
    if not hook:
        raise NotConfigured("set NOTIFY_WEBHOOK_URL")
    payload: dict = {"kind": kind, "title": title, "text": text, "url": url or dashboard_link(kind)}
    if offer:
        payload["offer"] = offer
    return [_json_request(hook, payload)]


# ----------------------------------------------------------------------------- email
def email_message(kind: str, title: str, text: str, *, url: str = "") -> EmailMessage:
    to = [a.strip() for a in cfg.env("NOTIFY_EMAIL_TO").split(",") if a.strip()]
    sender = cfg.env("SMTP_FROM") or cfg.env("SMTP_USER")
    if not cfg.env("SMTP_HOST") or not to or not sender:
        raise NotConfigured("set SMTP_HOST, NOTIFY_EMAIL_TO and SMTP_FROM (or SMTP_USER)")
    msg = EmailMessage()
    msg["Subject"] = f"[Job Cockpit] {title or kind}"
    msg["From"] = sender
    msg["To"] = ", ".join(to)
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=sender.rpartition("@")[2] or "localhost")
    links = [f"Offre : {url}"] if url.startswith(("https://", "http://")) else []
    links.append(f"Job Cockpit : {dashboard_link(kind)}")
    msg.set_content(f"{text}\n\n" + "\n".join(links) + "\n")
    return msg


def send_email(msg: EmailMessage, smtp_factory=None) -> None:
    host, port = cfg.env("SMTP_HOST"), int(cfg.env("SMTP_PORT", "587") or 587)
    user, password = cfg.env("SMTP_USER"), cfg.env("SMTP_PASS")
    context = ssl.create_default_context()
    if smtp_factory is None:
        smtp_factory = smtplib.SMTP_SSL if port == 465 else smtplib.SMTP
    kwargs = {"context": context} if port == 465 and smtp_factory is smtplib.SMTP_SSL else {}
    with smtp_factory(host, port, timeout=20, **kwargs) as smtp:
        if port != 465:
            smtp.ehlo()
            if smtp.has_extn("starttls"):
                smtp.starttls(context=context)
                smtp.ehlo()
        if user:
            smtp.login(user, password)
        smtp.send_message(msg)


# ----------------------------------------------------------------------------- dispatcher
_HTTP_BUILDERS = {
    "discord": discord_requests, "telegram": telegram_requests, "slack": slack_requests,
    "ntfy": ntfy_requests, "webhook": webhook_requests,
}


def send(kind: str, title: str, text: str, *, url: str = "", offer: dict | None = None, mention: bool = False,
         channels: list[str] | None = None, opener: Opener = urllib.request.urlopen,
         sleeper: Callable[[float], None] = time.sleep, smtp_factory=None) -> dict[str, bool]:
    """Send one message to every enabled channel. Returns {channel: delivered}."""
    if kind not in KINDS:
        raise ValueError(f"unknown notification kind {kind!r}")
    results: dict[str, bool] = {}
    for channel in enabled_channels() if channels is None else channels:
        try:
            if channel == "email":
                send_email(email_message(kind, title, text, url=url), smtp_factory)
                results[channel] = True
                continue
            builder = _HTTP_BUILDERS[channel]
            requests = builder(kind, title, text, url=url, offer=offer, mention=mention)
            ok = True
            for request in requests:
                if not send_request_with_retry(request, opener=opener, sleeper=sleeper):
                    ok = False
                    log_error(channel, kind, "delivery failed after retries", f"{title} {text}")
                    break
            results[channel] = ok
        except NotConfigured as exc:
            log_error(channel, kind, f"not configured: {exc}", f"{title} {text}")
            results[channel] = False
        except Exception as exc:  # a broken channel never blocks the others
            log_error(channel, kind, f"{type(exc).__name__}: {exc}", f"{title} {text}")
            results[channel] = False
    return results


# ----------------------------------------------------------------------------- one alert max
def read_alert_state() -> str | None:
    try:
        return json.loads(alert_state_path().read_text(encoding="utf-8")).get("signature")
    except (OSError, ValueError, AttributeError):
        return None


def write_alert_state(signature: str | None) -> None:
    """Remember the failure already reported; `None` re-arms alerts after a healthy run."""
    path = alert_state_path()
    try:
        if signature is None:
            path.unlink(missing_ok=True)
            return
        path.write_text(json.dumps({"signature": signature, "alerted_at": time.strftime("%Y-%m-%dT%H:%M:%S")}),
                        encoding="utf-8")
        os.chmod(path, 0o600)
    except OSError:
        pass


def alert(message: str, signature: str = "generic", title: str = "⚠️ Agent emploi", **kwargs) -> bool:
    """A persisting failure alerts once; the next alert waits until a run succeeds (clear_alert).
    Returns True when an alert was dispatched, False when suppressed as a duplicate."""
    if read_alert_state() == signature:
        log_error("-", "alert", f"[{signature}] already reported, suppressed", message)
        return False
    send("alert", title, message[:1500], **kwargs)
    write_alert_state(signature)
    return True


def clear_alert() -> None:
    write_alert_state(None)


if __name__ == "__main__":  # manual check: python3 agent/notify.py "hello"
    cfg.load_env()
    print(json.dumps(send("alert", "Job Cockpit — test", " ".join(sys.argv[1:]) or "Notification de test"),
                     ensure_ascii=False))
