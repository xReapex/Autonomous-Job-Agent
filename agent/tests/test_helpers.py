"""compose_email, queue_summary, account_vault, read_autonomous_queue, morning_review, jc_config."""
import base64
import io
import json
import os
import stat
from pathlib import Path

import pytest

import account_vault
import compose_email
import jc_config
import morning_review
import queue_summary
import read_autonomous_queue


# ----------------------------------------------------------------------------- compose_email
CAS = [  # synthetic titles, one per cleanup rule
    ("Développeur Exemple confirmé (H/F) – CDI ou freelance", "Développeur Exemple confirmé"),
    ("Ingénieur logiciel F/H", "Ingénieur logiciel"),
    ("CDI - DEVELOPPEUR/DEVELOPPEUSE WEB EXEMPLE - (F/H/X)", "Developpeur/developpeuse web exemple"),
    ("Web Developer - CDI - Lyon", "Web Developer"),
    ("Développeur Python (H-F)", "Développeur Python"),
    ("Développeur·euse Web junior", "Développeur·euse Web junior"),
    ("Développeur Mobile - Nantes [CDI]", "Développeur Mobile"),
    ("Développeur Exemple H/F - Paris 75", "Développeur Exemple"),
    ("[Urgent] Développeur Exemple (H/F) | Jobboard Exemple", "Développeur Exemple"),
    ("Développeur Full Stack (PHP, Java) H/F", "Développeur Full Stack (PHP, Java)"),
    ("Développeur Back-End - Projet Exemple - Bordeaux H/F", "Développeur Back-End - Projet Exemple"),
    ("Senior Backend developer - CDI (F/H)", "Senior Backend developer"),
]


def test_title_cleanup_on_synthetic_titles():
    for raw, expected in CAS:
        assert compose_email.nettoyer_intitule(raw) == expected, raw


def test_subject_and_body_are_fixed_and_use_the_candidate_file():
    t = compose_email.nettoyer_intitule("Développeur Exemple confirmé (H/F) – CDI ou freelance")
    assert compose_email.objet(t, "REF-0001") == "Candidature – Développeur Exemple confirmé – réf. REF-0001"
    assert compose_email.objet(t) == "Candidature – Développeur Exemple confirmé"
    body = compose_email.corps(t, "CDI")
    assert "ma candidature en CDI au poste de Développeur Exemple confirmé" in body
    assert "mon CV en pièce jointe" in body
    assert body.startswith("Madame, Monsieur") or "Madame, Monsieur" in body
    assert "Disponible immédiatement" in body
    assert body.endswith("Bien cordialement,\nAlex Martin\n")
    assert "ma candidature au poste de" in compose_email.corps(t, "")
    assert "mon CV et ma lettre de motivation" in compose_email.corps(t, "CDD", lettre=True)
    assert "Disponible après un préavis d'un mois" in compose_email.corps(
        t, "", nom="Alex Martin", availability="après un préavis d'un mois")


def test_blocking_checks(tmp_path):
    cv = tmp_path / "cv.pdf"
    cv.write_bytes(b"%PDF-1.4 test")
    v = compose_email.verifier
    assert v("jobs@acme.example", "Candidature – X", "corps", [cv]) == []
    assert v("alex.martin@example.com", "Candidature – X", "corps", [cv])        # the candidate's own address
    assert v("Alex.Martin+jobs@example.com", "Candidature – X", "corps", [cv])   # application alias too
    assert v("pas-un-email", "Candidature – X", "corps", [cv])
    assert v("jobs@acme.example", "Candidature – [entreprise]", "corps", [cv])
    assert v("jobs@acme.example", "Candidature – X", "Bonjour TODO", [cv])
    assert v("jobs@acme.example", "Candidature – X", "corps", [])
    assert v("jobs@acme.example", "Candidature – X", "corps", [tmp_path / "absent.pdf"])


def test_package_is_written_from_the_candidate_file(jc_env):
    out = jc_env["data"] / "drafts" / "acme_1"
    code = compose_email.main(["--title", "Développeur PHP (H/F) - CDI", "--company", "Acme",
                               "--to", "jobs@acme.example", "--contrat", "CDI", "--url", "https://jobs.example/1",
                               "--official-url", "https://acme.example/jobs/1", "--out", str(out)])
    assert code == 0
    eml = (out / "candidature.eml").read_text(encoding="utf-8")
    assert "Alex Martin <alex.martin@example.com>" in eml
    assert "To: jobs@acme.example" in eml
    with pytest.raises(SystemExit) as refused:
        compose_email.main(["--title", "Dev", "--company", "Acme", "--to", "alex.martin@example.com",
                            "--out", str(out)])
    assert refused.value.code == 2


# ----------------------------------------------------------------------------- queue_summary
def test_verified_employer_route_is_visible_without_replacing_listing():
    row = {"company": "Exemple", "title": "Développeur PHP", "lien": "https://board.example/jobs/1",
           "offreUrl": "https://board.example/jobs/1", "applicationUrl": "https://jobs.example/position/2",
           "applicationRoute": {"status": "verified", "canonicalUrl": "https://jobs.example/position/2",
                                "sourceUrl": "https://board.example/jobs/1", "verifiedAt": "2030-01-01T12:00:00Z"}}
    result = queue_summary.summarize_queue({"aFaire": [row]})
    assert result["count"] == 1
    card = result["aFaire"][0]
    assert card["url"] == row["lien"]
    assert card["employerApplicationUrl"] == row["applicationUrl"]
    assert card["applicationRoute"] == row["applicationRoute"]


def test_unverified_route_is_not_presented_as_usable():
    row = {"lien": "https://board.example/jobs/1", "applicationUrl": "https://jobs.example/position/2",
           "applicationRoute": {"status": "blocked"}}
    assert queue_summary.summarize_queue({"aFaire": [row]})["aFaire"][0]["employerApplicationUrl"] is None


def test_empty_queue_is_valid():
    assert queue_summary.summarize_queue({}) == {"count": 0, "aFaire": []}


def test_read_queue_uses_dashboard_basic_auth(monkeypatch):
    monkeypatch.setenv("DASH_USER", "alex")
    monkeypatch.setenv("DASH_PASS", "s3cret")
    monkeypatch.setenv("DASHBOARD_URL", "http://127.0.0.1:5999/")
    seen = []

    class Resp(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *a): return False

    def opener(request, timeout=0):
        seen.append(request)
        return Resp(b'{"aFaire": []}')

    assert read_autonomous_queue.fetch_queue(opener) == {"aFaire": []}
    assert seen[0].full_url == "http://127.0.0.1:5999/api/postuler?autonomous=1"
    assert seen[0].get_header("Authorization") == "Basic " + base64.b64encode(b"alex:s3cret").decode()


# ----------------------------------------------------------------------------- account_vault
def test_vault_creates_one_private_account_per_site(jc_env, capsys):
    assert account_vault.main(["email"]) == 0
    assert capsys.readouterr().out.strip() == "alex.martin+jobs@example.com"
    account_vault.main(["get", "https://careers.acme.example/apply"])
    first = capsys.readouterr().out.strip()
    account_vault.main(["get", "careers.acme.example"])
    assert capsys.readouterr().out.strip() == first and len(first) >= 16
    vault = jc_env["data"] / "accounts.json"
    assert stat.S_IMODE(os.stat(vault).st_mode) == 0o600
    account_vault.main(["mark", "careers.acme.example", "a_valider"])
    capsys.readouterr()
    account_vault.main(["list"])
    listing = capsys.readouterr().out
    assert "careers.acme.example" in listing and "a_valider" in listing and first not in listing


# ----------------------------------------------------------------------------- morning_review
def test_review_title_is_split_for_every_channel():
    assert morning_review.split_title("**Bilan emploi — lun. 01/12 08 h**\n- 2 envoyées") == (
        "Bilan emploi — lun. 01/12 08 h", "- 2 envoyées")
    assert morning_review.split_title("texte libre") == ("Bilan emploi", "texte libre")


def test_review_is_posted_as_kind_review(monkeypatch):
    calls = []
    monkeypatch.setattr(morning_review.notify, "send",
                        lambda kind, title, text, **kw: calls.append((kind, title, text)) or {"slack": True})
    assert morning_review.post("**Bilan emploi — x**\ncorps")
    assert calls == [("review", "Bilan emploi — x", "corps")]


def test_review_prompt_is_resolved_and_engine_selectable(monkeypatch):
    assert "{{" not in morning_review.review_prompt()
    monkeypatch.setenv("REVIEW_ENGINE", "hermes")
    command = morning_review.review_command()
    assert command[1] == "chat" and command[command.index("-m") + 1] == "sonnet"
    monkeypatch.setenv("REVIEW_ENGINE", "claude")
    command = morning_review.review_command()
    assert "Edit" in command[command.index("--disallowedTools") + 1]


# ----------------------------------------------------------------------------- jc_config
def test_env_file_parsing_and_precedence(jc_env, monkeypatch):
    (jc_env["root"] / ".env").write_text(
        "# comment\nexport DRY_RUN=0\nDASH_USER='alex'\nPORT=5999 # inline\nJOB_AGENT_MODEL=\"opus\"\n")
    monkeypatch.setenv("JOB_AGENT_MODEL", "haiku")
    monkeypatch.delenv("DRY_RUN", raising=False)
    for key in ("DASH_USER", "PORT"):
        monkeypatch.delenv(key, raising=False)
    jc_config.load_env(force=True)
    assert jc_config.dry_run() is False
    assert jc_config.env("DASH_USER") == "alex"
    assert jc_config.env("PORT") == "5999"
    assert jc_config.model("JOB_AGENT_MODEL") == "haiku"  # real environment wins


def test_paths_follow_env(jc_env):
    assert jc_config.data_dir() == Path(jc_env["data"])
    assert jc_config.cv_path() == Path(jc_env["config"]) / "cv.pdf"
    assert jc_config.candidate_emails() == {"alex.martin@example.com", "alex.martin+jobs@example.com"}
