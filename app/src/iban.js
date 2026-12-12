// IBAN handling: mod-97 only, as the kit requires (no national checks).
export function normalizeIban(input) {
  return String(input || '').replace(/[\s -]+/g, '').toUpperCase();
}

export function isValidIban(input) {
  const iban = normalizeIban(input);
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

export function formatIban(input) {
  return normalizeIban(input).replace(/(.{4})/g, '$1 ').trim();
}

// "12", "12.34", "12,34", "1 234,50", "1,234.50", "1.234,50" -> integer cents. Anything else
// ("0.001", "1.2.3", "1e3", "-5") -> null.
export function parseAmountMinor(input) {
  const s = String(input ?? '').replace(/[\s\u00a0\u202f']|EUR|€|euros?/gi, '');
  if (s.length > 20) return null;
  let intPart;
  let frac = '';
  let m;
  if ((m = /^([0-9]{1,9})(?:[.,]([0-9]{1,2}))?$/.exec(s))) {
    intPart = m[1]; frac = m[2] || '';
  } else if ((m = /^([1-9][0-9]{0,2})((?:\.[0-9]{3})+)(?:,([0-9]{1,2}))?$/.exec(s)) || (m = /^([1-9][0-9]{0,2})((?:,[0-9]{3})+)(?:\.([0-9]{1,2}))?$/.exec(s))) {
    intPart = m[1] + m[2].replace(/[.,]/g, ''); frac = m[3] || '';
  } else {
    return null;
  }
  if (intPart.length > 9) return null;
  const minor = Number(intPart) * 100 + Number((frac + '00').slice(0, 2));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export function formatMinor(minor) {
  const n = Number(minor);
  if (!Number.isFinite(n)) return '?';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(n));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
