# Application agent (`agent/`)

The agent is a one-shot Python launcher (`agent/job_agent.py`) that starts one reasoning
session — Hermes Agent by default, Claude Code optionally — on the cockpit's guarded autonomous
queue. The model reads each offer, verifies the employer, re-checks your criteria on the
official page, fills the form in the persistent browser and reports a structured outcome.
Nothing in the launcher decides fit: it only builds the prompt, runs the session, and routes
the result to your notification channels.

## Files

| File | Role |
|---|---|
| `job_agent.py` | launcher: kill switch, lock, prompt, Hermes/Claude command, outcome routing, one-alert-max failures |
| `JOB_AGENT.md` | mission prompt (French; `{{PLACEHOLDERS}}` resolved at run time) |
| `notify.py` | pluggable notifications (Discord, Telegram, Slack, ntfy, generic webhook, e-mail) |
| `jc_config.py` | path/env/config resolution shared with `cockpit/config.ts` |
| `read_autonomous_queue.py`, `queue_summary.py` | read `GET /api/postuler?autonomous=1` from the cockpit (Basic auth from `.env`) |
| `account_vault.py` | per-site candidate account passwords (`$JC_DATA/accounts.json`, mode 600) |
| `compose_email.py` | deterministic e-mail application package (the model never writes the e-mail; nothing is sent) |
| `email_application_template.txt` | the fixed e-mail template, for reference |
| `morning_review.py`, `MORNING_REVIEW.md` | read-only daily audit posted as a `review` notification |
| `start_job_browser.sh` | persistent Chromium on CDP `127.0.0.1:9222`, profile `$JC_DATA/browser-profile` |
| `start_job_browser_vnc.sh` | optional x11vnc + noVNC on loopback (reach it through an SSH tunnel) |

## The prompt

`mission_prompt()` concatenates, in this order:

1. the run mode (`DRY_RUN=1`, the default: everything up to the final click, outcome `SIMULE`);
2. `agent/JOB_AGENT.md` with paths resolved (`{{JC_DATA}}`, `{{CV_PDF}}`, `{{APPLICATION_EMAIL}}`…);
3. `config/criteria.md` — your targeting rules and policy toggles; they override the prompt;
4. `config/profile_facts.md` — the answers typed into forms, default answers, consents and the
   closed `INCONNU` list (the only fields the agent may ask you about).

Copy `config/criteria.example.md` and `config/profile_facts.example.md` and replace every
`<placeholder>`. The examples use a fictitious persona (Alex Martin) only to show the expected
precision. `config/candidate.json` provides `name`, `email`, `applicationEmail` (account
creation alias), `cvPdf`, `availability`. A missing file is a configuration error: the run stops
and one `alert` notification is sent.

## Outcomes and notifications

The session must end with `OUTCOME: POSTULE | SIMULE | QUESTION | MANUEL | ABANDON | AUCUN`
followed by `Offre : …` blocks with an official HTTPS URL.

| Outcome | Notification kind | Discord target |
|---|---|---|
| `POSTULE`, `SIMULE` | `sent` | `DISCORD_SENT_THREAD_ID` |
| `MANUEL` | `manual` | `DISCORD_MANUAL_THREAD_ID` (✅ / 🗑 / ✉️ buttons with a bot token) |
| `QUESTION` | `manual`, mentions `DISCORD_AUTHORIZED_USER_ID` | same |
| `ABANDON`, `AUCUN`, or no `Offre :` + URL | silent | — |

A failed run sends one `alert` per distinct failure (`provider-quota`, `provider-auth`,
`timeout`, `config`, `exit-N`) and stays silent while it persists; the next successful run
re-arms alerts (`$JC_DATA/.last-failure-alert.json`).

### Channels

`NOTIFY_CHANNELS` is a comma list; empty means no notification (use the dashboard). Several
channels can be combined; a failing channel never blocks the others and is logged (redacted)
to `$JC_DATA/notify-errors.log`. The cockpit (`cockpit/notify/`) uses the same variables.

| Channel | Variables | Notes |
|---|---|---|
| `discord` | `DISCORD_WEBHOOK_URL` and/or `DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID`; `DISCORD_SENT_THREAD_ID`, `DISCORD_MANUAL_THREAD_ID`, `DISCORD_AUTHORIZED_USER_ID` | interactive buttons only with the bot token (the cockpit bot handles them) |
| `telegram` | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | HTML; URL buttons to the offer and, if `DASHBOARD_URL` is public, to the dashboard |
| `slack` | `SLACK_WEBHOOK_URL` | incoming webhook |
| `ntfy` | `NTFY_URL` (`https://ntfy.sh/<topic>`), optional `NTFY_TOKEN` | JSON publish, view actions |
| `webhook` | `NOTIFY_WEBHOOK_URL` | `POST {"kind","title","text","url","offer"?}` — plug n8n, Zapier, Matrix… |
| `email` | `SMTP_HOST`, `SMTP_PORT` (465 = SSL, else STARTTLS), `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NOTIFY_EMAIL_TO` | |

Kinds: `report` (cockpit daily digest), `sent`, `manual`, `alert`, `review`. Non-Discord
channels carry the same text plus links to `DASHBOARD_URL`, where "done / discard / prepare"
live. Test your setup with `python3 agent/notify.py "hello"` (sends an `alert`).

## Engines and AI auth

| | `AI_AUTH=subscription` | `AI_AUTH=api` |
|---|---|---|
| Hermes (`JOB_AGENT_ENGINE=hermes`, default) | provider plugin `claude-subscription-directsdk`, models `sonnet`/`haiku`/`opus` | `HERMES_PROVIDER` (empty = Hermes config default), e.g. `anthropic` + `ANTHROPIC_API_KEY` |
| Claude Code (`JOB_AGENT_ENGINE=claude`) | `CLAUDE_CODE_OAUTH_TOKEN`; `ANTHROPIC_API_KEY`/`ANTHROPIC_BASE_URL` are removed from the child env | keeps `ANTHROPIC_API_KEY` |

Model defaults: subscription → `sonnet` (agent, review), `haiku` (fit), `opus` (letters);
api → `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-opus-5-5`. Override with
`JOB_AGENT_MODEL`, `FIT_MODEL`, `LETTER_MODEL`, `REVIEW_MODEL`. `--provider` is passed to
`hermes chat` only when `HERMES_PROVIDER` is set. With the Claude engine, the repo skills are
linked into `<repo>/.claude/skills/` automatically.

Hermes command (for reference): `hermes chat -Q --source tool -m <model> [--provider P]
--reasoning high --max-turns 120 --accept-hooks --yolo -s computer-use
-s reasoning-first-web-automation -s autonomous-job-applications -s verif-employeur
-s job-application-writing -q <prompt>`. `--yolo` is needed because nobody can answer a tool
approval in a one-shot; the prompt and skills bound the mission. `computer-use` is a bundled
Hermes skill (optional; unknown skills are skipped with a warning). Override the list with
`JOB_AGENT_SKILLS=a,b,c`.

## Safety switches

- `DRY_RUN=1` (default): nothing is submitted, no account is created, no e-mail is prepared
  for sending. Set `DRY_RUN=0` only after reading a few `SIMULE` reports.
- Kill switch: `touch $JC_DATA/STOP` — no session starts until the file is removed.
- Lock: `$JC_DATA/.job-agent.lock`; a second launch while one runs exits 0.
- Timeout: 55 min per session. Before each run, leaked browser tabs beyond 3 are closed
  (the browser itself never is).
- Output of the last run: `$JC_DATA/last-agent-output.txt` (mode 600, secrets redacted).

## Running

```sh
python3 -m pytest -q agent/tests          # 55 tests, offline, fake persona
python3 agent/job_agent.py                # one session (normally: systemctl --user start aja-agent)
python3 agent/morning_review.py           # one review (normally: aja-morning-review.timer)
```

`aja-agent.service` is a oneshot started by `hermes/scripts/kick_job_agent.py` (see
[hermes.md](hermes.md)) only when the autonomous queue changed. The morning review uses
`REVIEW_ENGINE` (`claude` if the CLI is installed, else `hermes`; Claude Code is preferred
because it can forbid write tools).

## Other variables

`JC_ROOT`, `JC_DATA`, `JC_CONFIG`, `TZ`, `DASHBOARD_URL` / `PORT`, `DASH_USER` / `DASH_PASS`,
`BROWSER_CDP_URL`, `HERMES_BIN`, `HERMES_HOME`, `CLAUDE_BIN`. Browser script: `CHROME_BIN`,
`CHROME_NO_SANDBOX=1`, `CHROME_DEVEL_SANDBOX`, `PLAYWRIGHT_BROWSERS_PATH`, `DISPLAY` (default `:99`).
VNC script: `VNC_PORT` (5999), `NOVNC_PORT` (6080), `NOVNC_WEB` (`/usr/share/novnc`).
