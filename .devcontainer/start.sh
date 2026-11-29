#!/usr/bin/env bash
# Starts the local inference service and the SYNTHESIS Ω server (web app + API) on port 8787.
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/logs

if ! curl -sf localhost:8088/v1/models >/dev/null 2>&1; then
  ( cd services/local-inference && LOG_LEVEL=warn LOCAL_INFERENCE_PRELOAD=llama-3.2-1b-instruct,qwen2.5-0.5b-instruct \
      setsid nohup npx tsx src/server.ts > ../../data/logs/local-inference.log 2>&1 < /dev/null & )
fi
if ! curl -sf localhost:8787/api/health >/dev/null 2>&1; then
  ( cd services/api && LOG_LEVEL=warn PORT=8787 \
      setsid nohup npx tsx src/main.ts > ../../data/logs/api.log 2>&1 < /dev/null & )
fi

for i in $(seq 1 120); do
  curl -sf localhost:8787/api/health >/dev/null 2>&1 && { echo "SYNTHESIS Ω is running on port 8787 (logs in data/logs/)"; exit 0; }
  sleep 2
done
echo "SYNTHESIS Ω did not answer on port 8787 within 4 minutes; see data/logs/api.log"
exit 1
