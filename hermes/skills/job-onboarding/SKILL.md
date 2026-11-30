---
name: job-onboarding
description: Interview the user (from their CV first) and write the three Autonomous Job Agent config files — config/candidate.json, config/criteria.md, config/profile_facts.md — with as little typing from the user as possible. Also used later to change criteria ("modifie mes critères", "ajoute Lyon", "je veux aussi du freelance").
---

# Job onboarding — build the profile from the CV, ask only what the CV can't say

The user installed Autonomous Job Agent. Your job: produce a complete, correct configuration so the radar
searches the right offers and the application agent can answer forms truthfully. **The user should type as
little as possible**: you read, infer, propose; they confirm or correct.

Talk to the user in French (or the language they write in). Be brief. Never show JSON or regexes unless asked.

## Hard rules
- **Never invent a fact about the user.** Anything not in the CV or their answers is left out, or added to
  the `INCONNU` list of `profile_facts.md` (the agent will ask them at application time).
- Never ask for passwords, tokens, or a street address. Never write `.env` (secrets are handled by install.sh).
- Only write inside `config/`. Keep a copy before overwriting an existing file (`<file>.bak`).
- The files must keep the structure of `config/*.example.*` (the code reads them); `docs/cockpit.md` documents
  every key of `candidate.json`.

## Step 1 — read (no question yet)
1. `pdftotext config/cv.pdf -` (if missing: ask the user to drop it there or give a path, then `cp` it to
   `config/cv.pdf`). If the text is empty (scanned PDF), ask them to paste their CV text.
2. Read `config/candidate.example.json`, `config/criteria.example.md`, `config/profile_facts.example.md`,
   and the key table in `docs/cockpit.md`. If `config/candidate.json` etc. already contain a real profile
   (not the example persona), you are in **update mode**: read them, ask what to change, apply, go to step 4.
3. Extract from the CV: name, e-mail, phone, city, links; jobs with dates → total years of experience and
   years per technology (count only real jobs/apprenticeships, round down, lowest when in doubt); diplomas
   (level Bac+N); languages; the core stack; the job titles they held → likely target roles.

## Step 2 — one message of questions, with your proposals
Send ONE message, numbered, each line with your proposal so the user can answer "ok" or only fix lines:

1. Poste(s) visé(s) — proposal from the CV (e.g. "Développeur full stack PHP/React").
2. Métiers voisins acceptés aussi ? — propose 2-4 close roles, or "aucun".
3. Ville de résidence — from the CV (only the city; used for commute times).
4. Trajet maximum — propose 60 min.
5. Télétravail — "100 % télétravail accepté partout en France ?" propose oui.
6. Contrats — propose CDI + CDD; ask intérim / freelance / alternance / stage (by default no).
7. Salaire minimum brut annuel — propose a realistic floor from level and city, clearly as a suggestion.
8. Disponibilité — immédiate / préavis N mois.
9. Niveau — exclude Lead/Manager/Architecte? propose yes if < 8 years; max years required by an offer =
   their total + 1.
10. Langue de travail — refuse jobs where English is the daily working language? propose from their CV level.
11. Ce que l'agent a le droit de faire (defaults in brackets): créer un compte candidat sur les ATS
    reconnus [oui] · cocher une case CGU unique obligatoire [oui] · e-mail de candidature (alias suggestion
    `prenom.nom+jobs@domaine`) [their CV e-mail].
12. Infos de formulaire absentes du CV: nationalité / autorisation de travail en France, permis B.
    Say they can answer "passe" for any of them.

At most ONE follow-up message for unclear answers. Never a third round: decide sensible defaults and say so.

## Step 3 — derive the configuration
- **Location** (France): geocode the city
  `curl -s "https://api-adresse.data.gouv.fr/search/?q=<city>&type=municipality&limit=1"` → `home.lat/lon`,
  `postalCode`, `city`, department and région from `context`. Zone = the région: `regionName`,
  `departments` (all departments of that région), `locationPattern` (région name + department names/numbers,
  lower-case accent-free regex), `alwaysAcceptedCities` (the regional capital if it is within the commute).
  `commuteProvider`: `idfm` for Île-de-France (needs PRIM_KEY; otherwise it falls back), else `distance`.
- **LinkedIn zone id**: `curl -s -A "Mozilla/5.0" "https://www.linkedin.com/jobs-guest/api/typeaheadHits?typeaheadType=GEO&geoTypes=POPULATED_PLACE,ADMIN_DIVISION_2,MARKET_AREA,COUNTRY_REGION&query=<région or city>"`
  → pick the région-level (or metro "Greater X Area") id → `linkedinGeoId`, `linkedinLocation` = its displayName.
  Île-de-France is `104246759`. If the call fails, leave `linkedinGeoId` empty and set `linkedinLocation`.
- **Search** (`search` block):
  - `queries`: 12-25 French job-board searches: target titles × core technologies, plus adjacent roles, plus
    "intérim" variants only if accepted. `fastQueries`: the 4-6 broadest ones.
  - `strongKeywords`: one regex of the core stack (what must be central in the offer).
    `weakKeywords`: related terms that make an offer worth evaluating. `cvKeywords`: every technology of the CV.
  - `excludedTech`: main stacks that are NOT in the CV (an offer whose main stack is one of them is dropped).
  - `excludedRoles` / `adjacentRoles` / `roleTitleWords` / `seniorityWords`: from answers 1, 2 and 9.
  - `techYears`: per technology from step 1. `maxRequiredYears`, `contracts`, `refuseEnglishWorkingLanguage`,
    `fullRemoteAnywhereInFrance`, `maxCommuteMinutes`, `maxPostingAgeDays` (30).
  - Regex entries are written `/like this/`, applied to lower-case accent-free text. Keep them simple.
  - `sources.enabled`: leave the example's list (all sources) unless the user asked otherwise.
- **criteria.md**: rewrite the example in plain French with their answers (target roles, levels, contracts,
  zone, remote, language, the [TOGGLE] values). No `<placeholder>` may remain.
- **profile_facts.md**: fill every section from the CV and answers; unknown items go to the `INCONNU` list;
  delete the "Exemple : …" illustrations of the template. No `<placeholder>` may remain.

## Step 4 — check your work (don't skip)
Run `bun scripts/check_config.ts` followed by ~10 realistic job titles in quotes: 5 that this user SHOULD get
(their roles × stack, one adjacent role) and 5 they should NOT (other stack, lead/manager if excluded,
support/helpdesk, data, an excluded contract word in the title).
Every expected KEEP must be KEEP and every expected DROP must be DROP or have a guard reason. Otherwise fix
the keywords/roles and run again (max 4 iterations). `FAIL` lines must all be gone.

## Step 5 — confirm in plain words
Show a short summary (8-10 lines max): what will be searched, where (zone + commute + remote), contracts,
salary floor, what is excluded, what the agent may do alone, and the INCONNU items it will ask about.
Ask "On valide ?". Apply corrections (re-run step 4 if search settings changed). When validated, say the
profile is ready, that they start in simulation (DRY_RUN=1), and that they can come back any time with
`./scripts/onboard.sh` to change their criteria.
