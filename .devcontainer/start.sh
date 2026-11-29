#!/usr/bin/env bash
# Start (or repair) SYNTHESIS Ω: verify the local models, start the local inference service and the
# server (web app + API, port 8787), and wait until both are really ready. Safe to run again any time.
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/logs
models_listed() { curl -sf localhost:8088/v1/models 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const d=JSON.parse(s).data||[];console.log(d.map(m=>m.id).join(", "));process.exit(d.length?0:1)}catch{process.exit(1)}})'; }

echo "── local models"
if ! bash .devcontainer/models.sh; then
  echo "✗ local model files are missing; answers will not work without API keys"
fi

echo "── local inference service (port 8088)"
if ! models_listed >/dev/null; then
  pkill -f "local-inference.*src/server.ts" 2>/dev/null; pkill -f "tsx src/server.ts" 2>/dev/null
  # exec: the service replaces the subshell, and every descriptor points at the log, so nothing keeps
  # the caller's output open (Codespaces captures this script's output and waits for it to close).
  ( cd services/local-inference && LOG_LEVEL=warn LOCAL_INFERENCE_PRELOAD=llama-3.2-1b-instruct,qwen2.5-0.5b-instruct \
      exec setsid nohup npx --no-install tsx src/server.ts ) > data/logs/local-inference.log 2>&1 < /dev/null &
fi
for i in $(seq 1 90); do listed=$(models_listed) && break; sleep 2; done
if [ -n "${listed:-}" ]; then echo "   ✓ models loaded: $listed"; else
  echo "   ✗ the local inference service did not load any model. Last log lines:"; tail -n 20 data/logs/local-inference.log 2>/dev/null
fi

echo "── SYNTHESIS Ω server (port 8787)"
if ! curl -sf localhost:8787/api/health >/dev/null 2>&1; then
  ( cd services/api && LOG_LEVEL=warn PORT=8787 exec setsid nohup npx --no-install tsx src/main.ts ) > data/logs/api.log 2>&1 < /dev/null &
fi
for i in $(seq 1 120); do curl -sf localhost:8787/api/health >/dev/null 2>&1 && break; sleep 2; done
if health=$(curl -sf localhost:8787/api/health); then
  echo "   ✓ running: $health"
  echo "SYNTHESIS Ω is ready on port 8787 — refresh the browser tab. Cloud models stay unavailable until you add your own API key (Settings → 模型與資源)."
else
  echo "   ✗ the server did not start. Last log lines:"; tail -n 20 data/logs/api.log 2>/dev/null; exit 1
fi
