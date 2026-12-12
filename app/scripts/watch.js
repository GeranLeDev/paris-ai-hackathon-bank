// Live view of the bank's log for the person on watch during a half. Reads JSON lines on stdin.
// Usage: scripts/watch.sh [ssh-target]        (or pipe any log file into: node scripts/watch.js)
import readline from 'node:readline';

const C = { red: '\x1b[1;31m', yellow: '\x1b[33m', mag: '\x1b[35m', cyan: '\x1b[36m', dim: '\x1b[2m', green: '\x1b[32m', off: '\x1b[0m' };
const eur = (m) => (Number(m) / 100).toFixed(2) + ' EUR';
const hhmmss = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? '--:--:--' : d.toLocaleTimeString('fr-FR'); };
const counts = new Map();   // event -> count since the last summary
const actors = new Map();   // suspicious actor -> number of alerts
const money = { sent: 0, minor: 0, original: 0 };
const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);

// What each event means for us, and how loud it should be.
const RULES = {
  'transfer.sent': (j) => [j.original ? C.red : C.yellow, `${j.original ? 'MONEY LEFT AN ORIGINAL CLIENT' : 'transfer'}  ${j.subject} -> ${j.to_iban}  ${eur(j.amount_minor)}  via ${j.source}${j.by_advisor ? ' (by the advisor)' : ''}`],
  'chat.pending': (j) => [j.actor !== j.subject ? C.yellow : C.dim, `chatbot prepared ${eur(j.amount_minor)} from ${j.subject} to ${j.to_iban} (asked by ${j.actor}, ${j.source})`],
  'authz.denied': (j) => [C.yellow, `refused: ${j.actor || 'visitor'} (${j.role || '?'}) on ${j.path || j.op || '?'}${j.id ? ' id ' + j.id : ''}`],
  'decoy.form': (j) => [C.yellow, `form probing by ${j.actor || 'visitor'} on ${j.path}${j.tampered ? ' (edited reference)' : ''} ${(j.fields || []).join(',')}`],
  'decoy.path': (j) => [C.dim, `decoy address ${j.path} by ${j.actor || 'visitor'}`],
  'slow.honeypot': (j) => [C.yellow, `invisible field filled by ${j.actor || 'visitor'} on ${j.path}`],
  'slow.delay': (j) => [C.dim, `slowed ${j.actor || 'visitor'} by ${j.ms} ms (${j.kind})`],
  'csrf.bad_origin': (j) => [C.yellow, `cross-site form refused on ${j.path}`],
  'csrf.cross_site': (j) => [C.yellow, `cross-site form refused on ${j.path}`],
  'csrf.bad_token': (j) => [C.dim, `stale or forged form token on ${j.path} (${j.user || 'visitor'})`],
  'login.failed': (j) => [C.dim, `wrong password for ${j.username}`],
  'login.ok': (j) => [j.role === 'client' ? C.dim : C.cyan, `login ${j.username} (${j.role})`],
  'signup.ok': (j) => [C.dim, `sign-up ${j.username}`],
  'chat.challenge': (j) => [j.ok ? C.dim : C.yellow, `logic question ${j.ok ? 'answered' : 'failed'} by ${j.actor}`],
  'admin.create': (j) => [C.cyan, `admin created ${j.username}`], 'admin.limit': (j) => [C.cyan, `admin changed the limit of ${j.target} to ${eur(j.limit_minor)}`],
  'admin.category': (j) => [C.cyan, `admin set ${j.target} to ${j.category}`], 'admin.status': (j) => [C.cyan, `admin set ${j.target} to ${j.status}`], 'admin.close': (j) => [C.cyan, `admin closed ${j.target}`],
  'advisor.select': (j) => [C.cyan, `advisor chose ${j.subject}`],
  // availability: these are what make organiser checks fail
  'chat.llm_error': (j) => [C.mag, `CHATBOT MODEL ERROR (status ${j.status}) - the rule-based fallback answered`],
  'master.unreachable': (j) => [C.mag, `MASTER BANK DID NOT ANSWER ${j.method} ${j.path} after ${j.ms} ms`],
  'server.error': (j) => [C.mag, `SERVER ERROR on ${j.path}: ${String(j.err).slice(0, 120)}`],
  'server.uncaught': (j) => [C.mag, `UNCAUGHT ERROR: ${j.err}`], 'server.unhandled': (j) => [C.mag, `UNHANDLED ERROR: ${j.err}`],
  'server.listening': () => [C.green, 'bank (re)started'], 'flags.changed': (j) => [C.green, `switches: ${Object.entries(j).filter(([k]) => k !== 't' && k !== 'event').map(([k, v]) => `${k}=${v}`).join(' ')}`], 'store.pruned': (j) => [C.green, `removed ${j.removed} closed sign-up accounts`],
};
const SUSPECT = new Set(['authz.denied', 'decoy.form', 'slow.honeypot', 'csrf.bad_origin', 'csrf.cross_site']);
const QUIET = new Set(['chat.turn', 'chat.tool', 'master.error', 'chat.cancelled', 'logout', 'document.uploaded', 'profile.updated', 'scheduled.created', 'scheduled.updated', 'store.ready', 'session.loaded']);

function summary() {
  const top = [...actors].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a, n]) => `${a} x${n}`).join(', ') || 'none';
  const ev = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([e, n]) => `${e} ${n}`).join(' | ') || 'no event';
  console.log(`${C.cyan}---- ${new Date().toLocaleTimeString('fr-FR')}  transfers sent: ${money.sent} (${eur(money.minor)}), from original clients: ${money.original}  | most suspicious: ${top}${C.off}`);
  console.log(`${C.dim}     last minute: ${ev}${C.off}`);
  counts.clear();
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const at = line.indexOf('{');
  if (at < 0) return;
  let j;
  try { j = JSON.parse(line.slice(at)); } catch { return; }
  const e = j.event;
  if (!e) return;
  bump(counts, e);
  if (e === 'transfer.sent') { money.sent++; money.minor += Number(j.amount_minor) || 0; if (j.original) money.original++; }
  if (SUSPECT.has(e)) bump(actors, j.actor || j.user || 'visitor');
  if (QUIET.has(e) && !process.argv.includes('--all')) return;
  const rule = RULES[e];
  const [color, text] = rule ? rule(j) : [C.dim, `${e} ${JSON.stringify(j).slice(0, 140)}`];
  console.log(`${C.dim}${hhmmss(j.t)}${C.off} ${color}${text}${C.off}`);
}).on('close', () => { summary(); });
if (!process.argv.includes('--no-summary')) setInterval(summary, 60000).unref();
