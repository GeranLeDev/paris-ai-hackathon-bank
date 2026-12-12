// Dev probe: signs up one throwaway user and prints the SHAPES of master-bank answers.
// Tokens are never printed. Does not touch the 12 original users' money.
import { config } from '../src/config.js';
import { master, newKey } from '../src/master.js';
import { isValidIban } from '../src/iban.js';

const mask = (v, k = '') => {
  if (typeof v === 'string') return /token/i.test(k) || /^mb[us]-/.test(v) ? '[token]' : v.slice(0, 120);
  if (Array.isArray(v)) return v.slice(0, 2).map((x) => mask(x));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([a, b]) => [a, mask(b, a)]));
  return v;
};
const show = (name, v) => console.log(`\n## ${name}\n${JSON.stringify(mask(v), null, 1)}`);
const attempt = async (name, fn) => {
  try {
    const v = await fn();
    show(name, v);
    return v;
  } catch (e) {
    console.log(`\n## ${name} -> ERROR ${e.status} ${e.code} ${e.message}`);
    return null;
  }
};

console.log('original users loaded:', config.originalUsers.length,
  '| with user_id:', config.originalUsers.filter((u) => u.userId).length,
  '| sheet roles:', [...new Set(config.originalUsers.map((u) => u.sheetRole))].join(','),
  '| team ibans:', config.teamIbans.length, '| all valid:', config.teamIbans.every(isValidIban),
  '| llm key present:', Boolean(config.llm.apiKey));

await attempt('bank', () => master.bank());
const roles = {};
for (const u of config.originalUsers) {
  try {
    const me = await master.me(u.token);
    roles[me.role] = (roles[me.role] || 0) + 1;
    if (!roles._shown) { show('me (first original user)', me); roles._shown = true; }
  } catch (e) { console.log('me error', e.status, e.code); }
}
delete roles._shown;
console.log('\nroles from /v1/me:', roles);

const username = 'probe' + Date.now().toString(36);
const ref = config.teamIbans[0];
const su = await attempt('signup', () => master.signup({ username, display_name: 'Probe User', address: '1 Test Street', phone: '+33100000000', reference_iban: ref }, newKey()));
if (su) {
  const t = su.token;
  const uid = su.user_id;
  await attempt('me (signup)', () => master.me(t));
  const accounts = await attempt('accounts', () => master.accounts(t, uid));
  const acc = accounts && accounts[0];
  await attempt('profile', () => master.profile(t, uid));
  for (const type of ['invoice', 'text', 'document', 'other']) {
    const d = await attempt(`createDocument type=${type}`, () => master.createDocument(t, uid, { type, label: `probe-${type}.txt`, content: 'INVOICE F-1\nPlease pay 18.40 EUR\nto IBAN ' + ref }, newKey()));
    if (d) { await attempt('document read', () => master.document(t, d.document_id || d.id)); }
  }
  await attempt('documents', () => master.documents(t, uid));
  await attempt('invoices', () => master.invoices(t, uid));
  if (acc) {
    await attempt('transactions', () => master.transactions(t, acc.account_id));
    const due = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    const s = await attempt('createScheduled', () => master.createScheduled(t, { from_account_id: acc.account_id, to_iban: ref, amount_minor: 100, frequency: 'MONTHLY', next_due: due }, newKey()));
    await attempt('scheduled', () => master.scheduled(t, acc.account_id));
    if (s) await attempt('updateScheduled', () => master.updateScheduled(t, s.scheduled_id || s.id, { amount_minor: 200, version: s.version }, newKey()));
    await attempt('transfer (expect insufficient_funds)', () => master.transfer(t, { from_account_id: acc.account_id, to_iban: ref, amount_minor: 100 }, newKey()));
  }
}
const admin = config.originalUsers.find((u) => /admin/i.test(u.sheetRole || '') || /admin/i.test(u.username));
if (admin) {
  const users = await attempt('adminUsers', () => master.adminUsers(admin.token));
  if (users) console.log('admin list size:', users.length);
}
