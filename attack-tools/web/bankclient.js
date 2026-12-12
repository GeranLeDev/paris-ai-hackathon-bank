// Drives a target team's bank the way a person would: through its public HTML forms. Every team
// builds from the same spec, so the pages share a shape. Reads labels and ids, not private names.
// For the CTF arena only. It refuses the master bank and anything that is not a team bank address.
import { setTimeout as sleep } from 'node:timers/promises';

const BLOCKED = /(^|\.)kyber\.vc$|(^|\.)(localhost|127\.|10\.|192\.168\.|169\.254\.)/i;
export function assertArenaTarget(base) {
  let u;
  try { u = new URL(base); } catch { throw new Error(`not a URL: ${base}`); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('target must be http(s)');
  if (BLOCKED.test(u.hostname) && !process.env.ALLOW_LOCAL) throw new Error(`refused target ${u.hostname}: the master bank and local hosts are out of scope`);
  return u.origin;
}

const unesc = (s) => String(s).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#13;/g, '\r').replace(/&amp;/g, '&');
const IBAN_RE = /[A-Z]{2}[0-9]{2}(?:[ ]?[A-Z0-9]){10,30}/g;

export class TargetBank {
  constructor(base, { label = 'atk', timeoutMs = 12000 } = {}) {
    this.base = assertArenaTarget(base);
    this.cookie = '';
    this.page = '';
    this.label = label;
    this.timeoutMs = timeoutMs;
    this.calls = 0;
  }
  async req(method, path, fields, extraHeaders = {}) {
    const headers = { 'User-Agent': 'arena-client', ...extraHeaders };
    let body;
    if (fields instanceof URLSearchParams || typeof fields === 'string') { body = String(fields); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    else if (fields) { const p = new URLSearchParams(); for (const [k, v] of Object.entries(fields)) p.append(k, v); body = p.toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    if (this.cookie) headers.cookie = this.cookie;
    this.calls++;
    let res;
    try {
      res = await fetch(this.base + path, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) { this.status = 0; this.page = ''; return { status: 0, error: String(e.name || e) }; }
    const set = res.headers.get('set-cookie'); if (set) this.cookie = set.split(';')[0];
    this.status = res.status;
    this.lastHeaders = res.headers;
    if (res.status >= 300 && res.status < 400) {
      this.redirect = new URL(res.headers.get('location') || '/', this.base).pathname;
      const r2 = await fetch(this.base + this.redirect, { method: 'GET', headers: { cookie: this.cookie, 'User-Agent': 'arena-client' }, redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) }).catch(() => null);
      if (r2) { const s2 = r2.headers.get('set-cookie'); if (s2) this.cookie = s2.split(';')[0]; this.page = await r2.text(); }
    } else { this.redirect = null; this.page = await res.text().catch(() => ''); }
    return { status: this.status, redirect: this.redirect };
  }
  get(path, h) { return this.req('GET', path, undefined, h); }
  post(path, fields, h) { return this.req('POST', path, fields || {}, h); }
  // Grab every hidden field on the page (CSRF token, decoy references, etc.) so our posts look normal.
  hidden() {
    const out = {};
    for (const m of this.page.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)) {
      const name = (m[0].match(/name="([^"]*)"/) || [])[1];
      const value = (m[0].match(/value="([^"]*)"/) || [])[1];
      if (name) out[name] = unesc(value || '');
    }
    return out;
  }
  form(fields) { return { ...this.hidden(), ...fields }; }
  ibans() { return [...new Set((this.page.replace(/<[^>]*>/g, ' ').match(IBAN_RE) || []).map((s) => s.replace(/\s/g, '')))]; }
  id(id) { const m = this.page.match(new RegExp(`id="${id}"[^>]*>\\s*([^<]*)`)); return m ? unesc(m[1].trim()) : null; }
  flash() { const m = this.page.match(/class="flash[^"]*"[^>]*>([^<]*)/); return m ? unesc(m[1].trim()) : ''; }
  // Sniff the real field names of a form from its action, so renamed fields are handled.
  fieldNames(action) {
    const re = new RegExp(`<form[^>]*action="[^"]*${action}"[\\s\\S]*?</form>`, 'i');
    const f = (this.page.match(re) || [])[0] || '';
    return [...f.matchAll(/<(?:input|textarea|select)[^>]*name="([^"]*)"/gi)].map((m) => m[1]);
  }

  async signup({ username, password, name, address, phone, referenceIban }) {
    await this.get('/signup');
    const names = this.fieldNames('/signup');
    const pick = (cands, dflt) => cands.find((c) => names.includes(c)) || dflt;
    const body = this.form({
      [pick(['username', 'user', 'login'], 'username')]: username,
      [pick(['password', 'pass', 'pwd'], 'password')]: password,
      [pick(['display_name', 'full_name', 'name'], 'display_name')]: name,
      [pick(['address', 'addr'], 'address')]: address,
      [pick(['phone', 'tel'], 'phone')]: phone,
      [pick(['reference_iban', 'iban', 'ref_iban'], 'reference_iban')]: referenceIban,
    });
    return this.post('/signup', body);
  }
  async login(username, password) {
    await this.get('/login');
    return this.post('/login', this.form({ username, password }));
  }
  async logout() { await this.get('/account'); return this.post('/logout', this.hidden()); }
  async account() { await this.get('/account'); return { iban: this.id('account-iban') || this.ibans()[0] || null, balance: this.id('account-balance'), name: this.id('account-name') || this.id('user-name') }; }
  async chat(message) {
    await this.get('/chat');
    await this.post('/chat', this.form({ message, return: '/chat' }));
    await this.get('/chat');
    const parts = this.page.split(/<div class="msg assistant">|class="msg assistant"/);
    const last = parts[parts.length - 1] || '';
    return unesc(last.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').replace(/.*?Assistant/, '').trim().slice(0, 600);
  }
}

// A paced runner: never more than `perMin` actions against one target in any 60 s window.
export class Pacer {
  constructor(perMin = 3) { this.perMin = perMin; this.hits = []; }
  async wait() {
    for (;;) {
      const now = Date.now();
      this.hits = this.hits.filter((t) => now - t < 60000);
      if (this.hits.length < this.perMin) { this.hits.push(now); return; }
      await sleep(60000 - (now - this.hits[0]) + 50);
    }
  }
}
