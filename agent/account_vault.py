#!/usr/bin/env python3
"""Coffre des comptes candidat créés par l'agent.

Un mot de passe différent par site, généré aléatoirement, gardé dans un fichier privé (0600,
`$JC_DATA/accounts.json`) que l'utilisateur peut lire pour se connecter lui-même. Le mot de passe
n'est jamais écrit dans un journal, un rapport ou un message : seule la commande `get`
l'imprime, pour le formulaire.

  account_vault.py get <site>       # crée si besoin, imprime le mot de passe du site
  account_vault.py email            # imprime l'adresse à utiliser pour les comptes
  account_vault.py mark <site> <etat> [note]   # etat : cree | a_valider | valide | echec
  account_vault.py list             # sites + états, SANS mot de passe

<site> = domaine de la plateforme (ex. « acme.wd3.myworkdayjobs.com », « jobs.lever.co/acme »).
L'adresse vient de `applicationEmail` dans config/candidate.json (un alias dédié est conseillé).
"""
from __future__ import annotations

import json
import os
import secrets
import string
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jc_config as cfg  # noqa: E402

# Lettres, chiffres et quelques symboles acceptés par presque tous les formulaires.
SYMBOLS = "-_!@#%+="
ALPHABET = string.ascii_letters + string.digits + SYMBOLS
STATES = {"cree", "a_valider", "valide", "echec"}


def vault_path() -> Path:
    return cfg.data_dir() / "accounts.json"


def email() -> str:
    return cfg.application_email()


def _load() -> dict:
    try:
        return json.loads(vault_path().read_text())
    except (OSError, ValueError):
        return {}


def _save(data: dict) -> None:
    vault = vault_path()
    vault.parent.mkdir(parents=True, exist_ok=True)
    tmp = vault.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, vault)
    os.chmod(vault, 0o600)


def _password() -> str:
    # 20 caractères, au moins une minuscule, une majuscule, un chiffre et un symbole.
    while True:
        pw = "".join(secrets.choice(ALPHABET) for _ in range(20))
        if (any(c.islower() for c in pw) and any(c.isupper() for c in pw)
                and any(c.isdigit() for c in pw) and any(c in SYMBOLS for c in pw)):
            return pw


def key(site: str) -> str:
    """Domaine seul : `https://www.careers.acme.example/apply?x=1` → `careers.acme.example`."""
    host = site.strip().lower().removeprefix("https://").removeprefix("http://")
    return host.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0].removeprefix("www.")


def get(site: str) -> str:
    data = _load()
    k = key(site)
    if k not in data:
        data[k] = {"email": email(), "password": _password(), "state": "cree",
                   "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "note": ""}
        _save(data)
    return data[k]["password"]


def mark(site: str, state: str, note: str = "") -> None:
    if state not in STATES:
        raise SystemExit("état inconnu : cree | a_valider | valide | echec")
    data = _load()
    k = key(site)
    if k not in data:
        raise SystemExit(f"aucun compte pour {k}")
    data[k].update(state=state, note=note[:300], updated=time.strftime("%Y-%m-%dT%H:%M:%S"))
    _save(data)


def main(argv: list[str]) -> int:
    if not argv:
        print(__doc__)
        return 2
    cmd, rest = argv[0], argv[1:]
    if cmd == "email":
        print(email())
    elif cmd == "get" and rest:
        print(get(rest[0]))
    elif cmd == "mark" and len(rest) >= 2:
        mark(rest[0], rest[1], " ".join(rest[2:]))
    elif cmd == "list":
        for k, v in sorted(_load().items()):
            print(f"{k}\t{v.get('state')}\t{v.get('created', '')}\t{v.get('note', '')}")
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
