#!/usr/bin/env bash
# Build (or change) your job-search profile by talking to the AI: it reads your CV, asks a few questions
# with its own proposals, writes config/ and checks it. Re-run any time to change your criteria.
#
#   ./scripts/onboard.sh                 # first setup, or update ("ajoute Lyon", "plus de freelance"…)
#   ./scripts/onboard.sh path/to/cv.pdf  # copy this CV to config/cv.pdf first
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"

# .env → environment (parsed, never executed); real environment variables win.
if [[ -f .env ]]; then
  eval "$(python3 - <<'PY'
import os, re, shlex
for line in open(".env", encoding="utf-8"):
    m = re.match(r"\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$", line.rstrip("\n"))
    if not m or os.environ.get(m.group(1)): continue
    v = m.group(2).strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"": v = v[1:-1]
    if v: print(f"export {m.group(1)}={shlex.quote(v)}")
PY
)"
fi

[[ -t 0 ]] || { echo "Run this in an interactive terminal: it's a conversation." >&2; exit 1; }
mkdir -p config

# 1. The CV ----------------------------------------------------------------------------------------
cv_in="${1:-}"
if [[ -z "$cv_in" && ! -f config/cv.pdf ]]; then
  echo "Where is your CV (PDF)? Drag the file here or type its path (it is copied to config/cv.pdf, never committed):"
  read -r -e cv_in </dev/tty
fi
if [[ -n "$cv_in" ]]; then
  cv_in="${cv_in%\'}"; cv_in="${cv_in#\'}"; cv_in="${cv_in%\"}"; cv_in="${cv_in#\"}"; cv_in="${cv_in/#\~/$HOME}"
  [[ -f "$cv_in" ]] || { echo "No file at: $cv_in" >&2; exit 1; }
  cp "$cv_in" config/cv.pdf && chmod 600 config/cv.pdf
fi
[[ -f config/cv.pdf ]] || echo "(No CV: the AI will ask you to paste your experience instead.)"

# 2. Starting point for the files the AI fills ----------------------------------------------------------
for f in candidate.json criteria.md profile_facts.md; do
  [[ -f "config/$f" ]] || cp "config/${f%.*}.example.${f##*.}" "config/$f"
done

SEED="Configure mon profil de recherche d'emploi pour Autonomous Job Agent en suivant le skill job-onboarding. \
Le dépôt est le dossier courant ($ROOT). Commence par lire mon CV (config/cv.pdf) sans me poser de question."

# 3. Talk ---------------------------------------------------------------------------------------------------
if command -v "${HERMES_BIN:-hermes}" >/dev/null; then
  args=(chat -s job-onboarding --in "$ROOT" -q "$SEED")
  [[ -n "${HERMES_PROVIDER:-}" ]] && args+=(--provider "$HERMES_PROVIDER")
  model="${JOB_AGENT_MODEL:-}"
  [[ -z "$model" && "${AI_AUTH:-subscription}" == "subscription" ]] && model=sonnet
  [[ -n "$model" ]] && args+=(-m "$model")
  echo "Starting the onboarding conversation (Hermes). Type /exit when it says the profile is validated."
  exec "${HERMES_BIN:-hermes}" "${args[@]}"
elif command -v "${CLAUDE_BIN:-claude}" >/dev/null; then
  [[ "${AI_AUTH:-subscription}" == "subscription" ]] && unset ANTHROPIC_API_KEY ANTHROPIC_BASE_URL
  echo "Starting the onboarding conversation (Claude Code). Type /exit when the profile is validated."
  exec "${CLAUDE_BIN:-claude}" "$SEED Le skill est dans hermes/skills/job-onboarding/SKILL.md : lis-le d'abord."
else
  echo "Neither hermes nor claude is installed: run ./install.sh first." >&2; exit 1
fi
