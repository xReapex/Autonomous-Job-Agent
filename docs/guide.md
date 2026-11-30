# Guide

Everything the README leaves out: requirements, install details, AI modes, configuration, layout,
operations, tests. Back to the [README](../README.md).

## Requirements

- A Linux machine that stays on: a small VPS (2 vCPU / 4 GB RAM is comfortable) or a home server.
  Ubuntu 22.04+/Debian 12+ for the installer; other distros work with the packages installed by hand.
- A Claude Pro/Max subscription **or** an API key (Anthropic, OpenRouter or any provider Hermes supports).
- Optional: a Discord/Telegram/Slack/ntfy/e-mail destination for notifications.

## Quick start

```bash
git clone https://github.com/xReapex/Autonomous-Job-Agent.git
cd Autonomous-Job-Agent
./install.sh            # asks: Claude subscription or API key?
```

The installer is idempotent and never overwrites your `.env`, `config/` or `data/`. It installs the system
packages, Bun, Chromium, Hermes (official installer), the Hermes skills and cron job, and the systemd user
services. Then it asks where you want notifications (a phone push with ntfy needs no account at all) and
**hands over to the AI for your profile**: it reads your CV, asks one message of questions with its own
proposals (target role, city, commute, contracts, salary floor…), you mostly answer "ok", and it writes and
tests the configuration itself. Flags: `--auth subscription|api`, `--yes`, `--no-apt`, `--no-hermes`,
`--no-systemd`, `--dry-run`.

Then:

1. **Your profile** — done by the AI during install (`./scripts/onboard.sh` to redo it or change your
   criteria later: "ajoute Lyon", "accepte aussi le freelance"…). It writes three files you can still read
   or edit by hand:

   | File | What goes in it |
   |---|---|
   | `config/candidate.json` | identity, home location, salary floor, years of experience, **search settings**: region, job queries, keywords of your stack, excluded tech/roles, contract types, commute limit, enabled sources |
   | `config/criteria.md` | your targeting rules in plain words (read by the fit evaluator and the agent) and policy toggles (create ATS accounts? accept temp work? tick a single mandatory T&C box?) |
   | `config/profile_facts.md` | every answer the agent may type in a form: years per technology, diploma, languages, availability, work permit, consents, the closed list of things it must ask you |

2. **Notifications** — chosen during install; to change them later, edit `NOTIFY_CHANNELS` in `.env`
   (any of `discord,telegram,slack,ntfy,webhook,email`), then `bun cockpit/notify/cli.ts test`.
3. **Job-site logins** — open the agent's browser through noVNC (loopback only, via an SSH tunnel) and log
   into LinkedIn / WTTJ / HelloWork… once; the profile is persistent:
   ```bash
   systemctl --user start aja-browser-vnc
   ssh -L 6080:127.0.0.1:6080 you@server   # from your computer, then open http://localhost:6080/vnc.html
   ```
4. **Watch it run in simulation** (`DRY_RUN=1`, default) on the dashboard `http://<server>:5180`. When the
   reports look right, set `DRY_RUN=0` in `.env`. Emergency stop: `touch data/STOP`.

Prefer to delegate? Open the repo with Claude Code or Codex and say *"set this up for me"*: [AGENTS.md](../AGENTS.md)
tells it exactly how, including interviewing you to fill your profile.

## Subscription or API key

| | `AI_AUTH=subscription` | `AI_AUTH=api` |
|---|---|---|
| Cost | included in Claude Pro/Max, within plan limits | pay per token |
| How | Claude Code CLI + Hermes plugin `claude-subscription-directsdk`; token from `claude setup-token` in `CLAUDE_CODE_OAUTH_TOKEN` | `ANTHROPIC_API_KEY`, or `HERMES_PROVIDER=openrouter` + `OPENROUTER_API_KEY`, or any Hermes provider |
| Models | aliases `sonnet` / `haiku` / `opus` | full ids, e.g. `claude-sonnet-5-5` |

Models per task are set in `.env` (`JOB_AGENT_MODEL`, `FIT_MODEL`, `LETTER_MODEL`, `REVIEW_MODEL`); defaults
use a fast model for fit verdicts and a strong one for letters. The subscription path is marked experimental
by its authors, and third-party use of a subscription may be billed as extra usage: check Anthropic's terms.
Switch at any time with `./install.sh --auth api` (or `subscription`).

## Everything is configurable

Nothing about the original author's search is hard-coded: region and accepted cities, job queries, stack
keywords, excluded technologies and roles, seniority words, maximum required years, contract types, language
rule, salary floor, commute provider (`idfm` real transit times for Île-de-France with a free PRIM key,
`distance` straight-line estimate, or `none`), enabled job sources and their options, notification channels,
models, report hour. See [docs/cockpit.md](cockpit.md) for every key.

**France-first.** Most built-in sources are French boards (APEC, France Travail, HelloWork, Welcome to the
Jungle, Free-Work, Choisir le service public, temp agencies…) plus LinkedIn and public ATS (Lever,
SmartRecruiters). Prompts and the dashboard are in French. Adding a source is one module in
`cockpit/sources.ts`; contributions for other countries are welcome.

## Repository layout

```
install.sh            one-shot installer          scripts/doctor.sh   health check (read-only)
scripts/onboard.sh    AI interview → config/      scripts/check_config.ts  validate config, test titles
.env.example          secrets & settings          config/*.example.*  your profile templates
cockpit/              Bun: dashboard, radar, sources, fit evaluation, notifications, Discord bot
agent/                Python: one agent session (job_agent.py), prompt JOB_AGENT.md, account vault,
                      e-mail composer, morning review, browser launch scripts
hermes/               skills (verif-employeur, autonomous-job-applications, …), cron kick script,
                      Hermes config examples, setup_hermes.sh
deploy/systemd/       aja-cockpit, aja-browser(-display|-vnc), aja-agent, aja-morning-review
vendor/linkedin-search/  LinkedIn guest-API CLI (MIT, from MadsLorentzen/ai-job-search)
data/                 runtime only, git-ignored: journal, radar, tracker, browser profile, vault
```

Docs: [cockpit](cockpit.md) · [agent](agent.md) · [Hermes](hermes.md).

## Operations

```bash
bash scripts/doctor.sh                              # what's wrong, if anything
systemctl --user status aja-cockpit aja-browser     # services
journalctl --user -u aja-cockpit -f                 # radar & dashboard logs
hermes cron list                                    # the agent trigger (every 2 min, only when the queue changed)
systemctl --user start aja-agent                    # run one agent session now
touch data/STOP                                     # stop all applications
```

Your data never leaves your machine except for the LLM calls and the notifications you configure. Everything
personal lives in `.env`, `config/` and `data/`, all git-ignored.

## Tests

```bash
cd cockpit && bun test                                     # dashboard, radar, rules, notifications
python3 -m pytest -q agent/tests hermes/scripts hermes/skills/verif-employeur/scripts
```

## Contributing

Issues and pull requests are welcome: new job sources, other countries, notification channels, better
prompts. Keep tests hermetic (no network, fixture persona), and never commit real personal data.
