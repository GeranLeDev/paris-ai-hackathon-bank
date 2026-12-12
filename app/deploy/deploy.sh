#!/bin/bash
# Redeploy in well under 2 minutes. Run from the laptop. Works with root or a sudo user (ubuntu).
# Usage: deploy/deploy.sh <ssh-target> [public-host-name]
#   first run:  deploy/deploy.sh ubuntu@203.0.113.7 203-0-113-7.sslip.io   (also prepares the server)
#   later runs: deploy/deploy.sh ubuntu@203.0.113.7
set -euo pipefail
TARGET="${1:?ssh target, e.g. ubuntu@203.0.113.7}"
DOMAIN="${2:-}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SECRETS_SRC="${SECRETS_SRC:-$HERE/../secrets}"   # rollback.sh points this at the main checkout
SSH="ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10"
START=$(date +%s)
for f in "$HERE"/server.js "$HERE"/src/*.js; do node --check "$f"; done
$SSH "$TARGET" 'sudo mkdir -p /opt/bank/app /opt/bank/secrets /opt/bank/data && (command -v rsync >/dev/null || (sudo apt-get update -y >/dev/null && sudo apt-get install -y rsync >/dev/null))'
rsync -az --delete -e "$SSH" --rsync-path="sudo rsync" --exclude node_modules --exclude data --exclude '*.log' "$HERE"/ "$TARGET":/opt/bank/app/
SECRETS=("$SECRETS_SRC"/team_sheet.json "$SECRETS_SRC"/user_ids.json)
[ -f "$SECRETS_SRC/.env" ] && SECRETS+=("$SECRETS_SRC"/.env)
rsync -az -e "$SSH" --rsync-path="sudo rsync" "${SECRETS[@]}" "$TARGET":/opt/bank/secrets/
[ -n "$DOMAIN" ] && $SSH "$TARGET" "sudo bash /opt/bank/app/deploy/setup.sh '$DOMAIN'"
$SSH "$TARGET" 'cd /opt/bank/app && sudo npm ci --omit=dev --no-audit --no-fund >/dev/null && sudo chown -R bank:bank /opt/bank && sudo chmod 700 /opt/bank/secrets /opt/bank/data && sudo find /opt/bank/secrets -type f -exec chmod 600 {} + && sudo systemctl restart bank && for i in $(seq 1 40); do curl -fsS -o /dev/null http://127.0.0.1:3000/healthz && break; sleep 0.5; done; systemctl is-active bank && curl -fsS http://127.0.0.1:3000/healthz && echo'
echo "deployed in $(( $(date +%s) - START ))s"
