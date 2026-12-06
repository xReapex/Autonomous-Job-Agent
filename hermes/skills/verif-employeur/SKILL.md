---
name: verif-employeur
description: "Vérifier qu'un employeur ou un cabinet de recrutement est réel AVANT de postuler, avant un entretien, ou dès qu'un recruteur appelle, envoie un mail, un lien de « préparation au test », parle de formation, de CPF ou de France Travail. Détecte les faux recrutements qui vendent une formation et les arnaques au télétravail. À utiliser aussi quand l'utilisateur dit « ça me semble bizarre », « c'est une arnaque ? », « qui est cette boîte »."
version: 1.1.0
author: Hermes Agent
license: MIT
platforms: [linux, macos]
metadata:
  hermes:
    tags: [jobs, applications, fraud, verification]
    related_skills: [autonomous-job-applications]
---

# Vérifier un employeur

## Pourquoi ce skill existe

Une candidature envoyée à un employeur qui n'existe pas expose le candidat à un faux
recrutement. Les indices typiques, qui ne valent qu'additionnés :
- le nom affiché n'est pas au registre des entreprises ;
- son domaine est récent et appartient à un tiers, souvent un organisme de formation
  (NAF 85.5x) sans salarié déclaré ;
- le même intitulé est publié dans de nombreuses villes sur un portail ATS public ;
- l'entretien ou le mail suivant parle de « formation » ;
- un lien de « préparation au test » mène au site d'un organisme de formation (Qualiopi,
  « éligible aux financements OPCO et France Travail »), et la signature donne son adresse.

Le schéma : une offre attractive et un entretien sympathique, puis une formation financée par
le CPF ou par France Travail (POEI, AFPR), et l'embauche n'arrive pas. On ne traite pas le
symptôme en mettant un nom sur liste noire. On vérifie **chaque** employeur avant d'agir.

## Quand l'utiliser

1. **Avant tout envoi de candidature** (agent autonome) : c'est obligatoire et ça passe avant
   l'ouverture du formulaire.
2. **Dès qu'un recruteur se manifeste** (appel, mail, invitation à un entretien) : relancer la
   vérification avec le texte du mail et ses liens.
3. **Quand l'utilisateur a un doute** sur une société.

## Procédure

```bash
python3 "$JC_ROOT/hermes/skills/verif-employeur/scripts/verif_employeur.py" \
  --company "<employeur affiché>" --url "<URL offre>" --apply-url "<URL formulaire>" \
  [--site <domaine officiel>] [--text-file <offre, mail ou notes d'entretien>] [--link <URL>] \
  [--location <ville>] [--json] [--no-cache]
```

(Le prompt de mission fournit le chemin absolu exact. Une fois le skill lié dans
`$HERMES_HOME/skills/`, le même script est aussi accessible par ce lien.)

Le script s'appuie uniquement sur des sources publiques françaises, avec la bibliothèque
standard de Python :

| Contrôle | Source | Signal fort | Signal faible |
|---|---|---|---|
| Registre | recherche-entreprises.api.gouv.fr | employeur nommé « SCI… » / société civile / holding dans l'annonce et confirmé comme tel au registre (ces structures ne recrutent pas de développeur) | introuvable ; fermée ; NAF formation (85.xx) ; créée il y a moins d'un an ; aucun salarié ; seule une SCI ou holding homonyme trouvée (homonyme probable : ses autres attributs sont ignorés) |
| Domaine | RDAP (rdap.nic.fr, rdap.org) | domaine détenu par un organisme de formation ; employeur hors registre avec un domaine récent détenu par un tiers (si `--site`) | domaine de moins d'un an ; titulaire différent ; site vide ou « Web space not ready » |
| Offres clonées | portail Manatal `careers-page.com/<tenant>` | même intitulé dans 6 villes ou plus, ou 20 offres dans 10 villes | – |
| Texte (offre, mail, entretien) | regex | formation préalable, POEI, AFPR, CPF, frais | annonce contradictoire (débutant ET confirmé) ; adresse du recruteur identique à celle du titulaire du domaine |
| Arnaques au télétravail | regex | contact WhatsApp/Telegram, matériel à acheter puis « remboursé », chèque, « tâches rémunérées », gains par jour, dépôt/USDT | recruteur en @gmail/@outlook… (sauf les adresses du candidat lui-même) |
| Liens du recruteur | page et scripts | le lien mène au site d'un organisme de formation (Qualiopi, OPCO, NDA) | – |

Verdict et code de sortie. Le score vaut 2 points par signal fort et 1 par signal faible.
**Un indice isolé ne suffit jamais** : il faut le total de plusieurs éléments, pour ne pas
écarter une offre sur un malentendu.
- **OK (0)** : score 0 ou 1. On continue.
- **A_VERIFIER (1)** : score 2. On postule et on cite les signaux dans le rapport.
- **SUSPECT (2)** : score de 3 ou plus. **On ne postule pas.** On note
  `[ABANDON] recrutement suspect : <signaux>` et on prévient l'utilisateur avec les preuves.

Un appel réseau qui échoue n'est jamais un signal : il apparaît dans « non vérifié ».

### Mémoire

Un employeur ou un cabinet déjà vérifié OK/A_VERIFIER dans les 90 derniers jours
(`$JC_DATA/employeurs_verifies.json`), ou chez qui une candidature est déjà partie
(`$JC_DATA/applications.jsonl`, statut `POSTULE`), n'est pas revérifié au registre : seul le
texte de la NOUVELLE annonce est contrôlé (les arnaques se lisent dans l'annonce).
`--no-cache` force une vérification complète.

## Offres en télétravail complet

Ce sont les plus exposées aux arnaques. Hors de la zone de l'utilisateur, on n'envoie que sur un
verdict OK, ou A_VERIFIER avec un SIREN actif trouvé (`faits.siren`). Toujours passer la
description complète en `--text-file`. Si l'employeur réel n'est pas nommé, on abandonne.

## Quand le recruteur est déjà en contact avec l'utilisateur

- Relance le script avec `--text-file` (le mail) et `--link` pour chaque lien du mail.
- Dans le mail d'un recruteur, ce sont les liens qui révèlent le plus : une « préparation »,
  un « accès au test » ou une « inscription » mènent souvent au vrai métier de la société.
- Conseils à donner en cas de SUSPECT : ne fournir ni CPF, ni identifiant France Travail, ni
  IBAN, ni pièce d'identité, ni carte Vitale avant un contrat signé qui nomme un employeur avec
  son SIREN. Une seule question à poser : « Quelle entreprise m'embauche, avec son SIREN et une
  date de début, sans formation préalable ? »
- Signalements possibles : le conseiller France Travail, et moncompteformation.gouv.fr
  (rubrique fraude) si le CPF est visé.

## Après un cas confirmé

1. Ajoute l'employeur à `employerBlacklist` dans `config/candidate.json` (et à la section
   « Employeurs en liste noire » de `config/criteria.md`), puis redémarre le cockpit
   (`systemctl --user restart aja-cockpit`).
2. Si un signal nouveau a permis de le détecter, ajoute-le au script avec un test dans
   `scripts/test_verif_employeur.py`. Ce skill doit apprendre de chaque cas.

## Pièges

- La recherche du registre est floue (elle renvoie aussi des noms voisins, mots inversés). Le script
  exige une vraie correspondance de nom et, pour le titulaire d'un domaine, préfère la société
  domiciliée au même code postal : deux sociétés différentes peuvent porter le même nom.
- Homonymes : une société fermée peut masquer l'éditeur actif du même nom ; le script préfère
  une société active, puis celle de la même ville (`--location`).
- Un cabinet de recrutement légitime est enregistré (NAF 78.10Z ou 70.22Z), a un site vivant et
  nomme son client à un moment du processus. Un intermédiaire n'est pas suspect en soi.
- Les annonces reprises sur Talent.com ou Indeed masquent souvent le vrai nom. Remonte au
  formulaire officiel derrière le bouton « Postuler » avant de vérifier.
- Les contrôles registre et domaine sont propres à la France. Ailleurs, le verdict repose sur le
  texte, les offres clonées et les liens ; le registre apparaît alors en « non vérifié » ou
  « introuvable » (signal faible seulement).
