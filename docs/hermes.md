# Hermes integration (`hermes/`)

[Hermes Agent](https://github.com/NousResearch/hermes-agent) is the default engine of the
application agent and hosts the scheduler that wakes it.

```
hermes/
  setup_hermes.sh                   idempotent setup (config, skills, provider plugin, cron, gateway)
  config.subscription.example.yaml  AI_AUTH=subscription
  config.api.example.yaml           AI_AUTH=api
  scripts/kick_job_agent.py         cron job: start aja-agent only when the queue changed (+ tests)
  skills/
    autonomous-job-applications/    submission and learning rules
    reasoning-first-web-automation/ per-site reasoning for high-impact forms
    verif-employeur/                is this employer real? (script + offline tests)
    job-application-writing/        letters and short motivation answers
```

## Setup

```sh
# 1. Hermes itself
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash

# 2. Auth (pick one, set AI_AUTH in .env accordingly)
#    subscription: Claude Pro/Max through the official Claude Code CLI
npm install -g @anthropic-ai/claude-code
claude setup-token            # put the token in .env as CLAUDE_CODE_OAUTH_TOKEN
#    (also in $HERMES_HOME/.env if you use Hermes outside the agent; or run `claude auth login`)
#    api: ANTHROPIC_API_KEY=... in .env (or HERMES_PROVIDER=openrouter + OPENROUTER_API_KEY)

# 3. Wire everything
hermes/setup_hermes.sh        # --no-gateway, --no-cron, --dry-run available
```

What `setup_hermes.sh` does:

1. Copies `config.<AI_AUTH>.example.yaml` to `$HERMES_HOME/config.yaml` **only if missing**.
2. Adds `<repo>/hermes/skills` to `skills.external_dirs`
   (`hermes config set skills.external_dirs '["<repo>/hermes/skills"]'`); skills stay in the repo.
3. Subscription mode: installs the provider plugin (MIT, not vendored here)
   `hermes plugins install NousResearch/hermes-official-plugins#claude-subscription-directsdk --enable`,
   falling back to a sparse clone into `$HERMES_HOME/plugins/claude-subscription-directsdk`.
   It is a `kind: model-provider` plugin: no `plugins.enabled` entry needed. Provider id
   `claude-subscription-directsdk-experimental`, models `opus` / `sonnet` / `haiku`.
4. Writes `$HERMES_HOME/scripts/aja-kick-job-agent.py`, a 6-line wrapper around
   `hermes/scripts/kick_job_agent.py` (Hermes refuses cron scripts outside its `scripts/` dir,
   symlinks included), then registers:
   `hermes cron create "every 2m" --name "Autonomous Job Agent — candidatures" --script aja-kick-job-agent.py --no-agent --deliver local`
   (`--no-agent`: no LLM call; empty stdout: silent). Change the interval with `JC_KICK_SCHEDULE`.
5. Installs the gateway as a user service — Hermes cron runs inside the gateway, which works
   without any messaging platform configured:
   `hermes gateway install --start-now --start-on-login`.
   On a headless server also run `sudo loginctl enable-linger $USER`.

Check: `hermes cron list`, `hermes gateway status`, `hermes skills list | grep verif-employeur`.
Re-run the script after moving the repository (the wrapper contains absolute paths).

## kick_job_agent.py

Runs `bun run cockpit/automation_queue.ts` (syncs the guarded autonomous queue, prints its
state), then starts `systemctl --user start --no-block $JC_AGENT_UNIT` (default
`aja-agent.service`) only if:

- at least one offer is actionable (`pending > 0`);
- the queue fingerprint (pending keys + LinkedIn session state) differs from the last start,
  or 6 h passed — this guard prevents a costly loop where the agent would re-read the same
  unchanged queue every few minutes;
- the agent is not already running (a queue that changes meanwhile is not marked as consumed).

Env: `JC_AGENT_UNIT`, `BUN_BIN` (else `bun` on PATH, else `~/.bun/bin/bun`), `JC_DATA` (state
file `job-agent-kick-state.json`). The cockpit also calls it right after a radar cycle.
Tests: `cd hermes/scripts && python3 -m pytest -q` (11 tests).

## Skills

- Generic by design: targeting comes from `config/criteria.md` and `config/profile_facts.md`
  injected by the mission prompt; skills never add stricter rules.
- `verif-employeur` uses French public sources (recherche-entreprises.api.gouv.fr, RDAP,
  Manatal career pages). Outside France the registry check degrades to "not verified" and the
  verdict rests on text/clone/link signals. Memory: `$JC_DATA/employeurs_verifies.json` (90 days).
  Tests: `cd hermes/skills/verif-employeur/scripts && python3 -m pytest -q` (19 tests, offline).
- `autonomous-job-applications` asks the agent to record a procedure in the skill after the
  same site difficulty was solved twice. That edits your repo copy: review such diffs like code
  and never commit personal data.
