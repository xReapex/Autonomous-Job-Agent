#!/usr/bin/env python3
"""Launch one reasoning-first job-application session (Hermes or Claude Code).

The mission prompt is agent/JOB_AGENT.md + config/criteria.md + config/profile_facts.md.
The agent ends with a structured `OUTCOME:` report; this launcher routes it to the notification
channels (agent/notify.py, NOTIFY_CHANNELS): POSTULE/SIMULE -> kind `sent`, QUESTION/MANUEL ->
kind `manual` (Discord: dedicated threads, action buttons when a bot token is set), ABANDON/AUCUN
-> silent. A persistent failure alerts once until a run succeeds.

Kill switch: create $JC_DATA/STOP (any content) and no session starts.
Simulation: DRY_RUN=1 (default) -> everything up to the final click, nothing is submitted.
"""
from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jc_config as cfg  # noqa: E402
import notify  # noqa: E402

AGENT_DIR = Path(__file__).resolve().parent
PROMPT = AGENT_DIR / "JOB_AGENT.md"
AGENT_TIMEOUT_SECONDS = 3300
MAX_TURNS = "120"
MAX_IDLE_TABS = 3
# Skills chargés à chaque session Hermes. humanizer et ocr-and-documents ont été retirés :
# ~40 k caractères chargés à chaque run pour un usage marginal.
DEFAULT_SKILLS = (
    "computer-use",
    "reasoning-first-web-automation",
    "autonomous-job-applications",
    # Vérification d'existence de l'employeur avant tout envoi (faux recruteurs vendant une formation).
    "verif-employeur",
    "job-application-writing",
)
OUTCOME_RE = re.compile(r"(?im)^OUTCOME:\s*(POSTULE|QUESTION|MANUEL|SIMULE|ABANDON|AUCUN)\s*$")


# ----------------------------------------------------------------------------- paths
def lock_path() -> Path:
    return cfg.data_dir() / ".job-agent.lock"


def last_output_path() -> Path:
    return cfg.data_dir() / "last-agent-output.txt"


def stop_path() -> Path:
    return cfg.data_dir() / "STOP"


# ----------------------------------------------------------------------------- failures
def failure_signature(output: str, returncode: int) -> str:
    """Identité stable d'une panne, pour n'alerter qu'une fois tant qu'elle dure."""
    lowered = (output or "").lower()
    for marker, sig in (
        ("quota exhausted (429)", "provider-quota"),
        ("usage limit has been reached", "provider-quota"),
        ("usage_limit_reached", "provider-quota"),
        ("rate-limited (429)", "provider-quota"),
        ("provider authentication failed", "provider-auth"),
        ("credential missing", "provider-auth"),
        # Claude Code (abonnement ou clé API)
        ("usage limit reached", "provider-quota"),
        ("claude ai usage limit", "provider-quota"),
        ("rate_limit_error", "provider-quota"),
        ("invalid api key", "provider-auth"),
        ("please run /login", "provider-auth"),
        ("oauth token has expired", "provider-auth"),
    ):
        if marker in lowered:
            return sig
    return f"exit-{returncode}"


def notify_failure(message: str, signature: str = "generic") -> bool:
    """Une panne qui dure ne prévient qu'une fois ; la suivante attend qu'un run réussisse."""
    return notify.alert(message, signature)


# ----------------------------------------------------------------------------- outcome routing
def is_job_notification(message: str) -> bool:
    """Only real offer reports may become notification cards."""
    has_offer = re.search(r"(?im)^\s*Offre\s*:", message or "") is not None
    has_official_url = re.search(r"https://[^\s<>]+", message or "") is not None
    return has_offer and has_official_url


def _last_outcome(output: str):
    matches = list(OUTCOME_RE.finditer(output or ""))
    return matches[-1] if matches else None


def outcome_notification(output: str) -> dict | None:
    """Notification for the final `OUTCOME:` block, or None when the run must stay silent.

    POSTULE / SIMULE -> kind `sent`; QUESTION (mentions the user) / MANUEL -> kind `manual`;
    ABANDON / AUCUN, or a report without an `Offre :` line and an HTTPS URL -> None.
    """
    match = _last_outcome(output)
    if not match:
        return None
    outcome = match.group(1).upper()
    if outcome in {"AUCUN", "ABANDON"}:
        return None
    tail = output[match.start():].strip()
    if not is_job_notification(tail):
        return None
    offer_line = re.search(r"(?im)^\s*Offre\s*:\s*(.+)$", tail)
    url = re.search(r"https://[^\s<>()\]]+", tail)
    offer = {"title": offer_line.group(1).strip() if offer_line else "", "url": url.group(0) if url else ""}
    label = "SIMULATION (DRY_RUN)" if outcome == "SIMULE" else outcome
    return {
        "kind": "sent" if outcome in {"POSTULE", "SIMULE"} else "manual",
        "title": f"Agent emploi — {label}",
        "text": tail,
        "url": offer["url"],
        "offer": offer,
        # Les offres MANUEL arrivent sans mention (pas de notification la nuit) ;
        # seule une vraie QUESTION mentionne l'utilisateur.
        "mention": outcome == "QUESTION",
    }


def redact(text: str) -> str:
    return notify.redact(text)


ANSI_ESCAPE_RE = re.compile(r"\x1b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])")
CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
INLINE_CUA_DIAGNOSTIC_RE = re.compile(
    r"(?i)(platform_linux::|X11 channel rejected command|__cua_runtime_|sender_missing)"
)


def _clean_stream(text: str, *, drop_inline_cua_diagnostics: bool) -> str:
    clean = CONTROL_CHAR_RE.sub("", ANSI_ESCAPE_RE.sub("", text or ""))
    if drop_inline_cua_diagnostics:
        clean = "\n".join(line for line in clean.splitlines() if not INLINE_CUA_DIAGNOSTIC_RE.search(line))
    return clean


def process_agent_streams(stdout: str, stderr: str) -> tuple[str, str]:
    """Keep user-facing output separate from local process diagnostics."""
    public = redact(_clean_stream(stdout, drop_inline_cua_diagnostics=True))
    diagnostic = redact(_clean_stream(stderr, drop_inline_cua_diagnostics=False))
    return public, diagnostic


# ----------------------------------------------------------------------------- prompt
def _read_required(path: Path, hint: str) -> str:
    try:
        text = path.read_text(encoding="utf-8").strip()
    except OSError:
        raise cfg.ConfigError(f"{path} is missing: {hint}")
    if not text:
        raise cfg.ConfigError(f"{path} is empty: {hint}")
    return text


def run_mode_section(dry_run: bool) -> str:
    if not dry_run:
        return ("## Mode d'exécution : RÉEL (DRY_RUN=0)\n\n"
                "Les candidatures qui passent tous les garde-fous sont réellement envoyées. "
                "Les lignes du journal portent `dryRun:false`.")
    return (
        "## Mode d'exécution : SIMULATION (DRY_RUN=1) — prioritaire sur tout le reste\n\n"
        "Tu fais tout le travail (lecture de la file, vérification de l'employeur, contrôle des critères, "
        "ouverture du formulaire, remplissage) **mais tu ne cliques jamais sur l'envoi final**, tu ne crées "
        "aucun compte, tu n'envoies aucun e-mail et tu n'acceptes aucune condition engageante. Arrête-toi sur "
        "l'écran de relecture, décris ce qui serait envoyé, puis passe à l'offre suivante. Journalise chaque "
        "offre avec `status: \"SIMULE\"` et `dryRun:true` ; ne modifie pas le CSV de suivi. Termine par "
        "`OUTCOME: SIMULE` (avec un bloc `Offre : ...` + URL par offre simulée) au lieu de `OUTCOME: POSTULE`. "
        "`QUESTION`, `MANUEL`, `ABANDON` et `AUCUN` gardent leur sens."
    )


def mission_prompt(dry_run: bool | None = None) -> str:
    """JOB_AGENT.md (chemins résolus) + mode d'exécution + critères + fiche de faits de l'utilisateur."""
    dry_run = cfg.dry_run() if dry_run is None else dry_run
    conf = cfg.config_dir()
    candidate = cfg.candidate()
    replacements = {
        "{{JC_ROOT}}": str(cfg.root()),
        "{{JC_DATA}}": str(cfg.data_dir()),
        "{{JC_CONFIG}}": str(conf),
        "{{AGENT_DIR}}": str(AGENT_DIR),
        "{{COCKPIT_DIR}}": str(cfg.cockpit_dir()),
        "{{SKILLS_DIR}}": str(cfg.skills_dir()),
        "{{CDP_URL}}": cfg.cdp_url(),
        "{{DASHBOARD_URL}}": cfg.dashboard_url(),
        "{{CV_PDF}}": str(cfg.cv_path(candidate)),
        "{{APPLICATION_EMAIL}}": cfg.application_email(candidate),
        "{{PYTHON}}": sys.executable or "python3",
    }
    prompt = PROMPT.read_text(encoding="utf-8")
    for key, value in replacements.items():
        prompt = prompt.replace(key, value)
    criteria = _read_required(conf / "criteria.md", "copy config/criteria.example.md to config/criteria.md and edit it")
    facts = _read_required(conf / "profile_facts.md",
                           "copy config/profile_facts.example.md to config/profile_facts.md and edit it")
    return "\n\n".join([
        run_mode_section(dry_run),
        prompt.rstrip(),
        "## Critères de ciblage de l'utilisateur (config/criteria.md — font foi sur tout ce qui précède)\n\n" + criteria,
        "## Fiche de faits du candidat (config/profile_facts.md — source de vérité des réponses)\n\n" + facts,
    ]) + "\n"


# ----------------------------------------------------------------------------- commands
def skills() -> list[str]:
    raw = cfg.env("JOB_AGENT_SKILLS")
    return [s.strip() for s in raw.split(",") if s.strip()] if raw else list(DEFAULT_SKILLS)


def hermes_command(prompt: str | None = None) -> list[str]:
    command = [cfg.hermes_bin(), "chat", "-Q", "--source", "tool", "-m", cfg.model("JOB_AGENT_MODEL")]
    provider = cfg.hermes_provider()
    if provider:
        command += ["--provider", provider]
    command += [
        "--reasoning", "high",
        "--max-turns", MAX_TURNS,
        "--accept-hooks",
        # Ce oneshot n'a aucun terminal auquel répondre : sans cette option, une touche aussi
        # banale que Ctrl+T attendait une approbation jusqu'au timeout. Le prompt et les skills
        # bornent la mission aux candidatures.
        "--yolo",
    ]
    for name in skills():
        command += ["-s", name]
    command += ["-q", mission_prompt() if prompt is None else prompt]
    return command


def claude_command(prompt: str | None = None) -> list[str]:
    return [
        cfg.claude_bin(), "-p", mission_prompt() if prompt is None else prompt,
        "--model", cfg.model("JOB_AGENT_MODEL"),
        "--max-turns", MAX_TURNS,
        "--permission-mode", "bypassPermissions",
        # Aucun humain ne peut répondre à une question interactive dans ce oneshot.
        "--disallowedTools", "AskUserQuestion",
        "--output-format", "text",
    ]


def agent_command(prompt: str | None = None) -> list[str]:
    return claude_command(prompt) if cfg.engine() == "claude" else hermes_command(prompt)


def ensure_claude_skills() -> None:
    """Claude Code reads project skills from <cwd>/.claude/skills : link the repo skills there."""
    target = cfg.root() / ".claude" / "skills"
    try:
        target.mkdir(parents=True, exist_ok=True)
        for skill in cfg.skills_dir().iterdir():
            link = target / skill.name
            if skill.is_dir() and not link.exists() and not link.is_symlink():
                link.symlink_to(skill.resolve(), target_is_directory=True)
    except OSError:
        pass


def close_leaked_tabs(opener=urllib.request.urlopen) -> int:
    """Des onglets laissés par les runs précédents (32 un jour) bloquaient connectOverCDP
    (timeout 15 s) et le run entier finissait bloqué. Avant chaque run, on garde un onglet et on
    ferme le reste s'il y en a plus de MAX_IDLE_TABS. Le navigateur (et sa session) n'est jamais fermé."""
    cdp = cfg.cdp_url()
    try:
        with opener(f"{cdp}/json/list", timeout=5) as resp:
            pages = [t for t in json.load(resp) if t.get("type") == "page"]
    except Exception:
        return 0
    if len(pages) <= MAX_IDLE_TABS:
        return 0
    closed = 0
    for target in pages[1:]:
        try:
            with opener(f"{cdp}/json/close/{target['id']}", timeout=5):
                closed += 1
        except Exception:
            pass
    return closed


# ----------------------------------------------------------------------------- main
def main() -> int:
    cfg.load_env()
    if stop_path().exists():
        print(f"{stop_path()} présent : coupe-circuit actif, aucune session lancée.")
        return 0
    lock = lock_path()
    with lock.open("a+") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0

        try:
            command = agent_command()
        except cfg.ConfigError as exc:
            notify_failure(f"configuration incomplète : {exc}", "config")
            print(f"configuration error: {exc}", file=sys.stderr)
            return 2
        if cfg.engine() == "claude":
            ensure_claude_skills()
        close_leaked_tabs()
        try:
            result = subprocess.run(
                command, cwd=str(cfg.root()), env=cfg.child_env(), capture_output=True, text=True,
                timeout=AGENT_TIMEOUT_SECONDS, check=False, stdin=subprocess.DEVNULL,
            )
        except subprocess.TimeoutExpired:
            notify_failure("exécution interrompue après 55 minutes ; aucune réussite n'est supposée.", "timeout")
            return 124
        except Exception:
            notify_failure("impossible de démarrer la session de candidature.", "launch")
            return 1

        public_output, diagnostic_output = process_agent_streams(result.stdout or "", result.stderr or "")
        stored_output = public_output
        if diagnostic_output:
            stored_output += "\n\n[stderr — diagnostic local]\n" + diagnostic_output
        last = last_output_path()
        last.write_text(stored_output[-50_000:])
        os.chmod(last, 0o600)
        if result.returncode != 0:
            signature = failure_signature(stored_output, result.returncode)
            detail = {
                "provider-quota": "quota du fournisseur IA épuisé ; reprise automatique au reset.",
                "provider-auth": "identifiants du fournisseur IA indisponibles.",
            }.get(signature, f"session terminée en erreur (code {result.returncode}).")
            notify_failure(detail, signature)
        else:
            notify.clear_alert()  # run sain : la prochaine panne aura de nouveau droit à une alerte
            notification = outcome_notification(public_output)
            if notification:
                kind = notification.pop("kind")
                notify.send(kind, notification.pop("title"), notification.pop("text"), **notification)
        return result.returncode


if __name__ == "__main__":
    sys.exit(main())
