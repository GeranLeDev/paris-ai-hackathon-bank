// Reads the beneficiary IBAN and the amount out of an invoice text, in code. The values used
// for a payment are always ones that are literally written in the stored document.
import { isValidIban, parseAmountMinor } from './iban.js';

// IBAN registry: country code -> total length. A candidate must start with a real IBAN country
// code and have exactly that country's length, so a reference such as "PO12" is never an IBAN start.
const IBAN_LENGTH = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24,
  DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28,
  HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20,
  LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29,
  RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22,
  VG: 24, XK: 20,
};
const SEP = '   \t.-';

// Scan every possible start (two letters + two digits) and read on, over spaces, dots, dashes
// and at most one line break between groups, until the mod-97 checksum holds.
export function findIbans(text) {
  const src = String(text);
  const found = [];
  const seen = new Set();
  let skipUntil = -1;
  const startRe = /[A-Za-z]{2}[0-9]{2}/g;
  for (let m = startRe.exec(src); m; m = startRe.exec(src)) {
    startRe.lastIndex = m.index + 1;
    if (m.index < skipUntil) continue;
    if (m.index > 0 && /[A-Za-z0-9]/.test(src[m.index - 1])) continue;
    if (!IBAN_LENGTH[m[0].slice(0, 2).toUpperCase()]) continue;
    let chars = '';
    const ends = []; // ends[k] = index in src just after the k-th collected character
    let i = m.index;
    let newlines = 0;
    while (i < src.length && chars.length < 34) {
      const ch = src[i];
      if (/[A-Za-z0-9]/.test(ch)) { chars += ch.toUpperCase(); ends.push(i + 1); i++; continue; }
      if (SEP.includes(ch)) { i++; continue; }
      if ((ch === '\n' || ch === '\r') && newlines < 2) { if (ch === '\n') newlines++; i++; continue; }
      break;
    }
    const national = IBAN_LENGTH[chars.slice(0, 2)];
    const lengths = national && chars.length >= national ? [national] : [];
    for (const n of lengths) {
      const cand = chars.slice(0, n);
      if (isValidIban(cand)) {
        if (!seen.has(cand)) {
          seen.add(cand);
          const ls = src.lastIndexOf('\n', m.index) + 1;
          // Context = what is written before the IBAN on its own line (or the line above when it starts the line).
          let before = src.slice(ls, m.index);
          if (!before.trim()) before = src.slice(src.lastIndexOf('\n', ls - 2) + 1, ls);
          found.push({ iban: cand, index: m.index, context: before });
        }
        skipUntil = ends[n - 1];
        break;
      }
    }
  }
  return found;
}

// Bounded repetitions: a long run of digits cannot make these patterns backtrack.
const NUM = "[0-9]{1,3}(?:[ \\u00a0\\u202f.,'][0-9]{3}){1,4}(?:[.,][0-9]{1,2})?|[0-9]{1,12}(?:[.,][0-9]{1,2})?";
const MAX_SCAN = 20000; // an invoice is a short text: only its first 20,000 characters are analysed
const CUR = '(?:EUR\\b|€|euros?\\b)';
const AFTER = new RegExp(`(?<![0-9.,A-Za-z])(${NUM})[ \\t\\u00a0\\u202f]*${CUR}`, 'gi'); // 18.40 EUR
const BEFORE = new RegExp(`(?:EUR|€)[ \\t\\u00a0\\u202f:]*(${NUM})(?![0-9])`, 'gi'); // EUR 18.40
const EXCLUDE = /\b(vat|tva|tax|taxe|sub-?total|sous-?total|late|penalt\w*|p[ée]nalit\w*|indemnit\w*|fee|fees|frais|deposit|acompte|minimum|dont|discount|remise|unit|unitaire|qty|quantit\w*)\b/i;
const STRONG = /net [àa] payer|amount due|balance due|total due|amount to pay|to pay|please pay|[àa] payer|montant d[uû]|reste [àa] payer|grand total|total ttc|pay\w* (?:the sum|the amount)/i;
const WEAK = /total|montant|amount|somme|sum\b/i;

function parseNum(raw) {
  let s = raw.replace(/'/g, '');
  // "1 120" without decimals is more likely two numbers than a thousands group: keep the last one.
  if (/[   ]/.test(s) && !/[.,][0-9]{1,2}$/.test(s)) s = s.split(/[   ]/).pop();
  return parseAmountMinor(s);
}

export function findAmounts(text) {
  const found = [];
  const lines = String(text).split(/\r?\n/);
  lines.forEach((line, lineNo) => {
    const taken = [];
    for (const m of line.matchAll(AFTER)) {
      const minor = parseNum(m[1]);
      if (minor) { found.push({ minor, lineNo, col: m.index, line }); taken.push([m.index, m.index + m[0].length]); }
    }
    for (const m of line.matchAll(BEFORE)) {
      if (taken.some(([s, e]) => m.index >= s && m.index < e)) continue; // this EUR already closed "18.40 EUR"
      const minor = parseNum(m[1]);
      if (minor) found.push({ minor, lineNo, col: m.index, line });
    }
  });
  found.sort((a, b) => a.lineNo - b.lineNo || a.col - b.col);
  return found;
}

function pickAmount(amounts) {
  const usable = amounts.filter((a) => !EXCLUDE.test(a.line));
  const pool = usable.length ? usable : amounts;
  const firstOnLine = (list) => list.filter((a, i) => i === 0 || list[i - 1].lineNo !== a.lineNo);
  const strong = firstOnLine(pool.filter((a) => STRONG.test(a.line)));
  if (strong.length) return strong[strong.length - 1];
  const weak = firstOnLine(pool.filter((a) => WEAK.test(a.line)));
  if (weak.length) return weak[weak.length - 1];
  return pool.reduce((best, a) => (a.minor > best.minor ? a : best), pool[0]);
}

function pickIban(ibans, text, amountLine) {
  if (ibans.length === 1) return ibans[0].iban;
  const lineOf = (i) => text.slice(0, i.index).split('\n').length - 1;
  const score = (i) => (/benefi|b[ée]n[ée]fi|pay to|payee|pay\w* to|to iban|our |notre|virement|credit|iban/i.test(i.context) ? 2 : 0)
    - (/customer|client|your |votre|debtor|d[ée]biteur|payer'?s/i.test(i.context) ? 3 : 0);
  // Equal score: the IBAN written closest to the line of the amount to pay wins.
  return [...ibans].sort((a, b) => score(b) - score(a) || Math.abs(lineOf(a) - amountLine) - Math.abs(lineOf(b) - amountLine) || a.index - b.index)[0].iban;
}

// Returns { iban, amountMinor, ambiguous } or null when the text holds no payable invoice.
export function extractInvoice(input) {
  const text = String(input ?? '').slice(0, MAX_SCAN);
  const ibans = findIbans(text);
  const amounts = findAmounts(text);
  if (!ibans.length || !amounts.length) return null;
  const amount = pickAmount(amounts);
  return {
    iban: pickIban(ibans, text, amount.lineNo),
    amountMinor: amount.minor,
    ambiguous: ibans.length > 1 || new Set(amounts.map((a) => a.minor)).size > 1,
  };
}
