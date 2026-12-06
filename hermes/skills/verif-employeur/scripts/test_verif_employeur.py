"""Tests hors ligne (aucun appel réseau) : python3 -m pytest -q, ou python3 -m unittest test_verif_employeur,
depuis ce dossier scripts/. Noms et SIREN fictifs."""
import datetime as dt
import unittest

import verif_employeur as v

TODAY = dt.date(2030, 1, 1)


class Registre(unittest.TestCase):
    def test_fuzzy_search_is_not_a_match(self):
        results = [{"nom_complet": "BETA ALPHA SERVICES (B.A.S.)", "nom_raison_sociale": "BETA ALPHA SERVICES", "siege": {}}]
        self.assertIsNone(v.registry_match("ALPHABETA CONSEIL", results))

    def test_homonym_prefers_same_postal_code(self):
        results = [
            {"siren": "100000001", "nom_complet": "EXEMPLE CONSEIL", "siege": {"code_postal": "99001"}, "activite_principale": "70.22Z"},
            {"siren": "100000002", "nom_complet": "EXEMPLE CONSEIL", "siege": {"code_postal": "99002"}, "activite_principale": "85.59A"},
        ]
        self.assertEqual(v.registry_match("EXEMPLE CONSEIL", results, "99002")["siren"], "100000002")

    def test_training_naf_alone_is_only_weak(self):
        r = {"etat_administratif": "A", "activite_principale": "85.59A", "date_creation": "2029-06-01", "tranche_effectif_salarie": "NN", "siren": "100000002"}
        weights = [w for w, _ in v.registry_signals(r, TODAY)]
        self.assertNotIn("fort", weights)  # de vrais employeurs (organismes de santé/formation) sont en NAF 85.59A

    def test_established_company_is_clean(self):
        r = {"etat_administratif": "A", "activite_principale": "62.01Z", "date_creation": "2010-01-01", "tranche_effectif_salarie": "32"}
        self.assertEqual(v.registry_signals(r, TODAY), [])


    SCI = {"etat_administratif": "A", "nature_juridique": "6540", "activite_principale": "68.20B",
           "date_creation": "2015-01-01", "tranche_effectif_salarie": "NN"}

    def test_declared_sci_without_staff_is_suspect(self):
        sig = v.registry_signals(self.SCI, TODAY, "SCI EXEMPLE IMMO")
        self.assertGreaterEqual(sum(2 if w == "fort" else 1 for w, _ in sig), 3)

    def test_homonym_sci_alone_is_only_weak(self):
        self.assertEqual([w for w, _ in v.registry_signals(self.SCI, TODAY, "Exemple Logiciels")], ["faible"])

    def test_real_company_preferred_over_homonym_sci(self):
        results = [dict(self.SCI, siren="1", nom_complet="EXEMPLE", siege={}),
                   {"siren": "2", "nom_complet": "EXEMPLE", "etat_administratif": "A", "nature_juridique": "5710",
                    "activite_principale": "62.01Z", "date_creation": "2016-01-01", "tranche_effectif_salarie": "03", "siege": {}}]
        self.assertEqual(v.registry_match("Exemple", results)["siren"], "2")

    def test_declared_holding_without_staff_is_suspect(self):
        r = {"etat_administratif": "A", "nature_juridique": "5499", "activite_principale": "64.20Z",
             "date_creation": "2012-06-01", "tranche_effectif_salarie": "00"}
        sig = v.registry_signals(r, TODAY, "EXEMPLE HOLDING")
        self.assertGreaterEqual(sum(2 if w == "fort" else 1 for w, _ in sig), 3)


class Clones(unittest.TestCase):
    def test_cloned_postings(self):
        cities = [f"Ville {i}" for i in range(1, 8)]
        jobs = [("Poste Exemple (H/F)", c) for c in cities]
        self.assertEqual(v.clone_signals(jobs)[0][0], "fort")

    def test_small_portal_is_fine(self):
        jobs = [("Développeur PHP", "Paris"), ("Développeur PHP", "Lyon"), ("Product designer", "Paris")]
        self.assertEqual(v.clone_signals(jobs), [])


class Texte(unittest.TestCase):
    def test_training_bait(self):
        for phrase in ["Une formation préalable de 4 semaines", "dispositif POEI", "financée par France Travail",
                       "mobilisez votre CPF", "une formation avant votre embauche"]:
            self.assertTrue(any(w == "fort" for w, _ in v.text_signals(phrase)), phrase)

    def test_normal_offer(self):
        self.assertEqual(v.text_signals("CDI, 2 ans d'expérience en PHP, télétravail partiel."), [])

    def test_contradiction_is_weak(self):
        s = v.text_signals("Ouvert aux profils en début de carrière. Poste confirmé, 2 ans d'exp minimum.")
        self.assertEqual([w for w, _ in s], ["faible"])



class ArnaquesTeletravail(unittest.TestCase):
    def strong(self, s):
        return any(w == "fort" for w, _ in v.text_signals(s))

    def test_scam_patterns(self):
        for phrase in ["Contactez-nous sur WhatsApp au +33 6 12 34 56 78 pour l'entretien",
                       "Vous achèterez le matériel informatique, il vous sera remboursé",
                       "Tâches en ligne rémunérées depuis chez vous",
                       "Gagnez jusqu'à 300 € par jour",
                       "un dépôt initial en USDT est requis"]:
            self.assertTrue(self.strong(phrase), phrase)

    def test_real_remote_offer_is_clean(self):
        s = "CDI 100 % télétravail, équipement fourni (MacBook), séminaire trimestriel à Lyon. Stack React/Node."
        self.assertEqual(v.text_signals(s), [])

    def test_freemail_recruiter_is_weak(self):
        self.assertEqual([w for w, _ in v.text_signals("Envoyez votre CV à recrutement.tech@gmail.com")], ["faible"])


class Homonymes(unittest.TestCase):
    def test_active_beats_closed_homonym(self):
        results = [
            {"siren": "100000003", "nom_complet": "EDITEUR EXEMPLE", "etat_administratif": "C", "siege": {"code_postal": "99001", "libelle_commune": "VILLE-A"}},
            {"siren": "111111111", "nom_complet": "EDITEUR EXEMPLE", "etat_administratif": "A", "siege": {"code_postal": "99002", "libelle_commune": "VILLE-B"}},
        ]
        self.assertEqual(v.registry_match("EDITEUR EXEMPLE", results)["siren"], "111111111")

    def test_city_breaks_tie_between_active(self):
        results = [
            {"siren": "1", "nom_complet": "ACME", "etat_administratif": "A", "siege": {"libelle_commune": "VILLE-A"}},
            {"siren": "2", "nom_complet": "ACME", "etat_administratif": "A", "siege": {"libelle_commune": "SAINT-EXEMPLE"}},
        ]
        self.assertEqual(v.registry_match("ACME", results, city="Saint-Éxemple")["siren"], "2")


class Score(unittest.TestCase):
    def test_single_strong_is_not_suspect(self):
        import unittest.mock as m
        with m.patch.object(v, "registry_search", return_value=[{"siren": "1", "nom_complet": "ACME", "etat_administratif": "A", "activite_principale": "62.01Z", "date_creation": "2010-01-01", "tranche_effectif_salarie": "12", "siege": {}}]), \
             m.patch.object(v, "rdap", side_effect=RuntimeError("off")):
            res = v.verify("ACME", text="Formation possible via votre CPF après embauche.", today=TODAY)
        self.assertEqual(res["verdict"], "A_VERIFIER")


class Memoire(unittest.TestCase):
    def setUp(self):
        import tempfile, pathlib
        d = pathlib.Path(tempfile.mkdtemp())
        self.old = (v.CACHE, v.APPLICATIONS)
        v.CACHE, v.APPLICATIONS = d / "c.json", d / "a.jsonl"
        v.APPLICATIONS.write_text('{"status": "POSTULE", "company": "Cabinet Exemple"}\n')

    def tearDown(self):
        v.CACHE, v.APPLICATIONS = self.old

    def test_already_applied_skips_registry(self):
        import unittest.mock as m
        with m.patch.object(v, "verify", side_effect=AssertionError("ne doit pas revérifier")):
            res = v.verify_cached("Cabinet Exemple", text="CDI Symfony, client confidentiel", today=TODAY)
        self.assertEqual(res["verdict"], "OK")
        self.assertTrue(res["cache"])

    def test_known_agency_still_reads_new_offer_text(self):
        res = v.verify_cached("Cabinet Exemple", text="Contactez-nous sur WhatsApp au +33 6 12 34 56 78 pour l'entretien. Gagnez 300 € par jour.", today=TODAY)
        self.assertEqual(res["verdict"], "SUSPECT")

    def test_verdict_is_remembered(self):
        import unittest.mock as m
        fake = {"verdict": "OK", "score": 0, "forts": [], "faibles": [], "non_verifie": [], "faits": {"siren": "1"}}
        with m.patch.object(v, "verify", return_value=fake):
            v.verify_cached("Nouveau Cabinet", today=TODAY)
        self.assertIn(v.norm("Nouveau Cabinet"), v._cache_load())
        with m.patch.object(v, "verify", side_effect=AssertionError("cache ignoré")):
            self.assertTrue(v.verify_cached("Nouveau Cabinet", today=TODAY)["cache"])


class AdressesDuCandidat(unittest.TestCase):
    def test_candidate_own_address_is_not_a_recruiter_signal(self):
        import unittest.mock as m
        with m.patch.object(v, "candidate_emails", return_value={"alex.martin@gmail.example.com", "alex.martin@gmail.com"}):
            self.assertEqual(v.text_signals("Ma candidature envoyée depuis alex.martin@gmail.com"), [])
            self.assertEqual([w for w, _ in v.text_signals("Écrivez à rh.recrutement@gmail.com")], ["faible"])


if __name__ == "__main__":
    unittest.main()
