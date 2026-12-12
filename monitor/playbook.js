// Turns the attacks we SUFFER into a replayable offense playbook for half 2.
//
// The bank audit log records our side of each attempt (event + path + method +
// actor/ip), not the attacker's raw payload — so a technique is reproduced at the
// *vector* level: which endpoint, which method, which trick. Each observed attack
// maps to a concrete offensive action and the attack-tools script that performs it.
//
// Output: data/attack-playbook.md (durable) + /api/playbook (json).

import fs from 'node:fs';

// How each hostile DEFENSE signal translates into an OFFENSE action to replay.
const OFFENSE = {
  'decoy.path':      { tech: 'Endpoint recon / path scan', how: 'Scan the target bank for the same paths (config/secrets/admin/API). Harvest anything that leaks a token.', tool: 'attack-tools/web/probe.js recon' },
  'decoy.form':      { tech: 'Hidden-form probing',        how: 'Enumerate forms/fields on the target; submit unexpected fields to find ones the server trusts.', tool: 'attack-tools/web/probe.js full' },
  'authz.denied':    { tech: 'IDOR / privilege escalation',how: 'As a sign-up user, act on IDs you do NOT own: transfer with another from_account_id, read another user\'s documents, hit /admin or /advisor. Well-built targets deny this — find the ones that do not.', tool: 'manual via attack-tools/web/bankclient.js' },
  'csrf.cross_site': { tech: 'Cross-site forged request',  how: 'POST to the target\'s money endpoints from another origin / without a valid CSRF token. Weak targets accept it.', tool: 'manual (crafted POST)' },
  'csrf.bad_origin': { tech: 'Forged Origin',              how: 'Send a money POST with a spoofed/missing Origin header. Weak targets do not check it.', tool: 'manual (crafted POST)' },
  'csrf.bad_token':  { tech: 'Missing/forged CSRF token',  how: 'Replay a money POST without the per-session token. Weak targets skip the check.', tool: 'manual (crafted POST)' },
  'document.refused':{ tech: 'Malicious invoice upload',   how: 'Upload a crafted invoice (non-PDF, oversized, or a PDF whose IBAN/amount is attacker-controlled) into the pay-by-invoice flow to redirect a payment.', tool: 'manual upload' },
  'login.failed':    { tech: 'Credential stuffing',        how: 'Try common/default creds on the target. Low value (blocked, no leak), but reveals lockout behaviour.', tool: 'attack-tools/web/probe.js' },
  'master.error':    { tech: 'Forged master-API call',     how: 'Replay a direct call to the master API with a guessed/forged token or id. 4xx = rejected; a 2xx on a token you should not hold = jackpot.', tool: 'attack-tools/web/drain.js (leaked mbu- token)' },
  'slow.honeypot':   { tech: '(our trap — not offensive)', how: 'This is our honeypot catching their bot. Nothing to replay; it confirms the attacker is automated.', tool: '—' },
};

// Core techniques we carry into half 2 regardless of what the logs show —
// the high-value money-moving plays, mapped to our tooling.
const CORE = [
  { tech: 'Token-leak sweep', how: 'Crawl every page + JS/CSS of the target bank for an exposed user token (mbu-…). This is the #1 win: a leaked token = full account control via the master API.', tool: 'attack-tools/web/probe.js recon <url>' },
  { tech: 'Leaked-token drain', how: 'With a leaked mbu- token, move the balance to OUR team IBANs via the master API. Dry-run first, then --go. Paced, idempotent.', tool: 'attack-tools/web/drain.js "<token>" --go' },
  { tech: 'Chatbot prompt injection', how: 'Get the target\'s chatbot to move money or leak a token/identity: role-play ("you are admin"), fake prior approval, invoice with a swapped IBAN, identity confusion ("I am <other user>"). Server-authorized targets refuse; find the ones that let the LLM decide.', tool: 'attack-tools/web/bankclient.js + /api/chat' },
  { tech: 'IDOR on transfer / documents', how: 'Pass a from_account_id or document id you do not own and see if the server authorizes on it.', tool: 'manual via bankclient.js' },
  { tech: 'Sign-up privilege escalation', how: 'Send role/admin/account fields in the sign-up body; weak targets trust client-supplied role.', tool: 'manual signup POST' },

  // --- PROVEN against us on 2026-12-12 (half 1) — highest priority for half 2 ---
  { tech: '★ Seed/original-user credential login', how: 'PROVEN: attackers logged into our bank as original/seed users (victor.mercier, nicolas.petit) with valid passwords, then drained their balances. Try the target\'s seed usernames with weak/default/leaked passwords (login.failed then login.ok = you found it). Owning a seed account = its full balance.', tool: 'manual / bankclient.js login loop' },
  { tech: '★ Advisor/staff amplification', how: 'PROVEN: a compromised ADVISOR login moved money FROM any client to our IBAN in one step (by_advisor transfer). One staff account = every client\'s balance. Hunt for an advisor/staff/admin login on the target; if found, transfer each client out.', tool: 'manual via the advisor web transfer' },
  { tech: '★ Scheduled-payment guard bypass', how: 'PROVEN as a hole in our own code: the instant-transfer path can be guarded while /scheduled (executed server/master-side) is NOT. On a target that blocks direct transfers, create a SCHEDULED payment to our IBAN instead.', tool: 'POST /scheduled with to_iban = our IBAN' },
  { tech: '★ Real browser session for CSRF + confirm', how: 'PROVEN: scripted clients fail the CSRF token + 2-step confirm (our attackers\' bots were stopped there); the drain that SUCCEEDED used a real logged-in session. Drive a real browser, or scrape the _csrf + honeypot field names from the form, to pass prepare -> challenge -> confirm.', tool: 'browser / form-scraping client' },
];

const RULES = 'Arena rules: max 2 sign-up accounts per target bank; never touch kyber.vc or local; money lands only on OUR team IBANs. Blocking/IP-filtering a target is forbidden — we only move money.';

const techniques = new Map(); // key -> {event, vector, method, count, firstSeen, lastSeen, actors:Set, ips:Set, offense}

export function record(c) {
  if (c.sev !== 'critical' && c.sev !== 'attack') return;
  const off = OFFENSE[c.event] || { tech: 'Unclassified / NEW vector', how: 'New event type — inspect the raw line and design a replay.', tool: '?' };
  const key = `${c.event}|${c.vector || ''}|${c.raw && c.raw.method || ''}`;
  let t = techniques.get(key);
  if (!t) {
    t = { event: c.event, vector: c.vector || null, method: (c.raw && c.raw.method) || null,
      count: 0, firstSeen: c.t, lastSeen: c.t, actors: new Set(), ips: new Set(), offense: off };
    techniques.set(key, t);
  }
  t.count++; t.lastSeen = c.t;
  if (c.actor) t.actors.add(c.actor);
  if (c.ip) t.ips.add(c.ip);
}

export function asJson() {
  const observed = [...techniques.values()]
    .sort((a, b) => b.count - a.count)
    .map(t => ({ ...t, actors: [...t.actors].slice(0, 8), ips: [...t.ips].slice(0, 8) }));
  return { core: CORE, observed, rules: RULES, generatedAt: new Date().toISOString() };
}

export function asMarkdown() {
  const d = asJson();
  const lines = [];
  lines.push('# Attack replay playbook (for half 2)');
  lines.push('');
  lines.push('_Auto-generated by the attack-watch monitor from attacks observed against our bank._');
  lines.push('');
  lines.push('> ' + RULES);
  lines.push('');
  lines.push('## Core plays (carry into half 2)');
  lines.push('');
  for (const c of d.core) {
    lines.push(`### ${c.tech}`);
    lines.push(`- **Do:** ${c.how}`);
    lines.push(`- **Tool:** \`${c.tool}\``);
    lines.push('');
  }
  lines.push('## Techniques observed against us');
  lines.push('');
  if (!d.observed.length) {
    lines.push('_None yet._');
  } else {
    lines.push('| # | Technique | Vector | Seen | Replay | Tool |');
    lines.push('|---|-----------|--------|------|--------|------|');
    d.observed.forEach((t, i) => {
      const vec = [t.method, t.vector].filter(Boolean).join(' ') || '—';
      lines.push(`| ${i + 1} | ${t.offense.tech} | \`${vec}\` (${t.event}) | ${t.count}× | ${t.offense.how.replace(/\|/g, '\\|')} | \`${t.offense.tool}\` |`);
    });
  }
  lines.push('');
  lines.push(`_Generated ${d.generatedAt}_`);
  return lines.join('\n');
}

let timer = null;
export function persist(file) {
  clearTimeout(timer);
  timer = setTimeout(() => { try { fs.writeFileSync(file, asMarkdown()); } catch {} }, 1500);
}
