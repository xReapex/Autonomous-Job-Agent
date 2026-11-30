#!/usr/bin/env bash
# Autonomous Job Agent — one-shot installer for Ubuntu/Debian (VPS or desktop).
# Idempotent: re-run it any time; it never overwrites your .env, config/ or data/.
#
#   ./install.sh                        interactive
#   ./install.sh --auth api --yes       non-interactive (key read from ANTHROPIC_API_KEY env)
#
# Flags:
#   --auth subscription|api   Claude Pro/Max subscription (via Claude Code) or an API key
#   --yes                     accept defaults, never prompt (secrets must come from the environment)
#   --no-apt                  skip system packages (install them yourself, list below)
#   --no-hermes               skip Hermes install/wiring (then no automatic agent runs)
#   --no-systemd              don't install/start the systemd user services
#   --dry-run                 print what would be done
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AUTH="" ; YES=0 ; DO_APT=1 ; DO_HERMES=1 ; DO_SYSTEMD=1 ; DRY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --auth) AUTH="${2:-}"; shift ;;
    --auth=*) AUTH="${1#*=}" ;;
    --yes|-y) YES=1 ;;
    --no-apt) DO_APT=0 ;;
    --no-hermes) DO_HERMES=0 ;;
    --no-systemd) DO_SYSTEMD=0 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

APT_PACKAGES=(git curl ca-certificates unzip jq python3 python3-pip xvfb x11vnc novnc websockify
  poppler-utils nodejs npm fonts-liberation
  texlive-latex-base texlive-latex-extra texlive-fonts-recommended texlive-lang-french)

bold() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[33m    ! %s\033[0m\n' "$*"; }
run()  { if [[ $DRY -eq 1 ]]; then printf '    [dry-run] %s\n' "$*"; else "$@"; fi; }
ask()  { # ask "question" default -> echo answer
  local q="$1" d="${2:-}" a
  if [[ $YES -eq 1 || ! -t 0 ]]; then echo "$d"; return; fi
  read -r -p "    $q${d:+ [$d]} " a </dev/tty || true; echo "${a:-$d}"
}
ask_secret() {
  local q="$1" a
  if [[ $YES -eq 1 || ! -t 0 ]]; then echo ""; return; fi
  read -r -s -p "    $q " a </dev/tty || true; echo >&2; echo "$a"
}
# set_env KEY VALUE — edit .env in place without a shell-escaping minefield
set_env() {
  [[ $DRY -eq 1 ]] && { info "[dry-run] .env: $1=<…>"; return; }
  python3 - "$ROOT/.env" "$1" "$2" <<'PY'
import sys, re, pathlib
path, key, value = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
lines = path.read_text().splitlines() if path.exists() else []
out, done = [], False
for line in lines:
    if re.match(rf"^{re.escape(key)}=", line):
        out.append(f"{key}={value}"); done = True
    else:
        out.append(line)
if not done: out.append(f"{key}={value}")
path.write_text("\n".join(out) + "\n")
PY
}
get_env() { [[ -f "$ROOT/.env" ]] && grep -E "^$1=" "$ROOT/.env" | tail -1 | cut -d= -f2- || true; }

[[ "$(uname -s)" == "Linux" ]] || { echo "Linux only (use a small VPS or WSL2)." >&2; exit 1; }
[[ $EUID -ne 0 ]] || { echo "Run as your normal user, not root (services run as systemd --user)." >&2; exit 1; }

# 1. System packages ---------------------------------------------------------------------------
bold "1/10 System packages"
if [[ $DO_APT -eq 1 ]] && command -v apt-get >/dev/null; then
  run sudo apt-get update -qq
  run sudo apt-get install -y -qq "${APT_PACKAGES[@]}"
else
  info "Skipped. Needed: ${APT_PACKAGES[*]}"
fi

# 2. Bun + dashboard dependencies + Chromium -----------------------------------------------------
bold "2/10 Bun, dashboard dependencies, Chromium"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
if ! command -v bun >/dev/null; then run bash -c 'curl -fsSL https://bun.sh/install | bash'; export PATH="$HOME/.bun/bin:$PATH"; fi
run bash -c "cd '$ROOT/cockpit' && bun install"
if ! command -v chromium >/dev/null && ! command -v google-chrome >/dev/null; then
  info "Downloading Playwright's Chromium (with its system libraries)…"
  run bash -c "cd '$ROOT/cockpit' && bunx playwright-core install --with-deps chromium" \
    || warn "Chromium download failed: install chromium or set CHROME_BIN in .env"
fi

# 3. .env and config ------------------------------------------------------------------------------
bold "3/10 .env and config/"
if [[ ! -f "$ROOT/.env" ]]; then run cp "$ROOT/.env.example" "$ROOT/.env"; [[ $DRY -eq 1 ]] || chmod 600 "$ROOT/.env"; info "created .env (chmod 600)"; fi
if [[ -z "$(get_env DASH_PASS)" ]]; then
  set_env DASH_PASS "$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')"
  info "generated a dashboard password (DASH_PASS in .env)"
fi
mkdir -p "$ROOT/config" "$ROOT/data"
for f in candidate.json criteria.md profile_facts.md; do
  ex="$ROOT/config/${f%.*}.example.${f##*.}"
  [[ -f "$ROOT/config/$f" ]] || { run cp "$ex" "$ROOT/config/$f"; info "created config/$f from the example: EDIT IT"; }
done

# 4. AI engine: subscription or API key --------------------------------------------------------------
bold "4/10 AI engine"
if [[ -z "$AUTH" ]]; then
  cur="$(get_env AI_AUTH)"
  keys="$(get_env CLAUDE_CODE_OAUTH_TOKEN)$(get_env ANTHROPIC_API_KEY)$(get_env OPENROUTER_API_KEY)"
  if [[ $YES -eq 0 && -t 0 && -z "$keys" ]]; then
    info "1) Claude subscription (Pro/Max) through Claude Code — no per-token bill, subject to plan limits"
    info "2) API key (Anthropic, or OpenRouter / any Hermes provider) — pay per use"
    def=1; [[ "$cur" == "api" ]] && def=2
    c="$(ask 'Choose 1 or 2:' "$def")"; [[ "$c" == "2" ]] && AUTH=api || AUTH=subscription
  else
    AUTH="${cur:-subscription}"
  fi
fi
case "$AUTH" in subscription|api) ;; *) echo "--auth must be subscription or api" >&2; exit 2 ;; esac
set_env AI_AUTH "$AUTH"
if [[ "$AUTH" == "subscription" ]]; then
  command -v claude >/dev/null || run bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
  if [[ -z "$(get_env CLAUDE_CODE_OAUTH_TOKEN)" ]]; then
    tok="${CLAUDE_CODE_OAUTH_TOKEN:-}"
    if [[ -z "$tok" ]]; then
      info "Run \`claude setup-token\` in ANOTHER terminal (it opens a login link), then paste the token here."
      tok="$(ask_secret 'CLAUDE_CODE_OAUTH_TOKEN (empty = later):')"
    fi
    [[ -n "$tok" ]] && set_env CLAUDE_CODE_OAUTH_TOKEN "$tok" || warn "no token yet: add CLAUDE_CODE_OAUTH_TOKEN to .env later"
  fi
  warn "Using a subscription from third-party tools may be billed as extra usage; check Anthropic's terms."
else
  if [[ -z "$(get_env ANTHROPIC_API_KEY)$(get_env OPENROUTER_API_KEY)" ]]; then
    key="${ANTHROPIC_API_KEY:-}"
    [[ -n "$key" ]] || key="$(ask_secret 'ANTHROPIC_API_KEY (or empty to use another provider later):')"
    [[ -n "$key" ]] && set_env ANTHROPIC_API_KEY "$key" || warn "no key yet: set ANTHROPIC_API_KEY, or HERMES_PROVIDER + its key, in .env"
  fi
fi

# 5. Hermes -------------------------------------------------------------------------------------------
bold "5/10 Hermes Agent"
if [[ $DO_HERMES -eq 1 ]]; then
  if ! command -v hermes >/dev/null; then
    info "Installing Hermes Agent (NousResearch) with its official installer…"
    run bash -c 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash'
    export PATH="$HOME/.local/bin:$PATH"
  fi
  dry=(); [[ $DRY -eq 1 ]] && dry=(--dry-run)
  [[ $DO_SYSTEMD -eq 1 ]] || dry+=(--no-gateway)
  AI_AUTH="$AUTH" bash "$ROOT/hermes/setup_hermes.sh" "${dry[@]}"
else
  info "Skipped (--no-hermes): the radar and dashboard work, the application agent won't be scheduled."
fi

# 6. systemd user services ---------------------------------------------------------------------------
bold "6/10 Services (systemd --user)"
if [[ $DO_SYSTEMD -eq 1 ]]; then
  UNIT_DIR="$HOME/.config/systemd/user"; run mkdir -p "$UNIT_DIR"
  BUN="$(command -v bun || echo "$HOME/.bun/bin/bun")"
  for tpl in "$ROOT"/deploy/systemd/*.in; do
    out="$UNIT_DIR/$(basename "${tpl%.in}")"
    if [[ $DRY -eq 1 ]]; then info "[dry-run] render $(basename "$out")"; continue; fi
    sed -e "s|@JC_ROOT@|$ROOT|g" -e "s|@JC_DATA@|${JC_DATA:-$ROOT/data}|g" -e "s|@HOME@|$HOME|g" -e "s|@BUN@|$BUN|g" "$tpl" > "$out"
  done
  run systemctl --user daemon-reload
  run systemctl --user enable --now aja-browser-display.service aja-browser.service aja-cockpit.service aja-morning-review.timer
  if ! loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q yes; then
    run sudo loginctl enable-linger "$USER" || warn "run: sudo loginctl enable-linger $USER (keeps services running after logout)"
  fi
else
  info "Skipped. Start manually: cd cockpit && bun run server.ts ; agent/start_job_browser.sh"
fi

# 7. Notifications ----------------------------------------------------------------------------------------
bold "7/10 Notifications"
if [[ -n "$(get_env NOTIFY_CHANNELS)" ]]; then
  info "Already configured: $(get_env NOTIFY_CHANNELS)"
elif [[ $YES -eq 1 || ! -t 0 || $DRY -eq 1 ]]; then
  info "Skipped (non-interactive). Set NOTIFY_CHANNELS in .env later, or re-run ./install.sh."
else
  info "Where do you want the daily report, the 'to do by hand' offers and the alerts?"
  info "1) Phone push with ntfy (recommended: no account, install the ntfy app)"
  info "2) Telegram   3) Discord   4) Slack   5) E-mail   6) None (dashboard only)"
  c="$(ask 'Choose 1-6:' 1)"
  case "$c" in
    1) topic="aja-$(python3 -c 'import secrets;print(secrets.token_hex(8))')"
       set_env NOTIFY_CHANNELS ntfy; set_env NTFY_URL "https://ntfy.sh/$topic"
       info "In the ntfy app (Android/iOS) subscribe to the topic:  $topic"
       info "(keep it secret: anyone with the name can read the messages; self-host ntfy for full privacy)"
       ask 'Press Enter once subscribed…' "" >/dev/null ;;
    2) info "In Telegram, talk to @BotFather → /newbot → copy the token."
       tok="$(ask_secret 'Bot token:')"
       if [[ -n "$tok" ]]; then
         info "Now send any message (e.g. 'hello') to your new bot, then press Enter."
         ask '' "" >/dev/null
         chat="$(curl -fsS -m 10 "https://api.telegram.org/bot$tok/getUpdates" | python3 -c 'import json,sys
r=json.load(sys.stdin).get("result",[]);ids=[u.get("message",{}).get("chat",{}).get("id") for u in r if u.get("message")]
print(ids[-1] if ids else "")' 2>/dev/null || true)"
         [[ -n "$chat" ]] || chat="$(ask 'Chat id not found automatically, type it:' '')"
         set_env TELEGRAM_BOT_TOKEN "$tok"; set_env TELEGRAM_CHAT_ID "$chat"; set_env NOTIFY_CHANNELS telegram
       fi ;;
    3) info "Discord: channel settings → Integrations → Webhooks → New webhook → Copy URL."
       info "(Buttons ✅/🗑 need a bot too: see docs/cockpit.md; the webhook alone is enough to start.)"
       u="$(ask_secret 'Webhook URL:')"; [[ -n "$u" ]] && { set_env DISCORD_WEBHOOK_URL "$u"; set_env NOTIFY_CHANNELS discord; } ;;
    4) u="$(ask_secret 'Slack incoming-webhook URL:')"; [[ -n "$u" ]] && { set_env SLACK_WEBHOOK_URL "$u"; set_env NOTIFY_CHANNELS slack; } ;;
    5) set_env SMTP_HOST "$(ask 'SMTP host:' '')"; set_env SMTP_PORT "$(ask 'SMTP port:' 587)"
       set_env SMTP_USER "$(ask 'SMTP user:' '')"; set_env SMTP_PASS "$(ask_secret 'SMTP password (app password):')"
       to="$(ask 'Send notifications to (e-mail):' '')"; set_env NOTIFY_EMAIL_TO "$to"; set_env SMTP_FROM "$(get_env SMTP_USER)"
       set_env NOTIFY_CHANNELS email ;;
    *) info "Dashboard only." ;;
  esac
  if [[ -n "$(get_env NOTIFY_CHANNELS)" ]]; then
    (cd "$ROOT" && bun cockpit/notify/cli.ts test) && info "Test message sent: check you received it." \
      || warn "The test message failed: check the values in .env, then: bun cockpit/notify/cli.ts test"
  fi
fi

# 8. Your profile, written by the AI ---------------------------------------------------------------------
bold "8/10 Your profile (the AI reads your CV and asks a few questions)"
if [[ $YES -eq 1 || ! -t 0 || $DRY -eq 1 ]]; then
  info "Skipped (non-interactive). Run it when ready:  ./scripts/onboard.sh"
elif [[ -f "$ROOT/config/candidate.json" ]] && ! grep -q 'alex.martin@example.com' "$ROOT/config/candidate.json"; then
  info "Profile already set. To change your criteria later:  ./scripts/onboard.sh"
else
  go="$(ask 'Start now? About 5 minutes, you mostly answer "ok". [Y/n]' Y)"
  if [[ "$go" =~ ^[YyOo]?$ ]]; then
    bash "$ROOT/scripts/onboard.sh" || warn "Onboarding interrupted: re-run ./scripts/onboard.sh"
  else
    info "Later:  ./scripts/onboard.sh"
  fi
fi

# 9. Checks -----------------------------------------------------------------------------------------------
bold "9/10 Checks"
[[ $DRY -eq 1 ]] || bash "$ROOT/scripts/doctor.sh" || true

# 10. Next steps ------------------------------------------------------------------------------------------
bold "10/10 Next steps"
P="$(get_env PORT)"; U="$(get_env DASH_USER)"
cat <<EOF
    1. Log into your job sites (LinkedIn, WTTJ, HelloWork…) once, inside the agent's browser:
       systemctl --user start aja-browser-vnc   then from your computer:
       ssh -L 6080:127.0.0.1:6080 <user>@<server>   and open http://localhost:6080/vnc.html
    2. Dashboard: http://<server>:${P:-5180}  (user ${U:-admin}, password DASH_PASS in .env)
    3. You start in SIMULATION (DRY_RUN=1): read a few reports, then set DRY_RUN=0 in .env.
       Emergency stop: touch data/STOP
    Change your criteria any time: ./scripts/onboard.sh   ·   Health check: bash scripts/doctor.sh
EOF
