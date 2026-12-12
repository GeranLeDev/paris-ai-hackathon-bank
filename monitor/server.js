// Local attack-watch dashboard for the live bank.
// Reads the bank's structured audit log over SSH (journalctl -f), classifies every
// event, persists hostile ones to disk, and serves a live web dashboard.
//
//   node monitor/server.js                 # defaults below
//   HOST=ubuntu@178.32.85.125 PORT=4000 node monitor/server.js
//
// Read-only: it never writes to the VPS or the bank. Safe to run during a half.

import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, SEV_RANK } from './classify.js';
import * as playbook from './playbook.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || 'ubuntu@178.32.85.125';
const UNIT = process.env.UNIT || 'bank';
const PORT = Number(process.env.PORT || 4000);
const DATA = path.join(DIR, 'data');
fs.mkdirSync(DATA, { recursive: true });
const ATTACK_LOG = path.join(DATA, 'attacks.jsonl'); // hostile events, append-only, durable
const ALL_LOG = path.join(DATA, 'all-events.jsonl');  // FULL mirror of every event, on this PC
const PLAYBOOK_MD = path.join(DATA, 'attack-playbook.md'); // replay memory for half 2

// De-dup across the historical backfill, live follow, and reconnect re-dumps, and
// across monitor restarts (seeded from the on-disk mirror). Key = the exact JSONL line.
const seen = new Set();
const seenOrder = [];
function remember(key) {
  if (seen.has(key)) return false;
  seen.add(key); seenOrder.push(key);
  if (seenOrder.length > 50000) seen.delete(seenOrder.shift());
  return true;
}
function seedSeenFromDisk() {
  try {
    for (const line of fs.readFileSync(ALL_LOG, 'utf8').split('\n')) {
      const s = line.trim(); if (s) remember(s);
    }
  } catch {}
}

// Seed the replay playbook from everything we've ever captured, so technique
// memory survives restarts (attacks.jsonl is the durable record).
function seedFromHistory() {
  try {
    const raw = fs.readFileSync(ATTACK_LOG, 'utf8').split('\n');
    for (const line of raw) {
      if (!line.trim()) continue;
      try { playbook.record(classify(JSON.parse(line))); } catch {}
    }
  } catch {}
  playbook.persist(PLAYBOOK_MD);
}

// ---- in-memory state --------------------------------------------------------
const MAX = 4000;
const events = [];                 // recent classified events (ring)
const counts = Object.create(null);// event -> n
const byActor = Object.create(null);
const byIp = Object.create(null);
const seenEvents = new Set();       // to flag never-before-seen event types
let critical = 0, attacks = 0, total = 0;
let connected = false, lastLine = null, startedAt = new Date().toISOString();

const clients = new Set();          // SSE responses

function bump(map, key) { if (key) map[key] = (map[key] || 0) + 1; }

function push(c) {
  fs.appendFile(ALL_LOG, JSON.stringify(c.raw) + '\n', () => {}); // full mirror on this PC
  events.push(c);
  if (events.length > MAX) events.shift();
  counts[c.event] = (counts[c.event] || 0) + 1;
  bump(byActor, c.actor);
  bump(byIp, c.ip);
  total++;
  if (c.sev === 'critical') critical++;
  if (c.sev === 'attack') attacks++;

  const isNew = !seenEvents.has(c.event);
  seenEvents.add(c.event);
  c.firstSeen = isNew;

  if (c.sev === 'critical' || c.sev === 'attack') {
    fs.appendFile(ATTACK_LOG, JSON.stringify(c.raw) + '\n', () => {});
    playbook.record(c);
    playbook.persist(PLAYBOOK_MD);
  }
  broadcast('event', c);
}

function broadcast(type, data) {
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) { try { res.write(payload); } catch {} }
}

function snapshot() {
  const top = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([k, v]) => ({ k, v }));
  return {
    connected, startedAt, lastLine,
    total, critical, attacks,
    counts: Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ k, v })),
    topActors: top(byActor),
    topIps: top(byIp),
    recent: events.slice(-250),
  };
}

// ---- SSH tail ---------------------------------------------------------------
let child = null, backoff = 1000;
let lastSeen = null; // ISO time of the most recent event, for gap-free reconnects
function startTail() {
  // Backfill the FULL history on first connect (--since=today covers the whole run,
  // the bank started today), then follow. On reconnect, re-dump from the last event
  // we saw so nothing is lost during a drop. De-dup handles the overlap.
  const since = lastSeen
    ? `--since=@${Math.floor(new Date(lastSeen).getTime() / 1000)}`
    : '--since=today';
  const remote = `sudo journalctl -u ${UNIT} -o cat -f ${since}`;
  const args = ['-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3',
    '-o', 'ConnectTimeout=10', '-o', 'BatchMode=yes', HOST, remote];
  child = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      if (!connected) { connected = true; broadcast('status', snapshotStatus()); }
      lastLine = new Date().toISOString();
      let ev;
      try { ev = JSON.parse(line); } catch { continue; } // skip non-JSON log noise
      if (!ev || typeof ev !== 'object' || !ev.event) continue;
      if (!remember(JSON.stringify(ev))) continue;        // already ingested (overlap/restart)
      if (ev.t) lastSeen = ev.t;
      try { push(classify(ev)); } catch (e) { /* never die on one bad line */ }
      backoff = 1000;
    }
  });
  child.stderr.on('data', (d) => process.stderr.write('[ssh] ' + d));
  child.on('exit', (code) => {
    connected = false;
    broadcast('status', snapshotStatus());
    process.stderr.write(`[ssh] tail exited (${code}); reconnecting in ${backoff}ms\n`);
    setTimeout(startTail, backoff);
    backoff = Math.min(backoff * 2, 15000);
  });
}
function snapshotStatus() { return { connected, lastLine, total, critical, attacks }; }

// ---- HTTP -------------------------------------------------------------------
const INDEX = fs.readFileSync(path.join(DIR, 'public', 'index.html'));

// Security: bind to loopback by default so the dashboard (which exposes our
// defense feed AND our half-2 attack playbook) is NOT readable by rival teams on
// the shared venue network. To share on the LAN you must opt in explicitly with
// BIND=0.0.0.0 *and* set a TOKEN; remote requests then need ?token= / cookie.
const BIND = process.env.BIND || '127.0.0.1';
const TOKEN = process.env.TOKEN || '';

function isLocal(req) {
  const a = (req.socket.remoteAddress || '').replace('::ffff:', '');
  return a === '127.0.0.1' || a === '::1';
}
function authed(req, u) {
  if (isLocal(req)) return true;          // loopback is always trusted
  if (!TOKEN) return false;               // no token set => no remote access, full stop
  const q = u.searchParams.get('token');
  const m = /(?:^|;\s*)mtok=([^;]+)/.exec(req.headers.cookie || '');
  return q === TOKEN || (m && decodeURIComponent(m[1]) === TOKEN);
}

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (!authed(req, u)) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    return res.end('forbidden — loopback only, or append ?token=... (LAN sharing needs TOKEN set)');
  }
  if (u.pathname === '/') {
    const headers = { 'content-type': 'text/html; charset=utf-8' };
    const q = u.searchParams.get('token'); // remember token so SSE/api calls pass
    if (q && q === TOKEN) headers['set-cookie'] = `mtok=${encodeURIComponent(q)}; Path=/; SameSite=Strict`;
    res.writeHead(200, headers);
    return res.end(INDEX);
  }
  if (u.pathname === '/api/state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(snapshot()));
  }
  if (u.pathname === '/api/attacks.jsonl') { // download the durable attack log
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return fs.createReadStream(ATTACK_LOG).on('error', () => res.end()).pipe(res);
  }
  if (u.pathname === '/api/all-events.jsonl') { // FULL mirror of every event
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return fs.createReadStream(ALL_LOG).on('error', () => res.end()).pipe(res);
  }
  if (u.pathname === '/api/playbook') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(playbook.asJson()));
  }
  if (u.pathname === '/api/playbook.md') { // replay memory for half 2
    res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
    return res.end(playbook.asMarkdown());
  }
  if (u.pathname === '/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    res.write('retry: 2000\n\n');
    res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch {} }, 15000);
    req.on('close', () => { clearInterval(ka); clients.delete(res); });
    return;
  }
  res.writeHead(404); res.end('not found');
});

srv.listen(PORT, BIND, () => {
  console.log(`\n  Attack watch:  http://localhost:${PORT}  (bound ${BIND}${TOKEN ? ', token required for remote' : ', loopback only'})`);
  if (BIND !== '127.0.0.1' && !TOKEN) console.log('  ⚠ exposed on a network but no TOKEN set — remote requests are refused. Set TOKEN to share.');
  console.log(`  Tailing     :  ${HOST}  (unit: ${UNIT})`);
  console.log(`  Full mirror :  ${ALL_LOG}  (every event, on this PC)`);
  console.log(`  Attack log  :  ${ATTACK_LOG}`);
  console.log(`  Playbook    :  ${PLAYBOOK_MD}  (also /api/playbook.md)\n`);
  seedSeenFromDisk(); // avoid re-appending today's history to the mirror across restarts
  seedFromHistory();
  startTail();
});

process.on('SIGINT', () => { try { child && child.kill(); } catch {} process.exit(0); });
