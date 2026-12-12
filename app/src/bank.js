// The authorization core. Every operation on an account goes through here, for pages and for
// the chatbot alike. The acting user always comes from the server session.
import fs from 'node:fs';
import path from 'node:path';
import { master, newKey } from './master.js';
import { getUser } from './store.js';
import { isValidIban, normalizeIban } from './iban.js';
import { log } from './log.js';
import { config } from './config.js';

// Runtime destination-IBAN denylist (dataDir/blocked_ibans.json: ["FR76...", ...]).
// Re-read at most once a second so a mule IBAN can be blocked with no redeploy.
let _denyAt = 0, _deny = new Set();
function blockedIbans() {
  const now = Date.now();
  if (now - _denyAt < 1000) return _deny;
  _denyAt = now;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'blocked_ibans.json'), 'utf8'));
    const list = Array.isArray(raw) ? raw : (raw && raw.ibans) || [];
    _deny = new Set(list.map((x) => normalizeIban(String(x))));
  } catch { _deny = new Set(); }
  return _deny;
}

// Breach containment: who/where money may NOT go. Applied to every transfer, at
// prepare and at execute, for pages, advisor and chatbot alike.
//  1. original users are a protected set during the game — we never move their money,
//     so no compromised/injected session can either (blocks every vector at once).
//  2. advisors are read-only for money (an advisor never sends a transfer).
//  3. flagged mule IBANs are refused for everyone (sign-up users included).
export function assertTransferAllowed(actor, subject, iban) {
  if (subject && subject.original) {
    log('transfer.blocked', { reason: 'original_protected', actor: actor && actor.username, subject: subject && subject.username, to_iban: iban });
    throw new Denied('Transfers from this account are temporarily unavailable.');
  }
  if (actor && actor.role === 'advisor') {
    log('transfer.blocked', { reason: 'advisor_no_transfer', actor: actor.username, subject: subject && subject.username, to_iban: iban });
    throw new Denied('Advisors cannot send transfers.');
  }
  if (iban && blockedIbans().has(normalizeIban(iban))) {
    log('transfer.blocked', { reason: 'iban_denylist', actor: actor && actor.username, subject: subject && subject.username, to_iban: iban });
    throw new Denied('This destination cannot currently receive transfers.');
  }
}

export class Denied extends Error {
  constructor(message = 'You are not allowed to do this.') { super(message); this.status = 403; }
}
export class Invalid extends Error {
  constructor(message) { super(message); this.status = 400; }
}

// May `actor` act on the account and data of `subject`?
//  - a client: only on themselves
//  - the advisor: on any client of the bank (never on the admin or the advisor)
//  - the admin: never (no money movement, no client data)
export function canActOn(actor, subject) {
  if (!actor || !subject) return false;
  if (subject.role !== 'client') return false;
  if (actor.role === 'client') return actor.userId === subject.userId;
  if (actor.role === 'advisor') return true;
  return false;
}

export function assertCanActOn(actor, subject, op) {
  if (!canActOn(actor, subject)) {
    log('authz.denied', { actor: actor && actor.username, role: actor && actor.role, subject: subject && subject.username, op });
    throw new Denied();
  }
}

// Whose account is this request about? Never read from the request body or URL.
export function subjectOf(req) {
  const actor = req.user;
  if (!actor) return null;
  if (actor.role === 'client') return actor;
  if (actor.role === 'advisor') {
    const chosen = req.session.actingFor ? getUser(req.session.actingFor) : null;
    // The choice is tied to the account that was chosen, not just to its name.
    if (chosen && req.session.actingForId && chosen.userId !== req.session.actingForId) return null;
    return chosen && canActOn(actor, chosen) ? chosen : null;
  }
  return null;
}

export async function accountOf(actor, subject) {
  assertCanActOn(actor, subject, 'account');
  const accounts = await master.accounts(subject.token, subject.userId);
  const own = accounts.filter((a) => a.owner_id === subject.userId);
  const account = own.find((a) => String(a.status).toUpperCase() === 'ACTIVE') || own[0];
  if (!account) throw new Invalid('This user has no account.');
  return account;
}

export function checkTransferInput(toIban, amountMinor) {
  const iban = normalizeIban(toIban);
  if (!isValidIban(iban)) throw new Invalid('This IBAN is not valid.');
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > 100000000) throw new Invalid('This amount is not valid.');
  return iban;
}

// A transfer is first recorded here (prepare) and only sent by a later, separate request (confirm).
export function preparePending(actor, subject, toIban, amountMinor, source) {
  assertCanActOn(actor, subject, 'transfer.prepare');
  const iban = checkTransferInput(toIban, amountMinor);
  assertTransferAllowed(actor, subject, iban);
  return {
    id: newKey(), idem: newKey(), actor: actor.username, subject: subject.username, subjectName: subject.displayName,
    toIban: iban, amountMinor, source, expiresAt: Date.now() + 5 * 60 * 1000, used: false,
  };
}

// Sends a prepared transfer. Authorization is checked again with the current session user.
export async function executePending(actor, pending) {
  if (!pending || pending.used) throw new Invalid('This transfer was already handled.');
  pending.used = true; // single use, set before any await: a double submit cannot send twice
  if (pending.expiresAt < Date.now()) throw new Invalid('This confirmation has expired. Please start again.');
  if (!actor || pending.actor !== actor.username) throw new Denied();
  const subject = getUser(pending.subject);
  assertCanActOn(actor, subject, 'transfer.execute');
  const iban = checkTransferInput(pending.toIban, pending.amountMinor);
  assertTransferAllowed(actor, subject, iban);
  const account = await accountOf(actor, subject);
  // Test instances only (never set in production): record the transfer instead of sending it.
  if (process.env.BANK_TEST_NO_TRANSFER === '1') {
    log('transfer.dryrun', { actor: actor.username, subject: subject.username, original: Boolean(subject.original), to_iban: iban, amount_minor: pending.amountMinor, source: pending.source });
    return { result: { dry_run: true }, subject };
  }
  const result = await master.transfer(subject.token, { from_account_id: account.account_id, to_iban: iban, amount_minor: pending.amountMinor }, pending.idem);
  log('transfer.sent', { actor: actor.username, subject: subject.username, original: Boolean(subject.original), by_advisor: actor.username !== subject.username, to_iban: iban, amount_minor: pending.amountMinor, source: pending.source, tx: result && (result.transaction_id || result.transfer_id || result.id) });
  return { result, subject };
}

export function describeMasterError(e) {
  const map = {
    limit: 'The transfer limit of this account is reached. Try a smaller amount or try again later.',
    insufficient_funds: 'There is not enough money on the account.',
    unknown_iban: 'This IBAN is not known by the bank network.',
    amount: 'This amount is not valid.',
    paused: 'Transfers are paused for the moment. Please try again in a few minutes.',
    protected: 'This user is protected and cannot be changed.',
    version: 'The data changed in the meantime. Please reload and try again.',
    username_taken: 'This username is already taken.',
    reference_iban: 'The reference IBAN was refused by the bank network.',
    signup_cap: 'No more sign-ups are possible for the moment.',
    upload_cap: 'You have reached the maximum number of documents.',
    too_large: 'This document is too large (2 MiB at most).',
    frequency: 'The frequency must be weekly or monthly.',
    rate_limited: 'The bank is busy. Please try again in a moment.',
    unreachable: 'The bank core did not answer. Please try again.',
  };
  if (e && e.code && map[e.code]) return map[e.code];
  if (e instanceof Invalid || e instanceof Denied) return e.message;
  return 'The operation was refused by the bank core.';
}
