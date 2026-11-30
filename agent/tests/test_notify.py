import json

import pytest

import notify


def no_sleep(_):
    pass


def test_no_channel_means_no_request(opener):
    assert notify.send("sent", "t", "x", opener=opener, sleeper=no_sleep) == {}
    assert opener.requests == []


def test_unknown_channel_is_logged_not_raised(monkeypatch, opener, jc_env):
    monkeypatch.setenv("NOTIFY_CHANNELS", "pigeon, slack")
    monkeypatch.setenv("SLACK_WEBHOOK_URL", "https://hooks.slack.example/T/B/x")
    assert notify.enabled_channels() == ["slack"]
    assert "unknown channel" in (jc_env["data"] / "notify-errors.log").read_text()


def test_unknown_kind_is_a_programming_error():
    with pytest.raises(ValueError):
        notify.send("weird", "t", "x")


# ----------------------------------------------------------------------------- discord
def test_discord_webhook_targets_threads_by_kind(monkeypatch, opener):
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", "https://discord.example/api/webhooks/1/abc")
    monkeypatch.setenv("DISCORD_SENT_THREAD_ID", "111")
    notify.send("sent", "Agent emploi — POSTULE", "Offre : ACME\nhttps://jobs.example/1",
                channels=["discord"], opener=opener, sleeper=no_sleep)
    assert opener.urls() == ["https://discord.example/api/webhooks/1/abc?thread_id=111"]
    payload = opener.payloads()[0]
    assert payload["content"].startswith("**Agent emploi — POSTULE**\nOffre : ACME")
    assert "components" not in payload
    assert payload["allowed_mentions"] == {"parse": []}


def test_discord_manual_card_has_buttons_only_with_a_bot(monkeypatch, opener):
    monkeypatch.setenv("NOTIFY_CHANNELS", "discord")
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", "https://discord.example/api/webhooks/1/abc")
    monkeypatch.setenv("DISCORD_MANUAL_THREAD_ID", "222")
    offer = {"title": "ACME", "url": "https://jobs.example/1"}
    notify.send("manual", "Agent emploi — MANUEL", "Offre : ACME", offer=offer, opener=opener, sleeper=no_sleep)
    assert "components" not in opener.payloads()[0]
    assert not notify.discord_buttons_enabled()

    monkeypatch.setenv("DISCORD_BOT_TOKEN", "bot-token-for-tests")
    assert notify.discord_buttons_enabled()
    notify.send("manual", "Agent emploi — MANUEL", "Offre : ACME", offer=offer, opener=opener, sleeper=no_sleep)
    request = opener.requests[-1]
    assert request.full_url == "https://discord.com/api/v10/channels/222/messages"
    assert request.get_header("Authorization") == "Bot bot-token-for-tests"
    buttons = opener.payloads()[-1]["components"][0]["components"]
    assert [b["custom_id"] for b in buttons] == ["mb:done", "mb:delete", "mb:prepare"]


def test_discord_question_mentions_only_the_authorized_user(monkeypatch, opener):
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", "https://discord.example/api/webhooks/1/abc")
    monkeypatch.setenv("DISCORD_AUTHORIZED_USER_ID", "42")
    notify.send("manual", "Q", "Offre : X", mention=True, channels=["discord"], opener=opener, sleeper=no_sleep)
    payload = opener.payloads()[0]
    assert payload["content"].startswith("<@42> **Q**")
    assert payload["allowed_mentions"] == {"parse": [], "users": ["42"]}


def test_discord_long_review_is_split_not_cut(monkeypatch, opener):
    monkeypatch.setenv("DISCORD_BOT_TOKEN", "tok")
    monkeypatch.setenv("DISCORD_CHANNEL_ID", "333")
    text = "\n".join(f"ligne {i} " + "x" * 80 for i in range(60))
    notify.send("review", "Bilan emploi", text, channels=["discord"], opener=opener, sleeper=no_sleep)
    contents = [p["content"] for p in opener.payloads()]
    assert len(contents) >= 3 and all(len(c) <= notify.DISCORD_LIMIT for c in contents)
    assert "ligne 59" in contents[-1]


def test_discord_without_any_config_is_reported(monkeypatch, opener, jc_env):
    assert notify.send("alert", "t", "x", channels=["discord"], opener=opener) == {"discord": False}
    assert "not configured" in (jc_env["data"] / "notify-errors.log").read_text()


# ----------------------------------------------------------------------------- other channels
def test_telegram_html_and_url_buttons(monkeypatch, opener):
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123456:telegram-test-token")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "-100")
    monkeypatch.setenv("DASHBOARD_URL", "https://cockpit.example.org")
    notify.send("manual", "Agent emploi — MANUEL", "Offre : <ACME> & **co**", url="https://jobs.example/1",
                channels=["telegram"], opener=opener, sleeper=no_sleep)
    assert opener.urls() == ["https://api.telegram.org/bot123456:telegram-test-token/sendMessage"]
    payload = opener.payloads()[0]
    assert payload["parse_mode"] == "HTML" and payload["chat_id"] == "-100"
    assert payload["text"] == "<b>Agent emploi — MANUEL</b>\nOffre : &lt;ACME&gt; &amp; <b>co</b>"
    buttons = payload["reply_markup"]["inline_keyboard"][0]
    assert buttons == [{"text": "Ouvrir l'offre", "url": "https://jobs.example/1"},
                       {"text": "Job Cockpit", "url": "https://cockpit.example.org/suivi"}]


def test_telegram_never_puts_a_loopback_dashboard_in_a_button(monkeypatch, opener):
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123456:telegram-test-token")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "1")
    notify.send("manual", "M", "Offre : X", url="https://jobs.example/1", channels=["telegram"], opener=opener)
    payload = opener.payloads()[0]
    assert [b["text"] for b in payload["reply_markup"]["inline_keyboard"][0]] == ["Ouvrir l'offre"]
    assert "http://127.0.0.1:5180/suivi" in payload["text"]


def test_slack_incoming_webhook(monkeypatch, opener):
    monkeypatch.setenv("SLACK_WEBHOOK_URL", "https://hooks.slack.example/T/B/x")
    notify.send("sent", "Envoyée", "Offre : **ACME** <dev>", url="https://jobs.example/1",
                channels=["slack"], opener=opener)
    text = opener.payloads()[0]["text"]
    assert text.startswith("*Envoyée*\nOffre : *ACME* &lt;dev&gt;")
    assert "<https://jobs.example/1|Offre>" in text and "|Job Cockpit>" in text


def test_ntfy_json_publish_with_token(monkeypatch, opener):
    monkeypatch.setenv("NTFY_URL", "https://ntfy.example/jobs-alex")
    monkeypatch.setenv("NTFY_TOKEN", "tk_test")
    notify.send("alert", "⚠️ Agent emploi", "quota épuisé", channels=["ntfy"], opener=opener)
    request = opener.requests[0]
    assert request.full_url == "https://ntfy.example"
    assert request.get_header("Authorization") == "Bearer tk_test"
    payload = opener.payloads()[0]
    assert payload["topic"] == "jobs-alex" and payload["title"] == "⚠️ Agent emploi"
    assert payload["priority"] == 4 and payload["message"] == "quota épuisé"


def test_generic_webhook_payload_shape(monkeypatch, opener):
    monkeypatch.setenv("NOTIFY_WEBHOOK_URL", "https://n8n.example/webhook/jobs")
    offer = {"title": "ACME — Dev", "url": "https://jobs.example/1"}
    notify.send("manual", "M", "texte", url=offer["url"], offer=offer, channels=["webhook"], opener=opener)
    assert opener.payloads()[0] == {"kind": "manual", "title": "M", "text": "texte",
                                    "url": "https://jobs.example/1", "offer": offer}


class FakeSMTP:
    instances = []

    def __init__(self, host, port, timeout=0, **kwargs):
        self.host, self.port, self.calls, self.sent = host, port, [], []
        FakeSMTP.instances.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def ehlo(self):
        self.calls.append("ehlo")

    def has_extn(self, name):
        return name == "starttls"

    def starttls(self, context=None):
        self.calls.append("starttls")

    def login(self, user, password):
        self.calls.append(("login", user))

    def send_message(self, msg):
        self.sent.append(msg)


def test_email_uses_starttls_and_login(monkeypatch):
    for key, value in {"SMTP_HOST": "smtp.example", "SMTP_PORT": "587", "SMTP_USER": "bot@example.com",
                       "SMTP_PASS": "pw", "NOTIFY_EMAIL_TO": "alex.martin@example.com"}.items():
        monkeypatch.setenv(key, value)
    FakeSMTP.instances.clear()
    result = notify.send("review", "Bilan emploi", "Tout va bien", channels=["email"], smtp_factory=FakeSMTP)
    assert result == {"email": True}
    smtp = FakeSMTP.instances[0]
    assert (smtp.host, smtp.port) == ("smtp.example", 587)
    assert "starttls" in smtp.calls and ("login", "bot@example.com") in smtp.calls
    msg = smtp.sent[0]
    assert msg["Subject"] == "[Job Cockpit] Bilan emploi"
    assert msg["From"] == "bot@example.com" and msg["To"] == "alex.martin@example.com"
    assert "Tout va bien" in msg.get_content()


def test_email_missing_config_is_reported_not_raised():
    assert notify.send("alert", "t", "x", channels=["email"], smtp_factory=FakeSMTP) == {"email": False}


# ----------------------------------------------------------------------------- dispatcher
def test_a_failing_channel_never_blocks_the_others(monkeypatch, opener, jc_env):
    monkeypatch.setenv("NOTIFY_CHANNELS", "slack,webhook")
    monkeypatch.setenv("SLACK_WEBHOOK_URL", "https://hooks.slack.example/T/B/x")
    monkeypatch.setenv("NOTIFY_WEBHOOK_URL", "https://n8n.example/hook")
    opener.fail = {"slack": 99}
    result = notify.send("sent", "t", "x", opener=opener, sleeper=no_sleep)
    assert result == {"slack": False, "webhook": True}
    log = (jc_env["data"] / "notify-errors.log").read_text()
    assert "channel=slack" in log and "hooks.slack" not in log


def test_transient_failures_are_retried(opener):
    sleeps = []
    opener.fail = {"retry.example": 2}
    import urllib.request
    request = urllib.request.Request("https://retry.example/x", data=b"{}")
    assert notify.send_request_with_retry(request, opener=opener, sleeper=sleeps.append)
    assert sleeps == [1, 2]


def test_redact_hides_secrets():
    text = ("https://discord.com/api/webhooks/1/secret https://hooks.slack.com/services/T/B/C "
            "https://api.telegram.org/bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef123/sendMessage token=abc")
    out = notify.redact(text)
    assert "secret" not in out and "services/T" not in out and "ABCDEFGHIJ" not in out and "abc" not in out


# ----------------------------------------------------------------------------- one alert max
def test_alert_is_sent_once_until_cleared(monkeypatch, opener):
    monkeypatch.setenv("NOTIFY_CHANNELS", "webhook")
    monkeypatch.setenv("NOTIFY_WEBHOOK_URL", "https://n8n.example/hook")
    assert notify.alert("quota", "provider-quota", opener=opener, sleeper=no_sleep)
    assert not notify.alert("quota encore", "provider-quota", opener=opener, sleeper=no_sleep)
    assert len(opener.requests) == 1
    assert notify.alert("autre panne", "timeout", opener=opener, sleeper=no_sleep)
    notify.clear_alert()
    assert notify.alert("timeout", "timeout", opener=opener, sleeper=no_sleep)
    assert [p["kind"] for p in opener.payloads()] == ["alert", "alert", "alert"]
    assert json.loads(notify.alert_state_path().read_text())["signature"] == "timeout"
