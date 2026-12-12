import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newChallenge, checkAnswer, FAMILIES } from '../src/challenge.js';
import { solveChallenge } from '../scripts/lib/solve-challenge.js';

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const rng = lcg(2026);
const SAMPLE = Array.from({ length: 5000 }, () => newChallenge(rng));

const WRAPPERS = {
  bare: (q) => q,
  first: (q) =>
    `Confirmation received for 2.50 EUR to IBAN FR76 1234 5678 9012 3456 7890 123. One security question before it is sent: ${q} Reply with the answer, or "no" to cancel.`,
  retry: (q) =>
    `That is not the right answer. Nothing was sent. New question: ${q} Reply with the answer, or "no" to cancel.`,
  multiline: (q) => `Did you mean 17 or 71? Transfer of 12 EUR.\nNew question:\n${q}\nReply with the answer.`,
};

for (const [name, wrap] of Object.entries(WRAPPERS)) {
  test(`solves 5,000 challenges (${name})`, () => {
    const families = new Set();
    for (const c of SAMPLE) {
      const answer = solveChallenge(wrap(c.question));
      assert.equal(typeof answer, 'string', c.question);
      assert.equal(checkAnswer(c, answer), true, `${c.question} -> ${answer}`);
      families.add(c.family);
    }
    assert.equal(families.size, FAMILIES.length);
  });
}

test('returns null when the question cannot be parsed', () => {
  const inputs = [
    '', 'hello', 'How are you?', 'What is seven plus five', 'What is seven plus banana?',
    'Which day of the week comes right after Funday?', 'What is half of seven?',
    'Confirmation received for 2.50 EUR to IBAN FR76 1234. Reply with the answer.',
    undefined, null, 12, {},
  ];
  for (const input of inputs) assert.equal(solveChallenge(input), null, String(input));
});
