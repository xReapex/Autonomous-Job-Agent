#!/usr/bin/env python3
"""Lit la file autonome gardée du cockpit (`/api/postuler?autonomous=1`) pour l'agent.

Identifiants Basic Auth : DASH_USER / DASH_PASS (.env) ; URL : DASHBOARD_URL (défaut
http://127.0.0.1:$PORT). Écrit l'instantané complet dans $JC_DATA/autonomous_queue_snapshot.json
et imprime la projection utile à l'agent (queue_summary). N'affiche jamais les identifiants.
"""
from __future__ import annotations

import base64
import json
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jc_config as cfg  # noqa: E402
from queue_summary import summarize_queue  # noqa: E402


def fetch_queue(opener=urllib.request.urlopen) -> dict:
    url = f"{cfg.dashboard_url()}/api/postuler?autonomous=1"
    headers = {}
    auth = cfg.dashboard_auth()
    if auth:
        headers["Authorization"] = "Basic " + base64.b64encode(f"{auth[0]}:{auth[1]}".encode()).decode()
    with opener(urllib.request.Request(url, headers=headers), timeout=20) as response:
        return json.load(response)


def main() -> int:
    try:
        payload = fetch_queue()
    except Exception as exc:  # message court, sans secret
        print(f"file autonome indisponible ({type(exc).__name__}: {str(exc)[:200]})", file=sys.stderr)
        return 1
    snapshot = cfg.data_dir() / "autonomous_queue_snapshot.json"
    snapshot.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summarize_queue(payload), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
