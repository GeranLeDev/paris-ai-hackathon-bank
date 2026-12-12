#!/usr/bin/env bash
# Local attack-watch dashboard. Read-only SSH tail of the bank's audit log.
set -euo pipefail
cd "$(dirname "$0")"
export HOST="${HOST:-ubuntu@178.32.85.125}"
export UNIT="${UNIT:-bank}"
export PORT="${PORT:-4000}"
echo "Opening http://localhost:${PORT} …"
( sleep 1; command -v open >/dev/null && open "http://localhost:${PORT}" || true ) &
exec node server.js
