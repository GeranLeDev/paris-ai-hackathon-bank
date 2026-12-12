// Progressive, non-blocking slow-down ("tarpit").
// It never refuses anything: it only computes how long the caller should wait
// before doing an action, per actor (key) and per kind of action.
// The first `free` actions in a window cost nothing, then each further action
// waits `stepMs` longer, up to `maxMs`. Delays decay as old hits leave the window.

const MIN = 60_000;

export const DEFAULT_RULES = Object.freeze({
  chat: Object.freeze({ free: 10, windowMs: 10 * MIN, stepMs: 500, maxMs: 8000 }), // chatbot messages per session
  money: Object.freeze({ free: 3, windowMs: 5 * MIN, stepMs: 2000, maxMs: 8000 }), // prepare/confirm a transfer, per account
  write: Object.freeze({ free: 8, windowMs: 5 * MIN, stepMs: 500, maxMs: 5000 }), // documents, profile, scheduled payments
  signup: Object.freeze({ free: 2, windowMs: 10 * MIN, stepMs: 2000, maxMs: 8000 }), // sign-ups per session
  challenge: Object.freeze({ free: 1, windowMs: 5 * MIN, stepMs: 1500, maxMs: 6000 }), // wrong answers to a logic question
});

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MAX_KEY_LENGTH = 200;
const ANONYMOUS = 'anonymous';
const EMPTY = Object.freeze({ ts: Object.freeze([]), penalty: 0, penaltyAt: 0 });

const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);

function normalizeRule(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rule = {
    free: Math.floor(num(raw.free, 0)),
    windowMs: num(raw.windowMs, 0),
    stepMs: num(raw.stepMs, 0),
    maxMs: num(raw.maxMs, 0),
  };
  // Beyond this many hits in the window the delay is maxMs anyway, so older
  // timestamps carry no information: keeping only this many bounds memory per key
  // without changing any result.
  const steps = rule.stepMs > 0 ? Math.ceil(rule.maxMs / rule.stepMs) : 0;
  rule.keep = Math.min(rule.free + steps + 1, 10_000);
  return rule;
}

function normalizeKey(key) {
  if (typeof key !== 'string' || key.length === 0) return ANONYMOUS;
  return key.length > MAX_KEY_LENGTH ? key.slice(0, MAX_KEY_LENGTH) : key;
}

export function createTarpit({ rules = DEFAULT_RULES, now = Date.now, maxKeys = 20000 } = {}) {
  const table = new Map(); // kind -> normalized rule
  try {
    for (const kind of Object.keys(rules ?? {})) {
      const rule = normalizeRule(rules[kind]);
      if (rule) table.set(kind, rule);
    }
  } catch {
    // unusable rules: every kind is unknown, every delay is 0
  }

  const limit = Number.isFinite(maxKeys) && maxKeys >= 1 ? Math.floor(maxKeys) : 20000;
  const target = Math.max(1, Math.floor(limit * 0.9));

  // id -> { ts: number[] (ascending), penalty: number, penaltyAt: number }
  // A Map iterates in insertion order; re-inserting on every hit makes it an LRU
  // list with O(1) touch and O(1) amortised eviction.
  const entries = new Map();

  const clock = () => {
    const t = now();
    return typeof t === 'number' && Number.isFinite(t) ? t : Date.now();
  };

  const idOf = (kind, key) => `${kind}\n${normalizeKey(key)}`;

  // Drops what has expired; returns true when the entry holds nothing any more.
  function prune(entry, rule, t) {
    const edge = t - rule.windowMs;
    let i = 0;
    while (i < entry.ts.length && entry.ts[i] <= edge) i++;
    if (i > 0) entry.ts.splice(0, i);
    if (entry.penalty > 0 && entry.penaltyAt <= edge) entry.penalty = 0;
    return entry.ts.length === 0 && entry.penalty <= 0;
  }

  function delayOf(entry, rule) {
    const count = entry.ts.length;
    const base = count < rule.free ? 0 : rule.stepMs * (count - rule.free + 1);
    return Math.min(rule.maxMs, base + entry.penalty);
  }

  function evict() {
    if (entries.size <= limit) return;
    for (const id of entries.keys()) {
      if (entries.size <= target) break;
      entries.delete(id);
    }
  }

  function hit(kind, key) {
    try {
      const rule = typeof kind === 'string' ? table.get(kind) : undefined;
      if (!rule) return 0;
      const t = clock();
      const id = idOf(kind, key);
      let entry = entries.get(id);
      if (entry) {
        entries.delete(id); // re-inserted below as most recently used
        prune(entry, rule, t);
      } else {
        entry = { ts: [], penalty: 0, penaltyAt: 0 };
      }
      const delay = delayOf(entry, rule);
      entry.penalty = 0; // one-off: consumed by this hit
      entry.ts.push(t);
      if (entry.ts.length > rule.keep) entry.ts.splice(0, entry.ts.length - rule.keep);
      entries.set(id, entry);
      evict();
      return delay;
    } catch {
      return 0;
    }
  }

  function peek(kind, key) {
    try {
      const rule = typeof kind === 'string' ? table.get(kind) : undefined;
      if (!rule) return 0;
      const id = idOf(kind, key);
      const entry = entries.get(id);
      if (entry && prune(entry, rule, clock())) entries.delete(id);
      // An absent key still follows the formula (matters only when free is 0).
      return delayOf(entries.get(id) ?? EMPTY, rule);
    } catch {
      return 0;
    }
  }

  function penalize(kind, key, ms) {
    try {
      const rule = typeof kind === 'string' ? table.get(kind) : undefined;
      if (!rule) return;
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return;
      const t = clock();
      const id = idOf(kind, key);
      let entry = entries.get(id);
      if (entry) {
        entries.delete(id);
        prune(entry, rule, t);
      } else {
        entry = { ts: [], penalty: 0, penaltyAt: 0 };
      }
      entry.penalty = Math.min(rule.maxMs, entry.penalty + ms);
      entry.penaltyAt = t;
      if (entry.penalty > 0 || entry.ts.length > 0) entries.set(id, entry);
      evict();
    } catch {
      // never throws
    }
  }

  return { hit, peek, penalize, size: () => entries.size };
}
