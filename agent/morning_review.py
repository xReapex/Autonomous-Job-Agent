#!/usr/bin/env python3
"""Bilan du matin : un modèle audite la chaîne emploi en lecture seule et le bilan est publié
sur les canaux de notification (agent/notify.py, kind `review`). Lancé chaque matin par
aja-morning-review.timer.

Moteur : REVIEW_ENGINE (claude|hermes). Par défaut claude s'il est installé, car il sait
interdire l'écriture par outil ; sinon hermes. Modèle : REVIEW_MODEL.
"""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jc_config as cfg  # noqa: E402
import notify  # noqa: E402

PROMPT = Path(__file__).resolve().parent / "MORNING_REVIEW.md"
REVIEW_TIMEOUT_SECONDS = 1500


def review_prompt() -> str:
    text = PROMPT.read_text(encoding="utf-8")
    for key, value in {
        "{{JC_ROOT}}": str(cfg.root()), "{{JC_DATA}}": str(cfg.data_dir()),
        "{{JC_CONFIG}}": str(cfg.config_dir()), "{{AGENT_DIR}}": str(cfg.agent_dir()),
        "{{CDP_URL}}": cfg.cdp_url(), "{{PYTHON}}": sys.executable or "python3",
        "{{TZ}}": cfg.env("TZ", "Europe/Paris"),
    }.items():
        text = text.replace(key, value)
    return text


def review_engine() -> str:
    explicit = cfg.env("REVIEW_ENGINE").strip().lower()
    if explicit in {"claude", "hermes"}:
        return explicit
    return "claude" if shutil.which(cfg.claude_bin()) else "hermes"


def review_command(engine: str | None = None) -> list[str]:
    engine = engine or review_engine()
    model = cfg.model("REVIEW_MODEL")
    if engine == "claude":
        return [cfg.claude_bin(), "-p", review_prompt(), "--model", model, "--max-turns", "40",
                "--permission-mode", "bypassPermissions",
                "--disallowedTools", "AskUserQuestion,Edit,Write,NotebookEdit,WebFetch,WebSearch",
                "--output-format", "text"]
    command = [cfg.hermes_bin(), "chat", "-Q", "--source", "tool", "-m", model]
    if cfg.hermes_provider():
        command += ["--provider", cfg.hermes_provider()]
    # Hermes n'a pas d'interdiction d'écriture par outil : la lecture seule repose sur le prompt.
    return command + ["--max-turns", "40", "--yolo", "-q", review_prompt()]


def run_review() -> str:
    engine = review_engine()
    r = subprocess.run(review_command(engine), cwd=str(cfg.root()), env=cfg.child_env(engine),
                       capture_output=True, text=True, timeout=REVIEW_TIMEOUT_SECONDS, stdin=subprocess.DEVNULL)
    out = (r.stdout or "").strip()
    if r.returncode != 0 or not out:
        raise RuntimeError(f"{engine} code {r.returncode}: {(r.stderr or '')[-400:]}")
    # Ne garder que le message (à partir du titre attendu, s'il existe).
    i = out.find("**Bilan emploi")
    return out[i:] if i >= 0 else out


def split_title(text: str) -> tuple[str, str]:
    """`**Bilan emploi — …**` first line -> (title, body) so every channel can format the title."""
    first, _, rest = (text or "").strip().partition("\n")
    m = re.fullmatch(r"\*\*(.+?)\*\*", first.strip())
    return (m.group(1).strip(), rest.strip()) if m else ("Bilan emploi", (text or "").strip())


def post(text: str, **kwargs) -> bool:
    """Publish on every notification channel (kind `review`). True when none failed."""
    title, body = split_title(text)
    results = notify.send("review", title, body, **kwargs)
    return all(results.values())


def main() -> int:
    try:
        text = run_review()
    except Exception as exc:
        text = f"**Bilan emploi — indisponible ce matin**\nL'analyse automatique a échoué ({str(exc)[:300]})."
    (cfg.data_dir() / "morning-review.log").write_text(text)
    return 0 if post(text) else 1


if __name__ == "__main__":
    raise SystemExit(main())
