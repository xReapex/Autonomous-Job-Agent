# Cockpit (dashboard, radar, notifications)

`cockpit/` is a single Bun process (`bun cockpit/server.ts`) that runs:

- **Dashboard** (default port 5180, HTTP Basic auth): radar offers, the "à postuler" queue, the tracker
  (`suivi`), manual search, scanner status, report preview/send.
- **Radar** (`scanner.ts` + `sources.ts`): harvests job boards every 10 min (30 min at night) plus an hourly
  deep pass, pre-filters on your keywords, evaluates offers with an LLM (Fort / Moyen / Faible) and queues
  eligible ones for the application agent (`hermes/scripts/kick_job_agent.py`).
- **Daily report** (`report.ts`): every day at `REPORT_HOUR` (default 08:00, `TZ`), the Fort/Moyen offers you
  have not engaged with yet, sent to your notification channels.
- **Discord bot** (`discord_bot.ts`, optional): interactive version of the report (pagination, ✅/🗑 buttons,
  "postulé 1 3" replies, manual-offer thread, cover-letter thread).

## Setup

```sh
sudo apt install poppler-utils nodejs \
  texlive-latex-base texlive-latex-extra texlive-fonts-recommended texlive-lang-french   # letters (pdflatex)
curl -fsSL https://bun.sh/install | bash
cd cockpit && bun install              # entities, playwright-core, rebrowser-playwright-core
cd ../vendor/linkedin-search && bun install   # optional: only its own dev/test deps
cp config/candidate.example.json config/candidate.json   # then edit
bun cockpit/server.ts                  # or the aja-cockpit systemd user unit (deploy/)
```

No browser download is needed by the cockpit: browser-based fetches and the LinkedIn checks attach over CDP to
the Chrome started by `agent/start_job_browser.sh` (`BROWSER_CDP_URL`, default `http://127.0.0.1:9222`).
Without that browser, sources that need it degrade and the rest keeps working. LLM calls go through
`hermes chat` or `claude -p` (see AI auth below).

Tests: `cd cockpit && bun test` — hermetic (fixture persona in `cockpit/fixtures/config`, temporary
`JC_DATA`, no `.env`, no network; `test_setup.ts` is preloaded by `bunfig.toml`). Live source checks:
`bun cockpit/test_sources.ts` (network, manual).

## Paths

| | |
|---|---|
| `JC_ROOT` | repo root (derived from the file location) |
| `JC_CONFIG` | `$JC_ROOT/config`: `candidate.json` (falls back to `candidate.example.json`), `criteria.md`, `profile_facts.md`, `cv.pdf`, optional `letter_template.tex` |
| `JC_DATA` | `$JC_ROOT/data`: `radar.json`, `scanner_state.json`, `fit_results.json`, `job_search_tracker.csv`, `applications.jsonl`, `report_state.json`, `evaluation_retry.json`, `trajets.json`, `communes.json`, `letters/`, `drafts/`, `notify-errors.log`, `notify_alerts.json`, `dashboard_url.txt` |

`cockpit/config.ts` loads `$JC_ROOT/.env` (real environment variables win; `JC_DOTENV=0` skips it).

## Environment variables used by the cockpit

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 5180 | dashboard port |
| `DASH_USER` / `DASH_PASS` | `admin` / empty | Basic auth (set a password before exposing the port) |
| `DASHBOARD_URL` | — | public URL used in notification links (else `$JC_DATA/dashboard_url.txt`) |
| `TZ` | Europe/Paris | clock of the scheduler and the report |
| `REPORT_HOUR` | 8 | hour of the daily report |
| `AI_AUTH` | subscription | `subscription` (Claude Pro/Max) or `api` |
| `JOB_AGENT_ENGINE` | hermes | `hermes` or `claude` for fit/letter calls |
| `HERMES_BIN` / `CLAUDE_BIN` / `HERMES_HOME` / `HERMES_PROVIDER` | `hermes` / `claude` / `~/.hermes` / — | `--provider` is passed only when set |
| `FIT_MODEL` / `LETTER_MODEL` / `JOB_AGENT_MODEL` / `REVIEW_MODEL` | subscription: `haiku`/`opus`/`sonnet`/`sonnet`; api: `claude-haiku-5-5`/`claude-opus-5-5`/`claude-sonnet-5-5`/`claude-sonnet-5-5` | models |
| `ANTHROPIC_API_KEY` | — | kept for `AI_AUTH=api`; removed from the `claude` child in subscription mode |
| `BROWSER_CDP_URL` | http://127.0.0.1:9222 | Chrome DevTools endpoint |
| `BUN_BIN` / `NODE_BIN` / `PYTHON_BIN` | current bun / `node` / `python3` | helper binaries |
| `PRIM_KEY` | — | Île-de-France Mobilités (PRIM) journey API, enables real commute times |
| `FT_CLIENT_ID` / `FT_CLIENT_SECRET` (alias `FRANCE_TRAVAIL_CLIENT_ID` / `_SECRET`) | — | France Travail offers API (optional) |
| `LINKEDIN_AUTH_WATCH_STATE` | `$JC_DATA/linkedin_auth_watch_state.json` | LinkedIn session watcher state |
| notification variables | — | see below |

## config/candidate.json

Identity (`name`, `firstName`, `lastName`, `civility`, `email`, `applicationEmail`, `phone`, `linkedin`, `github`,
`website`), home (`city`, `postalCode`, `home: {lat, lon}`), `cvPdf` (relative to `JC_CONFIG`), optional `cvTex`,
`headline`, `experienceYears`, `salaryFloorEur` (0 = not judged), `availability`, `employerBlacklist`
(`[{name, pattern}]`, regex on the employer/description: offers never queued).

`search` — empty list = no filter for that rule (the LLM fit decides):

| Key | Drives |
|---|---|
| `queries`, `fastQueries` | board searches (hourly rotation / express lane; default: `headline`, first 8 queries) |
| `strongKeywords` | core stack: always sent to the LLM, protects from downgrades |
| `weakKeywords`, `adjacentKeywords` | secondary keywords worth an LLM look |
| `cvKeywords`, `adjacentAxisKeywords` | "one CV axis named in the title" / axes that make a neighbouring role valid |
| `roleTitleWords`, `adjacentRoles`, `excludedRoles`, `conditionalRoles`, `seniorityWords` | title rules |
| `excludedTech` (`"java"` or `{name, pattern}`), `excludedTitleTech`, `prefilterTitleExclusions` | stacks absent from the CV |
| `techYears` (`[{name, pattern?, years}]`) | names a per-technology requirement in reasons |
| `maxRequiredYears` | longest experience requirement accepted (default `experienceYears`) |
| `contracts` (`cdi`, `cdd`, `interim`, `freelance`, `internship`, `apprenticeship`) | accepted contracts |
| `refuseEnglishWorkingLanguage` | reject English-speaking teams |
| `maxPostingAgeDays` | drop older postings (default 45) |
| `linkedinGeoId`, `linkedinLocation`, `regionName`, `departments`, `locationPattern`, `cities`, `alwaysAcceptedCities` | zone; nothing set = all of France |
| `maxCommuteMinutes` (0 = none), `commuteProvider` (`auto`/`idfm`/`distance`/`none`), `kmPerHour` | commute check |
| `fullRemoteAnywhereInFrance` | 100 % remote offers are in zone anywhere in France |

Keyword syntax: plain phrases are matched case- and accent-insensitively on word boundaries (`"full stack"`
also matches `full-stack`); `"/regex/"` entries are applied to lower-case, accent-free text.

`sources.enabled` (empty = all) and `sources.options.<source>`:

| Source | Options (without them: national search, or source off) |
|---|---|
| hellowork, indeed, talent | `location` |
| freework | `locationKey` |
| jobijoba | `where`, `whereType` |
| meteojob | `where` |
| lesjeudis | `regionPath` |
| lesjoiesducode | `regionPath` (off without) |
| wttj | `location`, `algoliaStates`, `regionLabel` |
| francetravail | `lieux` |
| servicepublic | `keywords` |
| dogfinance | `surfaceQuery` |
| agencies | `query`, `titlePattern`, `titleExclusions` (randstad/adecco/akkodis off without) |
| randstad | `zones`; adecco / akkodis: `states` |
| ats (smartrecruiters, lever) | `tenants` (`[{ats, tenant, company, careerUrl}]`), `leverLocation`, `queryTerms` (off without tenants) |

`criteria.md` and the experience/education/skills sections of `profile_facts.md` are injected into the fit
prompt (the identity section never is).

## Notifications

`NOTIFY_CHANNELS` = comma list among `discord,telegram,slack,ntfy,webhook,email` (empty = dashboard only).
Every enabled channel gets every notification; a failing or incomplete channel never blocks the others and is
logged to `$JC_DATA/notify-errors.log` with secrets redacted. Same schema as `agent/notify.py`.

| Channel | Variables |
|---|---|
| discord | `DISCORD_WEBHOOK_URL`; optional `DISCORD_SENT_THREAD_ID`, `DISCORD_MANUAL_THREAD_ID` (threads for `sent`/`manual`) |
| discord bot (interactive) | additionally `DISCORD_BOT_TOKEN`, `DISCORD_AUTHORIZED_USER_ID` (only this user may click), optional `DISCORD_CHANNEL_ID` (else read from the webhook), `DISCORD_LETTER_THREAD_ID` |
| telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` — HTML messages, inline URL buttons |
| slack | `SLACK_WEBHOOK_URL` (incoming webhook) |
| ntfy | `NTFY_URL` (`https://ntfy.sh/<topic>`), optional `NTFY_TOKEN` |
| webhook | `NOTIFY_WEBHOOK_URL` — `POST {"kind","title","text","url","offer"?,"links"?}` (n8n, Zapier, Matrix…) |
| email | `SMTP_HOST`, `SMTP_PORT` (465 = TLS, else STARTTLS when offered; credentials never sent in clear except to localhost), `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NOTIFY_EMAIL_TO` (comma list) |

Kinds: `report` (daily digest), `sent`, `manual`, `alert` (with a `dedupKey`: one message per incident until
`resolveAlert(key)`), `review`. Text uses `**bold**` and `[label](url)`; each channel converts it.

Check a setup: `bun cockpit/notify/cli.ts test` (one test message per channel, prints per-channel result).

### Actions from any channel

Without the Discord bot, each report line carries dashboard links (needs `DASHBOARD_URL`):

- `GET /a/done/<offerId>` → confirmation page, `POST` records the application in the tracker;
- `GET /a/discard/<offerId>` → `POST` hides the offer (and its republications) from future reports;
- `GET /a/prepare/<offerId>` → `POST` shows the ready-to-send e-mail / form notes for a manual offer, or
  generates a cover letter PDF (`/a/letter/<file>.pdf`).

GET never changes anything (chat apps and mail scanners prefetch links). All `/a/*` routes are behind the
dashboard auth. The dashboard pages offer the same actions (Veille "Ignorer", suivi status, "à postuler").

## What is France-specific

- Sources: APEC, France Travail, HelloWork, Welcome to the Jungle, Jobijoba, Meteojob, Free-Work, LesJeudis,
  Les Joies du Code, Talent.com, Service-Public (public sector), DogFinance, WeLoveDevs, temp agencies
  (Randstad, Adecco, Akkodis). LinkedIn, Indeed and the SmartRecruiters/Lever ATS sources work anywhere.
  WTTJ is queried through the public search-only Algolia key embedded in its website.
- Commute: `idfm` uses the Île-de-France Mobilités PRIM API (only for an Île-de-France home, needs `PRIM_KEY`);
  `distance` uses straight-line km from `home` (geocoding: French BAN API) at `kmPerHour`; `none` disables it.
- `zone.ts` knows French regions, departments and large cities (to name an out-of-zone location).
- Contract vocabulary (CDI, CDD, intérim, alternance), salary parsing in k€, French prompts and UI.
