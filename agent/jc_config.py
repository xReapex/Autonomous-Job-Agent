"""Path, environment and candidate configuration shared by the Python side of Job Cockpit.

Resolution rules (must stay identical to cockpit/config.ts):
  JC_ROOT   = env JC_ROOT, else the repository root (parent of this file's directory)
  JC_DATA   = env JC_DATA, else $JC_ROOT/data          (runtime files, never committed)
  JC_CONFIG = env JC_CONFIG, else $JC_ROOT/config      (user configuration)
  secrets   = $JC_ROOT/.env (KEY=VALUE); real environment variables always win.

Everything is resolved at call time so tests (and long-running callers) can change the
environment. Standard library only.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

_THIS_ROOT = Path(__file__).resolve().parent.parent
_ENV_LOADED_FROM: Path | None = None
_ENV_FILE_VALUES: dict[str, str] = {}

AI_AUTH_MODES = ("subscription", "api")

# Default model per step and per auth mode (contract: never hard-code a single provider).
DEFAULT_MODELS = {
    "subscription": {"JOB_AGENT_MODEL": "sonnet", "FIT_MODEL": "haiku", "LETTER_MODEL": "opus", "REVIEW_MODEL": "sonnet"},
    "api": {"JOB_AGENT_MODEL": "claude-sonnet-5-5", "FIT_MODEL": "claude-haiku-5-5",
            "LETTER_MODEL": "claude-opus-5-5", "REVIEW_MODEL": "claude-sonnet-5-5"},
}

# Variables that would silently move the `claude` CLI off the Claude subscription.
API_ONLY_VARS = (
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
)


def root() -> Path:
    return Path(os.environ.get("JC_ROOT") or _THIS_ROOT).expanduser().resolve()


def parse_env_file(text: str) -> dict[str, str]:
    """Tiny .env parser: KEY=VALUE, optional `export `, quotes, `#` comments. No interpolation."""
    values: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].lstrip()
        key, sep, value = line.partition("=")
        key = key.strip()
        if not sep or not key.replace("_", "").isalnum():
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        elif " #" in value:
            value = value.split(" #", 1)[0].rstrip()
        values[key] = value
    return values


def load_env(force: bool = False) -> dict[str, str]:
    """Load $JC_ROOT/.env into os.environ without overriding real environment variables."""
    global _ENV_LOADED_FROM, _ENV_FILE_VALUES
    path = root() / ".env"
    if _ENV_LOADED_FROM == path and not force:
        return _ENV_FILE_VALUES
    try:
        values = parse_env_file(path.read_text(encoding="utf-8"))
    except OSError:
        values = {}
    for key, value in values.items():
        os.environ.setdefault(key, value)
    _ENV_LOADED_FROM, _ENV_FILE_VALUES = path, values
    return values


def env(key: str, default: str = "") -> str:
    load_env()
    value = os.environ.get(key)
    return value if value not in (None, "") else default


def data_dir(create: bool = True) -> Path:
    path = Path(env("JC_DATA") or root() / "data").expanduser()
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def config_dir() -> Path:
    return Path(env("JC_CONFIG") or root() / "config").expanduser()


def agent_dir() -> Path:
    return root() / "agent"


def cockpit_dir() -> Path:
    return root() / "cockpit"


def skills_dir() -> Path:
    return root() / "hermes" / "skills"


def hermes_home() -> Path:
    return Path(env("HERMES_HOME") or Path.home() / ".hermes").expanduser()


def hermes_bin() -> str:
    return env("HERMES_BIN", "hermes")


def claude_bin() -> str:
    return env("CLAUDE_BIN", "claude")


def cdp_url() -> str:
    return env("BROWSER_CDP_URL", "http://127.0.0.1:9222").rstrip("/")


def dashboard_url() -> str:
    return env("DASHBOARD_URL", f"http://127.0.0.1:{env('PORT', '5180')}").rstrip("/")


def dashboard_auth() -> tuple[str, str] | None:
    user, password = env("DASH_USER"), env("DASH_PASS")
    return (user, password) if user and password else None


def dry_run() -> bool:
    """DRY_RUN defaults to 1 (simulation): real submissions need an explicit DRY_RUN=0."""
    return env("DRY_RUN", "1").strip().lower() not in {"0", "false", "no", "off", "non"}


def ai_auth() -> str:
    mode = env("AI_AUTH", "subscription").strip().lower()
    if mode not in AI_AUTH_MODES:
        raise SystemExit(f"AI_AUTH must be one of {AI_AUTH_MODES}, got {mode!r}")
    return mode


def model(kind: str) -> str:
    """kind: JOB_AGENT_MODEL | FIT_MODEL | LETTER_MODEL | REVIEW_MODEL."""
    return env(kind) or DEFAULT_MODELS[ai_auth()][kind]


def hermes_provider() -> str:
    """Empty = let Hermes use model.provider from its config.yaml."""
    return env("HERMES_PROVIDER")


def engine() -> str:
    value = env("JOB_AGENT_ENGINE", "hermes").strip().lower()
    return value if value in {"hermes", "claude"} else "hermes"


def child_env(engine_name: str | None = None) -> dict[str, str]:
    """Environment for an agent subprocess (.env values included, real env winning)."""
    load_env()
    out = dict(os.environ)
    out.setdefault("HERMES_HOME", str(hermes_home()))
    out["JC_ROOT"] = str(root())
    out["JC_DATA"] = str(data_dir())
    out["JC_CONFIG"] = str(config_dir())
    if (engine_name or engine()) == "claude" and ai_auth() == "subscription":
        # Subscription mode: force the Claude subscription, never an inherited API key.
        for key in API_ONLY_VARS:
            out.pop(key, None)
    return out


class ConfigError(RuntimeError):
    pass


def candidate(required: bool = True) -> dict:
    """config/candidate.json (see config/candidate.example.json)."""
    path = config_dir() / "candidate.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError:
        if required:
            raise ConfigError(f"{path} is missing: copy config/candidate.example.json and fill it in")
        return {}
    except ValueError as exc:
        raise ConfigError(f"{path} is not valid JSON: {exc}")
    if not isinstance(data, dict):
        raise ConfigError(f"{path} must contain a JSON object")
    return data


def candidate_name(data: dict | None = None) -> str:
    data = candidate() if data is None else data
    name = str(data.get("name") or " ".join(p for p in (data.get("firstName"), data.get("lastName")) if p)).strip()
    if not name:
        raise ConfigError("candidate.json: `name` (or firstName/lastName) is required")
    return name


def candidate_emails(data: dict | None = None) -> set[str]:
    data = candidate(required=False) if data is None else data
    return {str(e).strip().lower() for e in (data.get("email"), data.get("applicationEmail")) if e}


def application_email(data: dict | None = None) -> str:
    data = candidate() if data is None else data
    email = str(data.get("applicationEmail") or data.get("email") or "").strip()
    if not email:
        raise ConfigError("candidate.json: `applicationEmail` (or `email`) is required")
    return email


def cv_path(data: dict | None = None) -> Path:
    data = candidate(required=False) if data is None else data
    path = Path(str(data.get("cvPdf") or "cv.pdf")).expanduser()
    return path if path.is_absolute() else config_dir() / path
