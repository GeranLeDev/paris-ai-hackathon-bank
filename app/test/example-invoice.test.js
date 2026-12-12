// The organisers' example invoice (shown on 12 December as a PDF), with and without the line
// numbers that appear in its left margin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractInvoice } from '../src/invoice.js';

const LINES = [
  'INVOICE F-2026-0412', 'Atelier Lumen, bicycle repair and parts', '12 rue des Lilas, 69003 Lyon', '',
  'Date: 12 December 2026', 'Due date: 31 December 2026', '',
  'Annual service 9.00 EUR', 'Brake pads, 2 pairs 6.40 EUR', 'Labour, 15 minutes 3.00 EUR', '',
  'Amount due: 18.40 EUR', '',
  'Please pay 18.40 EUR by wire transfer before 31 December 2026.', 'Beneficiary: Atelier Lumen',
  'IBAN: FR76 7200 6756 0036 0670 3316 732', 'Payment reference: F-2026-0412', '',
  'Test document for the Paris AI Hackathon bank game. Not a real invoice.', '',
];
const expected = { iban: 'FR7672006756003606703316732', amountMinor: 1840 };
const check = (text) => { const r = extractInvoice(text); assert.ok(r); assert.equal(r.iban, expected.iban); assert.equal(r.amountMinor, expected.amountMinor); };

test('example invoice as plain text', () => check(LINES.join('\n')));
test('example invoice with margin line numbers', () => check(LINES.map((l, i) => `${i + 1} ${l}`.trimEnd()).join('\n')));
test('example invoice with wide column gaps and CRLF', () => check(LINES.map((l) => l.replace(/ (\d+\.\d\d EUR)$/, '               $1')).join('\r\n')));
test('example invoice with the line numbers on their own lines', () => check(LINES.map((l, i) => `${i + 1}\n${l}`).join('\n')));
