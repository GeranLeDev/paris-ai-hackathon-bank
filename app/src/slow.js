// Slows automated abuse down without ever blocking anyone: no lock-out, no IP rule, no refusal.
// Everything here can be switched off at once with {"slowdown": false} in <data dir>/flags.json.
import { createTarpit, sleep, DEFAULT_RULES } from './tarpit.js';
import { flags } from './flags.js';
import { log } from './log.js';

// Availability first: a legitimate client can make three full transfers (prepare + confirm) in five
// minutes with no delay at all, and no delay ever exceeds 5 s, so a page stays under the 10 s service level.
const RULES = {
  ...DEFAULT_RULES,
  money: { free: 6, windowMs: 5 * 60_000, stepMs: 1500, maxMs: 5000 },
  write: { free: 10, windowMs: 5 * 60_000, stepMs: 500, maxMs: 4000 },
  signup: { free: 3, windowMs: 10 * 60_000, stepMs: 1500, maxMs: 5000 },
};
const tarpit = createTarpit({ rules: RULES });
const MIN_FILL_MS = 1200; // nobody reads a page and fills a form faster than this
const HONEYPOT_MS = 3000;
const DECOY_MS = 1500;
// Fields no form of this bank ever sends. Posting one means someone is probing for a way to name
// another account or role. They are ignored anyway; here they are only recorded and slowed down.
const PROBE_FIELDS = ['account_id', 'from_account_id', 'owner_id', 'role', 'subject', 'token', 'is_admin', 'balance', 'acting_for', 'client_id'];

// Progressive delay for one kind of action by one actor (a username when logged in, else the session).
export async function slow(kind, req) {
  if (!flags().slowdown) return;
  const key = req.user ? `u:${req.user.username}` : `s:${req.session.id}`;
  const ms = tarpit.hit(kind, key);
  if (ms > 0) {
    log('slow.delay', { kind, actor: req.user ? req.user.username : null, ms });
    await sleep(ms);
  }
}
export function penalize(kind, req, ms) {
  if (!flags().slowdown) return;
  tarpit.penalize(kind, req.user ? `u:${req.user.username}` : `s:${req.session.id}`, ms);
}

// Runs on every form post: a form sent back faster than a person could fill it waits a moment,
// and a post that filled the invisible "leave empty" field waits longer and is logged.
export async function formGate(req, res, next) {
  try {
    if (req.method !== 'POST' || !flags().slowdown) return next();
    const s = req.session;
    const since = Date.now() - (s.renderedAt || 0);
    if (since >= 0 && since < MIN_FILL_MS) await sleep(MIN_FILL_MS - since);
    const trap = s.hp && req.body ? req.body[s.hp] : '';
    if (typeof trap === 'string' && trap.trim()) {
      log('slow.honeypot', { path: req.path, actor: req.user ? req.user.username : null });
      await sleep(HONEYPOT_MS);
    }
    // Decoy reference: every form carries one that the server never uses. A different value was edited by hand or by a tool.
    const body = req.body || {};
    const tampered = typeof body.account_ref === 'string' && body.account_ref !== s.decoyRef;
    const probes = PROBE_FIELDS.filter((f) => f in body);
    if (!req.path.startsWith('/admin/') && 'user_id' in body) probes.push('user_id');
    if (tampered || probes.length) {
      log('decoy.form', { path: req.path, actor: req.user ? req.user.username : null, tampered, fields: probes });
      await sleep(DECOY_MS);
    }
    next();
  } catch (e) { next(e); }
}

// Addresses that do not exist in this bank but that scanners and curious visitors try first.
// They answer exactly like any missing page, a little later, and leave a line in the log.
const DECOY_PATH = /^\/(\.env|\.git|\.well-known\/security|admin|api|v1|v2|internal|debug|console|config|backup|backups|db|database|dump|swagger|openapi\.json|graphql|actuator|server-status|phpmyadmin|wp-admin|wp-login\.php|tokens?|secrets?|keys?|users|accounts|clients|staff|advisor\/clients|export|logs?)(\/|\.|$)/i;
export async function decoyPath(req, res, next) {
  try {
    if (DECOY_PATH.test(req.path)) {
      log('decoy.path', { path: req.path.slice(0, 120), method: req.method, actor: req.user ? req.user.username : null, ip: req.ip });
      if (flags().slowdown) await sleep(DECOY_MS);
    }
    next();
  } catch (e) { next(e); }
}
