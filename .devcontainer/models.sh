#!/usr/bin/env bash
# Ensure the allowlisted local models exist (SHA-256 verified against services/local-inference/src/catalog.ts).
# Usage: bash .devcontainer/models.sh   → exit 0 when every model file is present and verified.
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/models
status=0
while read -r file url sum; do
  [ -z "${file:-}" ] && continue
  if [ -f "data/models/$file" ] && echo "$sum  data/models/$file" | sha256sum -c --status; then
    echo "   ✓ $file"
    continue
  fi
  echo "   ↓ downloading $file"
  if curl -fL --retry 3 --retry-delay 3 --progress-bar -o "data/models/$file.part" "$url" \
     && echo "$sum  data/models/$file.part" | sha256sum -c --status; then
    mv "data/models/$file.part" "data/models/$file"
    echo "   ✓ $file"
  else
    rm -f "data/models/$file.part"
    echo "   ✗ $file: download failed or checksum mismatch"
    status=1
  fi
done < <(node -e '
  const src = require("fs").readFileSync("services/local-inference/src/catalog.ts", "utf8");
  for (const m of src.matchAll(/file: "([^"]+)",\s*url: "([^"]+)",\s*sha256: "([0-9a-f]{64})"/g)) console.log(m[1], m[2], m[3]);
')
exit $status
