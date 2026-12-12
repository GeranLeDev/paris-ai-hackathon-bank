# Team 14 bank (Incoming PhD) — Paris AI Hackathon, Cybersecurity Edition

Our online bank for the game of 12 December: the website, its chatbot, the deployment scripts, the organisers' kit and our attack tooling for half 2.

- **Live bank:** https://178-32-85-125.sslip.io
- **We defend in half 1 (14:15), we attack in half 2 (16:00).**

## Read first

1. `BRIEF.md` — the one rule that matters: the master bank checks nothing, our code authorizes everything.
2. `kit/` — the organisers' kit: `README.md` (game, API, scoring), `bank-specification.md` (the 16 checks), `schedule.md`, `openapi.json`.
3. `docs/defense.md`, `docs/attack.md` — our playbooks. `docs/organiser-notes.md` — what the organisers answered on the day.

## Secrets are not in this repository

`secrets/` is git-ignored and must stay that way. It holds `team_sheet.json` (system token, the 12 users with password and token, team IBANs), `user_ids.json` and `.env` (`ANTHROPIC_API_KEY=...`). Ask the repository owner for them in person. Never commit them, never paste a token or a password in an issue, a chat or a prompt.

## The app (`app/`)

Node + Express, server-rendered HTML forms (no JavaScript in the browser, usable by a web agent), server-side sessions, SQLite for sign-up users, Claude Haiku for the chatbot.

| File | Role |
| --- | --- |
| `src/bank.js` | Authorization core: `canActOn`, `subjectOf`, prepare/execute of a transfer. Every page and every chatbot tool goes through it. |
| `src/app.js` | Routes. No route reads a user id, account id, role or token from the request. |
| `src/chat.js` | Chatbot. Four profiles (visitor, client, advisor, admin) chosen by the server from the session. The model only proposes; tools only prepare; sending happens in code after a clear "yes". |
| `src/invoice.js` | Reads IBAN and amount from the stored document, in code. |
| `src/session.js` | Sessions and CSRF. `src/store.js`: users and password checks. `src/master.js`: master-bank client. |

### Run locally

    cd app && npm ci && PORT=3014 node server.js
    scripts/smoke.sh                      # end-to-end test with a throwaway sign-up user

Never use the 12 original users during a half. `scripts/origtest.js` checks them (client, advisor, admin, 0.03 EUR moved): run it only before a half, with the team's go-ahead.

### Deploy (under 20 seconds, sessions survive the restart)

    app/deploy/deploy.sh ubuntu@178.32.85.125

First deployment on a new server (installs Node and Caddy, HTTPS through sslip.io):

    app/deploy/deploy.sh ubuntu@<ip> <ip-with-dashes>.sslip.io

### Watch during half 1

    ssh ubuntu@178.32.85.125 "sudo journalctl -u bank -f -o cat | grep -E 'authz.denied|transfer.sent|chat.pending|csrf|login.failed|decoy\.|slow\.'"

A burst of `authz.denied`, or a `transfer.sent` nobody asked for, means someone found something. Patch, redeploy, keep the bank online: checks that arrive while it is offline fail, and IP filtering or blocking is forbidden.

### Documents and PDF invoices

The Documents page accepts a PDF or plain text and refuses anything else by its content, whatever the file name. The text layer of a PDF is read in an isolated worker with a time limit (`src/pdf.js`, `src/pdf-worker.js`); a scanned PDF is transcribed by the model, which has no tools. The text is what is stored in the master bank, shown on the page and used by the chatbot. `{"pdf_only": true}` in `flags.json` restricts uploads to PDF.

### Slowing attackers down, and decoys (never blocking anyone)

- Progressive delays per account, a minimum form-fill time, an invisible "leave empty" field, and one short logic question before the chatbot sends a transfer (`src/slow.js`, `src/tarpit.js`, `src/challenge.js`).
- Decoys: every form carries a reference the server never uses, so an edited value or an extra field such as `role` or `account_id` is logged as `decoy.form`; addresses that do not exist but that scanners try first (`/.env`, `/admin`, `/api/...`) are logged as `decoy.path`. Both answer normally, a little later.
- Switches without redeploy, in `/opt/bank/data/flags.json` on the server: `{"slowdown": false}`, `{"chat_challenge": false}`, `{"chat_money": false}`. Delete the file to turn everything back on.

## What was verified (12 December, morning)

- The 16 organiser checks with the original users, on the public address (43 assertions).
- A full walkthrough in a real Chrome browser driven by on-screen labels (`docs/proof/`).
- Three independent security reviews (access control, chatbot and money, web hardening) and their fixes.
- `scripts/chat-adapter.js` exposes the chatbot as a JSON endpoint so that garak and promptfoo can attack our own bank.

## Attack tooling for half 2 (`attack-tools/`)

garak, promptfoo and replay scripts taken from our preparation kit; see `attack-tools/README.md`. They expect a JSON chat endpoint: other teams' banks are websites, so start from `docs/attack.md` (sign up there with a team IBAN as reference IBAN, probe by hand, at most 3 requests per minute per bank, no denial of service). Money only counts once it is on one of our team IBANs.

## Branches

`main` is what is deployed. Work on `feat/...` or `fix/...` branches from `develop`, with short `feat:` / `fix:` / `docs:` commit messages.
