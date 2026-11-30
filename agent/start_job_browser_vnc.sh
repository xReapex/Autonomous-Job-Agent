#!/usr/bin/env bash
# Optional view of the agent's browser display (to log into job boards once, watch a run,
# finish a MANUEL application). x11vnc and noVNC listen on 127.0.0.1 ONLY: never expose them.
# Reach them through an SSH tunnel from your own machine:
#   ssh -N -L 6080:127.0.0.1:6080 user@your-server   then open http://localhost:6080/vnc.html
# Env: DISPLAY (default :99), VNC_PORT (default 5999), NOVNC_PORT (default 6080),
#      NOVNC_WEB (default /usr/share/novnc). Requires: x11vnc, websockify, novnc.
set -uo pipefail

DISPLAY_ID="${DISPLAY:-:99}"
VNC_PORT="${VNC_PORT:-5999}"
NOVNC_PORT="${NOVNC_PORT:-6080}"
NOVNC_WEB="${NOVNC_WEB:-/usr/share/novnc}"
vnc_pid=""
web_pid=""

cleanup() {
  trap - EXIT
  [[ -n "$web_pid" ]] && kill "$web_pid" 2>/dev/null || true
  [[ -n "$vnc_pid" ]] && kill "$vnc_pid" 2>/dev/null || true
  [[ -n "$web_pid" ]] && wait "$web_pid" 2>/dev/null || true
  [[ -n "$vnc_pid" ]] && wait "$vnc_pid" 2>/dev/null || true
}

stop_cleanly() {
  cleanup
  exit 0
}

trap cleanup EXIT
trap stop_cleanly INT TERM

# No VNC password: the loopback binding plus your SSH login are the access control.
x11vnc -display "$DISPLAY_ID" -localhost -rfbport "$VNC_PORT" -nopw -forever -shared -quiet &
vnc_pid=$!

websockify --web "$NOVNC_WEB" "127.0.0.1:$NOVNC_PORT" "127.0.0.1:$VNC_PORT" &
web_pid=$!

# A shell background child is otherwise invisible to systemd. If either side dies, terminate
# the peer and fail the unit so Restart=on-failure repairs it.
wait -n "$vnc_pid" "$web_pid"
exit 1
