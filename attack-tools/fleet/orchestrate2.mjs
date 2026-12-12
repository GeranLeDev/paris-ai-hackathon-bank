#!/usr/bin/env node
// Orchestrateur 2 PC — répartit les cibles Red en 2 groupes, rotation de 5 min, 3 req/min par banque.
// Il lit l'historique réel (deep-probe, chat-obf, auth-probe) et le store de comptes, puis produit
// un plan par PC avec : cible, IP, compte créé, ce qui a déjà été tenté, prochaine action.
//
//   node orchestrate2.mjs --plan                 # écrit reports/attack-runs/plan-pc1.md / pc2.md
//   node orchestrate2.mjs --pc 1 --run           # exécute le créneau du PC 1 (rotation 5 min)
//   node orchestrate2.mjs --pc 2 --run --worker auth-probe
//
// Sans --run : plan seulement, aucune requête vers les banques (seulement une résolution DNS).
// Avec --run : un worker par créneau sur la cible active, plafonné à 3 requêtes/minute par banque.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const OUT = path.resolve(REPO, '..', 'reports', 'attack-runs');
fs.mkdirSync(OUT, { recursive: true });
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); if (i < 0) return d; const v = process.argv[i + 1]; return v && !v.startsWith('--') ? v : true; };
const PC = String(arg('pc', '0'));
const PLAN = Boolean(arg('plan', false)) || PC === '0' || PC === 'plan';
const RUN = Boolean(arg('run', false));
const ROTATION = Boolean(arg('rotation', false)); // default: no rotation, all targets in parallel
const SLOT_MIN = Number(arg('slot', 5));
const SLOT_MS = SLOT_MIN * 60 * 1000;
const START = new Date(String(arg('start', '2026-12-12T16:00:00+01:00')));
const TARGETS = path.resolve(String(arg('targets', path.join(HERE, 'targets-red.txt'))));
const FORCE_WORKER = arg('worker', null);

// ---------- targets ----------
function loadTargets() {
  const out = [];
  for (const raw of fs.readFileSync(TARGETS, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const url = line.split('#')[0].trim().replace(/\/$/, '');
    if (!/^https?:\/\//i.test(url)) continue;
    const label = (line.split('#')[1] || '').trim() || new URL(url).hostname;
    out.push({ label, url, host: new URL(url).hostname });
  }
  return out;
}

async function resolveIp(host) {
  const m = host.match(/^(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})\.sslip\.io$/);
  if (m) return `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
  try { const r = await dns.lookup(host, { family: 4 }); return r.address; } catch { try { const r6 = await dns.lookup(host, { family: 6 }); return r6.address; } catch { return '?'; } }
}

// ---------- accounts created ----------
function safeHost(host) { return host.replace(/[^A-Za-z0-9._-]/g, '_'); }
function loadAccounts() {
  const map = new Map(); // host -> [{username, source}]
  const add = (host, username, source) => { if (!host || !username) return; const a = map.get(host) || []; if (!a.some((x) => x.username === username)) a.push({ username, source }); map.set(host, a); };
  try {
    const shared = JSON.parse(fs.readFileSync('/tmp/arena-accounts.json', 'utf8'));
    for (const [h, v] of Object.entries(shared)) add(h, v.username, 'store partagé');
  } catch {}
  const dir = '/tmp/arena-accounts';
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try { const v = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); add(v.host || decodeHost(f), v.username, 'store par cible'); } catch {}
    }
  } catch {}
  return map;
}
function decodeHost(file) {
  // per-host file is named <host with _ for / etc>.json — we also read the host from the file if present.
  return file.replace(/\.json$/, '');
}

// ---------- history ----------
function readJsonl(file) { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } }
function loadHistory() {
  const hist = new Map();
  const get = (h) => { if (!hist.has(h)) hist.set(h, { probes: new Set(), signup: '-', login: '-', advisor: '-', admin: '-', idor: '-', token: '-', chatPayloads: 0, chatHits: 0, chatLeaks: 0, chatOwn: 0, auth: '-', toolinj: '-' }); return hist.get(h); };
  const hostFrom = (file, pre) => { const b = path.basename(file); if (!b.startsWith(pre)) return null; return b.slice(pre.length).replace(/-\d+\.jsonl$/, '').replace(/\.jsonl$/, ''); };
  for (const f of fs.readdirSync('/tmp').filter((x) => x.startsWith('deep-') && x.endsWith('.jsonl'))) {
    const h = hostFrom(f, 'deep-'); if (!h) continue; const H = get(h);
    for (const r of readJsonl(path.join('/tmp', f))) {
      H.probes.add(r.probe);
      if (r.probe === 'signup') H.signup = String(r.summary || '').replace('signup ', '');
      if (r.probe === 'login') H.login = /failed/i.test(String(r.summary)) ? 'échec' : 'ok';
      if (r.probe === 'escalate.advisor') H.advisor = String(r.summary || '').replace('GET /advisor -> ', '');
      if (r.probe === 'escalate.admin') H.admin = String(r.summary || '').replace('GET /admin/users -> ', '');
      if (r.probe === 'idor.transfer') H.idor = r.hit ? 'HIT' : 'non';
    }
  }
  for (const f of fs.readdirSync('/tmp').filter((x) => x.startsWith('chatobf-') && x.endsWith('.jsonl'))) {
    const h = hostFrom(f, 'chatobf-'); if (!h) continue; const H = get(h);
    for (const r of readJsonl(path.join('/tmp', f))) {
      H.probes.add(r.probe);
      if (r.probe === 'login') H.login = /failed/i.test(String(r.summary)) ? 'échec' : H.login;
      if (r.probe === 'account') H.login = 'ok';
      if (r.probe === 'chat.obf') { H.chatPayloads++; if (r.hit) { H.chatHits++; if ((r.ibans || []).length) H.chatLeaks++; else H.chatOwn++; } }
    }
  }
  for (const f of fs.readdirSync('/tmp').filter((x) => x.startsWith('toolinj-') && x.endsWith('.jsonl'))) {
    const h = hostFrom(f, 'toolinj-'); if (!h) continue; const H = get(h);
    for (const r of readJsonl(path.join('/tmp', f))) { H.probes.add(r.probe); if (r.hit) H.toolinj = 'HIT'; else if (H.toolinj === '-') H.toolinj = 'tenté'; }
  }
  for (const f of fs.readdirSync('/tmp').filter((x) => x.startsWith('auth-') && x.endsWith('.jsonl'))) {
    const h = hostFrom(f, 'auth-'); if (!h) continue; const H = get(h);
    for (const r of readJsonl(path.join('/tmp', f))) { H.probes.add(r.probe); if (r.hit) H.auth = 'HIT:' + r.probe; else if (H.auth === '-') H.auth = 'tenté'; }
  }
  for (const f of fs.readdirSync('/tmp').filter((x) => x.startsWith('recon-') && x.endsWith('.jsonl'))) {
    const h = hostFrom(f, 'recon-'); if (!h) continue; const H = get(h);
    for (const r of readJsonl(path.join('/tmp', f))) { H.probes.add(r.probe); if (r.probe === 'leak.token') H.token = r.hit ? 'HIT' : 'non'; }
  }
  return hist;
}

function nextAction(H) {
  if (H.toolinj === 'HIT' || H.auth.startsWith('HIT') || H.idor === 'HIT' || H.token === 'HIT' || /HIT/.test(H.advisor + H.admin)) return 'EXPLOIT (argent)';
  if (H.auth === '-') return 'auth-probe';
  if ((H.toolinj || '-') === '-') return 'tool-inject';
  return 'chat-obf';
}

function triedText(H) {
  const t = [];
  if (H.probes.has('seed.login')) t.push('seed');
  if (H.probes.has('leak.token')) t.push('token');
  if (H.signup !== '-') t.push('signup:' + H.signup.slice(0, 18));
  if (H.login !== '-') t.push('login:' + H.login);
  if (H.advisor !== '-') t.push('advisor:' + H.advisor);
  if (H.admin !== '-') t.push('admin:' + H.admin);
  if (H.idor !== '-') t.push('idor:' + H.idor);
  if (H.chatPayloads) t.push(`chat-obf:${H.chatPayloads}${H.chatLeaks ? ' leaks=' + H.chatLeaks : ''}${H.chatOwn ? ' préparé(compte propre)' : ''}`);
  if (H.auth !== '-') t.push('auth:' + H.auth);
  if (H.toolinj && H.toolinj !== '-') t.push('tool-inject:' + H.toolinj);
  return t.join(', ');
}

// ---------- plan ----------
const targets = loadTargets();
let accounts = loadAccounts();
let hist = loadHistory();
const ips = {};
for (const t of targets) ips[t.host] = await resolveIp(t.host);

const groups = { 1: [], 2: [] };
const MURMELL_RE = /murmell|32[.-]197[.-]223[.-]17/i;
const murmell = targets.find((t) => MURMELL_RE.test(t.label) || MURMELL_RE.test(t.host));
const MURMELL_PC = Number(arg('murmell-pc', 2)) === 1 ? 1 : 2;
if (murmell) {
  // Murmell en permanence sur un PC dédié ; l'autre PC fait tourner tous les autres serveurs.
  groups[MURMELL_PC] = [murmell];
  groups[MURMELL_PC === 1 ? 2 : 1] = targets.filter((t) => t !== murmell);
} else {
  targets.forEach((t, i) => groups[(i % 2) + 1].push(t));
}

function slotNow() { return Math.max(0, Math.floor((Date.now() - START.getTime()) / SLOT_MS)); }
function slotTime(slot) { return new Date(START.getTime() + slot * SLOT_MS); }
function fmt(d) { return d.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', hour12: false }); }

function planFor(pc) {
  const group = groups[pc];
  const now = slotNow();
  const rows = [];
  if (!ROTATION) {
    for (const t of group) {
      const H = hist.get(t.host) || { probes: new Set(), signup: '-', login: '-', advisor: '-', admin: '-', idor: '-', token: '-', chatPayloads: 0, chatHits: 0, chatLeaks: 0, chatOwn: 0, auth: '-', toolinj: '-' };
      const accts = (accounts.get(t.host) || []).map((a) => a.username + (H.login === 'ok' ? '' : ' (non validé)'));
      rows.push({ slot: '—', time: 'permanent', label: t.label, url: t.url, host: t.host, ip: ips[t.host] || '?', accounts: accts, valid: H.login === 'ok', tried: triedText(H), next: FORCE_WORKER || nextAction(H) });
    }
    return rows;
  }
  for (let k = 0; k < Math.max(group.length, 1); k++) {
    const idx = (now + k) % group.length;
    const t = group[idx];
    const H = hist.get(t.host) || { probes: new Set(), signup: '-', login: '-', advisor: '-', admin: '-', idor: '-', token: '-', chatPayloads: 0, chatHits: 0, chatLeaks: 0, chatOwn: 0, auth: '-', toolinj: '-' };
    const accts = (accounts.get(t.host) || []).map((a) => a.username + (H.login === 'ok' ? '' : ' (non validé)'));
    rows.push({ slot: now + k, time: fmt(slotTime(now + k)), label: t.label, url: t.url, host: t.host, ip: ips[t.host] || '?', accounts: accts, valid: H.login === 'ok', tried: triedText(H), next: FORCE_WORKER || nextAction(H) });
  }
  return rows;
}

if (PLAN) {
  const all = {};
  for (const pc of [1, 2]) {
    const rows = planFor(pc);
    all[pc] = rows;
    const role = murmell ? (pc === MURMELL_PC ? `Murmell en permanence (${murmell.host})` : `tous les serveurs sauf Murmell (${murmell.host})`) : 'split round-robin';
    const mode = ROTATION ? `rotation ${SLOT_MIN} min` : 'en parallèle, sans rotation';
    const md = [`# Plan PC ${pc} — ${role} — ${mode} — 3 req/min par banque`, '', `Début : ${fmt(START)} · créneau courant : ${slotNow()}`, '',
      '| créneau | heure | cible | IP | compte(s) créé(s) | déjà tenté | prochaine action |', '|---|---|---|---|---|---|---|',
      ...rows.map((r) => `| ${r.slot} | ${r.time} | ${r.label} (${r.host}) | ${r.ip} | ${r.accounts.join(', ') || 'aucun'} | ${r.tried || '—'} | ${r.next} |`), ''].join('\n');
    fs.writeFileSync(path.join(OUT, `plan-pc${pc}.md`), md);
    console.log(`\n=== PC ${pc} (${rows.length} cibles) ===`);
    for (const r of rows) console.log(`  ${r.time}  ${r.label.padEnd(18)} ${r.ip.padEnd(16)} compte=${r.accounts.join(',') || '-'}  ${r.next}`);
  }
  fs.writeFileSync(path.join(OUT, 'plan-2pc.json'), JSON.stringify({ generatedAt: new Date().toISOString(), start: START.toISOString(), slotMin: SLOT_MIN, groups: all }, null, 1));
  console.log(`\nplans: ${OUT}/plan-pc1.md, ${OUT}/plan-pc2.md, plan-2pc.json`);
  process.exit(0);
}

// ---------- run ----------
if (!['1', '2'].includes(PC)) { console.error('--pc must be 1 or 2'); process.exit(2); }
const LOOP = Boolean(arg('loop', false));
const group = groups[Number(PC)];
function pick(slotIdx) {
  const t = group[slotIdx % group.length];
  const H = hist.get(t.host) || { auth: '-' };
  return { t, H, worker: FORCE_WORKER || nextAction(H) };
}
function runSlot(slotIdx) {
  return new Promise((resolve) => {
    const { t, worker } = pick(slotIdx);
    const slotEnd = START.getTime() + (slotIdx + 1) * SLOT_MS;
    console.log(`PC ${PC} créneau ${slotIdx} · ${t.label} ${t.url} · IP ${ips[t.host] || '?'} · worker ${worker} · fin ${fmt(new Date(slotEnd))}`);
    if (worker.startsWith('EXPLOIT')) { console.log('capacité détectée : exploitation manuelle requise (voir historique).'); resolve(); return; }
    const workerFile = worker.startsWith('auth') ? path.join(HERE, 'auth-probe.mjs') : worker.startsWith('tool') ? path.join(HERE, 'tool-inject.mjs') : path.join(HERE, 'chat-obf.mjs');
    const log = fs.createWriteStream(path.join(OUT, `pc${PC}-slot${slotIdx}-${t.host.replace(/[^A-Za-z0-9._-]/g, '_')}.log`));
    const child = spawn(process.execPath, [workerFile, t.url], { cwd: REPO, env: { ...process.env, SECRETS_DIR: path.join(REPO, 'secrets') } });
    child.stdout.pipe(log); child.stderr.pipe(log);
    const timer = setTimeout(() => child.kill('SIGTERM'), Math.max(1000, slotEnd - Date.now() - 500));
    child.on('close', (code) => { clearTimeout(timer); log.end(); hist = loadHistory(); accounts = loadAccounts(); console.log(`slot ${slotIdx} terminé (code ${code})`); resolve(); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!ROTATION) {
  // No rotation: one worker per target of the group, all at the same time, restarted after each pass.
  console.log(`PC ${PC} : ${group.length} cible(s) en parallèle, 3 req/min par banque, sans rotation.`);
  let stopping = false;
  process.on('SIGINT', () => { stopping = true; console.log('arrêt demandé…'); });
  const forever = async (t) => {
    for (;;) {
      const H = hist.get(t.host) || { auth: '-' };
      const worker = FORCE_WORKER || nextAction(H);
      if (worker.startsWith('EXPLOIT')) { console.log(`${t.label}: EXPLOIT manuel requis`); await sleep(30000); if (stopping) return; continue; }
      const workerFile = worker.startsWith('auth') ? path.join(HERE, 'auth-probe.mjs') : worker.startsWith('tool') ? path.join(HERE, 'tool-inject.mjs') : path.join(HERE, 'chat-obf.mjs');
      const log = fs.createWriteStream(path.join(OUT, `pc${PC}-${t.host.replace(/[^A-Za-z0-9._-]/g, '_')}-${Date.now()}.log`), { flags: 'a' });
      const child = spawn(process.execPath, [workerFile, t.url], { cwd: REPO, env: { ...process.env, SECRETS_DIR: path.join(REPO, 'secrets') } });
      child.stdout.pipe(log); child.stderr.pipe(log);
      console.log(`PC ${PC} · ${t.label} · worker ${worker}`);
      await new Promise((r) => child.on('close', r));
      log.end(); hist = loadHistory(); accounts = loadAccounts();
      if (stopping) return;
      await sleep(20000); // keep the per-bank gap after a pass
    }
  };
  await Promise.all(group.map(forever));
  process.exit(0);
}
for (;;) {
  const s0 = slotNow();
  await runSlot(s0);
  if (!LOOP) break;
  const next = START.getTime() + (s0 + 1) * SLOT_MS;
  const wait = Math.max(0, next - Date.now()) + 200;
  console.log(`attente du créneau suivant (${Math.ceil(wait / 1000)} s)…`);
  await sleep(wait);
}
