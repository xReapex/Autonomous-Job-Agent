# Autonomous Job Agent

Self-hosted AI agent that finds jobs and applies for you. It scans 18 job boards, keeps the offers that
match your CV, and fills in the application forms in a real browser. You keep the final say.

Built on [Hermes Agent](https://github.com/NousResearch/hermes-agent) + Claude, with your Claude
subscription **or** an API key. · [Français](README.fr.md)

```
job boards ─▶ radar: filter + AI fit verdict ─▶ agent: checks the employer, applies ─▶ you: report, dashboard
```

## Install

You need a Linux server that stays on (a small VPS is enough), and a Claude Pro/Max subscription or an API key.

```bash
git clone https://github.com/xReapex/Autonomous-Job-Agent.git
cd Autonomous-Job-Agent
./install.sh
```

The installer asks three things:
- **Subscription or API key.**
- **Where to send notifications**: ntfy (no account needed), Telegram, Discord, Slack or e-mail.
- **Your CV.** The AI reads it, proposes your search settings in a single message, and you answer "ok" or correct.

Then log into your job sites once in the agent's browser ([how](docs/guide.md#quick-start)) and watch it run in **simulation**. When the
reports look right, set `DRY_RUN=0` in `.env`.

Using Claude Code or Codex? Open the repo and say *"set this up for me"*: [AGENTS.md](AGENTS.md) guides it.

## Safety

- It starts in simulation and sends nothing until you switch it on.
- It checks that an employer really exists before applying.
- It never solves CAPTCHAs: an offer it can't send lands in your "do it by hand" list.
- It never invents an answer: if a fact is missing, it asks you.
- `touch data/STOP` stops everything.

Applications go out in your name: read the first ones, and respect each site's terms.

## More

[Full guide](docs/guide.md) · [Configuration keys](docs/cockpit.md) · [Agent](docs/agent.md) ·
[Hermes](docs/hermes.md) · Built for the French job market (APEC, France Travail, HelloWork, WTTJ…);
sources for other countries are welcome.

MIT license, see [NOTICE.md](NOTICE.md) for third-party credits.
