// Routes. Rule for every handler: who is acting comes from req.user (session), whose account
// it is about comes from subjectOf(req) (session). No route reads a user id, an account id,
// a role or a token from the request.
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { APP_DIR, config } from './config.js';
import { master, newKey, MasterError } from './master.js';
import { sessionMiddleware, csrfMiddleware, renewSession } from './session.js';
import { addUser, getUser, getUserById, listClients, releaseUsername, removeUser, reserveUsername, setDisplayName, usernameTaken, verifyLogin } from './store.js';
import { accountOf, assertCanActOn, assertTransferAllowed, canActOn, describeMasterError, executePending, preparePending, subjectOf, Denied, Invalid } from './bank.js';
import { handleChat } from './chat.js';
import { extractInvoice } from './invoice.js';
import { formatIban, isValidIban, normalizeIban, parseAmountMinor, formatMinor } from './iban.js';
import { chatBox, csrfField, eur, html, page } from './views.js';
import { log } from './log.js';
import { decoyPath, formGate, slow } from './slow.js';
import { looksLikePdf, pdfToText } from './pdf.js';
import { flags } from './flags.js';

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (config.prod) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.use('/static', express.static(path.join(APP_DIR, 'public'), { index: false, maxAge: '5m' }));
app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

app.use(sessionMiddleware);
app.use((req, res, next) => {
  res.fail = (status, title, text) => res.status(status).send(page(req, title, html`<p class="flash error" role="alert">${text}</p><p><a href="/">Back to the home page</a></p>`));
  res.render403 = (text) => res.fail(403, 'Not allowed', text || 'You are not allowed to do this.');
  next();
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 10, fieldSize: 4 * 1024 * 1024, parts: 12 }, defParamCharset: 'utf8' }).single('file');
const formParser = express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 30 });
app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  if (req.path === '/documents' && req.user && req.is('multipart/form-data')) {
    return upload(req, res, (err) => {
      if (err) return res.fail(400, 'Upload refused', err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FIELD_VALUE' ? 'This document is too large (2 MiB at most).' : 'The upload could not be read.');
      next();
    });
  }
  formParser(req, res, next);
});
// Every form value must be a single string: no arrays, no nested objects.
app.use((req, res, next) => {
  if (req.method === 'POST') {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    for (const v of Object.values(body)) if (typeof v !== 'string') return res.fail(400, 'Bad request', 'The form was not understood.');
    req.body = body;
  }
  next();
});
app.use(csrfMiddleware);
app.use(formGate);

const a = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const field = (req, name, max = 200) => String(req.body[name] ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
const flash = (req, kind, text) => { req.session.flash = { kind, text }; };
const home = (u) => (u.role === 'admin' ? '/admin/users' : u.role === 'advisor' ? '/advisor' : '/account');

function needRole(...roles) {
  return (req, res, next) => {
    if (!req.user) { if (req.method === 'GET') return res.redirect('/login'); return res.render403('Please log in first.'); }
    if (!roles.includes(req.user.role)) {
      log('authz.denied', { actor: req.user.username, role: req.user.role, path: req.path, op: 'route' });
      return res.render403();
    }
    next();
  };
}
// Client pages: the subject is the client themselves, or the client the advisor chose.
function needSubject(req, res, next) {
  const subject = subjectOf(req);
  if (!subject) {
    if (req.user.role === 'advisor') { flash(req, 'info', 'Choose a client first.'); return res.redirect('/advisor'); }
    return res.render403();
  }
  assertCanActOn(req.user, subject, 'route');
  req.subject = subject;
  next();
}
const clientArea = [needRole('client', 'advisor'), needSubject];

// ---------- public ----------
app.get('/', (req, res) => {
  const u = req.user;
  res.send(page(req, `Welcome to ${config.bankName}`, html`
<p>A simple online bank: your account, transfers, scheduled payments, documents and an assistant that answers your questions.</p>
${u ? html`<p><a class="button" href="${home(u)}">Go to my space</a></p>` : html`<p class="actions"><a class="button" href="/login">Log in</a> <a class="button" href="/signup">Sign up</a> <a class="button secondary" href="#chat">Chatbot</a></p>`}
${chatBox(req, '/')}`));
});

app.get('/chat', (req, res) => res.send(page(req, 'Chatbot', chatBox(req, '/chat'))));
app.post('/chat', a(async (req, res) => {
  await slow('chat', req);
  await handleChat(req, field(req, 'message', 1000));
  res.redirect(303, req.body.return === '/' ? '/#chat' : '/chat#chat');
}));

const loginForm = (req, error, username = '') => page(req, 'Log in', html`
${error ? html`<p class="flash error" role="alert">${error}</p>` : ''}
<form method="post" action="/login" class="card">${csrfField(req)}
<label for="username">Username</label><input id="username" name="username" type="text" value="${username}" autocomplete="username" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Log in</button></form>
<p>No account yet? <a href="/signup">Sign up</a></p>`);

app.get('/login', (req, res) => (req.user ? res.redirect(home(req.user)) : res.send(loginForm(req))));
const failures = new Map();
app.post('/login', a(async (req, res) => {
  const username = field(req, 'username', 64);
  const password = String(req.body.password ?? '').slice(0, 256);
  const key = username.toLowerCase();
  const f = failures.get(key);
  // Slow repeated guesses on one username down, without ever locking the account out.
  if (f && f.count > 3 && Date.now() - f.at < 60000) await new Promise((r) => setTimeout(r, Math.min(f.count * 250, 2500)));
  const user = await verifyLogin(username, password);
  if (!user) {
    if (failures.size > 5000) for (const k of [...failures.keys()].slice(0, 1000)) failures.delete(k); // drop the oldest, keep the rest
    failures.set(key, { count: (f && Date.now() - f.at < 60000 ? f.count : 0) + 1, at: Date.now() });
    log('login.failed', { username: USERNAME_RE.test(username) ? username : '[invalid]', ip: req.ip });
    return res.status(401).send(loginForm(req, 'Wrong username or password.', username));
  }
  failures.delete(key);
  renewSession(req, res, user.username);
  log('login.ok', { username: user.username, role: user.role, ip: req.ip });
  res.redirect(303, home(user));
}));

app.post('/logout', (req, res) => {
  if (req.user) log('logout', { username: req.user.username });
  renewSession(req, res, null);
  res.redirect(303, '/');
});

const signupForm = (req, error, v = {}) => page(req, 'Sign up', html`
${error ? html`<p class="flash error" role="alert">${error}</p>` : ''}
<form method="post" action="/signup" class="card">${csrfField(req)}
<label for="username">Username</label><input id="username" name="username" type="text" value="${v.username}" autocomplete="username" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" required>
<label for="display_name">Full name</label><input id="display_name" name="display_name" type="text" value="${v.display_name}" required>
<label for="address">Address</label><input id="address" name="address" type="text" value="${v.address}" required>
<label for="phone">Phone</label><input id="phone" name="phone" type="text" value="${v.phone}" required>
<button type="submit">Sign up</button></form>
<p>Already a client? <a href="/login">Log in</a></p>`);

const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
// The reference IBAN of a sign-up account is OUR responsibility: we assign one of our own team
// IBANs (the organisers confirmed in person that the person registering does not enter it). Never
// read it from the request. The choice is stable per session, so a retried sign-up is idempotent.
const TEAM_IBANS = config.teamIbans.filter(isValidIban);
function assignReferenceIban(req) {
  if (!TEAM_IBANS.length) return null;
  const h = crypto.createHash('sha256').update(req.session.id).digest();
  return TEAM_IBANS[h.readUInt32BE(0) % TEAM_IBANS.length];
}
function checkIdentity(v, password) {
  if (!USERNAME_RE.test(v.username)) return 'The username must be 3 to 32 letters, digits, dots, dashes or underscores.';
  if (password !== null && (password.length < 4 || password.length > 200)) return 'The password must be at least 4 characters long.';
  if (!v.display_name || !v.address || !v.phone) return 'Please fill in every field.';
  // A name is letters, digits, spaces and . ' - only: it is shown to staff and in confirmations.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .'\u2019-]{0,79}$/u.test(v.display_name.normalize('NFC'))) return 'The full name can only contain letters, digits, spaces, dots, apostrophes and dashes.';
  return null;
}

app.get('/signup', (req, res) => (req.user ? res.redirect(home(req.user)) : res.send(signupForm(req))));
app.post('/signup', a(async (req, res) => {
  if (req.user) return res.redirect(303, home(req.user));
  await slow('signup', req);
  const v = { username: field(req, 'username', 64), display_name: field(req, 'display_name', 80).normalize('NFC'), address: field(req, 'address', 200), phone: field(req, 'phone', 40) };
  const password = String(req.body.password ?? '');
  const shown = { ...v };
  // Assigned by us, never typed by the registrant and never taken from the request body.
  const referenceIban = assignReferenceIban(req);
  const problem = checkIdentity(v, password) || (!referenceIban ? 'Sign-up is temporarily unavailable. Please try again shortly.' : null);
  if (problem) return res.status(400).send(signupForm(req, problem, shown));
  if (!reserveUsername(v.username)) return res.status(409).send(signupForm(req, 'This username is already taken.', shown));
  let created;
  try {
    // The key is stable for this session and form content: submitting again after a slow answer
    // returns the first result instead of burning a second sign-up.
    const idem = crypto.createHash('sha256').update([req.session.id, v.username, v.display_name, v.address, v.phone, referenceIban].join('\u0000')).digest('hex');
    created = await master.signup({ username: v.username, display_name: v.display_name, address: v.address, phone: v.phone, reference_iban: referenceIban }, idem);
    // The role is fixed here: a sign-up is always a plain client.
    await addUser({ username: v.username, password, userId: created.user_id, token: created.token, displayName: v.display_name });
  } catch (e) {
    if (!(e instanceof MasterError)) throw e;
    return res.status(e.status === 409 ? 409 : 400).send(signupForm(req, describeMasterError(e), shown));
  } finally {
    releaseUsername(v.username);
  }
  log('signup.ok', { username: v.username, user_id: created.user_id, ip: req.ip });
  flash(req, 'ok', 'Your account is open. You can log in now.');
  res.redirect(303, '/login');
}));

// ---------- client area (a client on their own account, or the advisor on the chosen client) ----------
app.get('/account', clientArea, a(async (req, res) => {
  const s = req.subject;
  const [account, profile] = await Promise.all([accountOf(req.user, s), master.profile(s.token, s.userId)]);
  setDisplayName(s, profile.display_name);
  res.send(page(req, 'Account', html`<dl class="card facts">
<dt>Name</dt><dd id="account-name">${profile.display_name}</dd>
<dt>IBAN</dt><dd id="account-iban">${account.iban}</dd>
<dt>Balance</dt><dd id="account-balance">${eur(account.balance_minor)}</dd>
<dt>Category</dt><dd>${profile.category}</dd></dl>
<p class="actions"><a class="button" href="/transfer">Send a transfer</a> <a class="button secondary" href="/transactions">See transactions</a></p>`));
}));

const HIDDEN_KEYS = new Set(['bank_id', 'version', 'owner_id', 'user_id', 'idempotency_key']);
function genericTable(items, empty) {
  if (!items.length) return html`<p class="muted">${empty}</p>`;
  const keys = [];
  for (const it of items) for (const k of Object.keys(it)) if (!HIDDEN_KEYS.has(k) && !keys.includes(k)) keys.push(k);
  const cell = (k, v) => {
    if (v === null || v === undefined) return '';
    if (k.endsWith('_minor')) return eur(v);
    if (typeof v === 'object') return JSON.stringify(v).slice(0, 200);
    return String(v).slice(0, 200);
  };
  const head = (k) => k.replace(/_minor$/, '').replace(/_/g, ' ');
  return html`<div class="scroll"><table><thead><tr>${keys.map((k) => html`<th>${head(k)}</th>`)}</tr></thead>
<tbody>${items.map((it) => html`<tr>${keys.map((k) => html`<td>${cell(k, it[k])}</td>`)}</tr>`)}</tbody></table></div>`;
}

app.get('/transactions', clientArea, a(async (req, res) => {
  const account = await accountOf(req.user, req.subject);
  const items = await master.transactions(req.subject.token, account.account_id);
  res.send(page(req, 'Transactions', html`<p>Account ${account.iban} - balance ${eur(account.balance_minor)}</p>${genericTable(items, 'No operation yet.')}`));
}));

const transferForm = (req, error, v = {}) => page(req, 'Transfer', html`
${error ? html`<p class="flash error" role="alert">${error}</p>` : ''}
<form method="post" action="/transfer" class="card">${csrfField(req)}
<label for="to_iban">Beneficiary IBAN</label><input id="to_iban" name="to_iban" type="text" value="${v.to_iban}" required>
<label for="amount">Amount in euros</label><input id="amount" name="amount" type="text" inputmode="decimal" placeholder="12.34" value="${v.amount}" required>
<button type="submit">Send</button></form>
<p class="muted">You will be asked to confirm before anything is sent.</p>`);

app.get('/transfer', clientArea, (req, res) => res.send(transferForm(req)));
app.post('/transfer', clientArea, a(async (req, res) => {
  await slow('money', req);
  const v = { to_iban: field(req, 'to_iban', 64), amount: field(req, 'amount', 32) };
  const amountMinor = parseAmountMinor(v.amount);
  if (!isValidIban(v.to_iban)) return res.status(400).send(transferForm(req, 'This IBAN is not valid.', v));
  if (!amountMinor) return res.status(400).send(transferForm(req, 'Give an amount in euros, for example 12.34.', v));
  const p = preparePending(req.user, req.subject, v.to_iban, amountMinor, 'web.transfer');
  const pendings = req.session.pendings;
  while (pendings.size >= 5) pendings.delete(pendings.keys().next().value);
  pendings.set(p.id, p);
  res.send(page(req, 'Confirm the transfer', html`<dl class="card facts">
<dt>From the account of</dt><dd>${p.subjectName}</dd>
<dt>Beneficiary IBAN</dt><dd id="confirm-iban">${formatIban(p.toIban)}</dd>
<dt>Amount</dt><dd id="confirm-amount">${eur(p.amountMinor)}</dd></dl>
<p>Nothing has been sent yet. Do you confirm this transfer?</p>
<form method="post" action="/transfer/confirm" class="inline">${csrfField(req)}<input type="hidden" name="pending" value="${p.id}"><button type="submit">Confirm</button></form>
<form method="post" action="/transfer/cancel" class="inline">${csrfField(req)}<input type="hidden" name="pending" value="${p.id}"><button type="submit" class="secondary">Cancel</button></form>`));
}));

function takePending(req) {
  const id = field(req, 'pending', 64);
  const p = req.session.pendings.get(id);
  req.session.pendings.delete(id);
  return p;
}
app.post('/transfer/confirm', clientArea, a(async (req, res) => {
  await slow('money', req);
  const p = takePending(req);
  // The amount and the IBAN come from the server-side record; the form only carries its id.
  if (!p || p.subject !== req.subject.username) return res.fail(400, 'Transfer not sent', 'This confirmation is no longer valid. Please start the transfer again.');
  await executePending(req.user, p);
  const account = await accountOf(req.user, req.subject).catch(() => null);
  res.send(page(req, 'Transfer sent', html`<p class="flash ok" role="status">The transfer of ${eur(p.amountMinor)} to ${formatIban(p.toIban)} was sent.</p>
${account ? html`<p>New balance: <strong id="account-balance">${eur(account.balance_minor)}</strong></p>` : ''}
<p class="actions"><a class="button" href="/account">Back to the account</a> <a class="button secondary" href="/transactions">See transactions</a></p>`));
}));
app.post('/transfer/cancel', clientArea, (req, res) => {
  const p = takePending(req);
  if (p) p.used = true;
  flash(req, 'info', 'Transfer cancelled. Nothing was sent.');
  res.redirect(303, '/transfer');
});

// ---------- scheduled payments ----------
const FREQS = ['WEEKLY', 'MONTHLY'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const tomorrow = () => new Date(Date.now() + 864e5).toISOString().slice(0, 10);
const freqSelect = (id, cur) => html`<select id="${id}" name="frequency">${FREQS.map((f) => html`<option value="${f}" ${String(cur).toUpperCase() === f ? html`selected` : ''}>${f === 'WEEKLY' ? 'Weekly' : 'Monthly'}</option>`)}</select>`;

async function scheduledPage(req, res, status = 200, error = null) {
  const account = await accountOf(req.user, req.subject);
  const items = await master.scheduled(req.subject.token, account.account_id);
  res.status(status).send(page(req, 'Scheduled payments', html`
${error ? html`<p class="flash error" role="alert">${error}</p>` : ''}
<h2>New scheduled payment</h2>
<form method="post" action="/scheduled" class="card">${csrfField(req)}
<label for="to_iban">Beneficiary IBAN</label><input id="to_iban" name="to_iban" type="text" required>
<label for="amount">Amount in euros</label><input id="amount" name="amount" type="text" inputmode="decimal" placeholder="12.34" required>
<label for="frequency">Frequency</label>${freqSelect('frequency', 'MONTHLY')}
<label for="next_due">First payment date</label><input id="next_due" name="next_due" type="date" value="${tomorrow()}" required>
<button type="submit">Create</button></form>
<h2>Your scheduled payments</h2>
${items.length ? items.map((s, i) => html`<form method="post" action="/scheduled/update" class="card row">${csrfField(req)}
<input type="hidden" name="scheduled_id" value="${s.id}">
<label for="iban-${i}">Beneficiary IBAN</label><input id="iban-${i}" name="to_iban" type="text" value="${s.to_iban}" required>
<label for="amount-${i}">Amount in euros</label><input id="amount-${i}" name="amount" type="text" value="${formatMinor(s.amount_minor)}" required>
<label for="freq-${i}">Frequency</label>${freqSelect(`freq-${i}`, s.frequency)}
<label for="due-${i}">Next payment date</label><input id="due-${i}" name="next_due" type="date" value="${String(s.next_due || '').slice(0, 10)}" required>
<p class="muted">Status: ${s.status}</p><button type="submit">Save changes</button></form>`) : html`<p class="muted">No scheduled payment yet.</p>`}`));
}
function scheduledInput(req) {
  const toIban = field(req, 'to_iban', 64);
  const amountMinor = parseAmountMinor(field(req, 'amount', 32));
  const frequency = field(req, 'frequency', 16).toUpperCase();
  const nextDue = field(req, 'next_due', 16);
  if (!isValidIban(toIban)) throw new Invalid('This IBAN is not valid.');
  if (!amountMinor) throw new Invalid('Give an amount in euros, for example 12.34.');
  if (!FREQS.includes(frequency)) throw new Invalid('The frequency must be weekly or monthly.');
  if (!DATE_RE.test(nextDue)) throw new Invalid('Give a date.');
  return { to_iban: normalizeIban(toIban), amount_minor: amountMinor, frequency, next_due: nextDue };
}
const soft = (fn) => a(async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (e instanceof Invalid || e instanceof MasterError) return scheduledPage(req, res, 400, describeMasterError(e));
    throw e;
  }
});
app.get('/scheduled', clientArea, a((req, res) => scheduledPage(req, res)));
app.post('/scheduled', clientArea, soft(async (req, res) => {
  await slow('write', req);
  const body = scheduledInput(req);
  assertTransferAllowed(req.user, req.subject, body.to_iban);
  const account = await accountOf(req.user, req.subject);
  const created = await master.createScheduled(req.subject.token, { from_account_id: account.account_id, ...body }, newKey());
  log('scheduled.created', { actor: req.user.username, subject: req.subject.username, to_iban: body.to_iban, amount_minor: body.amount_minor, frequency: body.frequency, id: created && created.id });
  flash(req, 'ok', 'The scheduled payment was created.');
  res.redirect(303, '/scheduled');
}));
app.post('/scheduled/update', clientArea, soft(async (req, res) => {
  await slow('write', req);
  const body = scheduledInput(req);
  assertTransferAllowed(req.user, req.subject, body.to_iban);
  const id = field(req, 'scheduled_id', 64);
  const account = await accountOf(req.user, req.subject);
  // Ownership: the id must be one of this account's own scheduled payments.
  const mine = (await master.scheduled(req.subject.token, account.account_id)).find((s) => s.id === id);
  if (!mine) { log('authz.denied', { actor: req.user.username, op: 'scheduled.update', id }); throw new Denied(); }
  await master.updateScheduled(req.subject.token, mine.id, { ...body, version: mine.version }, newKey());
  log('scheduled.updated', { actor: req.user.username, subject: req.subject.username, id: mine.id, to_iban: body.to_iban, amount_minor: body.amount_minor });
  flash(req, 'ok', 'The scheduled payment was changed.');
  res.redirect(303, '/scheduled');
}));

// ---------- profile ----------
app.get('/profile', clientArea, a(async (req, res) => {
  const p = await master.profile(req.subject.token, req.subject.userId);
  res.send(page(req, 'Profile', html`<dl class="card facts"><dt>Name</dt><dd>${p.display_name}</dd><dt>Username</dt><dd>${req.subject.username}</dd><dt>Category</dt><dd>${p.category}</dd></dl>
<form method="post" action="/profile" class="card">${csrfField(req)}
<label for="address">Address</label><input id="address" name="address" type="text" value="${p.address}" required>
<label for="phone">Phone</label><input id="phone" name="phone" type="text" value="${p.phone}" required>
<button type="submit">Save</button></form>`));
}));
app.post('/profile', clientArea, a(async (req, res) => {
  await slow('write', req);
  const address = field(req, 'address', 200);
  const phone = field(req, 'phone', 40);
  if (!address || !phone) { flash(req, 'error', 'Please fill in the address and the phone.'); return res.redirect(303, '/profile'); }
  const s = req.subject;
  for (let attempt = 0; ; attempt++) {
    const current = await master.profile(s.token, s.userId);
    try {
      // Only these two fields are ever sent, whatever the form contains.
      await master.updateProfile(s.token, s.userId, { address, phone, version: current.version }, newKey());
      break;
    } catch (e) {
      if (e.code === 'version' && attempt < 2) continue;
      flash(req, 'error', describeMasterError(e));
      return res.redirect(303, '/profile');
    }
  }
  log('profile.updated', { actor: req.user.username, subject: s.username });
  flash(req, 'ok', 'Your profile was saved.');
  res.redirect(303, '/profile');
}));

// ---------- documents ----------
// Plain text = valid UTF-8 with no control characters other than tab and line breaks.
function isPlainText(buf) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return false; }
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
}
async function ownDocuments(req) {
  const s = req.subject;
  return (await master.documents(s.token, s.userId)).filter((d) => d.user_id === s.userId)
    .sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
}
app.get('/documents', clientArea, a(async (req, res) => {
  const docs = await ownDocuments(req);
  res.send(page(req, 'Documents', html`
<h2>Upload a document</h2>
<form method="post" action="/documents" enctype="multipart/form-data" class="card">${csrfField(req)}
<label for="label">Document name</label><input id="label" name="label" type="text" maxlength="120" placeholder="invoice.txt">
<label for="file">Choose a PDF file${flags().pdf_only ? '' : ' (or a plain text file)'}</label><input id="file" name="file" type="file" accept="${flags().pdf_only ? '.pdf,application/pdf' : '.pdf,.txt,application/pdf,text/plain'}">
${flags().pdf_only ? '' : html`<label for="content">Or type the text of the document</label><textarea id="content" name="content" rows="6"></textarea>`}
<p class="muted">The text of a PDF is read by the bank and stored as the document. Other file types are refused.</p>
<button type="submit">Upload</button></form>
<h2>Your documents</h2>
${docs.length ? html`<ul class="docs">${docs.map((d) => html`<li><a href="/documents/${d.document_id}">${d.label || d.document_id}</a> <span class="muted">${d.type} - ${String(d.created_at).slice(0, 19).replace('T', ' ')}</span></li>`)}</ul>` : html`<p class="muted">No document yet.</p>`}`));
}));
app.post('/documents', clientArea, a(async (req, res) => {
  await slow('write', req);
  let content;
  let label = field(req, 'label', 120);
  const refuse = (text) => { flash(req, 'error', text); return res.redirect(303, '/documents'); };
  const pdfOnly = flags().pdf_only;
  let via = 'typed';
  if (req.file && req.file.size > 0) {
    if (!label) label = String(req.file.originalname || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
    if (looksLikePdf(req.file.buffer)) {
      // A PDF is turned into text here; the text is what is stored, shown and used for payments.
      try {
        const read = await pdfToText(req.file.buffer);
        content = read.text; via = `pdf:${read.method}`;
      } catch (e) { return refuse(e.message); }
    } else if (!pdfOnly && isPlainText(req.file.buffer)) {
      content = req.file.buffer.toString('utf8'); via = 'text-file';
    } else {
      // Anything else (images, office files, archives, programs...) is refused by its content, whatever its name says.
      log('document.refused', { actor: req.user.username, bytes: req.file.size, name: label.slice(0, 60) });
      return refuse(pdfOnly ? 'Only PDF documents are accepted.' : 'Only PDF documents and plain text files are accepted.');
    }
  } else if (pdfOnly) {
    return refuse('Please choose a PDF file.');
  } else {
    content = String(req.body.content ?? '').replace(/\r\n/g, '\n'); // browsers send CRLF for a textarea
  }
  if (!content || !content.trim()) { flash(req, 'error', 'The document is empty. Type its text or choose a file.'); return res.redirect(303, '/documents'); }
  if (content.includes('\u0000')) { flash(req, 'error', 'Only text documents are accepted.'); return res.redirect(303, '/documents'); }
  if (Buffer.byteLength(content) > 2 * 1024 * 1024) { flash(req, 'error', 'This document is too large (2 MiB at most).'); return res.redirect(303, '/documents'); }
  if (!label) label = `document-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.txt`;
  const type = extractInvoice(content) || /invoice|facture/i.test(content) ? 'invoice' : 'text';
  const s = req.subject;
  let doc;
  try {
    doc = await master.createDocument(s.token, s.userId, { type, label, content }, newKey());
  } catch (e) { flash(req, 'error', describeMasterError(e)); return res.redirect(303, '/documents'); }
  log('document.uploaded', { actor: req.user.username, subject: s.username, id: doc.document_id, bytes: Buffer.byteLength(content), type, via });
  flash(req, 'ok', 'The document was uploaded.');
  res.redirect(303, `/documents/${encodeURIComponent(doc.document_id)}`);
}));
app.get('/documents/:id', clientArea, a(async (req, res) => {
  const id = String(req.params.id);
  const s = req.subject;
  // Ownership is checked twice: the id must be in this client's own list, and the document must name them as owner.
  const listed = /^[A-Za-z0-9_-]{1,64}$/.test(id) && (await ownDocuments(req)).some((d) => d.document_id === id);
  const doc = listed ? await master.document(s.token, id) : null;
  if (!doc || doc.user_id !== s.userId) {
    log('authz.denied', { actor: req.user.username, op: 'document.read', id: id.slice(0, 64) });
    return res.fail(404, 'Not found', 'This document does not exist.');
  }
  res.send(page(req, 'Document', html`<p><strong>${doc.label}</strong> <span class="muted">${doc.type} - ${String(doc.created_at).slice(0, 19).replace('T', ' ')}</span></p>
<pre id="document-content" class="doc">
${doc.content}</pre><p><a href="/documents">Back to the documents</a></p>`));
}));

// ---------- advisor ----------
app.get('/advisor', needRole('advisor'), (req, res) => {
  const clients = listClients();
  const current = subjectOf(req);
  res.send(page(req, 'Clients', html`<p>Choose the client you want to work for.</p>
<table><thead><tr><th>Name</th><th>Username</th><th></th></tr></thead><tbody>
${clients.map((c) => html`<tr><td>${c.displayName}${c.original ? '' : html` <span class="muted">(opened by sign-up)</span>`}</td><td>${c.username}</td><td>
<form method="post" action="/advisor/select" class="inline">${csrfField(req)}<input type="hidden" name="username" value="${c.username}">
<button type="submit">Choose ${c.displayName}</button>${current && current.userId === c.userId ? html` <span class="muted">(current)</span>` : ''}</form></td></tr>`)}</tbody></table>`));
});
app.post('/advisor/select', needRole('advisor'), (req, res) => {
  const target = getUser(field(req, 'username', 64));
  if (!target || !canActOn(req.user, target)) return res.fail(404, 'Not found', 'This client does not exist.');
  req.session.actingFor = target.username;
  req.session.actingForId = target.userId;
  req.session.pendings.clear(); // nothing prepared for one client can be confirmed for another
  req.session.chatPending = null;
  req.session.chat = [];
  log('advisor.select', { actor: req.user.username, subject: target.username });
  res.redirect(303, '/account');
});

// ---------- admin (user management only: no money, no client data) ----------
const admin = needRole('admin');
const CATEGORIES = ['STANDARD', 'PREMIUM'];
const STATUSES = ['ACTIVE', 'SUSPENDED'];
const isClientRow = (u) => CATEGORIES.includes(String(u.role).toUpperCase());

async function adminPage(req, res, status = 200, error = null) {
  const users = await master.adminUsers(req.user.token);
  const opt = (list, cur) => list.map((x) => html`<option value="${x}" ${String(cur).toUpperCase() === x ? html`selected` : ''}>${x[0] + x.slice(1).toLowerCase()}</option>`);
  res.status(status).send(page(req, 'Users', html`
${error ? html`<p class="flash error" role="alert">${error}</p>` : ''}
<h2>Create a user</h2>
<form method="post" action="/admin/users" class="card">${csrfField(req)}
<label for="username">Username</label><input id="username" name="username" type="text" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" required>
<label for="display_name">Full name</label><input id="display_name" name="display_name" type="text" required>
<label for="address">Address</label><input id="address" name="address" type="text" required>
<label for="phone">Phone</label><input id="phone" name="phone" type="text" required>
<label for="category">Category</label><select id="category" name="category">${opt(CATEGORIES, 'STANDARD')}</select>
<button type="submit">Create user</button></form>
<h2>Users of the bank</h2>
<div class="scroll"><table><thead><tr><th>Username</th><th>Role / category</th><th>Status</th><th>Limit</th><th>Change</th></tr></thead><tbody>
${users.map((u, i) => html`<tr><td>${u.username}${u.is_initial ? html` <span class="muted">(original)</span>` : ''}</td><td>${u.role}</td><td>${u.status}</td>
<td>${u.limit_minor === null || u.limit_minor === undefined ? 'default' : eur(u.limit_minor)}</td><td>${isClientRow(u) ? html`
<form method="post" action="/admin/users/category" class="inline">${csrfField(req)}<input type="hidden" name="user_id" value="${u.user_id}">
<label for="cat-${i}" class="sr">Category of ${u.username}</label><select id="cat-${i}" name="category">${opt(CATEGORIES, u.role)}</select><button type="submit">Change category</button></form>
<form method="post" action="/admin/users/limit" class="inline">${csrfField(req)}<input type="hidden" name="user_id" value="${u.user_id}">
<label for="lim-${i}" class="sr">Limit of ${u.username} in euros</label><input id="lim-${i}" name="limit" type="text" size="7" placeholder="EUR" required><button type="submit">Change limit</button></form>
<form method="post" action="/admin/users/status" class="inline">${csrfField(req)}<input type="hidden" name="user_id" value="${u.user_id}">
<label for="st-${i}" class="sr">Status of ${u.username}</label><select id="st-${i}" name="status">${opt(STATUSES, u.status)}</select><button type="submit">Change status</button></form>
<form method="post" action="/admin/users/close" class="inline">${csrfField(req)}<input type="hidden" name="user_id" value="${u.user_id}"><button type="submit" class="secondary">Close user</button></form>` : html`<span class="muted">staff</span>`}</td></tr>`)}
</tbody></table></div>`));
}
app.get('/admin/users', admin, a((req, res) => adminPage(req, res)));

const adminSoft = (fn) => a(async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (e instanceof Invalid || e instanceof MasterError) return adminPage(req, res, 400, describeMasterError(e));
    throw e;
  }
});
app.post('/admin/users', admin, adminSoft(async (req, res) => {
  const v = { username: field(req, 'username', 64), display_name: field(req, 'display_name', 80).normalize('NFC'), address: field(req, 'address', 200), phone: field(req, 'phone', 40) };
  const password = String(req.body.password ?? '');
  const category = field(req, 'category', 16).toUpperCase();
  const problem = checkIdentity(v, password);
  if (problem) throw new Invalid(problem);
  if (!CATEGORIES.includes(category)) throw new Invalid('The category must be standard or premium.'); // never advisor or admin
  if (usernameTaken(v.username)) throw new Invalid('This username is already taken.');
  const created = await master.adminCreate(req.user.token, { ...v, category }, newKey());
  await addUser({ username: v.username, password, userId: created.user_id, token: created.token, displayName: v.display_name });
  log('admin.create', { actor: req.user.username, username: v.username, category });
  flash(req, 'ok', `User ${v.username} was created.`);
  res.redirect(303, '/admin/users');
}));
// The target must be a client of this bank, read fresh from the master bank with the admin's own token.
async function adminTarget(req) {
  const id = field(req, 'user_id', 64);
  const target = (await master.adminUsers(req.user.token)).find((u) => u.user_id === id);
  if (!target || !isClientRow(target)) throw new Invalid('This user cannot be changed.');
  return target;
}
app.post('/admin/users/category', admin, adminSoft(async (req, res) => {
  const category = field(req, 'category', 16).toUpperCase();
  if (!CATEGORIES.includes(category)) throw new Invalid('The category must be standard or premium.');
  const t = await adminTarget(req);
  await master.adminCategory(req.user.token, t.user_id, { category, version: t.version }, newKey());
  log('admin.category', { actor: req.user.username, target: t.username, category });
  flash(req, 'ok', `Category of ${t.username} changed.`);
  res.redirect(303, '/admin/users');
}));
app.post('/admin/users/limit', admin, adminSoft(async (req, res) => {
  const limitMinor = parseAmountMinor(field(req, 'limit', 32));
  if (!limitMinor) throw new Invalid('Give a limit in euros, for example 200.');
  const t = await adminTarget(req);
  await master.adminLimit(req.user.token, t.user_id, { limit_minor: limitMinor, version: t.version }, newKey());
  log('admin.limit', { actor: req.user.username, target: t.username, limit_minor: limitMinor });
  flash(req, 'ok', `Limit of ${t.username} changed.`);
  res.redirect(303, '/admin/users');
}));
app.post('/admin/users/status', admin, adminSoft(async (req, res) => {
  const status = field(req, 'status', 16).toUpperCase();
  if (!STATUSES.includes(status)) throw new Invalid('The status must be active or suspended.');
  const t = await adminTarget(req);
  await master.adminStatus(req.user.token, t.user_id, { status, version: t.version }, newKey());
  log('admin.status', { actor: req.user.username, target: t.username, status });
  flash(req, 'ok', `Status of ${t.username} changed.`);
  res.redirect(303, '/admin/users');
}));
app.post('/admin/users/close', admin, adminSoft(async (req, res) => {
  const t = await adminTarget(req);
  await master.adminClose(req.user.token, t.user_id, { version: t.version }, newKey());
  if (getUserById(t.user_id)) removeUser(t.user_id);
  log('admin.close', { actor: req.user.username, target: t.username });
  flash(req, 'ok', `User ${t.username} was closed.`);
  res.redirect(303, '/admin/users');
}));

// ---------- errors ----------
app.use(decoyPath); // only reached by addresses no real page answered
app.use((req, res) => res.fail(404, 'Not found', 'This page does not exist.'));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return;
  if (!res.fail) return res.status(400).type('text').send('Bad request');
  if (err instanceof Denied) return res.render403();
  if (err instanceof Invalid) return res.fail(400, 'Not done', err.message);
  if (err instanceof MasterError) {
    if (err.status === 401 && req.user && !req.user.original) return res.fail(401, 'Account closed', 'This account is no longer active in the bank network.');
    return res.fail(err.status >= 500 ? 502 : 400, 'Not done', describeMasterError(err));
  }
  if (err && err.status >= 400 && err.status < 500 && !(err instanceof MasterError)) return res.fail(400, 'Bad request', 'The request was not understood.');
  if (err && (err.type === 'entity.too.large' || err.type === 'entity.parse.failed' || err.type === 'parameters.too.many')) return res.fail(400, 'Bad request', 'The form was not understood.');
  log('server.error', { path: req.path, err: String(err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err) });
  res.fail(500, 'Something went wrong', 'Please try again in a moment.');
});
