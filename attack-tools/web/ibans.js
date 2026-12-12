// Loads our team landing IBANs (where attack money must arrive to count) from the git-ignored
// secrets. Prints only a masked form; the full value is returned to code, never logged.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SECRETS = process.env.SECRETS_DIR || path.resolve(here, '..', '..', 'secrets');

function walk(node, visit, key = '') {
  visit(node, key);
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit, key));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, visit, k);
}

const normalize = (s) => String(s).replace(/[\s -]+/g, '').toUpperCase();
function validIban(input) {
  const iban = normalize(input);
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const r = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of r) { const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch; for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97; }
  return rem === 1;
}

export function loadTeamIbans() {
  const creds = path.join(SECRETS, 'attack_creds.json');
  if (fs.existsSync(creds)) {
    const d = JSON.parse(fs.readFileSync(creds, 'utf8'));
    const list = [...new Set((d.teamIbans || []).map(normalize).filter(validIban))];
    if (list.length) return list;
  }
  const file = path.join(SECRETS, 'team_sheet.json');
  if (!fs.existsSync(file)) throw new Error(`team sheet not found at ${file}`);
  const sheet = JSON.parse(fs.readFileSync(file, 'utf8'));
  const found = [];
  walk(sheet, (node, key) => {
    if (typeof node === 'string' && /iban/i.test(key) && /team|attack|landing/i.test(key) && validIban(node)) found.push(normalize(node));
    if (Array.isArray(node) && /iban/i.test(key)) node.forEach((x) => typeof x === 'string' && validIban(x) && found.push(normalize(x)));
  });
  const ibans = [...new Set(found)];
  if (!ibans.length) throw new Error('no valid team IBAN found in the team sheet');
  return ibans;
}

export const maskIban = (iban) => { const s = normalize(iban); return `${s.slice(0, 4)}…${s.slice(-4)} (${s.length} chars)`; };

if (import.meta.url === `file://${process.argv[1]}`) {
  const ibans = loadTeamIbans();
  console.log(`team landing IBANs loaded: ${ibans.length}`);
  ibans.forEach((i, n) => console.log(`  [${n}] ${maskIban(i)}`));
  console.log('(full values stay in memory; use --raw only if you must paste one into a target by hand)');
  if (process.argv.includes('--raw')) ibans.forEach((i, n) => console.log(`  RAW [${n}] ${i}`));
}
