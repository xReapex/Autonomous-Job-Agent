#!/usr/bin/env python3
"""Wake the application agent only when there is something new to do.

Run every few minutes by the Hermes cron (see hermes/setup_hermes.sh) and right after a radar
cycle by the cockpit. Steps:
  1. `bun run cockpit/automation_queue.ts` syncs the guarded autonomous queue and prints its state
     as JSON on the last line ({"pending": n, "pendingKeys": [...], "linkedinSession": ...}).
  2. Nothing pending -> exit silently.
  3. Same queue as the last start (fingerprint) -> do not restart before MIN_INTERVAL_SECONDS.
     Without this guard, every tick would re-read the same unchanged queue and burn tokens on
     "nothing to do" runs.
  4. Agent already running -> do nothing and do NOT remember the queue, so the next tick picks
     up a queue that changed meanwhile as soon as the agent is free.
  5. `systemctl --user start --no-block $JC_AGENT_UNIT` (default aja-agent.service).

Env: JC_ROOT (default: this repo), JC_AGENT_UNIT, BUN_BIN, JC_DATA (state file
$JC_DATA/job-agent-kick-state.json). Exit code: 0 = nothing to do or started; otherwise the
failing step's code. Prints nothing on success (a Hermes --no-agent cron delivers stdout).
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable

JC_ROOT = Path(os.environ.get("JC_ROOT") or Path(__file__).resolve().parents[2])
sys.path.insert(0, str(JC_ROOT / "agent"))
import jc_config as cfg  # noqa: E402

# Sans offre nouvelle, on ne relance l'agent qu'une fois par fenêtre.
MIN_INTERVAL_SECONDS = 6 * 3600
QUEUE_SYNC_TIMEOUT_SECONDS = 90


def agent_unit() -> str:
    return cfg.env("JC_AGENT_UNIT", "aja-agent.service")


def bun_bin() -> str:
    explicit = cfg.env("BUN_BIN")
    if explicit:
        return explicit
    found = shutil.which("bun")
    if found:
        return found
    fallback = Path.home() / ".bun" / "bin" / "bun"  # services often run without ~/.bun/bin on PATH
    return str(fallback) if fallback.exists() else "bun"


def queue_script() -> Path:
    return cfg.root() / "cockpit" / "automation_queue.ts"


def state_path() -> Path:
    return cfg.data_dir() / "job-agent-kick-state.json"


def queue_fingerprint(state: dict) -> str:
    """Identité stable de la file et des sessions qui peuvent la débloquer."""
    keys = state.get("pendingKeys")
    if not isinstance(keys, list) or not keys:
        keys = [f"count:{state.get('pending', 0)}"]
    signals = [str(k) for k in keys]
    linkedin_session = state.get("linkedinSession")
    # A transition to an authenticated LinkedIn session changes the fingerprint and wakes the
    # worker immediately; while logged out the fingerprint stays queue-only.
    if isinstance(linkedin_session, str) and linkedin_session.startswith("ready:"):
        signals.append(f"linkedin-session:{linkedin_session}")
    joined = "\n".join(sorted(signals))
    return hashlib.sha256(joined.encode()).hexdigest()[:16]


def should_start(fingerprint: str, path: Path | None = None, now: float | None = None) -> bool:
    """Démarre si la file a changé depuis le dernier lancement, ou si la fenêtre minimale est passée."""
    path = path or state_path()
    now = time.time() if now is None else now
    try:
        last = json.loads(path.read_text())
    except (OSError, ValueError):
        last = {}
    if last.get("fingerprint") != fingerprint:
        return True
    return now - float(last.get("started_at") or 0) >= MIN_INTERVAL_SECONDS


def remember_start(fingerprint: str, path: Path | None = None, now: float | None = None) -> None:
    path = path or state_path()
    now = time.time() if now is None else now
    try:
        path.write_text(json.dumps({"fingerprint": fingerprint, "started_at": now}))
    except OSError:
        pass


def main(run: Callable = subprocess.run, state_file: Path | None = None) -> int:
    cfg.load_env()
    state_file = state_file or state_path()
    synced = run(
        [bun_bin(), "run", str(queue_script())],
        cwd=str(cfg.root()), env=cfg.child_env("hermes"),
        capture_output=True, text=True, timeout=QUEUE_SYNC_TIMEOUT_SECONDS, check=False,
    )
    if synced.returncode != 0:
        return int(synced.returncode or 1)
    try:
        lines = [line for line in (synced.stdout or "").splitlines() if line.strip()]
        state = json.loads(lines[-1])
        pending = int(state.get("pending", 0))
    except (IndexError, TypeError, ValueError, AttributeError):
        return 1
    if pending <= 0:
        return 0
    fingerprint = queue_fingerprint(state)
    if not should_start(fingerprint, state_file):
        return 0
    unit = agent_unit()
    # Une nouvelle offre peut arriver pendant que l'agent traite la précédente. Ne pas mémoriser
    # cette file comme « lancée » tant que le oneshot est encore actif : le prochain tick doit la
    # reprendre dès que l'agent se libère.
    active = run(["systemctl", "--user", "is-active", "--quiet", unit],
                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if active.returncode == 0:
        return 0
    started = run(["systemctl", "--user", "start", "--no-block", unit],
                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if started.returncode == 0:
        remember_start(fingerprint, state_file)
    return int(started.returncode)


if __name__ == "__main__":
    raise SystemExit(main())
