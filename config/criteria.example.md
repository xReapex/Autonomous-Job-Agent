# Targeting criteria — copy to `config/criteria.md` and edit

<!--
This file is injected verbatim at the end of the application agent's prompt and wins over
everything else in it. Write it in the language of your job market (the agent prompts are in
French because the product targets French job boards; English works too).

Replace every `<...>` placeholder. Values shown as "Exemple" illustrate a fictitious persona
(Alex Martin, full-stack PHP/Symfony + TypeScript/React developer, 5 years, living in
Vincennes, Île-de-France) — they are NOT defaults you must keep.

Structured values used by the radar/scanner (keywords, geography, salary floor, commute limit,
contract switches) live in `config/candidate.json`; keep both files consistent.
Policy toggles are marked [TOGGLE] with their default value.
-->

## Poste cible
- Métier visé : `<your target role(s)>`
  - Exemple : développeur back-end, front-end ou full stack.
- Stack / compétences cœur (axes du CV) : `<your core skills>`
  - Exemple : PHP/Symfony, JavaScript/TypeScript/React/Node.js.
- Rôles proches acceptés aussi : `<adjacent roles, or "aucun">`
  - Exemple : chef de projet digital/web technique, intégrateur web, product owner technique.
- Rôles exclus : `<excluded roles>`
  - Exemple : support/helpdesk, commercial, admin système, DevOps/SRE, data, QA.
- Stack principale exclue (aucun axe du CV n'est central) : `<excluded main stacks>`
  - Exemple : Java, .NET, Go, mobile natif.
- [TOGGLE] Correspondance partielle : **oui** (défaut). Une offre se postule dès qu'un axe du CV est
  une vraie partie du poste ; une autre techno demandée, même « indispensable », est un écart
  secondaire. Mettre « non » pour exiger que la stack principale corresponde.

## Niveau
- Niveaux acceptés : `<e.g. junior, confirmé, senior>`
  - Exemple : développeur, développeur confirmé, et « Senior » si le minimum demandé ≤ 6 ans.
- Intitulés exclus : `<excluded title words>`
  - Exemple : Lead, Tech Lead, Staff, Principal, Head, Architecte, Manager, Responsable, CTO.
  Jugés sur l'intitulé et la description, jamais sur l'URL ou le nom de la société.
- « Ingénieur » / « Engineer » : au cas par cas (admis si c'est en réalité le métier visé).
- Expérience totale maximale demandée : `<N>` ans (refuser seulement un minimum total supérieur).
  Un écart d'années sur une techno présente dans le CV ne bloque pas.
- [TOGGLE] Diplôme exigé bloquant : **non** (défaut : un diplôme exigé, même « obligatoire », ne
  bloque pas ; on tente).

## Contrat
- Contrats acceptés : `<e.g. CDI, CDD>`
  - Exemple : CDI, CDD salarié jusqu'à 3 ans inclus.
- Contrats refusés (seulement si explicites dans l'annonce) : `<e.g. stage, alternance, freelance/portage/TJM, non rémunéré>`
- [TOGGLE] Intérim salarié via une agence : **non** (défaut). Si « oui », préciser les agences
  reconnues (exemple : Randstad, Expectra, Adecco, Manpower, Synergie, Akkodis) et le périmètre
  (exemple : uniquement sur le métier visé).
- [TOGGLE] Contrat non précisé ou « Full time » : **on postule** (défaut ; ça se clarifie en entretien).

## Zone et trajet
- Domicile : défini dans `candidate.json` (`city`, `postalCode`, `home`).
- Zone acceptée : `<your region / cities>`
  - Exemple : Paris intra-muros toujours accepté sans calcul ; autre commune d'Île-de-France si
    l'estimation par commune depuis le domicile est ≤ 90 min.
- Trajet maximum : `<N>` minutes (même valeur que `search.maxCommuteMinutes`). Ne jamais exiger
  d'adresse exacte ni d'itinéraire porte-à-porte : l'estimation par commune suffit.
- [TOGGLE] Télétravail complet hors zone : **non** (défaut). Si « oui » (exemple : partout en
  France), un poste annoncé 100 % télétravail est accepté sans calcul de trajet ; un hybride hors
  zone reste écarté. Ces offres passent toujours une vérification d'employeur renforcée.
- Déménagement : `<oui/non>`.

## Langue
- Langue de travail exigée : `<e.g. français>`. Une annonce rédigée dans une autre langue est hors
  cible ; une vraie question obligatoire de présélection dans une autre langue bloque.
  Les libellés ATS standards (« Email », « Resume », « Submit »…) ne sont jamais des questions.
- Un niveau de langue étrangère demandé n'exclut pas (niveau du candidat : voir la fiche de faits).

## Envoi
- Seuil d'envoi : verdicts `<e.g. Fort et Moyen>` (défaut : Fort et Moyen).
- Offres examinées par exécution : `<N>` (défaut : 6), sans plafond sur les envois réussis.
- [TOGGLE] Création de compte candidat sur un ATS reconnu ou le site officiel vérifié de
  l'employeur : **oui** (défaut), avec l'alias `applicationEmail` de `candidate.json` et le coffre
  local. Jamais sur un agrégateur. Mettre « non » pour envoyer ces offres en MANUEL.
- [TOGGLE] Cases CGU/traitement des données nécessaires pour candidater : **cocher** (défaut) ;
  cases marketing/newsletter : **jamais**.
- [TOGGLE] LinkedIn Candidature simplifiée via la session ouverte dans le navigateur : **non**
  (défaut). Mettre « oui » seulement après avoir ouvert vous-même la session (accès VNC).
- Sessions personnelles (plateformes où vous avez votre propre compte ouvert dans le navigateur
  des candidatures ; l'agent n'y crée jamais de compte) : `<e.g. LinkedIn, Welcome to the Jungle, HelloWork>`
- Plateformes « manuel uniquement » (l'agent vérifie l'offre puis vous l'envoie en MANUEL) : `<e.g. APEC, or "aucune">`
- [TOGGLE] Candidature spontanée par le canal officiel d'une entreprise alignée : **non** (défaut).

## Employeurs en liste noire
- `<name — reason>` (à reporter aussi dans `candidate.json` → `employerBlacklist`).
  - Exemple : Exemple Société Fictive — recrutement jugé suspect par `verif-employeur`.

## Questions à l'utilisateur
- L'agent ne vous interroge jamais pour un trajet, une adresse, un contrat, l'ouverture d'une
  offre, un texte libre, un salaire, une techno absente du CV ou une question oui/non triviale.
- Seul cas de question : champ obligatoire de la liste fermée INCONNU de `profile_facts.md`.
- Un site qui résiste (CAPTCHA, connexion absente, formulaire cassé) n'est jamais un abandon :
  l'offre vous est notifiée « à faire manuellement » avec le lien direct.
