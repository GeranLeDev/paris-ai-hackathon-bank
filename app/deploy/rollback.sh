#!/bin/bash
# Put a known-good version back online in seconds, without touching the working folder.
# Usage: deploy/rollback.sh <ssh-target> [git-tag]        (default tag: the latest known-good-*)
#   deploy/rollback.sh ubuntu@178.32.85.125
#   deploy/rollback.sh ubuntu@178.32.85.125 known-good-1225
set -euo pipefail
TARGET="${1:?ssh target, e.g. ubuntu@178.32.85.125}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
TAG="${2:-$(git -C "$REPO" tag --list 'known-good-*' --sort=-creatordate | head -1)}"
[ -n "$TAG" ] || { echo "no known-good tag found" >&2; exit 1; }
TMP="$(mktemp -d)"
trap 'git -C "$REPO" worktree remove --force "$TMP/wt" >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
git -C "$REPO" worktree add --detach "$TMP/wt" "$TAG" >/dev/null
echo "rolling back to $TAG ($(git -C "$REPO" log -1 --format=%s "$TAG"))"
SECRETS_SRC="$REPO/secrets" bash "$TMP/wt/app/deploy/deploy.sh" "$TARGET"
