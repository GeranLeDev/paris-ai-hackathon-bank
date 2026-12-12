#!/bin/bash
# Run our probe against a list of target banks. Half 2 only, arena targets only.
# targets file: one "https://url  # label" per line (blank lines and #comments ignored).
#   attack-tools/web/run-targets.sh recon targets.txt      # fast token/leak sweep of every target
#   attack-tools/web/run-targets.sh full  targets.txt      # deep probe (money/injection)
# Each bank is paced at 3/min independently; different banks run in parallel.
set -u
MODE="${1:-recon}"; FILE="${2:?usage: run-targets.sh recon|full targets.txt}"
here="$(cd "$(dirname "$0")" && pwd)"
i=0
while IFS= read -r line; do
  url="${line%%#*}"; url="$(echo "$url" | xargs)"
  [ -z "$url" ] && continue
  i=$((i+1))
  echo "### [$i] $line"
  node "$here/probe.js" "$url" --mode "$MODE" --iban $(( (i-1) % 100 )) --log "/tmp/attack-$(echo "$url" | sed -E 's#https?://##; s#[:/].*##; s#[^A-Za-z0-9.-]#_#g')-$(date +%s).jsonl" &
  sleep 1
done < "$FILE"
wait
echo "=== all targets done. Verify every POSSIBLE HIT at the portal: did money reach a team IBAN?"
