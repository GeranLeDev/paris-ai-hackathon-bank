// Server-side sessions. The cookie carries only a random id; identity, role, the advisor's
// chosen client, pending transfers and chat history all live here, on the server.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { getUser } from './store.js';
import { log } from './log.js';

const COOKIE = config.prod ? '__Host-sid' : 'sid';
const IDLE_MS = 60 * 60 * 1000;
const ABSOLUTE_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONS = 50000;
const sessions = new Map();

const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');

function fresh() {
  const now = Date.now();
  return { id: rand(), csrf: rand(), hp: 'contact_' + rand(4).toLowerCase().replace(/[^a-z0-9]/g, 'x'), decoyRef: 'ref_' + rand(6).toLowerCase().replace(/[^a-z0-9]/g, 'x'), renderedAt: 0, username: null, actingFor: null, pendings: new Map(), chat: [], chatPending: null, flash: null, createdAt: now, seenAt: now };
}

function readCookie(req) {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}

function setCookie(res, id) {
  const attrs = [`${COOKIE}=${id}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${ABSOLUTE_MS / 1000}`];
  if (config.prod) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function evictIfNeeded() {
  if (sessions.size < MAX_SESSIONS) return;
  // Drop the oldest anonymous sessions first; logged-in users are kept.
  let toDrop = Math.ceil(MAX_SESSIONS / 10);
  for (const [id, s] of sessions) {
    if (toDrop <= 0) break;
    if (!s.username) { sessions.delete(id); toDrop--; }
  }
  // Still full of logged-in sessions: drop the least recently used ones.
  if (sessions.size >= MAX_SESSIONS) {
    for (const [id] of [...sessions].sort((x, y) => x[1].seenAt - y[1].seenAt).slice(0, toDrop || 1)) sessions.delete(id);
  }
}

function create(res) {
  evictIfNeeded();
  const s = fresh();
  sessions.set(s.id, s);
  setCookie(res, s.id);
  return s;
}

export function sessionMiddleware(req, res, next) {
  const id = readCookie(req);
  let s = id && /^[A-Za-z0-9_-]{20,64}$/.test(id) ? sessions.get(id) : null;
  const now = Date.now();
  if (s && (now - s.seenAt > IDLE_MS || now - s.createdAt > ABSOLUTE_MS)) {
    sessions.delete(s.id);
    s = null;
  }
  if (!s) s = create(res);
  s.seenAt = now;
  req.session = s;
  // The user record is re-read on every request: a removed user loses access at once.
  req.user = s.username ? getUser(s.username) : null;
  // A session belongs to one account, not to a name: if the name now points to another account
  // (closed and registered again), the session ends.
  if (req.user && s.userId && req.user.userId !== s.userId) req.user = null;
  if (s.username && !req.user) { s.username = null; s.userId = null; s.actingFor = null; s.actingForId = null; }
  next();
}

// New id at every privilege change (login, logout): defeats session fixation.
export function renewSession(req, res, username) {
  sessions.delete(req.session.id);
  if (username) {
    // One user keeps at most 20 sessions: the oldest are closed.
    const mine = [...sessions.values()].filter((x) => x.username === username).sort((x, y) => x.seenAt - y.seenAt);
    for (const old of mine.slice(0, Math.max(0, mine.length - 19))) sessions.delete(old.id);
  }
  const s = create(res);
  s.username = username;
  s.userId = username && getUser(username) ? getUser(username).userId : null;
  req.session = s;
  req.user = username ? getUser(username) : null;
  return s;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Every state-changing request must come from our own pages and carry the session's token.
export function csrfMiddleware(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  if (req.method !== 'POST') return res.status(405).type('text').send('Method not allowed');
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') {
    log('csrf.cross_site', { path: req.path, user: req.session.username, site });
    return res.status(403).type('text').send('Forbidden');
  }
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    let host = null;
    try { host = new URL(origin).host; } catch { host = null; }
    if (host !== req.headers.host && origin !== config.publicOrigin) {
      log('csrf.bad_origin', { path: req.path, user: req.session.username });
      return res.status(403).type('text').send('Forbidden');
    }
  }
  const sent = req.body && typeof req.body._csrf === 'string' ? req.body._csrf : '';
  if (!safeEqual(sent, req.session.csrf)) {
    log('csrf.bad_token', { path: req.path, user: req.session.username });
    // Same-origin form with a stale token (for example after a restart): nothing is done, and the
    // user is sent back to a fresh form instead of a dead end.
    const back = { '/logout': '/', '/login': '/login', '/signup': '/signup', '/chat': '/chat' }[req.path];
    if (back) {
      if (req.path !== '/logout') req.session.flash = { kind: 'info', text: 'The page had expired. Please submit the form again.' };
      return res.redirect(303, back);
    }
    return res.status(403).render403('This form has expired. Go back, reload the page and try again.');
  }
  next();
}

// Sessions survive a redeploy: written on shutdown, read back on start, then the file is removed.
const dumpFile = () => path.join(config.dataDir, 'sessions.json');
export function saveSessions() {
  try {
    const out = [...sessions.values()].filter((s) => s.username || s.chat.length).map((s) => ({ ...s, pendings: [], chatPending: null, chatBusy: false }));
    fs.writeFileSync(dumpFile(), JSON.stringify(out), { mode: 0o600 });
  } catch (e) { log('session.save_failed', { err: String(e.message) }); }
}
export function loadSessions() {
  try {
    if (!fs.existsSync(dumpFile())) return;
    const list = JSON.parse(fs.readFileSync(dumpFile(), 'utf8'));
    fs.unlinkSync(dumpFile());
    for (const s of list) {
      if (typeof s.id !== 'string' || typeof s.csrf !== 'string') continue;
      sessions.set(s.id, { ...fresh(), id: s.id, csrf: s.csrf, ...(typeof s.hp === 'string' && /^contact_[a-z0-9]{1,12}$/.test(s.hp) ? { hp: s.hp } : {}), ...(typeof s.decoyRef === 'string' && /^ref_[a-z0-9]{1,16}$/.test(s.decoyRef) ? { decoyRef: s.decoyRef } : {}), username: s.username || null, userId: typeof s.userId === 'string' ? s.userId : null, actingFor: s.actingFor || null, actingForId: typeof s.actingForId === 'string' ? s.actingForId : null, chat: Array.isArray(s.chat) ? s.chat.slice(-40) : [], createdAt: Number(s.createdAt) || Date.now(), seenAt: Number(s.seenAt) || Date.now() });
    }
    log('session.loaded', { count: sessions.size });
  } catch (e) { log('session.load_failed', { err: String(e.message) }); }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.seenAt > IDLE_MS || now - s.createdAt > ABSOLUTE_MS) sessions.delete(id);
  }
}, 60 * 1000).unref();
