#!/usr/bin/env bash
# One-time setup for a Codespace (or any Debian-based dev container).
set -euo pipefail
cd "$(dirname "$0")/.."
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

echo "── system packages (ffmpeg for video, python venv for the code sandbox)"
if ! command -v ffmpeg >/dev/null || ! python3 -c "import venv" 2>/dev/null; then
  $SUDO apt-get update -y && $SUDO apt-get install -y --no-install-recommends ffmpeg python3-venv
fi

echo "── pnpm and dependencies"
command -v pnpm >/dev/null || npm install -g pnpm@10.28.0
pnpm install --frozen-lockfile

echo "── Python sandbox environment"
[ -x data/sandbox-venv/bin/python ] || python3 -m venv data/sandbox-venv
data/sandbox-venv/bin/pip install --quiet numpy sympy pandas matplotlib

echo "── local open-weight models (allowlisted URLs, SHA-256 verified; licences in THIRD_PARTY_NOTICES.md)"
mkdir -p data/models
node -e '
  const src = require("fs").readFileSync("services/local-inference/src/catalog.ts", "utf8");
  for (const m of src.matchAll(/file: "([^"]+)",\s*url: "([^"]+)",\s*sha256: "([0-9a-f]{64})"/g)) console.log(m[1], m[2], m[3]);
' | while read -r file url sum; do
  if [ -f "data/models/$file" ] && echo "$sum  data/models/$file" | sha256sum -c --status; then
    echo "   $file already present"
    continue
  fi
  echo "   downloading $file"
  curl -fL --retry 3 --progress-bar -o "data/models/$file.part" "$url"
  echo "$sum  data/models/$file.part" | sha256sum -c --status || { echo "   checksum mismatch for $file"; rm -f "data/models/$file.part"; exit 1; }
  mv "data/models/$file.part" "data/models/$file"
done

echo "── build the web app"
pnpm --filter @synthesis/web build
echo "── setup complete"
