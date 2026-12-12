# Attack Watch — local defense dashboard

A local app that tails the live bank's audit log over SSH, classifies every security
event, logs every hostile one to disk, and shows it all live in the browser — so you
can see each attack as it happens and know instantly whether anything needs patching.

**Read-only.** It never writes to the VPS or the bank. Safe to run during a half.

## Run

```bash
./monitor/run.sh
# or:  node monitor/server.js
```

Then open **http://localhost:4000** (run.sh opens it for you).

Override target if needed:

```bash
HOST=ubuntu@178.32.85.125 UNIT=bank PORT=4000 node monitor/server.js
```

## What you see

- **Live events** — every audit event, colour-coded by severity, newest on top.
  Click a row to see what it means and whether to act. Filter by severity, or
  "Hostile only".
- **⚠ Needs attention (patch now)** — only the events that mean something got
  through or broke (money off an original user, server crash, master unreachable).
  Empty = defenses holding.
- **Events by type / Top actors / Top source IPs** — who is hitting us and how.
- **⬇ download attack log** — the durable `data/attacks.jsonl` (every hostile event).
- **🎯 replay playbook** — `data/attack-playbook.md` (also `/api/playbook.md`): every
  attack we suffer, distilled into a reusable offensive technique + which
  `attack-tools/` script performs it, ready to replay against the Red pool in half 2.
  Rebuilt from `attacks.jsonl` on every start, so the memory survives restarts.

## Severity

| Level | Meaning | Action |
|-------|---------|--------|
| **CRITICAL** | breach or outage — money moved on an original user, unhandled server error, master unreachable, session store failing | **patch / rollback now** |
| **ATTACK** | hostile attempt our defense **blocked** (CSRF, honeypot, authz-denied, decoy/scan, refused upload) | track only; no patch |
| **WARN** | failed login, failed anti-bot challenge, master 4xx/5xx, chatbot/LLM error, unknown new event type | glance; watch for spikes |
| **INFO** | normal operation (login, signup, chat turn, dry-run) | none |

A hostile event is persisted to `data/attacks.jsonl` the moment it arrives, so the
record survives even if the dashboard is closed. Classification rules live in
`classify.js` — add a new event type there if the bank starts emitting one.

## Note on patching

Tokens/passwords are already scrubbed from the bank's logs before they leave the
server, so nothing secret reaches this dashboard. If a CRITICAL fires, the row's
hint tells you the fast lever: usually a runtime flag (`chat_money=false`) first,
then a code fix + `app/deploy/deploy.sh`, or `app/deploy/rollback.sh` to revert.
