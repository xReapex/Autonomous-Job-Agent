#!/usr/bin/env python3
"""Vérifie qu'un employeur est réel avant de postuler (ou avant un entretien).

Un faux recrutement typique : employeur absent du registre, domaine récent détenu par un organisme
de formation, offres clonées dans de nombreuses villes, puis « formation » proposée en entretien.
Aucun de ces indices ne suffit seul ; le script les additionne.

Usage :
  verif_employeur.py --company "Recruteur Exemple" --url https://www.careers-page.com/<tenant>/job/<id>
  verif_employeur.py --company "Acme" --site acme.fr --text-file offre.txt [--json]

Fichiers (Job Cockpit) : mémoire $JC_DATA/employeurs_verifies.json, historique
$JC_DATA/applications.jsonl ; les adresses du candidat (config/candidate.json) ne sont jamais
comptées comme « recruteur sur messagerie grand public ».

Verdicts (code de sortie), score = 2 par signal fort + 1 par signal faible :
  OK (0)         score 0-1 ;
  A_VERIFIER (1) score 2 : on peut postuler, le noter dans le rapport ;
  SUSPECT (2)    score ≥ 3 (plusieurs éléments) : ne pas postuler, [ABANDON] recrutement suspect ;
  (3)            erreur d'usage.
Seulement la bibliothèque standard. Les appels réseau qui échouent ne deviennent jamais un
signal : ils sont listés dans « non_verifie ».
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
from pathlib import Path
import os
import re
import sys
import unicodedata
import urllib.parse
import urllib.request

# ---------------------------------------------------------------- chemins (Job Cockpit)
# Le script vit dans <JC_ROOT>/hermes/skills/verif-employeur/scripts/ ; s'il est lancé via un lien
# depuis $HERMES_HOME/skills, resolve() remonte quand même au dépôt.
_JC_ROOT = Path(os.environ.get("JC_ROOT") or Path(__file__).resolve().parents[4])
try:
    sys.path.insert(0, str(_JC_ROOT / "agent"))
    import jc_config as _cfg  # noqa: E402

    DATA_DIR = _cfg.data_dir(create=False)
except Exception:  # hors dépôt : variables d'environnement seules
    _cfg = None
    DATA_DIR = Path(os.environ.get("JC_DATA") or _JC_ROOT / "data")


def candidate_emails() -> set[str]:
    """Adresses du candidat : jamais un signal « recruteur sur messagerie grand public »."""
    try:
        return _cfg.candidate_emails() if _cfg else set()
    except Exception:
        return set()


UA = "verif-employeur/1.0"
TIMEOUT = 15

# Codes NAF de la formation : un « employeur » dont c'est l'activité et qui recrute des
# techniciens ou développeurs en masse vend le plus souvent une formation, pas un poste.
NAF_FORMATION = re.compile(r"^85\.(5[0-9]|4[0-9]|3[0-9])")
# Structures that do not hire salaried developers: civil companies (legal category 65xx: SCI, SCP…),
# holdings (64.20Z), letting of own property (68.20A/B), property dealers (68.10Z), building managers
# (68.32B). The registry often returns a homonymous SCI of the real employer, so the signal is strong
# only when the offer itself names the employer as an SCI / civil company / holding.
NAF_NON_EMPLOYEUR = re.compile(r"^(?:64\.20Z|68\.20[AB]|68\.10Z|68\.32B)$")
NAME_NON_EMPLOYEUR = re.compile(r"\bs\.?c\.?i\b|soci[ée]t[ée] civile|\bholding\b", re.I)


def odd_structure(r: dict) -> bool:
    return str(r.get("nature_juridique") or "").startswith("65") or bool(NAF_NON_EMPLOYEUR.match(r.get("activite_principale") or ""))
PARKED = re.compile(r"web space not ready|domain (?:is )?for sale|ce domaine est (?:à vendre|en vente)|"
                    r"site en construction|under construction|coming soon|parked domain|"
                    r"this domain (?:may be|is) for sale|page par d[ée]faut|default web page", re.I)
# Texte de l'offre ou compte rendu d'entretien.
TRAINING_BAIT = re.compile(
    r"formation (?:pr[ée]alable|obligatoire|qualifiante|certifiante|intensive|initiale)|"
    r"\bpoei\b|\bafpr\b|\bcpf\b|compte personnel de formation|financ[ée]e? par (?:france travail|p[ôo]le emploi|votre cpf)|"
    r"avant (?:votre |l['’])?(?:embauche|int[ée]gration|prise de poste)[^.]{0,60}formation|"
    r"formation[^.]{0,60}avant (?:votre |l['’])?(?:embauche|int[ée]gration|prise de poste)|"
    r"frais (?:d['’]inscription|de dossier|de formation)", re.I)
# Arnaques typiques des offres « 100 % télétravail ».
REMOTE_SCAM = re.compile(
    r"(?:contact(?:ez|er)?|écrivez|écrire|joindre|candidat\w*)[^.]{0,60}\b(?:whats ?app|telegram|signal)\b|"
    r"\b(?:whats ?app|telegram)\b[^.]{0,40}(?:\+?\d[\d .]{7,}|recrut|entretien)|"
    r"(?:achat|ach[eè]t\w*|avance\w*|financ\w*)[^.]{0,40}(?:matériel|équipement|ordinateur|logiciel)[^.]{0,60}(?:rembours|vous sera)|"
    r"\bchèques?\b[^.]{0,60}(?:encaiss|déposer|matériel)|"
    r"tâches?\s+(?:en ligne\s+)?rémunérées|missions? (?:simples|faciles) (?:en ligne|depuis chez vous)|"
    r"(?:gagnez|gagner)\s+(?:jusqu['’]à\s+)?\d[\d .]*\s*(?:€|euros)\s*(?:par|/)\s*(?:jour|semaine)|"
    r"(?:dépôt|investissement|recharge)\s+(?:initial|en crypto|usdt)|\busdt\b", re.I)
FREEMAIL_RECRUITER = re.compile(r"[\w.+-]+@(?:gmail|outlook|hotmail|yahoo|proton(?:mail)?|icloud|gmx)\.\w+", re.I)
CONTRADICTION_JUNIOR = re.compile(r"d[ée]but de carri[èe]re|d[ée]butant|junior|sans exp[ée]rience", re.I)
CONTRADICTION_SENIOR = re.compile(r"poste confirm[ée]|\bconfirm[ée]\b|(?:minimum|au moins)\s*\d+\s*ans|\d+\s*ans d['’]exp", re.I)


def norm(value: str) -> str:
    value = unicodedata.normalize("NFD", value or "").encode("ascii", "ignore").decode().lower()
    value = re.sub(r"\b(sas|sasu|sarl|sa|eurl|sci|groupe|group|france|h/f|f/h)\b", " ", value)
    return re.sub(r"[^a-z0-9]+", "", value)


def get(url: str, accept: str = "*/*") -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            return resp.status, resp.read(800_000).decode("utf-8", "replace")
    except urllib.error.HTTPError as err:
        return err.code, ""


def text_of(page: str) -> str:
    page = re.sub(r"<script.*?</script>|<style.*?</style>", " ", page, flags=re.S | re.I)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", page))).strip()


# ---------------------------------------------------------------- registre
def registry_search(name: str) -> list[dict]:
    q = urllib.parse.quote(name)
    status, body = get(f"https://recherche-entreprises.api.gouv.fr/search?q={q}&per_page=10", "application/json")
    if status != 200:
        raise RuntimeError(f"registre HTTP {status}")
    return json.loads(body).get("results", [])


def _names(r: dict) -> list[str]:
    siege = r.get("siege") or {}
    names = [r.get("nom_complet"), r.get("nom_raison_sociale"), r.get("sigle"), siege.get("nom_commercial")]
    return [n for n in names + (siege.get("liste_enseignes") or []) if n]


def registry_matches(name: str, results: list[dict]) -> list[dict]:
    """Toutes les sociétés dont le nom correspond vraiment (la recherche est floue : elle renvoie
    aussi des noms qui ne partagent que quelques mots, dans un autre ordre)."""
    target = norm(name)
    if len(target) < 3:
        return []
    out = []
    for r in results:
        for n in _names(r):
            nn = norm(n)
            if nn and (nn == target or (len(target) >= 5 and (target in nn or nn in target))):
                out.append(r)
                break
    return out


def registry_match(name: str, results: list[dict], postal_code: str = "", city: str = "") -> dict | None:
    """Homonymes (une société fermée peut masquer l'entreprise active du même nom) : on préfère une
    société active, puis celle du même code postal ou de la même ville."""
    matches = registry_matches(name, results)
    if not matches:
        return None
    cityn = norm(city)

    def rank(r: dict) -> tuple:
        siege = r.get("siege") or {}
        same_place = bool((postal_code and siege.get("code_postal") == postal_code)
                          or (cityn and cityn in norm(siege.get("libelle_commune") or "")))
        return (r.get("etat_administratif") != "A", odd_structure(r), not same_place)

    return sorted(matches, key=rank)[0]


def registry_signals(r: dict, today: dt.date, company: str = "") -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    declared = bool(NAME_NON_EMPLOYEUR.search(company or ""))
    if odd_structure(r) and not declared:
        # An SCI/holding while the offer names an ordinary company: almost always a homonym.
        # Its age and headcount say nothing about the real employer.
        return [("faible", f"seule une SCI ou holding homonyme trouvée au registre ({r.get('nom_complet')}, NAF "
                           f"{r.get('activite_principale')}) : employeur réel non identifié")]
    if r.get("etat_administratif") != "A":
        out.append(("faible", f"entreprise fermée au registre (SIREN {r.get('siren')}) — rachat ou changement de nom possible"))
    naf = r.get("activite_principale") or ""
    if NAF_FORMATION.match(naf):
        out.append(("faible", f"activité déclarée = formation (NAF {naf}, SIREN {r.get('siren')})"))
    created = r.get("date_creation")
    if created:
        age = (today - dt.date.fromisoformat(created)).days
        if age < 365:
            out.append(("faible", f"société créée il y a {age} jours ({created})"))
    no_staff = r.get("tranche_effectif_salarie") in (None, "NN", "00")
    odd = odd_structure(r)
    if odd:
        out.append(("fort", f"l'employeur de l'annonce est une SCI / société civile / holding "
                            f"(catégorie {r.get('nature_juridique')}, NAF {naf}) : ce type de structure ne recrute pas de développeur"))
    if no_staff and created and (odd or (today - dt.date.fromisoformat(created)).days < 3 * 365):
        out.append(("faible", "aucun effectif salarié déclaré"))
    return out


# ---------------------------------------------------------------- domaine
def rdap(domain: str) -> dict:
    base = "https://rdap.nic.fr/domain/" if domain.endswith(".fr") else "https://rdap.org/domain/"
    status, body = get(base + domain, "application/rdap+json")
    if status != 200:
        raise RuntimeError(f"RDAP HTTP {status}")
    data = json.loads(body)
    info = {"domain": domain, "registered": None, "registrant": None, "postal_code": None}
    for event in data.get("events", []):
        if event.get("eventAction") == "registration":
            info["registered"] = event.get("eventDate", "")[:10]
    for ent in data.get("entities", []):
        if "registrant" in (ent.get("roles") or []):
            card = (ent.get("vcardArray") or [None, []])[1]
            for item in card:
                if item[0] in ("org", "fn") and isinstance(item[3], str) and item[3].strip() and not info["registrant"]:
                    info["registrant"] = item[3].strip()
                if item[0] == "adr" and isinstance(item[3], list) and len(item[3]) > 5 and item[3][5]:
                    info["postal_code"] = str(item[3][5]).strip()
    return info


def guess_domains(company: str) -> list[str]:
    slug = norm(company)
    return [f"{slug}.fr", f"{slug}.com"] if len(slug) >= 4 else []


# ---------------------------------------------------------------- offres clonées
def manatal_listing(url: str) -> tuple[str, list[tuple[str, str]]] | None:
    """careers-page.com/<tenant> : liste publique des offres du même portail."""
    m = re.match(r"https?://(?:www\.)?careers-page\.com/([^/?#]+)", url or "")
    if not m:
        return None
    tenant = m.group(1)
    status, body = get(f"https://www.careers-page.com/{tenant}")
    if status != 200:
        raise RuntimeError(f"portail HTTP {status}")
    txt = text_of(body)
    jobs = re.findall(r"Apply (.+?) ([A-ZÉÈÀÂÎÔ][\wéèêàâîôç' -]+), France", txt)
    return tenant, [(t.strip(), c.strip()) for t, c in jobs]


def clone_signals(jobs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    if not jobs:
        return []
    by_title: dict[str, set[str]] = {}
    for title, city in jobs:
        by_title.setdefault(norm(title), set()).add(city)
    worst = max(by_title.values(), key=len)
    cities = len({c for _, c in jobs})
    if len(worst) >= 6 or (len(jobs) >= 20 and cities >= 10):
        return [("fort", f"{len(jobs)} offres sur le même portail dans {cities} villes, "
                         f"dont un même intitulé dans {len(worst)} villes (offres clonées)")]
    return []


# ---------------------------------------------------------------- texte
def text_signals(text: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for m in TRAINING_BAIT.finditer(text or ""):
        out.append(("fort", f"formation/financement évoqué : « {m.group(0)} »"))
        break
    # Chaque schéma d'arnaque distinct compte (au plus 3) : deux schémas = plusieurs éléments.
    vus = []
    for m in REMOTE_SCAM.finditer(text or ""):
        if len(vus) < 3 and not any(m.start() < e for e in vus):
            vus.append(m.end())
            out.append(("fort", f"schéma d'arnaque au télétravail : « {m.group(0)[:80]} »"))
    mail = FREEMAIL_RECRUITER.search(text or "")
    if mail and mail.group(0).lower() not in candidate_emails():
        out.append(("faible", f"contact recruteur sur une messagerie grand public ({mail.group(0).split('@')[1]})"))
    if text and CONTRADICTION_JUNIOR.search(text) and CONTRADICTION_SENIOR.search(text):
        out.append(("faible", "annonce contradictoire : profil débutant ET poste confirmé"))
    return out


TRAINING_SITE = re.compile(r"organisme de formation|qualiopi|[ée]ligible (?:au |aux )?(?:cpf|financements?)|"
                           r"financements? (?:opco|cpf|france travail)|mon ?compte ?formation|\bnda\b ?:", re.I)


def page_is_training(url: str) -> str:
    """Une page liée par le recruteur (préparation au test, inscription…) qui est en réalité le
    site d'un organisme de formation. Lit le HTML et les deux premiers scripts du même site."""
    status, body = get(url)
    if status >= 400:
        return ""
    blobs = [body]
    origin = re.match(r"https?://[^/]+", url).group(0)
    for src in re.findall(r'<script[^>]+src="(/[^"]+\.js)"', body)[:2]:
        try:
            blobs.append(get(origin + src)[1])
        except Exception:
            pass
    title = re.search(r"<title>(.*?)</title>", body, re.S | re.I)
    for blob in blobs:
        m = TRAINING_SITE.search(blob)
        if m:
            return f"{url} est le site d'un organisme de formation (« {m.group(0)} »{', titre : ' + title.group(1).strip() if title else ''})"
    return ""


# ---------------------------------------------------------------- orchestration
def verify(company: str, url: str = "", apply_url: str = "", site: str = "", text: str = "",
           today: dt.date | None = None, links: list[str] | None = None, location: str = "") -> dict:
    today = today or dt.date.today()
    signals: list[tuple[str, str]] = []
    unverified: list[str] = []
    facts: dict = {"company": company}

    # 1. Registre
    match = None
    try:
        results = registry_search(company)
        matches = registry_matches(company, results)
        match = registry_match(company, results, city=location)
        if match and len(matches) > 1:
            facts["homonymes"] = len(matches)
        if match:
            facts["siren"] = match.get("siren")
            facts["registre"] = f"{match.get('nom_complet')} — NAF {match.get('activite_principale')}, créée {match.get('date_creation')}"
            signals += registry_signals(match, today, company)
        else:
            signals.append(("faible", f"« {company} » introuvable au registre des entreprises"))
    except Exception as err:  # réseau : jamais un signal
        unverified.append(f"registre ({err})")

    # 2. Domaine (explicite = signal fort possible ; deviné = faible)
    candidates = [(site, True)] if site else [(d, False) for d in guess_domains(company)]
    for domain, explicit in candidates:
        domain = re.sub(r"^https?://", "", domain).split("/")[0].removeprefix("www.")
        try:
            info = rdap(domain)
        except Exception:
            continue
        facts["domaine"] = info
        weight = "fort" if explicit else "faible"
        young = info["registered"] and (today - dt.date.fromisoformat(info["registered"])).days < 365
        registrant = info.get("registrant") or ""
        foreign = registrant and norm(registrant) not in norm(company) and norm(company) not in norm(registrant)
        if young:
            signals.append(("faible", f"domaine {domain} créé le {info['registered']}"))
        if foreign:
            signals.append(("faible", f"domaine {domain} détenu par « {registrant} », pas par l'employeur"))
            try:
                owner = registry_match(registrant, registry_search(registrant), info.get("postal_code") or "")
            except Exception as err:
                owner = None
                unverified.append(f"registre du titulaire ({err})")
            if owner:
                facts["titulaire_domaine"] = f"{owner.get('nom_complet')} — SIREN {owner.get('siren')}, NAF {owner.get('activite_principale')}"
                if NAF_FORMATION.match(owner.get("activite_principale") or ""):
                    signals.append(("fort", f"le domaine appartient à un organisme de formation : {owner.get('nom_complet')} (NAF {owner.get('activite_principale')})"))
        if young and foreign and not match:
            signals.append((weight, "employeur absent du registre, domaine récent détenu par un tiers"))
        try:
            status, body = get(f"https://{domain}")
            page = text_of(body)
            # Seul un site parqué compte : beaucoup de vrais sites refusent les robots (403/503).
            if PARKED.search(page) or (status == 200 and len(page) < 80):
                signals.append(("faible", f"site {domain} vide ou non publié ({page[:60]!r})"))
        except Exception:
            pass  # injoignable depuis ce serveur : pas un indice
        break
    else:
        if not site:
            unverified.append("domaine (aucun domaine trouvé ; passer --site)")

    # 3. Offres clonées sur le portail
    for link in (apply_url, url):
        try:
            listing = manatal_listing(link)
        except Exception as err:
            unverified.append(f"portail ({err})")
            listing = None
        if listing:
            facts["portail"] = {"tenant": listing[0], "offres": len(listing[1])}
            signals += clone_signals(listing[1])
            break

    # 4. Texte de l'offre / mail du recruteur / compte rendu d'entretien
    signals += text_signals(text)
    owner_cp = (facts.get("domaine") or {}).get("postal_code")
    if owner_cp and re.search(rf"\b{owner_cp}\b", text or "") and "titulaire_domaine" in facts:
        signals.append(("faible", f"l'adresse du recruteur ({owner_cp}) est celle du titulaire du domaine : {facts['titulaire_domaine']}"))

    # 5. Liens envoyés par le recruteur (« préparez votre test ici », inscription…)
    found_links = list(dict.fromkeys((links or []) + re.findall(r"https?://[^\s<>\"')]+", text or "")))
    for link in found_links[:6]:
        if re.search(r"linkedin\.|google\.|welcometothejungle|indeed\.|hellowork|talent\.com|careers-page\.com", link):
            continue
        try:
            hit = page_is_training(link)
        except Exception as err:
            unverified.append(f"lien {link} ({err})")
            continue
        if hit:
            signals.append(("fort", hit))

    strong = [s for w, s in signals if w == "fort"]
    weak = [s for w, s in signals if w == "faible"]
    # Score : fort = 2 points, faible = 1. Le verdict est le total de plusieurs éléments : un indice
    # isolé ne suffit jamais, pour ne pas écarter une offre sur un malentendu.
    # SUSPECT ≥ 3 ; A_VERIFIER = 2 ; OK sinon.
    score = 2 * len(strong) + len(weak)
    verdict = "SUSPECT" if score >= 3 else ("A_VERIFIER" if score == 2 else "OK")
    return {"verdict": verdict, "score": score, "forts": strong, "faibles": weak, "non_verifie": unverified, "faits": facts}


# Mémoire des vérifications (inutile de revérifier un employeur déjà connu). Un employeur ou un
# cabinet déjà vérifié OK/A_VERIFIER dans les 90 derniers jours, ou chez qui une candidature est déjà partie,
# n'est pas revérifié au registre : seul le texte de la NOUVELLE annonce est contrôlé (les
# arnaques se lisent dans l'annonce).
CACHE = DATA_DIR / "employeurs_verifies.json"
APPLICATIONS = DATA_DIR / "applications.jsonl"
CACHE_DAYS = 90


def _cache_load() -> dict:
    try:
        return json.loads(CACHE.read_text())
    except (OSError, ValueError):
        return {}


def _cache_save(data: dict) -> None:
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CACHE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1))
    os.replace(tmp, CACHE)


def already_applied(company: str) -> bool:
    key = norm(company)
    if len(key) < 3:
        return False
    try:
        with APPLICATIONS.open(encoding="utf-8") as fh:
            for line in fh:
                if '"POSTULE"' not in line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if row.get("status") == "POSTULE" and norm(row.get("company") or "") == key:
                    return True
    except OSError:
        pass
    return False


def known_good(company: str, today: dt.date) -> str:
    """Raison pour laquelle l'employeur est déjà validé, ou chaîne vide."""
    entry = _cache_load().get(norm(company))
    if entry and entry.get("verdict") in ("OK", "A_VERIFIER"):
        try:
            if (today - dt.date.fromisoformat(entry["date"])).days <= CACHE_DAYS:
                return f"déjà vérifié le {entry['date']} ({entry['verdict']})"
        except (KeyError, ValueError):
            pass
    if already_applied(company):
        return "candidature déjà envoyée chez cet employeur"
    return ""


def remember(company: str, res: dict, today: dt.date) -> None:
    key = norm(company)
    if len(key) < 3 or res["verdict"] == "SUSPECT" or res.get("cache"):
        return
    data = _cache_load()
    data[key] = {"nom": company, "verdict": res["verdict"], "date": today.isoformat(),
                 "siren": res["faits"].get("siren", "")}
    _cache_save(data)


def verify_cached(company: str, url: str = "", apply_url: str = "", site: str = "", text: str = "",
                  links: list[str] | None = None, location: str = "", today: dt.date | None = None) -> dict:
    today = today or dt.date.today()
    # A declared SCI / holding is never exempted from the registry check by past applications.
    reason = "" if NAME_NON_EMPLOYEUR.search(company or "") else known_good(company, today)
    if reason:
        sig = text_signals(text or "")
        strong = [s for w, s in sig if w == "fort"]
        weak = [s for w, s in sig if w == "faible"]
        score = 2 * len(strong) + len(weak)
        verdict = "SUSPECT" if score >= 3 else ("A_VERIFIER" if score == 2 else "OK")
        return {"verdict": verdict, "score": score, "forts": strong, "faibles": weak,
                "non_verifie": [], "faits": {"cache": reason}, "cache": True}
    res = verify(company, url, apply_url, site, text, links=links, location=location, today=today)
    remember(company, res, today)
    return res



def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--company", required=True, help="employeur affiché (et le vrai si connu)")
    ap.add_argument("--url", default="", help="URL de l'offre")
    ap.add_argument("--apply-url", default="", help="URL du formulaire de candidature")
    ap.add_argument("--site", default="", help="site officiel de l'employeur, si connu")
    ap.add_argument("--text", default="", help="texte de l'offre ou notes d'entretien")
    ap.add_argument("--text-file", default="", help="fichier contenant ce texte")
    ap.add_argument("--location", default="", help="ville de l'offre (départage les homonymes)")
    ap.add_argument("--link", action="append", default=[], help="lien envoyé par le recruteur (répétable)")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--no-cache", action="store_true", help="revérifier même un employeur déjà validé")
    args = ap.parse_args(argv)
    text = args.text
    if args.text_file:
        with open(args.text_file, encoding="utf-8", errors="replace") as fh:
            text += "\n" + fh.read()
    if args.no_cache:
        res = verify(args.company, args.url, args.apply_url, args.site, text, links=args.link, location=args.location)
    else:
        res = verify_cached(args.company, args.url, args.apply_url, args.site, text, links=args.link, location=args.location)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print(f"VERDICT {res['verdict']} (score {res['score']}) — {args.company}")
        for s in res["forts"]:
            print(f"  [fort]   {s}")
        for s in res["faibles"]:
            print(f"  [faible] {s}")
        for s in res["non_verifie"]:
            print(f"  [non vérifié] {s}")
        for k, v in res["faits"].items():
            print(f"  {k}: {v}")
    return {"OK": 0, "A_VERIFIER": 1, "SUSPECT": 2}[res["verdict"]]


if __name__ == "__main__":
    sys.exit(main())
