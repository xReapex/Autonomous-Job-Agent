#!/usr/bin/env bash
# Wire Hermes Agent to Job Cockpit. Idempotent: safe to re-run.
#
#   1. checks the Hermes CLI            (install: curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash)
#   2. config.yaml                      (copied from hermes/config.<AI_AUTH>.example.yaml only if missing)
#   3. skills                           (skills.external_dirs += $JC_ROOT/hermes/skills; nothing is copied)
#   4. model provider                   (AI_AUTH=subscription: plugin claude-subscription-directsdk;
#                                        AI_AUTH=api: nothing to install, key read from .env)
#   5. cron "Autonomous Job Agent — candidatures" every 2 min, no LLM: runs hermes/scripts/kick_job_agent.py,
#      which starts aja-agent.service only when the autonomous queue changed
#   6. gateway service                  (Hermes cron runs inside the gateway: hermes gateway install)
#
# Env (read from $JC_ROOT/.env too; real env wins): AI_AUTH (subscription|api), HERMES_HOME
# (default ~/.hermes), HERMES_BIN (default hermes), JC_KICK_SCHEDULE (default "every 2m"),
# JC_AGENT_UNIT (default aja-agent.service), BUN_BIN.
# Flags: --no-gateway (do not install/start the gateway service), --no-cron, --dry-run (print only).
set -euo pipefail

JC_ROOT="${JC_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
DO_GATEWAY=1; DO_CRON=1; DRY=0
for arg in "$@"; do
  case "$arg" in
    --no-gateway) DO_GATEWAY=0 ;;
    --no-cron) DO_CRON=0 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

# Selected keys from .env without executing it; real environment variables win.
if [[ -f "$JC_ROOT/.env" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#export }"
    [[ "$line" =~ ^(AI_AUTH|HERMES_HOME|HERMES_BIN|JC_KICK_SCHEDULE|JC_AGENT_UNIT|BUN_BIN|JC_DATA|CLAUDE_BIN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|OPENROUTER_API_KEY|HERMES_PROVIDER)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    [[ -z "${!key:-}" ]] && export "$key=$val"
  done < "$JC_ROOT/.env"
fi

AI_AUTH="${AI_AUTH:-subscription}"
HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"; export HERMES_HOME
HERMES_BIN="${HERMES_BIN:-hermes}"
SCHEDULE="${JC_KICK_SCHEDULE:-every 2m}"
CRON_NAME="Autonomous Job Agent — candidatures"
WRAPPER_NAME="aja-kick-job-agent.py"
PLUGIN_REPO="NousResearch/hermes-official-plugins"
PLUGIN_DIR="claude-subscription-directsdk"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[!]\033[0m %s\n' "$*" >&2; }
run() { if [[ "$DRY" == 1 ]]; then printf '    $ %s\n' "$*"; else "$@"; fi; }

case "$AI_AUTH" in subscription|api) ;; *) echo "AI_AUTH must be subscription or api (got '$AI_AUTH')" >&2; exit 2 ;; esac

# 1. Hermes CLI ---------------------------------------------------------------
if ! command -v "$HERMES_BIN" >/dev/null 2>&1; then
  if [[ -x "$HOME/.local/bin/hermes" ]]; then HERMES_BIN="$HOME/.local/bin/hermes"; else
    echo "Hermes Agent is not installed. Install it, then re-run this script:" >&2
    echo "  curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash" >&2
    exit 1
  fi
fi
H() { "$HERMES_BIN" "$@"; }
say "Hermes: $(H --version 2>/dev/null | head -1) (HERMES_HOME=$HERMES_HOME, AI_AUTH=$AI_AUTH)"
mkdir -p "$HERMES_HOME/scripts" "$HERMES_HOME/plugins"

# 2. config.yaml ----------------------------------------------------------------
if [[ ! -f "$HERMES_HOME/config.yaml" ]]; then
  say "No $HERMES_HOME/config.yaml: installing hermes/config.$AI_AUTH.example.yaml"
  run cp "$JC_ROOT/hermes/config.$AI_AUTH.example.yaml" "$HERMES_HOME/config.yaml"
else
  say "Keeping your existing $HERMES_HOME/config.yaml (compare with hermes/config.$AI_AUTH.example.yaml)"
fi

# 3. skills ---------------------------------------------------------------------
SKILLS_DIR="$JC_ROOT/hermes/skills"
current="$(H config get skills.external_dirs 2>/dev/null || true)"
if grep -qF -- "$SKILLS_DIR" <<<"$current"; then
  say "Skills already linked (skills.external_dirs contains $SKILLS_DIR)"
else
  # Keep the dirs already configured: rebuild the list as JSON.
  existing="$(grep -E '^\s*-\s+' <<<"$current" | sed -E 's/^\s*-\s+//; s/^["'\'']//; s/["'\'']$//' || true)"
  json="$(python3 -c 'import json,sys; print(json.dumps([l for l in sys.argv[1].splitlines() if l.strip()] + [sys.argv[2]]))' "$existing" "$SKILLS_DIR")"
  say "Adding $SKILLS_DIR to skills.external_dirs"
  run H config set skills.external_dirs "$json"
fi

# 4. model provider ---------------------------------------------------------------
if [[ "$AI_AUTH" == "subscription" ]]; then
  if [[ -d "$HERMES_HOME/plugins/$PLUGIN_DIR" ]]; then
    say "Plugin $PLUGIN_DIR already installed"
  else
    say "Installing the Claude subscription provider plugin ($PLUGIN_REPO#$PLUGIN_DIR, MIT)"
    if ! run H plugins install "$PLUGIN_REPO#$PLUGIN_DIR" --enable; then
      warn "hermes plugins install failed; falling back to a sparse git clone"
      tmp="$(mktemp -d)"
      run git clone --depth 1 --filter=blob:none --sparse "https://github.com/$PLUGIN_REPO" "$tmp/repo"
      run git -C "$tmp/repo" sparse-checkout set "$PLUGIN_DIR"
      run cp -r "$tmp/repo/$PLUGIN_DIR" "$HERMES_HOME/plugins/$PLUGIN_DIR"
      rm -rf "$tmp"
    fi
  fi
  if ! command -v "${CLAUDE_BIN:-claude}" >/dev/null 2>&1; then
    warn "Claude Code CLI not found: npm install -g @anthropic-ai/claude-code"
  fi
  if [[ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]]; then
    warn "CLAUDE_CODE_OAUTH_TOKEN is empty: run 'claude setup-token' and put the token in $JC_ROOT/.env"
    warn "(and in $HERMES_HOME/.env so the Hermes gateway/CLI use the same subscription), or run 'claude auth login'."
  fi
else
  provider="${HERMES_PROVIDER:-anthropic}"
  case "$provider" in
    anthropic) [[ -n "${ANTHROPIC_API_KEY:-}" ]] || warn "ANTHROPIC_API_KEY is empty in $JC_ROOT/.env" ;;
    openrouter) [[ -n "${OPENROUTER_API_KEY:-}" ]] || warn "OPENROUTER_API_KEY is empty in $JC_ROOT/.env" ;;
    *) say "Provider '$provider': make sure its key is in $JC_ROOT/.env or $HERMES_HOME/.env ('hermes model' helps)" ;;
  esac
fi

# 5. cron -------------------------------------------------------------------------
if [[ "$DO_CRON" == 1 ]]; then
  # Hermes only runs cron scripts that live inside $HERMES_HOME/scripts (symlinks out are refused),
  # so install a 6-line wrapper pointing at the repo script.
  bun_path="${BUN_BIN:-$(command -v bun || echo "$HOME/.bun/bin/bun")}"
  wrapper="$HERMES_HOME/scripts/$WRAPPER_NAME"
  say "Writing $wrapper"
  if [[ "$DRY" == 0 ]]; then
    cat > "$wrapper" <<EOF
#!/usr/bin/env python3
# Generated by autonomous-job-agent/hermes/setup_hermes.sh — re-run it after moving the repository.
import os, runpy
os.environ.setdefault("JC_ROOT", "$JC_ROOT")
os.environ.setdefault("BUN_BIN", "$bun_path")
runpy.run_path("$JC_ROOT/hermes/scripts/kick_job_agent.py", run_name="__main__")
EOF
    chmod 700 "$wrapper"
  fi
  if H cron list --all 2>/dev/null | grep -qF -- "$CRON_NAME"; then
    say "Cron '$CRON_NAME' already registered (hermes cron list)"
  else
    say "Registering cron '$CRON_NAME' ($SCHEDULE, no LLM, silent)"
    run H cron create "$SCHEDULE" --name "$CRON_NAME" --script "$WRAPPER_NAME" --no-agent --deliver local
  fi
fi

# 6. gateway ----------------------------------------------------------------------
if [[ "$DO_GATEWAY" == 1 ]]; then
  if H gateway status >/dev/null 2>&1 && H gateway status 2>/dev/null | grep -qiE 'running|active'; then
    say "Hermes gateway already running (it executes the cron)"
  else
    say "Installing the Hermes gateway as a user service (it executes the cron)"
    run H gateway install --start-now --start-on-login
    command -v loginctl >/dev/null 2>&1 && warn "Headless server? keep user services alive after logout: sudo loginctl enable-linger $USER"
  fi
fi

say "Done. Check: $HERMES_BIN cron list ; $HERMES_BIN gateway status ; $HERMES_BIN skills list | grep -E 'verif-employeur|autonomous-job'"
