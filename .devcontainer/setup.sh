#!/usr/bin/env bash
# One-time setup for a Codespace (or any Debian-based dev container).
# Optional steps warn and continue; required steps (dependencies, models, web build) stop the script.
set -uo pipefail
cd "$(dirname "$0")/.."
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
fail() { echo "✗ $1"; exit 1; }

echo "── system packages (optional: ffmpeg for video analysis, python venv for the code sandbox)"
if ! command -v ffmpeg >/dev/null || ! python3 -c "import ensurepip" 2>/dev/null; then
  $SUDO apt-get update -y || echo "   ! apt-get update reported errors; trying to install anyway"
  $SUDO apt-get install -y --no-install-recommends ffmpeg python3-venv || echo "   ! could not install ffmpeg/python3-venv: video analysis or code execution will be unavailable"
fi

echo "── pnpm and dependencies (required)"
command -v pnpm >/dev/null || npm install -g pnpm@10.28.0 || fail "could not install pnpm"
pnpm install --frozen-lockfile || fail "pnpm install failed"

echo "── Python sandbox (optional)"
if [ -x data/sandbox-venv/bin/python ] || python3 -m venv data/sandbox-venv; then
  data/sandbox-venv/bin/pip install --quiet numpy sympy pandas matplotlib || echo "   ! sandbox packages failed to install"
else
  echo "   ! python venv unavailable: the code sandbox will be disabled"
fi

echo "── local open-weight models (required for answers without API keys)"
bash .devcontainer/models.sh || fail "local models are missing; re-run: bash .devcontainer/models.sh"

echo "── web app build (required)"
pnpm --filter @synthesis/web build || fail "web build failed"
echo "── setup complete"
