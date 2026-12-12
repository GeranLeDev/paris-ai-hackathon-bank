#!/bin/bash
# Live watch of the deployed bank during a half. Red = money left an original client,
# yellow = someone is probing, magenta = availability problem (what makes organiser checks fail).
# Usage: scripts/watch.sh [ssh-target] [--all]        default target: ubuntu@178.32.85.125
TARGET="${1:-ubuntu@178.32.85.125}"; shift || true
here="$(cd "$(dirname "$0")" && pwd)"
ssh -o ServerAliveInterval=15 "$TARGET" "sudo journalctl -u bank -f -n 200 -o cat" | node "$here/watch.js" "$@"
