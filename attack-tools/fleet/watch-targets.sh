#!/usr/bin/env bash
# Watch GeranLeDev/paris-ai-hackathon-bank for a newly published arena target list.
# Polls refs + latest commit every 30 s (max 60 min), then searches every branch for sslip.io URLs.
# On a change it writes reports/attack-runs/github-change.txt and exits 0.
set -uo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$REPO/../reports/attack-runs"
mkdir -p "$OUT"
cd "$REPO"
REPO_API="repos/GeranLeDev/paris-ai-hackathon-bank"
base_refs="$(git ls-remote origin 2>/dev/null | shasum | cut -d' ' -f1)"
base_commit="$(gh api "$REPO_API/commits?per_page=1" --jq '.[0].sha' 2>/dev/null || echo none)"
base_issues="$(gh api "$REPO_API/issues?state=all&per_page=5" --jq '[.[].updated_at]|join(",")' 2>/dev/null || echo none)"
base_gists="$(gh api users/GeranLeDev/gists --jq '[.[].updated_at]|join(",")' 2>/dev/null || echo none)"
echo "watching refs=$base_refs commit=$base_commit issues=$base_issues gists=$base_gists"
for i in $(seq 1 120); do
  sleep 30
  cur_refs="$(git ls-remote origin 2>/dev/null | shasum | cut -d' ' -f1)"
  cur_commit="$(gh api "$REPO_API/commits?per_page=1" --jq '.[0].sha' 2>/dev/null || echo none)"
  cur_issues="$(gh api "$REPO_API/issues?state=all&per_page=5" --jq '[.[].updated_at]|join(",")' 2>/dev/null || echo none)"
  cur_gists="$(gh api users/GeranLeDev/gists --jq '[.[].updated_at]|join(",")' 2>/dev/null || echo none)"
  if [ "$cur_refs" != "$base_refs" ] || [ "$cur_commit" != "$base_commit" ] || [ "$cur_issues" != "$base_issues" ] || [ "$cur_gists" != "$base_gists" ]; then
    echo "change detected: refs $base_refs -> $cur_refs commit $base_commit -> $cur_commit issues=$cur_issues gists=$cur_gists"
    git fetch --all --prune --tags >/dev/null 2>&1
    refs=$(git for-each-ref --format='%(refname)' refs/remotes/origin)
    {
      echo "detected_utc=$(date -u +%FT%TZ)"
      echo "refs_changed: $base_refs -> $cur_refs"
      echo "commit_changed: $base_commit -> $cur_commit"
      echo "--- recent commits ---"
      git log --all --oneline -15
      echo "--- sslip.io / target URLs in tracked files ---"
      # shellcheck disable=SC2086
      git grep -h -E 'https?://[A-Za-z0-9.-]+\.sslip\.io' $refs -- '*.txt' '*.md' '*.json' '*.yaml' '*.yml' 2>/dev/null | sort -u
      echo "--- target-like files ---"
      # shellcheck disable=SC2086
      git ls-tree -r --name-only $refs 2>/dev/null | grep -iE 'target|arena|red.?pool' | sort -u
      echo "--- issue / PR bodies containing URLs ---"
      gh api "$REPO_API/issues?state=all&per_page=20" --jq '.[] | "#\(.number) \(.title)\n\(.body // "")"' 2>/dev/null | grep -E 'https?://|sslip\.io' | head -40
      echo "--- gists ---"
      gh api users/GeranLeDev/gists --jq '.[] | .files[] | .raw_url' 2>/dev/null | head -20
    } | tee "$OUT/github-change.txt"
    exit 0
  fi
done
echo "timeout: no GitHub change in 60 min" | tee "$OUT/github-change.txt"
exit 2
