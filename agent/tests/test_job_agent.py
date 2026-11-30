import io
import json
from types import SimpleNamespace

import pytest

import jc_config
import job_agent

QUESTION_OUTPUT = """OUTCOME: QUESTION
Offre : ACME — Développeur Symfony
URL officielle : https://jobs.example/acme
Question exacte : Quelle est ta nationalité ?
"""
MANUAL_OUTPUT = """OUTCOME: MANUEL
Offre : ACME — Développeur Symfony
URL officielle : https://jobs.example/acme
Blocage : CAPTCHA à terminer manuellement.
"""
POSTED_OUTPUT = """OUTCOME: POSTULE
Offre : ACME — Développeur Symfony
URL officielle : https://jobs.example/acme
Preuve : candidature reçue.
"""


def prompt() -> str:
    return job_agent.hermes_command()[-1]


# ----------------------------------------------------------------------------- command
def test_agent_timeout_allows_a_long_application_flow():
    assert job_agent.AGENT_TIMEOUT_SECONDS == 55 * 60


def test_skills_are_loaded_and_heavy_ones_are_not():
    command = job_agent.hermes_command()
    for skill in ("autonomous-job-applications", "reasoning-first-web-automation", "verif-employeur",
                  "job-application-writing", "computer-use"):
        assert skill in command
    assert "humanizer" not in command and "ocr-and-documents" not in command


def test_skills_can_be_overridden(monkeypatch):
    monkeypatch.setenv("JOB_AGENT_SKILLS", "a, b")
    command = job_agent.hermes_command("p")
    assert [command[i + 1] for i, v in enumerate(command) if v == "-s"] == ["a", "b"]


def test_model_follows_auth_mode_and_provider_is_optional(monkeypatch):
    command = job_agent.hermes_command("p")
    assert command[command.index("-m") + 1] == "sonnet"
    assert "--provider" not in command
    monkeypatch.setenv("AI_AUTH", "api")
    monkeypatch.setenv("HERMES_PROVIDER", "openrouter")
    command = job_agent.hermes_command("p")
    assert command[command.index("-m") + 1] == "claude-sonnet-5-5"
    assert command[command.index("--provider") + 1] == "openrouter"
    monkeypatch.setenv("JOB_AGENT_MODEL", "anthropic/claude-sonnet-5.5")
    assert "anthropic/claude-sonnet-5.5" in job_agent.hermes_command("p")


def test_unattended_worker_never_waits_for_an_interactive_tool_approval():
    command = job_agent.hermes_command("p")
    assert "--yolo" in command and command.index("--yolo") < command.index("-q")


def test_claude_engine_forbids_interactive_questions(monkeypatch):
    monkeypatch.setenv("JOB_AGENT_ENGINE", "claude")
    monkeypatch.setenv("CLAUDE_BIN", "/opt/claude")
    command = job_agent.agent_command("p")
    assert command[0] == "/opt/claude"
    assert command[command.index("--disallowedTools") + 1] == "AskUserQuestion"


def test_claude_subscription_child_env_drops_api_keys(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://proxy.example")
    assert "ANTHROPIC_API_KEY" not in jc_config.child_env("claude")
    assert jc_config.child_env("hermes")["ANTHROPIC_API_KEY"] == "sk-test"
    monkeypatch.setenv("AI_AUTH", "api")
    assert jc_config.child_env("claude")["ANTHROPIC_API_KEY"] == "sk-test"


# ----------------------------------------------------------------------------- prompt
def test_prompt_resolves_paths_and_injects_user_files(jc_env):
    text = prompt()
    assert "{{" not in text
    assert f"{jc_env['data']}/applications.jsonl" in text
    assert "alex.martin+jobs@example.com" in text
    assert "## Critères de ciblage de l'utilisateur" in text
    assert "## Fiche de faits du candidat" in text
    assert "## INCONNU — liste fermée" in text and "## Réponses par défaut" in text


def test_dry_run_is_the_default_and_comes_first(monkeypatch):
    assert prompt().startswith("## Mode d'exécution : SIMULATION (DRY_RUN=1)")
    assert "OUTCOME: SIMULE" in prompt()
    monkeypatch.setenv("DRY_RUN", "0")
    assert prompt().startswith("## Mode d'exécution : RÉEL (DRY_RUN=0)")


def test_missing_user_files_are_a_config_error(jc_env):
    (jc_env["config"] / "criteria.md").unlink()
    with pytest.raises(jc_config.ConfigError):
        prompt()


def test_prompt_keeps_the_proven_rules():
    text = prompt()
    for needle in (
        "/api/postuler?autonomous=1",
        "juge sur l'intitulé ET la description",
        "« Email address »", "« Full name »", "« Resume »", "`lang=en`",
        "seule l'expérience TOTALE demandée compte",
        "Toute autre question se répond sans l'utilisateur",
        "réponds toi-même aux questions subjectives", "sans inventer de fait personnel",
        "acceptation standard des conditions d'utilisation d'un ATS",
        "clauses commerciales visant les comptes recruteurs",
        "l'absence de case marketing séparée ne bloque pas le dépôt",
        "formulaire employeur vérifié", "Ne réexamine pas les dossiers bloqués sans fait nouveau",
        "preuve suffisante que le dépôt est ouvert", "N'exige pas une copie de l'offre sur le site carrière",
        "sans t'arrêter après la première", "Pas de plafond inférieur sur le nombre d'envois réussis",
        "au plus dix minutes à une offre", "cible de huit minutes", "après deux échecs équivalents",
        "linkedin_apply.cjs --session", "Candidature simplifiée",
        "compose_email.py", "account_vault.py", "verif_employeur.py",
        "N'envoie aucune notification toi-même",
    ):
        assert needle in text, needle
    assert "au plus une candidature" not in text.lower()


# ----------------------------------------------------------------------------- outcomes
def test_question_is_a_manual_card_with_a_mention():
    note = job_agent.outcome_notification(QUESTION_OUTPUT)
    assert note["kind"] == "manual" and note["mention"] is True
    assert "Quelle est ta nationalité ?" in note["text"]
    assert note["offer"] == {"title": "ACME — Développeur Symfony", "url": "https://jobs.example/acme"}


def test_manual_and_sent_have_no_mention():
    manual = job_agent.outcome_notification(MANUAL_OUTPUT)
    assert manual["kind"] == "manual" and manual["mention"] is False
    sent = job_agent.outcome_notification(POSTED_OUTPUT)
    assert sent["kind"] == "sent" and sent["title"] == "Agent emploi — POSTULE"
    simulated = job_agent.outcome_notification(POSTED_OUTPUT.replace("POSTULE", "SIMULE"))
    assert simulated["kind"] == "sent" and "SIMULATION" in simulated["title"]


def test_no_work_abandon_and_verification_reports_stay_silent():
    assert job_agent.outcome_notification("OUTCOME: AUCUN\nFile vide") is None
    assert job_agent.outcome_notification("OUTCOME: ABANDON\nFit insuffisant") is None
    assert job_agent.outcome_notification("OUTCOME: MANUEL\nVérification ad hoc : PASS.") is None
    assert job_agent.outcome_notification("pas de bloc structuré") is None


def test_hook_noise_before_the_outcome_is_ignored():
    note = job_agent.outcome_notification("review diff\n+ temporary file\n\n" + MANUAL_OUTPUT)
    assert note["text"].startswith("OUTCOME: MANUEL") and "review diff" not in note["text"]


def test_internal_cua_diagnostics_never_reach_notifications():
    stderr = ("\x1b[2m2030-01-01T00:00:00Z\x1b[0m \x1b[33m WARN\x1b[0m platform_linux::overlay: "
              "overlay: X11 channel rejected command (no sender or queue full)\n")
    public, diagnostic = job_agent.process_agent_streams(MANUAL_OUTPUT + stderr, stderr)
    note = job_agent.outcome_notification(public)
    assert "CAPTCHA à terminer manuellement." in note["text"]
    assert "X11 channel rejected" not in note["text"] and "\x1b" not in note["text"]
    assert "X11 channel rejected" in diagnostic and "\x1b" not in diagnostic


def test_failure_signatures():
    assert job_agent.failure_signature("Error: Claude AI usage limit reached", 1) == "provider-quota"
    assert job_agent.failure_signature("Please run /login", 1) == "provider-auth"
    assert job_agent.failure_signature("boom", 7) == "exit-7"


# ----------------------------------------------------------------------------- tabs
class Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_closes_extra_tabs_but_keeps_one():
    calls = []
    pages = [{"type": "page", "id": f"t{i}"} for i in range(6)] + [{"type": "browser_ui", "id": "ui"}]

    def opener(url, timeout=0):
        calls.append(url)
        return Resp(json.dumps(pages).encode() if url.endswith("/json/list") else b"ok")

    assert job_agent.close_leaked_tabs(opener) == 5
    assert "http://127.0.0.1:9222/json/close/t0" not in calls


def test_few_tabs_untouched():
    assert job_agent.close_leaked_tabs(lambda u, timeout=0: Resp(b'[{"type":"page","id":"a"}]')) == 0


# ----------------------------------------------------------------------------- main
def test_stop_file_prevents_any_session(jc_env, monkeypatch):
    (jc_env["data"] / "STOP").write_text("pause")
    monkeypatch.setattr(job_agent.subprocess, "run", lambda *a, **k: pytest.fail("must not run"))
    assert job_agent.main() == 0


def test_main_routes_the_outcome_and_rearms_alerts(jc_env, monkeypatch):
    sent = []
    monkeypatch.setattr(job_agent, "close_leaked_tabs", lambda: 0)
    monkeypatch.setattr(job_agent.subprocess, "run",
                        lambda *a, **k: SimpleNamespace(returncode=0, stdout=MANUAL_OUTPUT, stderr=""))
    monkeypatch.setattr(job_agent.notify, "send", lambda kind, title, text, **kw: sent.append((kind, kw)) or {})
    job_agent.notify.write_alert_state("provider-quota")
    assert job_agent.main() == 0
    assert sent and sent[0][0] == "manual" and sent[0][1]["url"] == "https://jobs.example/acme"
    assert job_agent.notify.read_alert_state() is None
    assert "OUTCOME: MANUEL" in (jc_env["data"] / "last-agent-output.txt").read_text()


def test_main_alerts_once_on_a_persisting_failure(jc_env, monkeypatch):
    sent = []
    monkeypatch.setattr(job_agent, "close_leaked_tabs", lambda: 0)
    monkeypatch.setattr(job_agent.subprocess, "run",
                        lambda *a, **k: SimpleNamespace(returncode=1, stdout="", stderr="usage limit reached"))
    monkeypatch.setattr(job_agent.notify, "send", lambda kind, title, text, **kw: sent.append(kind) or {})
    assert job_agent.main() == 1
    assert job_agent.main() == 1
    assert sent == ["alert"]
