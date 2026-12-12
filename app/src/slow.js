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
    next();
  } catch (e) { next(e); }
}
