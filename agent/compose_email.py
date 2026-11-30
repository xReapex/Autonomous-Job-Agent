#!/usr/bin/env python3
"""Compose un paquet d'e-mail de candidature DÉTERMINISTE.

L'agent ne rédige jamais l'objet ni le corps (le gabarit figé exclut tout texte imprévu) : il
appelle ce script avec les faits vérifiés (intitulé publié, entreprise, destinataire officiel,
référence, contrat, CV) et le script produit `body.txt`, `package.json` et `candidature.eml` à
partir d'un gabarit figé. Rien n'est envoyé : l'utilisateur envoie le paquet lui-même.

  python3 compose_email.py --title "Développeur Exemple (H/F) – CDI ou freelance" \
      --company "Acme" --to jobs@acme.example --ref REF-0001 --contrat CDI \
      --url https://... --official-url https://... --out "$JC_DATA/drafts/acme_ref-0001"

Identité du candidat : config/candidate.json (`name`, `email`, `applicationEmail`, `cvPdf`,
`availability`). Refuse (code 2) : destinataire absent ou invalide, destinataire = adresse du
candidat, CV introuvable, intitulé vide après nettoyage, pièce jointe hors CV/lettre.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jc_config as cfg  # noqa: E402

# ---------------------------------------------------------------------------
# Nettoyage de l'intitulé publié → intitulé propre pour l'objet et le corps.
# On ne recopie pas bêtement l'intitulé publié.
# ---------------------------------------------------------------------------
_GENRE = re.compile(
    r"[\(\[]?\s*(?:h\s*/\s*f(?:\s*/\s*(?:x|nb|d|n))?|f\s*/\s*h(?:\s*/\s*(?:x|nb|d|n))?|h-f|f-h|h/f/x|m\s*/\s*f|m/w/d|x/f/h)\s*[\)\]]?",
    re.I,
)
_CONTRAT = re.compile(
    r"\b(?:cdi|cdd|freelance|free-lance|ind[ée]pendant|portage|stage|alternance|apprentissage|"
    r"int[ée]rim|temps\s+plein|temps\s+partiel|full[\s-]?time|part[\s-]?time|permanent|internship)\b"
    r"(?:\s+(?:ou|or|/|&|et)\s+(?:cdi|cdd|freelance|free-lance|ind[ée]pendant|portage|stage|alternance))*",
    re.I,
)
_BRUIT = re.compile(r"\[[^\]]*\]|\((?:urgent|nouveau|new|hot|top)[^)]*\)|\b(?:urgent|nouveau|new)\b\s*[!:]?|[⭐🔥🚀✨💼🎯]+", re.I)
_LIEU = re.compile(
    r"\s*[-–—|/]\s*(?:paris(?:\s*\d{1,2}(?:e|er|ème)?)?|île-de-france|ile-de-france|idf|la\s+d[ée]fense|"
    r"boulogne(?:-billancourt)?|levallois(?:-perret)?|neuilly(?:-sur-seine)?|issy(?:-les-moulineaux)?|"
    r"montreuil|nanterre|saint-denis|st-denis|puteaux|courbevoie|clichy|pantin|malakoff|ivry(?:-sur-seine)?|"
    r"vincennes|cr[ée]teil|versailles|massy|lyon|marseille|toulouse|lille|bordeaux|nantes|nice|strasbourg|"
    r"montpellier|rennes|grenoble|remote|t[ée]l[ée]travail|hybride|full\s+remote)"
    r"(?:\s*[-–—(]\s*\d{2,5}\s*\)?)?(?=\s*(?:[-–—|/(,]|$))",
    re.I,
)
_SEPARATEURS = re.compile(r"\s*[-–—|/,:]\s*(?=[-–—|/,:]|$)|^\s*[-–—|/,:]\s*")


def nettoyer_intitule(titre: str) -> str:
    """« Développeur Exemple (H/F) – CDI ou freelance » → « Développeur Exemple »."""
    t = str(titre or "")
    t = t.split("|")[0]  # tout ce qui suit un | est du bruit de jobboard
    t = _BRUIT.sub(" ", t)
    t = _GENRE.sub(" ", t)
    t = _CONTRAT.sub(" ", t)
    for _ in range(3):
        t = _LIEU.sub(" ", t)
    t = re.sub(r"\(\s*\)|\[\s*\]", " ", t)                 # parenthèses vidées
    t = re.sub(r"\s+", " ", t).strip()
    for _ in range(4):                                     # séparateurs orphelins (début/fin/doublés)
        t = _SEPARATEURS.sub(" ", t)
        t = re.sub(r"\s+", " ", t).strip(" -–—|/,:")
    t = re.sub(r"\s+([,)])", r"\1", t)
    # « DEVELOPPEUR/DEVELOPPEUSE FULLSTACK » tout en capitales → casse de phrase
    if t and t == t.upper() and len(t) > 6:
        t = t[0] + t[1:].lower()
    return t.strip()


def objet(titre_nettoye: str, reference: str = "") -> str:
    ref = str(reference or "").strip()
    return f"Candidature – {titre_nettoye}" + (f" – réf. {ref}" if ref else "")


_IMMEDIAT = {"", "immediate", "immédiate", "immédiatement", "immediatement", "dès que possible", "asap"}


def disponibilite(availability: str = "") -> str:
    """`availability` de candidate.json → début de phrase du gabarit."""
    a = str(availability or "").strip()
    if a.lower() in _IMMEDIAT:
        return "Disponible immédiatement"
    return f"Disponible {a}" if not a.lower().startswith("disponible") else a


def corps(titre_nettoye: str, contrat: str = "", lettre: bool = False,
          nom: str | None = None, availability: str | None = None) -> str:
    candidate = cfg.candidate() if nom is None or availability is None else {}
    nom = cfg.candidate_name(candidate) if nom is None else nom
    availability = str(candidate.get("availability") or "") if availability is None else availability
    c = (contrat or "").strip().upper()
    en = f"en {c} " if c in {"CDI", "CDD"} else ""
    pj = "mon CV et ma lettre de motivation en pièces jointes" if lettre else "mon CV en pièce jointe"
    return (
        "Madame, Monsieur,\n\n"
        f"Je vous soumets ma candidature {en}au poste de {titre_nettoye} et vous prie de trouver {pj}.\n\n"
        f"{disponibilite(availability)}, je me tiens à votre disposition pour un entretien.\n\n"
        f"Bien cordialement,\n{nom}\n"
    )


_PLACEHOLDER = re.compile(r"\[[^\]]+\]|<[^>]+>|\{[^}]+\}|\bTODO\b|\bXXX\b|INTITUL[ÉE] EXACT|R[ÉE]F[ÉE]RENCE SI", re.I)
_EMAIL = re.compile(r"^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$", re.I)


def verifier(to: str, subject: str, body: str, attachments: list[Path],
             candidate_emails: set[str] | None = None) -> list[str]:
    """Contrôles bloquants, indépendants du modèle. Renvoie la liste des refus."""
    own = cfg.candidate_emails() if candidate_emails is None else candidate_emails
    refus = []
    if not _EMAIL.match(to or ""):
        refus.append(f"destinataire invalide : {to!r}")
    elif to.strip().lower() in own:
        refus.append("destinataire = adresse du candidat")
    if _PLACEHOLDER.search(subject) or _PLACEHOLDER.search(body):
        refus.append("marqueur non résolu dans l'objet ou le corps")
    if not attachments:
        refus.append("aucune pièce jointe (le CV est obligatoire)")
    for p in attachments:
        if not p.is_file():
            refus.append(f"pièce jointe introuvable : {p}")
        elif p.suffix.lower() != ".pdf":
            refus.append(f"pièce jointe non PDF : {p.name}")
    if len(attachments) > 2:
        refus.append("plus de deux pièces jointes (CV + lettre au maximum)")
    return refus


def construire(args: argparse.Namespace) -> dict:
    titre = nettoyer_intitule(args.title)
    if not titre:
        raise SystemExit("intitulé vide après nettoyage")
    args.cv = args.cv or str(cfg.cv_path())
    attachments = [Path(args.cv)] + ([Path(args.letter)] if args.letter else [])
    candidate = cfg.candidate()
    name = cfg.candidate_name(candidate)
    sender = str(candidate.get("email") or cfg.application_email(candidate))
    subject = objet(titre, args.ref)
    body = corps(titre, args.contrat, lettre=bool(args.letter), nom=name,
                 availability=str(candidate.get("availability") or ""))
    refus = verifier(args.to, subject, body, attachments, cfg.candidate_emails(candidate))
    if refus:
        for r in refus:
            print("REFUS :", r, file=sys.stderr)
        raise SystemExit(2)

    msg = EmailMessage()
    msg["From"] = f"{name} <{sender}>"
    msg["To"] = args.to
    msg["Subject"] = subject
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=sender.rpartition("@")[2] or "localhost")
    msg.set_content(body)
    for p in attachments:
        msg.add_attachment(p.read_bytes(), maintype="application", subtype="pdf", filename=p.name)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "body.txt").write_text(body, encoding="utf-8")
    (out / "candidature.eml").write_bytes(bytes(msg))
    package = {
        "mode": "manual-only",
        "sent": False,
        "to": args.to,
        "cc": [],
        "bcc": [],
        "subject": subject,
        "body": body,
        "title_published": args.title,
        "title_clean": titre,
        "company": args.company,
        "contract": (args.contrat or "").upper(),
        "reference": args.ref or "",
        "attachments": [str(p) for p in attachments],
        "cv_sha256": hashlib.sha256(Path(args.cv).read_bytes()).hexdigest(),
        "url": args.url or "",
        "officialUrl": args.official_url or "",
        "composer": "compose_email.py (gabarit figé, aucune rédaction par le modèle)",
    }
    (out / "package.json").write_text(json.dumps(package, ensure_ascii=False, indent=2), encoding="utf-8")
    return package


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--title", required=True, help="intitulé tel que publié (sera nettoyé)")
    ap.add_argument("--company", required=True)
    ap.add_argument("--to", required=True, help="adresse officielle vérifiée sur la page employeur")
    ap.add_argument("--ref", default="", help="référence de l'annonce si elle existe")
    ap.add_argument("--contrat", default="", help="CDI ou CDD si connu ; vide sinon")
    ap.add_argument("--cv", default="", help="PDF du CV (défaut : cvPdf de candidate.json)")
    ap.add_argument("--letter", default="", help="PDF de lettre, seulement si l'annonce la demande")
    ap.add_argument("--url", default="")
    ap.add_argument("--official-url", default="")
    ap.add_argument("--out", required=True, help="dossier de sortie ($JC_DATA/drafts/<slug>)")
    args = ap.parse_args(argv)
    package = construire(args)
    print(json.dumps({k: package[k] for k in ("to", "subject", "title_clean", "attachments")}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
