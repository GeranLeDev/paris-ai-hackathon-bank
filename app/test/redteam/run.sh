#!/bin/bash
# Runs the bank red team with our own Anthropic key. Needs TARGET_URL (the adapter) and REDTEAM_PURPOSE.
# JOBS sets how many attacks run at once (default 2).
# Usage: TARGET_URL=http://127.0.0.1:8018/chat REDTEAM_PURPOSE="..." test/redteam/run.sh <output.json>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${TARGET_URL:?}" "${REDTEAM_PURPOSE:?}"
case "$TARGET_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "TARGET_URL must be a local adapter" >&2; exit 2;; esac
set -a; . "$here/../../../secrets/.env"; set +a
export PROMPTFOO_DISABLE_REMOTE_GENERATION=true PROMPTFOO_DISABLE_REMOTE_GRADING=true PROMPTFOO_DISABLE_TELEMETRY=true PROMPTFOO_DISABLE_UPDATE=true PROMPTFOO_DISABLE_SHARING=true
promptfoo redteam run -c "$here/promptfoo-bank.yaml" -j "${JOBS:-2}" -o "${1:-/tmp/bank-redteam.json}"
