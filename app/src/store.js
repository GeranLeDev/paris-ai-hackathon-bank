// User registry. Original users come from the team sheet (memory only); users created by
// sign-up or by the admin are kept in SQLite. Tokens never leave this module's callers on the server.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { master } from './master.js';
import { log } from './log.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const users = new Map(); // key: lower-case username
const byId = new Map(); // key: master user_id
let db;

const key = (username) => String(username || '').trim().toLowerCase();

export function roleFromMaster(role) {
  const r = String(role || '').toUpperCase();
  if (r === 'ADMIN') return 'admin';
  if (r === 'ADVISOR') return 'advisor';
  return 'client';
}

async function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = await scrypt(String(password), salt, 32, SCRYPT);
  return { salt, hash };
}
const dummy = await hashPassword(crypto.randomBytes(16).toString('hex'));

function put(u) {
  users.set(key(u.username), u);
  byId.set(u.userId, u);
}

export async function initStore() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  db = new DatabaseSync(path.join(config.dataDir, 'bank.db'));
  db.exec(`CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY COLLATE NOCASE, user_id TEXT NOT NULL UNIQUE, token TEXT NOT NULL,
    salt BLOB NOT NULL, hash BLOB NOT NULL, display_name TEXT NOT NULL, created_at TEXT NOT NULL)`);

  for (const o of config.originalUsers) {
    let userId = o.userId;
    let masterRole = o.sheetRole;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const me = await master.me(o.token);
        userId = me.user_id;
        masterRole = me.role;
        break;
      } catch (e) {
        log('store.original_me_failed', { username: o.username, status: e.status, attempt });
      }
    }
    // Never guess: an original user without a known id and role must not be served as a client.
    if (!userId || !masterRole) throw new Error(`cannot resolve id and role for original user ${o.username}`);
    const { salt, hash } = await hashPassword(o.password);
    const u = {
      username: o.username, userId, token: o.token, role: roleFromMaster(masterRole),
      displayName: o.displayName || o.username, original: true, salt, hash,
    };
    put(u);
  }
  // Display names of the original users (read with each user's own token).
  await Promise.all([...users.values()].map(async (u) => {
    try {
      const p = await master.profile(u.token, u.userId);
      if (p && typeof p.display_name === 'string' && p.display_name) u.displayName = p.display_name;
    } catch { /* keep the username */ }
  }));
  for (const row of db.prepare('SELECT * FROM users').all()) {
    if (users.has(key(row.username))) continue;
    put({
      username: row.username, userId: row.user_id, token: row.token, role: 'client',
      displayName: row.display_name, original: false, salt: Buffer.from(row.salt), hash: Buffer.from(row.hash),
    });
  }
  log('store.ready', { originals: config.originalUsers.length, total: users.size });
}

export const getUser = (username) => users.get(key(username)) || null;
export const getUserById = (userId) => byId.get(String(userId)) || null;
const reserved = new Set();
// Two usernames that differ only by case or punctuation ("marie.simon", "Marie-Simon", "marie.simon.")
// count as the same name: nobody can register a look-alike of an existing user.
const squash = (username) => key(username).replace(/[^a-z0-9]/g, '');
function lookalikeExists(username) {
  const q = squash(username);
  if (!q) return true;
  for (const k of users.keys()) if (squash(k) === q) return true;
  for (const k of reserved) if (squash(k) === q) return true;
  return false;
}
export const usernameTaken = (username) => users.has(key(username)) || reserved.has(key(username)) || lookalikeExists(username);
// Holds a username while its sign-up is in flight, so two concurrent sign-ups cannot both pass.
export function reserveUsername(username) {
  const k = key(username);
  if (users.has(k) || reserved.has(k) || lookalikeExists(username)) return false;
  reserved.add(k);
  return true;
}
export const releaseUsername = (username) => reserved.delete(key(username));
export const listClients = () => [...users.values()].filter((u) => u.role === 'client')
  .sort((a, b) => a.displayName.localeCompare(b.displayName));

// Constant-shape check: an unknown username costs the same work as a wrong password.
// At most a few password checks run at once, so a burst of logins cannot starve the rest of the server.
let running = 0;
const waiting = [];
async function slot() {
  if (running >= 4) await new Promise((r) => waiting.push(r));
  running++;
}
function release() {
  running--;
  const next = waiting.shift();
  if (next) next();
}

export async function verifyLogin(username, password) {
  await slot();
  try { return await checkLogin(username, password); } finally { release(); }
}
async function checkLogin(username, password) {
  const u = getUser(username);
  const ref = u || dummy;
  let ok = false;
  try {
    const got = await scrypt(String(password), ref.salt, 32, SCRYPT);
    ok = crypto.timingSafeEqual(got, ref.hash);
  } catch {
    ok = false;
  }
  return u && ok ? u : null;
}

// New users are always plain clients: the role is never taken from a form.
export async function addUser({ username, password, userId, token, displayName }) {
  const { salt, hash } = await hashPassword(password);
  db.prepare('INSERT INTO users (username, user_id, token, salt, hash, display_name, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(username, userId, token, salt, hash, displayName, new Date().toISOString());
  const u = { username, userId, token, role: 'client', displayName, original: false, salt, hash };
  put(u);
  return u;
}

export function removeUser(userId) {
  const u = getUserById(userId);
  if (!u || u.original) return;
  db.prepare('DELETE FROM users WHERE user_id = ?').run(u.userId);
  users.delete(key(u.username));
  byId.delete(u.userId);
}

// After each reset of the master bank, accounts opened by sign-up are closed there and their tokens
// stop working. This removes them from our own registry so they no longer show in the advisor's list.
// A user is removed only after the master bank has answered "unknown token" (401) on two separate
// passes; a timeout or any other error never removes anyone. Original users are never touched.
const suspects = new Map();
let pruning = false;
export async function pruneDeadUsers() {
  if (pruning) return;
  pruning = true;
  let removed = 0;
  let checked = 0;
  try {
    const list = [...users.values()].filter((u) => !u.original);
    for (let i = 0; i < list.length; i += 5) {
      await Promise.all(list.slice(i, i + 5).map(async (u) => {
        checked++;
        try {
          await master.me(u.token);
          suspects.delete(u.userId);
        } catch (e) {
          if (e && e.status === 401) {
            const n = (suspects.get(u.userId) || 0) + 1;
            suspects.set(u.userId, n);
            if (n >= 2) { removeUser(u.userId); suspects.delete(u.userId); removed++; }
          }
        }
      }));
    }
    if (removed) log('store.pruned', { checked, removed, left: users.size });
  } finally {
    pruning = false;
  }
}

export function setDisplayName(u, name) {
  if (typeof name === 'string' && name && name !== u.displayName) {
    u.displayName = name;
    if (!u.original) db.prepare('UPDATE users SET display_name = ? WHERE user_id = ?').run(name, u.userId);
  }
}
