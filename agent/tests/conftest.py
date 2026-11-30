"""Isolated environment for every agent test: temporary JC_ROOT/JC_DATA/JC_CONFIG with the fake
persona (Alex Martin), no real .env, no notification variables inherited from the host."""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import pytest

AGENT_DIR = Path(__file__).resolve().parents[1]
REPO = AGENT_DIR.parent
sys.path.insert(0, str(AGENT_DIR))

PERSONA = {
    "name": "Alex Martin", "firstName": "Alex", "lastName": "Martin", "civility": "Monsieur",
    "email": "alex.martin@example.com", "applicationEmail": "alex.martin+jobs@example.com",
    "phone": "+33 6 00 00 00 00", "city": "Vincennes", "postalCode": "94300",
    "home": {"lat": 48.8474, "lon": 2.4396}, "cvPdf": "cv.pdf", "experienceYears": 5,
    "salaryFloorEur": 38000, "availability": "immédiate",
}

ISOLATED_VARS = (
    "JC_ROOT", "JC_DATA", "JC_CONFIG", "AI_AUTH", "HERMES_PROVIDER", "HERMES_BIN", "CLAUDE_BIN", "HERMES_HOME",
    "JOB_AGENT_ENGINE", "JOB_AGENT_MODEL", "FIT_MODEL", "LETTER_MODEL", "REVIEW_MODEL", "REVIEW_ENGINE",
    "JOB_AGENT_SKILLS", "DRY_RUN", "DASHBOARD_URL", "PORT", "DASH_USER", "DASH_PASS", "BROWSER_CDP_URL",
    "NOTIFY_CHANNELS", "DISCORD_WEBHOOK_URL", "DISCORD_BOT_TOKEN", "DISCORD_CHANNEL_ID",
    "DISCORD_AUTHORIZED_USER_ID", "DISCORD_SENT_THREAD_ID", "DISCORD_MANUAL_THREAD_ID",
    "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "SLACK_WEBHOOK_URL", "NTFY_URL", "NTFY_TOKEN",
    "NOTIFY_WEBHOOK_URL", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "NOTIFY_EMAIL_TO",
    "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
)


@pytest.fixture(autouse=True)
def jc_env(tmp_path, monkeypatch):
    for key in ISOLATED_VARS:
        monkeypatch.delenv(key, raising=False)
    root, data, conf = tmp_path / "root", tmp_path / "data", tmp_path / "config"
    for d in (root, data, conf):
        d.mkdir()
    (conf / "candidate.json").write_text(json.dumps(PERSONA, ensure_ascii=False), encoding="utf-8")
    shutil.copy(REPO / "config" / "criteria.example.md", conf / "criteria.md")
    shutil.copy(REPO / "config" / "profile_facts.example.md", conf / "profile_facts.md")
    (conf / "cv.pdf").write_bytes(b"%PDF-1.4 fake cv")
    monkeypatch.setenv("JC_ROOT", str(root))
    monkeypatch.setenv("JC_DATA", str(data))
    monkeypatch.setenv("JC_CONFIG", str(conf))
    import jc_config
    jc_config.load_env(force=True)
    return {"root": root, "data": data, "config": conf}


class FakeResponse:
    def __init__(self, body: bytes = b"{}"):
        self.body = body

    def read(self, *_):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


@pytest.fixture
def opener():
    """Records every urllib request; set .fail = {substring: n_failures} to simulate errors."""
    class Recorder:
        def __init__(self):
            self.requests = []
            self.fail: dict[str, int] = {}

        def __call__(self, request, timeout=0):
            url = request.full_url if hasattr(request, "full_url") else str(request)
            for needle, remaining in list(self.fail.items()):
                if needle in url and remaining:
                    self.fail[needle] = remaining - 1
                    raise OSError("simulated network failure")
            self.requests.append(request)
            return FakeResponse()

        def payloads(self):
            return [json.loads(r.data.decode()) for r in self.requests]

        def urls(self):
            return [r.full_url for r in self.requests]

    return Recorder()
