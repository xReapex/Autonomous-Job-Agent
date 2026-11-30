#!/usr/bin/env bash
# Persistent Chromium for the application agent, exposed over CDP on loopback only.
#   profile : $JC_DATA/browser-profile   (sessions you open stay here; never commit it)
#   CDP     : BROWSER_CDP_URL (default http://127.0.0.1:9222)
#   display : $DISPLAY (default :99, e.g. Xvfb started by aja-browser-display.service)
# Chrome binary, first match wins:
#   1. CHROME_BIN
#   2. Playwright's Chromium (honours PLAYWRIGHT_BROWSERS_PATH), resolved through
#      playwright-core / rebrowser-playwright-core installed in $JC_ROOT/cockpit/node_modules
#   3. chromium / chromium-browser / google-chrome on PATH
# Optional: CHROME_DEVEL_SANDBOX (path to a setuid chrome-sandbox helper) is passed through by
# Chrome itself; CHROME_NO_SANDBOX=1 adds --no-sandbox (only if your host cannot sandbox).
set -euo pipefail

JC_ROOT="${JC_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

# Read selected keys from $JC_ROOT/.env without executing it; real env vars win.
if [[ -f "$JC_ROOT/.env" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#export }"
    [[ "$line" =~ ^(JC_DATA|BROWSER_CDP_URL|PLAYWRIGHT_BROWSERS_PATH|CHROME_BIN|CHROME_NO_SANDBOX|CHROME_DEVEL_SANDBOX)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    [[ -z "${!key:-}" ]] && export "$key=$val"
  done < "$JC_ROOT/.env"
fi

JC_DATA="${JC_DATA:-$JC_ROOT/data}"
CDP_URL="${BROWSER_CDP_URL:-http://127.0.0.1:9222}"
CDP_PORT="$(printf '%s' "$CDP_URL" | sed -E 's#^[a-z]+://[^:/]+:?([0-9]*).*#\1#')"
CDP_PORT="${CDP_PORT:-9222}"
export DISPLAY="${DISPLAY:-:99}"
PROFILE="$JC_DATA/browser-profile"
mkdir -p "$PROFILE"
chmod 700 "$PROFILE"

# Adopt an already healthy persistent browser instead of racing it on the same port.
# If it disappears, continue below and launch our own Chromium.
if curl -fsS --max-time 2 "http://127.0.0.1:$CDP_PORT/json/version" >/dev/null 2>&1; then
  printf 'CDP %s already healthy; watching the existing browser.\n' "$CDP_PORT"
  while curl -fsS --max-time 2 "http://127.0.0.1:$CDP_PORT/json/version" >/dev/null 2>&1; do
    sleep 5
  done
  printf 'CDP %s went away; relaunching the persistent Chromium.\n' "$CDP_PORT" >&2
fi

find_chrome() {
  if [[ -n "${CHROME_BIN:-}" ]]; then printf '%s' "$CHROME_BIN"; return; fi
  local mod path
  for mod in playwright-core rebrowser-playwright-core; do
    if [[ -d "$JC_ROOT/cockpit/node_modules/$mod" ]] && command -v node >/dev/null 2>&1; then
      path="$(node -e 'const { chromium } = require(process.argv[1]); process.stdout.write(chromium.executablePath())' \
        "$JC_ROOT/cockpit/node_modules/$mod" 2>/dev/null || true)"
      if [[ -n "$path" && -x "$path" ]]; then printf '%s' "$path"; return; fi
    fi
  done
  for path in chromium chromium-browser google-chrome google-chrome-stable; do
    if command -v "$path" >/dev/null 2>&1; then command -v "$path"; return; fi
  done
}

CHROME="$(find_chrome)"
if [[ -z "$CHROME" || ! -x "$CHROME" ]]; then
  printf 'No Chromium found. Set CHROME_BIN, or run `cd cockpit && bunx playwright-core install chromium`, or install chromium.\n' >&2
  exit 127
fi

extra=()
[[ "${CHROME_NO_SANDBOX:-0}" == "1" ]] && extra+=(--no-sandbox)

exec "$CHROME" \
  --user-data-dir="$PROFILE" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port="$CDP_PORT" \
  --remote-allow-origins='*' \
  --disk-cache-size=104857600 \
  --media-cache-size=52428800 \
  --no-first-run \
  --no-default-browser-check \
  --disable-dev-shm-usage \
  "${extra[@]}" \
  about:blank
