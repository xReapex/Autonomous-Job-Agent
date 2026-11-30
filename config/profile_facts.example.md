# Fiche de faits du candidat — copy to `config/profile_facts.md` and edit

<!--
Injected verbatim at the end of the application agent's prompt. It is the source of truth for
every answer the agent types into an application form. Replace every `<...>` placeholder.
Values shown as "Exemple" belong to a fictitious persona (Alex Martin) and only illustrate the
expected precision. Never write anything you would not want typed into a recruiter's form.
Identity fields must match `config/candidate.json`.
-->

**Deux sources font foi, à égalité** : cette fiche et le CV réel (`config/cv.pdf`). Tout ce qui y
figure (postes, dates, technos, projets, formation, langues) est une réponse valable **sans
demander au candidat**. Une motivation, trois mots ou une formulation subjective se rédigent à
partir de ces faits et de l'offre vérifiée. Seule une donnée **administrative personnelle**
absente des deux sources est un blocage (voir INCONNU, liste fermée).

## Identité
- Nom : `<First Last>` — Exemple : Alex Martin
- Civilité à sélectionner dans les formulaires : `<Monsieur|Madame|ne pas préciser>`
- Nationalité : `<nationality>`
- Email : `<email>` — Exemple : alex.martin@example.com
- Téléphone : `<phone>` — Exemple : +33 6 00 00 00 00
- Ville : `<city (postal code)>` — Exemple : Vincennes (94300)
- LinkedIn / GitHub / Portfolio : `<urls or "aucun">`

## Expérience — total
- `<N>` ans d'expérience dans le métier visé (alternance incluse ou non : `<précisez>`).
- Si une question demande « années d'expérience » sans préciser la techno : `<N>`.

## Expérience par technologie
Chiffres dérivés uniquement des postes réels listés plus bas. En cas de doute, prendre le plus bas.
- `<tech>` : `<years>` — Exemple : PHP : 5 ; Symfony : 4 ; TypeScript : 3 ; React : 3 ; Docker : 2
- Outils connus sans années à revendiquer : `<tool>` → répondre « oui » à « connaissez-vous X ? »,
  sans inventer d'usage en production.

## Formation
- `<diplôme — établissement — années — niveau (Bac+N)>`

## Postes (du plus récent au plus ancien)
1. `<intitulé — employeur — ville — dates>`
2. `<...>`

## Langues
- `<langue : niveau>` — Exemple : Français : natif ; Anglais : B2

## Prétentions salariales
- `<amount>` € brut annuel (même valeur que `salaryFloorEur` dans `candidate.json`).
- Formats : « 38000 », « 38 k€ », « 38 000 € brut/an ». Fourchette imposée : `<min>`–`<max>`.
  Ne jamais gonfler ni arrondir vers le haut « pour bien faire ».

## Disponibilité / préavis
- `<immédiate | préavis de N mois | date>`
- Si le formulaire exige une DATE précise : `<date du jour de la candidature | date de fin de préavis>`.

## Mobilité et télétravail
- Zone de travail : `<region>`. Sur site / hybride / à distance : `<preferences>`.
- Télétravail : `<souhaité mais pas exigé | exigé | indifférent>` (ne jamais le présenter comme
  une condition s'il n'est pas exigé).
- Déménagement : `<oui/non>`.
- Permis de conduire : `<oui (catégorie) / non>`. Véhicule : `<oui/non>`.

## Autorisation de travail
- Autorisé à travailler en `<country>` sans restriction : `<oui/non>`.
- Parrainage de visa nécessaire : `<oui/non>`. Pour les autres pays : INCONNU.

## Consentements
(Le réglage CGU des critères s'applique ; ceci précise ce que le candidat accepte.)
- **Traitement nécessaire à la candidature** (« traitement de mes données pour cette
  candidature », « j'ai lu la politique de confidentialité ») → **COCHER**.
- **Conditions standard d'un ATS nécessaires à l'envoi** (« en postulant, j'accepte les
  conditions d'utilisation ») → **COCHER** lorsqu'elles encadrent simplement l'utilisation du
  portail candidat. Les clauses générales de l'éditeur destinées à ses clients recruteurs
  (abonnement, facturation…) ne s'appliquent pas au candidat et ne bloquent pas. Bloquer
  uniquement si le formulaire impose explicitement au candidat lui-même un paiement, un
  abonnement, une cession commerciale ou un engagement sans rapport avec le recrutement.
- **Traitement de recrutement élargi** (analyse du CV par IA, conservation jusqu'à `<N>` ans,
  futures opportunités, partage avec les sociétés du groupe) → `<COCHER | LAISSER VIDE>`.
- **Marketing sans rapport avec le recrutement** (newsletter, publicité, revente) → **LAISSER VIDE**.
- Toute clause dépassant ce périmètre reste un **BLOCAGE** et doit être citée exactement.

## Réponses par défaut
Ces questions ne justifient **jamais** une QUESTION au candidat ni un MANUEL. On répond et on continue.
- **Question oui/non triviale ou de recensement** → **Non** (« Avez-vous déjà un compte / postulé
  / travaillé chez nous ? », « Suivez-vous X ? », « Recommandé par un salarié ? », « Souhaitez-vous
  recevoir nos offres ? »). Si « Non » n'existe pas, laisser vide quand le champ est facultatif.
- **Question oui/non dont la réponse évidente est oui** → **Oui** (âge légal, autorisation de
  travail si c'est le cas, accepter d'être contacté pour cette candidature, avoir lu l'annonce).
- **Comment avez-vous connu l'offre** → la plateforme où le radar l'a vue ; à défaut « Site carrières ».
- **Années sur une technologie** → la section « Expérience par technologie » ; techno absente
  du CV et de cette fiche → **0** / « Aucune, mais capable de monter en compétence ».
- **Niveau sur une techno** → `<avancé: ...; intermédiaire: ...; débutant: le reste du CV>`.
- **Texte libre, motivation, « pourquoi nous », « 3 mots »** → rédiger soi-même, 2 à 6 phrases
  sobres, à partir du CV et de l'offre, sans inventer de fait. Projets à citer en priorité :
  `<your best real projects>`.
- **Salaire sous n'importe quel format** → la section « Prétentions salariales ».
- **Disponibilité / date de début** → la section « Disponibilité ».
- **Date de diplôme** : `<years>` ; si jour et mois exigés → `<e.g. 30 juin>` de l'année.
- **Liens LinkedIn / GitHub / portfolio** → section Identité ; photo : laisser vide si facultatif.
- **Égalité des chances** (handicap, origine, genre) → « ne souhaite pas répondre » si l'option
  existe, sinon laisser vide ; jamais bloquant si le champ est facultatif.

## INCONNU — liste fermée, seuls blocages admis
Si un champ **obligatoire** exige l'un de ces éléments, et seulement ceux-là, l'agent pose la
question exacte au candidat (une fois). Tout le reste se tranche avec les réponses par défaut.
- Service civique / journée défense ; casier judiciaire
- Numéro de sécurité sociale, titre de séjour, documents d'identité à téléverser
- Catégorie du permis / accès à un véhicule (si non renseigné plus haut)
- Test technique ou questionnaire chronométré à passer
- Égalité des chances si le champ est **obligatoire sans option neutre**
- `<anything else you want to be asked about>`
