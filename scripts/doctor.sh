#!/usr/bin/env bash
# Autonomous Job Agent — health check. Read-only; prints OK / WARN / FAIL per item, exit 1 on any FAIL.
# Safe for humans and coding agents to run at any time: `bash scripts/doctor.sh`
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
FAILS=0
ok()   { printf '  \033[32mOK  \033[0m %s\n' "$*"; }
warn() { printf '  \033[33mWARN\033[0m %s\n' "$*"; }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAILS=$((FAILS+1)); }
envv() { local v="${!1:-}"; [[ -n "$v" ]] && { echo "$v"; return; }; [[ -f "$ROOT/.env" ]] && grep -E "^$1=" "$ROOT/.env" | tail -1 | cut -d= -f2- ; }
DATA="$(envv JC_DATA)"; DATA="${DATA:-$ROOT/data}"
CONF="$(envv JC_CONFIG)"; CONF="${CONF:-$ROOT/config}"

echo "Tools"
for b in bun python3 node; do command -v "$b" >/dev/null && ok "$b $(command -v $b)" || fail "$b missing"; done
command -v pdflatex >/dev/null && ok "pdflatex (cover letters)" || warn "pdflatex missing: cover-letter PDFs disabled (apt install texlive-latex-extra)"
command -v hermes >/dev/null && ok "hermes $(hermes --version 2>/dev/null | head -1)" || warn "hermes missing: the application agent will not be scheduled"

echo "Configuration"
[[ -f "$ROOT/.env" ]] && ok ".env present" || fail ".env missing (cp .env.example .env)"
[[ -f "$ROOT/.env" && "$(stat -c %a "$ROOT/.env")" == "600" ]] && ok ".env is chmod 600" || warn ".env should be chmod 600"
for f in candidate.json criteria.md profile_facts.md; do
  [[ -f "$CONF/$f" ]] || { fail "config/$f missing (copy the .example file)"; continue; }
  if grep -q '<[A-Za-z][^>]*>' "$CONF/$f" 2>/dev/null && [[ "$f" != candidate.json ]]; then warn "config/$f still has <placeholders>"; else ok "config/$f"; fi
done
[[ -f "$CONF/candidate.json" ]] && python3 -c "import json,sys;json.load(open(sys.argv[1]))" "$CONF/candidate.json" 2>/dev/null \
  && { grep -q 'alex.martin@example.com' "$CONF/candidate.json" && warn "candidate.json still uses the example persona" || ok "candidate.json is valid JSON"; } \
  || { [[ -f "$CONF/candidate.json" ]] && fail "candidate.json is not valid JSON"; }
CV="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get('cvPdf','cv.pdf'))" "$CONF/candidate.json" 2>/dev/null || echo cv.pdf)"
[[ -f "$CONF/$CV" ]] && ok "CV config/$CV" || warn "CV config/$CV missing (needed to apply)"

echo "AI engine"
AUTH="$(envv AI_AUTH)"; AUTH="${AUTH:-subscription}"
if [[ "$AUTH" == "subscription" ]]; then
  [[ -n "$(envv CLAUDE_CODE_OAUTH_TOKEN)" ]] && ok "subscription: CLAUDE_CODE_OAUTH_TOKEN set" || fail "subscription: CLAUDE_CODE_OAUTH_TOKEN empty (run: claude setup-token)"
  command -v claude >/dev/null && ok "claude CLI" || fail "claude CLI missing (curl -fsSL https://claude.ai/install.sh | bash)"
  ls "${HERMES_HOME:-$HOME/.hermes}/plugins" 2>/dev/null | grep -q claude-subscription && ok "Hermes plugin claude-subscription-directsdk" || warn "Hermes subscription plugin not found (bash hermes/setup_hermes.sh)"
elif [[ "$AUTH" == "api" ]]; then
  [[ -n "$(envv ANTHROPIC_API_KEY)$(envv OPENROUTER_API_KEY)" || -n "$(envv HERMES_PROVIDER)" ]] && ok "api: key/provider set" || fail "api: set ANTHROPIC_API_KEY (or HERMES_PROVIDER + its key)"
else fail "AI_AUTH must be subscription or api (got $AUTH)"; fi

echo "Notifications"
CH="$(envv NOTIFY_CHANNELS)"
[[ -n "$CH" ]] && ok "channels: $CH (test: bun cockpit/notify/cli.ts test)" || warn "NOTIFY_CHANNELS empty: dashboard only"

echo "Services"
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
  for u in aja-browser-display aja-browser aja-cockpit; do
    systemctl --user is-active --quiet "$u" && ok "$u active" || warn "$u not active (systemctl --user status $u)"
  done
  systemctl --user is-enabled --quiet aja-morning-review.timer 2>/dev/null && ok "morning review timer" || warn "aja-morning-review.timer not enabled"
else warn "systemd --user not available here"; fi
CDP="$(envv BROWSER_CDP_URL)"; CDP="${CDP:-http://127.0.0.1:9222}"
if curl -fsS -m 3 "$CDP/json/version" >/dev/null 2>&1; then ok "agent browser answers on $CDP"; else warn "agent browser not reachable on $CDP"; fi
PORT="$(envv PORT)"; PORT="${PORT:-5180}"
code="$(curl -s -o /dev/null -w '%{http_code}' -m 3 "http://127.0.0.1:$PORT/" || true)"
[[ "$code" == "200" || "$code" == "401" ]] && ok "dashboard answers on :$PORT" || warn "dashboard not answering on :$PORT"
if command -v hermes >/dev/null; then
  hermes cron list 2>/dev/null | grep -qi "candidatures" && ok "Hermes cron registered" || warn "Hermes cron not found (bash hermes/setup_hermes.sh)"
fi

echo "Safety"
DRY="$(envv DRY_RUN)"; [[ "${DRY:-1}" == "0" ]] && warn "DRY_RUN=0: REAL applications are sent" || ok "simulation mode (DRY_RUN=1)"
[[ -f "$DATA/STOP" ]] && warn "data/STOP present: the agent is stopped" || ok "no STOP file"

echo; [[ $FAILS -eq 0 ]] && echo "No blocking problem." || echo "$FAILS blocking problem(s)."
exit $(( FAILS > 0 ))
