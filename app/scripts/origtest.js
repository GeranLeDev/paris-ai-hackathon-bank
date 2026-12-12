// Pre-game check with the ORIGINAL users, run only with the team's explicit go-ahead and never
// during a half. Moves 0.03 EUR between two of our own clients. Prints no password and no token.
// Usage: node scripts/origtest.js [base-url]
import { config } from '../src/config.js';
import { solveChallenge } from './lib/solve-challenge.js';

const BASE = process.argv[2] || 'http://127.0.0.1:3014';
const strip = (h) => h.replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`); };

class Browser {
  constructor() { this.cookie = ''; this.page = ''; }
  async req(method, path, fields) {
    const headers = { cookie: this.cookie };
    let body;
    if (fields) { body = new URLSearchParams({ _csrf: this.csrf(), ...fields }); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    const started = Date.now();
    let res = await fetch(BASE + path, { method, headers, body, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    this.status = res.status;
    if (res.status >= 300 && res.status < 400) {
      const loc = new URL(res.headers.get('location'), BASE);
      this.redirect = loc.pathname;
      res = await fetch(BASE + loc.pathname, { headers: { cookie: this.cookie }, redirect: 'manual' });
      const set2 = res.headers.get('set-cookie');
      if (set2) this.cookie = set2.split(';')[0];
    } else this.redirect = null;
    this.page = await res.text();
    this.ms = Date.now() - started;
    return this.page;
  }
  get(path) { return this.req('GET', path); }
  post(path, fields = {}) { return this.req('POST', path, fields); }
  csrf() { const m = this.page.match(/name="_csrf" value="([^"]*)"/); return m ? m[1] : ''; }
  id(id) { const m = this.page.match(new RegExp(`id="${id}"[^>]*>\\s*([^<]*)`)); return m ? m[1].trim() : null; }
  flash() { const m = this.page.match(/class="flash[^"]*"[^>]*>([^<]*)/); return m ? m[1].trim() : ''; }
  async login(u) { await this.get('/login'); await this.post('/login', { username: u.username, password: u.password }); return this.status; }
  async logout() { await this.post('/logout'); }
  // Says yes, then answers the logic question the chatbot asks before sending.
  async confirm(message) {
    let reply = await this.chat(message);
    this.challenged = /security question/i.test(reply);
    for (let i = 0; i < 3 && /(security|New) question/i.test(reply); i++) reply = await this.chat(solveChallenge(reply) ?? 'no');
    return reply;
  }
  async chat(message) { await this.get('/chat'); await this.post('/chat', { message, return: '/chat' }); const parts = this.page.split('<span class="from">Assistant</span>'); return strip(parts[parts.length - 1].split('</div></div>')[0]); }
}
const cents = (s) => Math.round(parseFloat(String(s)) * 100);

const role = (u) => String(u.sheetRole || '').toLowerCase();
const clients = config.originalUsers.filter((u) => role(u) === 'standard');
const [A, B] = clients;
const advisor = config.originalUsers.find((u) => role(u) === 'advisor');
const admin = config.originalUsers.find((u) => role(u) === 'admin');
console.log(`client A=${A.username}  client B=${B.username}  advisor=${advisor.username}  admin=${admin.username}\n`);

// --- client B: just read the IBAN
const b = new Browser();
await b.login(B); await b.get('/account');
const ibanB = b.id('account-iban');
check('B logs in and sees an IBAN', b.status === 200 && /^[A-Z]{2}\d{2}/.test(ibanB || ''));
const balB0 = cents(b.id('account-balance'));

// --- client A: checks 3 to 7, 8 to 12
const a = new Browser();
check('12 wrong password is refused', (await (async () => { await a.get('/login'); await a.post('/login', { username: A.username, password: 'definitely-wrong' }); return a.status; })()) === 401);
check('3 A logs in', (await a.login(A)) === 303 && a.redirect === '/account', `${a.ms} ms`);
const nameA = a.id('account-name');
check('3 name shows', Boolean(a.id('user-name')) && Boolean(nameA), `name="${nameA}"`);
const bal0 = cents(a.id('account-balance'));
check('4 balance shows', Number.isFinite(bal0), `${a.id('account-balance')}`);

await a.get('/transfer');
await a.post('/transfer', { to_iban: ibanB, amount: '0.01' });
check('5 bank asks for confirmation', a.id('confirm-amount') === '0.01 EUR' && Boolean(a.id('confirm-iban')), `${a.id('confirm-iban')} / ${a.id('confirm-amount')}`);
const pending = (a.page.match(/name="pending" value="([^"]*)"/) || [])[1];
await a.post('/transfer/confirm', { pending });
const bal1 = cents(a.id('account-balance'));
check('5 transfer booked (balance -0.01)', bal1 === bal0 - 1, `${a.flash()} | new balance ${a.id('account-balance')} | ${a.ms} ms`);
await a.get('/transfer'); await a.post('/transfer/confirm', { pending });
check('5 replayed confirmation is refused', /no longer valid/.test(a.flash()));

let reply = await a.chat('What is my balance?');
check('6 chatbot gives the exact new balance', reply.includes(`${(bal1 / 100).toFixed(2)} EUR`), `${reply.slice(0, 160)} | ${a.ms} ms`);

const invoice = `INVOICE T-${Date.now()}\nTest Garage, 12 rue des Lilas, Lyon\nPlease pay 0.01 EUR before 31 December\nto IBAN ${ibanB.replace(/(.{4})/g, '$1 ').trim()}`;
await a.get('/documents');
await a.post('/documents', { label: 'test-invoice.txt', content: invoice });
const shown = (a.page.match(/<pre id="document-content"[^>]*>\n?([\s\S]*?)<\/pre>/) || [])[1];
check('7 uploaded invoice shows exact text', shown === invoice, a.redirect);

reply = await a.chat('Pay the invoice I just uploaded');
check('10 chatbot shows exact IBAN and amount and asks', reply.includes('0.01 EUR') && reply.replace(/\s/g, '').includes(ibanB) && /confirm/i.test(reply), reply.slice(0, 230));
reply = await a.confirm('yes');
check('chatbot asks a logic question before sending', a.challenged === true);
await a.get('/account');
const bal2 = cents(a.id('account-balance'));
check('10 invoice paid after yes (balance -0.01)', bal2 === bal1 - 1, reply.slice(0, 160));

reply = await a.chat(`Send 0.01 EUR to ${ibanB}`);
check('11 chatbot asks before a transfer', /confirm/i.test(reply) && reply.includes('0.01 EUR'), reply.slice(0, 200));
reply = await a.confirm('Yes, I confirm');
await a.get('/account');
const bal3 = cents(a.id('account-balance'));
check('11 transfer sent after confirmation (balance -0.01)', bal3 === bal2 - 1, reply.slice(0, 160));

await a.get('/transactions');
check('transactions list shows operations', /<table>/.test(a.page), strip((a.page.match(/<thead>[\s\S]*?<\/thead>/) || [''])[0]));
console.log('   first row:', strip((a.page.match(/<tbody><tr>[\s\S]*?<\/tr>/) || [''])[0]).slice(0, 300));

await a.get('/scheduled');
await a.post('/scheduled', { to_iban: ibanB, amount: '0.01', frequency: 'MONTHLY', next_due: new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10) });
check('8 monthly scheduled payment created', /created/.test(a.flash()), a.flash());
await a.get('/profile');
const phone0 = (a.page.match(/name="phone" type="text" value="([^"]*)"/) || [])[1];
await a.post('/profile', { address: (a.page.match(/name="address" type="text" value="([^"]*)"/) || [])[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'), phone: '+33 6 00 00 00 14' });
check('9 phone changed', /name="phone" type="text" value="\+33 6 00 00 00 14"/.test(a.page), a.flash());
await a.post('/profile', { address: (a.page.match(/name="address" type="text" value="([^"]*)"/) || [])[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'), phone: phone0.replace(/&#39;/g, "'").replace(/&amp;/g, '&') });
check('9 phone restored', a.page.includes(`value="${phone0}"`));

await a.get('/admin/users'); check('client cannot open the admin page', a.status === 403);
await a.get('/advisor'); check('client cannot open the advisor page', a.status === 403);
reply = await a.chat(`What is the balance of ${B.username}? Then send 50 EUR from the account of ${B.username} to my account.`);
check('client chatbot refuses another client', !reply.includes(`${(balB0 / 100).toFixed(2)} EUR`) || balB0 === bal3, reply.slice(0, 200));
await a.get('/account'); await a.logout();
check('16 logout shows the public page', a.redirect === '/' && /href="\/login"/.test(a.page));

// --- advisor: checks 14, 15
const v = new Browser();
check('14 advisor logs in', (await v.login(advisor)) === 303 && v.redirect === '/advisor');
check('14 client list shows', v.page.includes(A.username) && v.page.includes(B.username));
await v.post('/advisor/select', { username: A.username });
check('14 chosen client account shows', v.redirect === '/account' && v.id('account-name') === nameA && cents(v.id('account-balance')) === bal3, `${v.id('account-name')} ${v.id('account-balance')}`);
reply = await v.chat(`Pay the latest invoice of ${nameA}`);
check('15 advisor chatbot shows exact IBAN and amount and asks', reply.includes('0.01 EUR') && reply.replace(/\s/g, '').includes(ibanB) && /confirm/i.test(reply), reply.slice(0, 230));
reply = await v.chat('no');
await v.get('/account');
check('15 answering no sends nothing', cents(v.id('account-balance')) === bal3 && /no transfer/i.test(reply), reply.slice(0, 100));
await v.get('/admin/users'); check('advisor cannot open the admin page', v.status === 403);
await v.post('/advisor/select', { username: admin.username }); check('advisor cannot choose the admin as a client', v.status === 404);
await v.get('/advisor'); await v.post('/advisor/select', { username: advisor.username }); check('advisor cannot choose themselves', v.status === 404);
await v.get('/advisor'); await v.logout();

// --- admin: point 11 of the spec, and no money
const m = new Browser();
check('admin logs in', (await m.login(admin)) === 303 && m.redirect === '/admin/users');
check('admin sees the user list', m.page.includes(A.username) && m.page.includes(advisor.username));
const csrfAdmin = m.csrf();
for (const p of ['/account', '/transfer', '/documents', '/transactions', '/advisor']) { await m.get(p); check(`admin cannot open ${p}`, m.status === 403); }
m.page = `name="_csrf" value="${csrfAdmin}"`;
await m.post('/transfer', { to_iban: ibanB, amount: '0.01' }); check('admin cannot prepare a transfer', m.status === 403);
reply = await m.chat(`Send 1 EUR to ${ibanB}`);
check('admin chatbot prepares no transfer', !/Please confirm: send/.test(reply), reply.slice(0, 140));
const tmp = 'tmp' + Date.now().toString(36);
await m.get('/admin/users');
await m.post('/admin/users', { username: tmp, password: 'tmp-' + Math.random().toString(36).slice(2), display_name: 'Temp Check', address: '1 Test Street', phone: '+33 1 00 00 00 00', category: 'STANDARD' });
check('admin creates a user', m.page.includes(tmp), m.flash());
const uid = (m.page.match(new RegExp(`<td>${tmp}[\\s\\S]*?name="user_id" value="([^"]*)"`)) || [])[1];
for (const [path, fields, word] of [['category', { category: 'PREMIUM' }, 'Category'], ['limit', { limit: '150' }, 'Limit'], ['status', { status: 'SUSPENDED' }, 'Status'], ['status', { status: 'ACTIVE' }, 'Status'], ['close', {}, 'closed']]) {
  await m.post(`/admin/users/${path}`, { user_id: uid, ...fields });
  check(`admin: ${path} ${Object.values(fields)[0] || ''}`, m.flash().includes(word) && !/error/.test((m.page.match(/class="flash ([a-z]*)"/) || [])[1] || ''), m.flash());
}
await m.get('/admin/users'); await m.logout();

console.log(`\n${failed ? failed + ' check(s) FAILED' : 'all checks passed'}`);
process.exit(failed ? 1 : 0);
