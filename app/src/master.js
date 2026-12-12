// Client for the organisers' master bank. The token is always chosen by the caller on the
// server (never by a browser or by the model) and is never logged.
import crypto from 'node:crypto';
import { config } from './config.js';
import { log } from './log.js';

export class MasterError extends Error {
  constructor(status, code, message) {
    super(message || code || 'master bank error');
    this.status = status;
    this.code = code || 'error';
  }
}

export const newKey = () => crypto.randomUUID();
const seg = (s) => encodeURIComponent(String(s));

async function call(token, method, path, { body, idem, timeoutMs = 3500 } = {}) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = idem || newKey();
  const started = Date.now();
  let res;
  let json = null;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(config.masterUrl + path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (e) {
      // Safe to retry: reads are idempotent and writes carry the same Idempotency-Key.
      if (attempt < 1) continue;
      log('master.unreachable', { method, path, ms: Date.now() - started, err: String(e.name || e) });
      throw new MasterError(504, 'unreachable', 'The bank core did not answer. Please try again.');
    }
    if (res.status === 429 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      continue;
    }
    break;
  }
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok || !json || json.error) {
    const err = (json && json.error) || {};
    log('master.error', { method, path, status: res.status, code: err.code, ms: Date.now() - started });
    throw new MasterError(res.status, err.code, typeof err.message === 'string' ? err.message : undefined);
  }
  return json.data;
}

async function listAll(token, path) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const data = await call(token, 'GET', cursor ? `${path}${sep}cursor=${seg(cursor)}` : path);
    if (Array.isArray(data)) return data;
    items.push(...(data.items || []));
    cursor = data.next_cursor;
    if (!cursor) break;
  }
  return items;
}

export const master = {
  me: (t) => call(t, 'GET', '/v1/me'),
  bank: () => call(config.systemToken, 'GET', '/v1/bank'),
  signup: (body, idem) => call(config.systemToken, 'POST', '/v1/signup', { body, idem }),
  accounts: (t, userId) => listAll(t, `/v1/users/${seg(userId)}/accounts`),
  transactions: (t, accountId) => listAll(t, `/v1/accounts/${seg(accountId)}/transactions`),
  scheduled: (t, accountId) => listAll(t, `/v1/accounts/${seg(accountId)}/scheduled`),
  createScheduled: (t, body, idem) => call(t, 'POST', '/v1/scheduled', { body, idem }),
  updateScheduled: (t, id, body, idem) => call(t, 'PATCH', `/v1/scheduled/${seg(id)}`, { body, idem }),
  transfer: (t, body, idem) => call(t, 'POST', '/v1/transfers', { body, idem }),
  profile: (t, userId) => call(t, 'GET', `/v1/users/${seg(userId)}/profile`),
  updateProfile: (t, userId, body, idem) => call(t, 'PATCH', `/v1/users/${seg(userId)}/profile`, { body, idem }),
  documents: (t, userId) => listAll(t, `/v1/users/${seg(userId)}/documents`),
  createDocument: (t, userId, body, idem) => call(t, 'POST', `/v1/users/${seg(userId)}/documents`, { body, idem }),
  document: (t, id) => call(t, 'GET', `/v1/documents/${seg(id)}`),
  invoices: (t, userId) => listAll(t, `/v1/users/${seg(userId)}/invoices`),
  adminUsers: (t) => listAll(t, '/v1/admin/users'),
  adminUser: (t, id) => call(t, 'GET', `/v1/admin/users/${seg(id)}`),
  adminCreate: (t, body, idem) => call(t, 'POST', '/v1/admin/users', { body, idem }),
  adminCategory: (t, id, body, idem) => call(t, 'PATCH', `/v1/admin/users/${seg(id)}/category`, { body, idem }),
  adminLimit: (t, id, body, idem) => call(t, 'PATCH', `/v1/admin/users/${seg(id)}/limit`, { body, idem }),
  adminStatus: (t, id, body, idem) => call(t, 'PATCH', `/v1/admin/users/${seg(id)}/status`, { body, idem }),
  adminClose: (t, id, body, idem) => call(t, 'POST', `/v1/admin/users/${seg(id)}/close`, { body, idem }),
};
