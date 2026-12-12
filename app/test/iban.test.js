// Unit tests for src/iban.js (pure module: no network, no secrets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIban, isValidIban, formatIban, parseAmountMinor, formatMinor } from '../src/iban.js';

const A = 'FR7672006756003606703316732';
const B = 'FR7630006000011234567890189';

test('normalizeIban strips spaces and dashes and upper-cases', () => {
  const cases = [
    [A, A],
    ['FR76 7200 6756 0036 0670 3316 732', A],
    ['fr76 7200 6756 0036 0670 3316 732', A],
    ['FR76-7200-6756-0036-0670-3316-732', A],
    ['  fr76\t7200 6756\n0036 0670 3316 732  ', A],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ];
  for (const [input, want] of cases) assert.equal(normalizeIban(input), want, JSON.stringify(input));
});

test('isValidIban accepts mod-97 valid IBANs in every usual spelling', () => {
  const valid = [
    A, B,
    'FR76 7200 6756 0036 0670 3316 732',
    'fr76 7200 6756 0036 0670 3316 732',
    'Fr76 3000 6000 0112 3456 7890 189',
    'FR76-3000-6000-0112-3456-7890-189',
    ' FR7630006000011234567890189 ',
    'DE89370400440532013000',
    'GB82WEST12345698765432',
  ];
  for (const iban of valid) assert.equal(isValidIban(iban), true, iban);
});

test('isValidIban rejects wrong checksums, wrong lengths and foreign characters', () => {
  const invalid = [
    'FR7672006756003606703316733', // last digit changed
    'FR7772006756003606703316732', // check digits changed
    'FR7630006000011234567890188',
    'FR7672006756003606703361732', // two digits swapped
    'GR7672006756003606703316732', // country changed
    '', ' ', 'FR', 'FR76', 'FR7612345678', // too short
    'FR76720067560036', // truncated
    `${A}0000000000`, // too long (37)
    `FR76${'1'.repeat(31)}`, // 35 characters
    '7672006756003606703316732FR', // no country prefix
    'F17672006756003606703316732',
    'FRAB72006756003606703316732', // letters as check digits
    'FR76.7200.6756.0036.0670.3316.732', // dots are not accepted on a form
    'FR76_7200_6756_0036_0670_3316_732',
    'FR76/7200/6756/0036/0670/3316/732',
    `${A}<script>`,
    `${A};`,
    `'${A}'`,
    'FR76​72006756003606703316732', // zero-width space
    'ＦＲ76 7200 6756 0036 0670 3316 732', // full-width FR
    'FR76 7200 6756 0036 0670 3316 73٢', // arabic-indic digit
    'FR76 7200 6756 0036 0670 3316 732 FR76 3000 6000 0112 3456 7890 189', // two IBANs
    'not an iban',
    null, undefined, 12, {}, [],
  ];
  for (const iban of invalid) assert.equal(isValidIban(iban), false, JSON.stringify(iban));
});

test('isValidIban: any single-digit change breaks the checksum', () => {
  for (let i = 4; i < A.length; i++) {
    const changed = A.slice(0, i) + ((Number(A[i]) + 1) % 10) + A.slice(i + 1);
    assert.equal(isValidIban(changed), false, changed);
  }
});

test('formatIban groups by four', () => {
  assert.equal(formatIban(A), 'FR76 7200 6756 0036 0670 3316 732');
  assert.equal(formatIban('fr76-3000-6000-0112-3456-7890-189'), 'FR76 3000 6000 0112 3456 7890 189');
  assert.equal(formatIban('DE89370400440532013000'), 'DE89 3704 0044 0532 0130 00');
  assert.equal(formatIban(''), '');
  assert.equal(normalizeIban(formatIban(A)), A);
  assert.equal(normalizeIban(formatIban(B)), B);
});

test('parseAmountMinor accepts the documented forms', () => {
  const accepted = [
    ['12', 1200],
    ['12.34', 1234],
    ['12,34', 1234],
    ['12.3', 1230],
    ['1 234,50', 123450],
    ['1 234,50', 123450],
    ['1 234,50', 123450],
    ['1,234.50', 123450],
    ['1.234,50', 123450],
    ["1'234.50", 123450],
    ['1,234,567.89', 123456789],
    ['5 EUR', 500],
    ['5 eur', 500],
    ['5 €', 500],
    ['€5', 500],
    ['18.40', 1840],
    ['18.40 EUR', 1840],
    ['0.01', 1],
    ['0,10', 10],
    ['  7  ', 700],
    ['999999999.99', 99999999999],
    [12.5, 1250],
  ];
  for (const [input, want] of accepted) assert.equal(parseAmountMinor(input), want, JSON.stringify(input));
});

// BUG in src/iban.js:25: the alternation /EUR|€|euros?/gi matches "eur" first and leaves "os" (or "o").
test('parseAmountMinor accepts the words "euro" and "euros"', () => {
  for (const [input, want] of [['5 euros', 500], ['5 euro', 500], ['18,40 Euros', 1840]]) assert.equal(parseAmountMinor(input), want, input);
});

test('parseAmountMinor rejects everything else with null', () => {
  const rejected = [
    '0', '0.0', '0.00', '0,00', '000',
    '0.001', '1.2.3', '1,2,3', '1,23,456', '1e3', '1E3', '-5', '+5', '−5', '5-', '(5)',
    '', ' ', 'abc', '12abc', 'abc12', '5 USD', '$5', '5.', '.5', ',5', '1..2', '1,.2',
    '１２', '١٢', '½',
    '0x10', '0b11', '1_000', 'Infinity', 'NaN', 'null', 'true',
    '1000000000', '99999999999999999999', '1e308', '9'.repeat(1000), `1${',000'.repeat(8)}`,
    '12​34', '12;34', '12/34', '<script>12</script>', '12 OR 1=1',
    null, undefined, {}, [], -5, 0, NaN, Infinity,
  ];
  for (const input of rejected) assert.equal(parseAmountMinor(input), null, JSON.stringify(input));
});

test('parseAmountMinor never returns a non-positive or non-integer value', () => {
  const inputs = ['1', '0.01', '0.1', '0.10', '99.99', '1.5', '19.999', '1 000', '1,000.01', '7,5', '123456789', '123456789.99'];
  for (const input of inputs) {
    const got = parseAmountMinor(input);
    if (got !== null) assert.ok(Number.isSafeInteger(got) && got > 0, `${input} -> ${got}`);
  }
});

test('formatMinor prints integer cents as euros', () => {
  const cases = [
    [0, '0.00'], [1, '0.01'], [9, '0.09'], [10, '0.10'], [99, '0.99'], [100, '1.00'], [1840, '18.40'],
    [123456, '1234.56'], [99999999999, '999999999.99'], [-5, '-0.05'], [-1840, '-18.40'], ['1840', '18.40'],
    [NaN, '?'], [Infinity, '?'], [undefined, '?'], ['abc', '?'],
  ];
  for (const [input, want] of cases) assert.equal(formatMinor(input), want, JSON.stringify(input));
});

test('formatMinor and parseAmountMinor round trip', () => {
  const samples = [1, 2, 9, 10, 11, 99, 100, 101, 1840, 1999, 20000, 123450, 123456, 100000000, 99999999999];
  for (let n = 1; n <= 2500; n += 7) samples.push(n);
  for (const n of samples) assert.equal(parseAmountMinor(formatMinor(n)), n, String(n));
  for (const s of ['18.40', '0.01', '1234.56', '5.00']) assert.equal(formatMinor(parseAmountMinor(s)), s, s);
});
