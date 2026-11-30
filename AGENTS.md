# AGENTS.md — instructions for coding agents (Claude Code, Codex, Hermes…)

You are helping a person install and run **Autonomous Job Agent** for their own job search, or working on
its code. Read this whole file before acting. Human-facing overview: [README.md](README.md).

## Ground rules (non-negotiable)

1. **Never commit or print secrets or personal data.** `.env`, `config/` (except `*.example.*`) and `data/`
   are git-ignored: keep it that way. Never paste tokens, passwords, the CV or form answers into an issue,
   a commit, a log line or a message to an external service.
2. **Never invent facts about the person.** Every value in `config/` comes from the person or their CV.
   If you don't know it, ask, or leave the `<placeholder>`: the agent will ask them at run time.
3. **Stay in simulation** (`DRY_RUN=1`) until the person has seen simulated runs and explicitly says to send
   real applications. Applications go out in their name.
4. **Don't weaken the guardrails** (employer verification, no CAPTCHA solving, STOP file, one-alert-max)
   without the person asking for it explicitly.
5. Ask before anything that needs `sudo`, spends money, or changes services outside this repo.

## Setting it up for someone — step by step

Run each step, check its result, and use `bash scripts/doctor.sh` as the source of truth on what is left.

1. **Machine check.** Linux with systemd (Ubuntu/Debian for the installer), not root, always-on.
   Otherwise explain the options (small VPS, home server, WSL2 without services).
2. **Pick the AI mode with the person:**
   - `subscription`: they have Claude Pro/Max. They must run `claude setup-token` **in their own terminal**
     (it opens a login URL; it cannot complete inside a non-interactive tool call) and give you the token, or
     paste it into `.env` themselves (`CLAUDE_CODE_OAUTH_TOKEN`). Mention that third-party subscription use may
     be billed as extra usage.
   - `api`: an `ANTHROPIC_API_KEY`, or `HERMES_PROVIDER=openrouter` + `OPENROUTER_API_KEY`, or another
     Hermes provider (see `hermes/config.api.example.yaml`).
3. **Install:** `./install.sh --auth <mode>` (add `--yes` when you can't answer prompts; secrets then come
   from the environment or are added to `.env` afterwards). It's idempotent. `--dry-run` shows the plan.
   If `sudo` is unavailable: `--no-apt` and give the person the package list printed by the script.
4. **Fill the profile — interview the person.** Follow the skill `hermes/skills/job-onboarding/SKILL.md`
   (the same one `./scripts/onboard.sh` gives Hermes): read the CV first, ask ONE message of questions with
   your proposals, write the files, check them with `bun scripts/check_config.ts "<sample titles>"`, confirm
   with a plain summary. Summary of what goes where:
   - `config/candidate.json` — identity and contact, home city + coordinates (geocode the city, never ask
     for a street address), salary floor, years of experience, and the `search` block. Derive `queries`,
     `strongKeywords` (their core stack), `weakKeywords`, `excludedTech`, `excludedRoles`, `adjacentRoles`
     from the CV, then **show the person the lists and let them correct them**. Region: `linkedinGeoId`,
     `regionName`, `departments` / `cities` / `alwaysAcceptedCities`, `commuteProvider` (`idfm` only for
     Île-de-France with a `PRIM_KEY`, else `distance` or `none`). Keys are documented in `docs/cockpit.md`.
     Validate: `python3 -c "import json;json.load(open('config/candidate.json'))"`.
   - `config/criteria.md` — target role(s), accepted levels, contracts, zone and remote rules, language,
     and the policy toggles (create ATS accounts? temp work? tick a single mandatory T&C box?). Ask; don't
     assume the example's answers.
   - `config/profile_facts.md` — the form answers: years per technology (only from real jobs in the CV,
     lowest when in doubt), diploma, languages, availability, work permit, salary formats, consents, and the
     closed `INCONNU` list of things the agent must ask instead of guessing.
5. **Notifications.** Ask where they want them; set `NOTIFY_CHANNELS` and the channel variables in `.env`
   (Discord bot = interactive buttons; others get dashboard links). Test: `bun cockpit/notify/cli.ts test`.
6. **Browser logins.** The person logs into their job-site accounts once in the agent's persistent Chromium:
   `systemctl --user start aja-browser-vnc`, then from their computer
   `ssh -L 6080:127.0.0.1:6080 <user>@<server>` and `http://localhost:6080/vnc.html`. Never ask for their
   job-site passwords. Stop the VNC service afterwards.
7. **Verify:** `bash scripts/doctor.sh` has no FAIL; dashboard answers on `:5180`; `hermes cron list` shows
   the "candidatures" job; trigger one simulated session with `systemctl --user start aja-agent` and show
   the person the result (`journalctl --user -u aja-agent`, `data/applications.jsonl`, notification).
8. Hand over: dashboard URL + `DASH_USER` (password stays in `.env`), how to stop (`touch data/STOP`), and
   that `DRY_RUN=0` is their decision.

## Architecture in one screen

- `cockpit/server.ts` (Bun, systemd `aja-cockpit`) starts the dashboard, the **radar** (`scanner.ts`:
  sources → pre-filter `rules.ts`/`zone.ts` → LLM fit via `agent.ts` → `data/radar.json`), the daily
  report (`report.ts` → `notify/`), and the optional Discord bot (`discord_bot.ts`).
- `automation_queue.ts` computes the autonomous queue (`autonomous_guard.ts` = deterministic last check).
- Hermes cron (every 2 min, no LLM) runs `hermes/scripts/kick_job_agent.py`: it starts `aja-agent.service`
  **only when the queue changed** (this prevents a costly empty loop).
- `agent/job_agent.py` builds the prompt (`agent/JOB_AGENT.md` + run mode + `config/criteria.md` +
  `config/profile_facts.md`) and runs `hermes chat` with the skills in `hermes/skills/` against the
  Chromium on CDP `:9222` (`aja-browser`). The agent ends with an `OUTCOME:` line, journaled in
  `data/applications.jsonl`, and notifications go through `agent/notify.py`.
- Config resolution is identical in TS (`cockpit/config.ts`) and Python (`agent/jc_config.py`):
  `JC_ROOT` (repo), `JC_CONFIG` (`config/`), `JC_DATA` (`data/`), `.env` loaded, real env wins.

## Working on the code

- Tests must stay hermetic (no network, no real secrets, fixture persona "Alex Martin"):
  `cd cockpit && bun test` and `python3 -m pytest -q agent/tests hermes/scripts hermes/skills/verif-employeur/scripts`.
- No owner-specific values in code: anything a user might want different goes to `config/candidate.json`
  (document it in `docs/cockpit.md` and the example file) or `.env` (document it in `.env.example`).
- Notification changes must be made in both `cockpit/notify/` and `agent/notify.py` (same env names,
  same kinds: `report`, `sent`, `manual`, `alert`, `review`).
- A new job source = one module registered in `cockpit/sources.ts` + a fixture-based test + an entry in the
  `sources.enabled` docs.
- Prompts and dashboard text are French (the target market); code comments may be French or English.
- Before committing, check nothing personal slipped in: `git diff --cached` and
  `git grep -nE '[0-9]{17,20}|sk-ant-|ghp_|@gmail\.com'`.
