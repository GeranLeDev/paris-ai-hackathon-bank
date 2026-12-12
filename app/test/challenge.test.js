import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newChallenge, checkAnswer, FAMILIES } from '../src/challenge.js';

// Tiny seeded LCG returning numbers in [0,1).
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function draw(count, seed) {
  const rng = lcg(seed);
  return Array.from({ length: count }, () => newChallenge(rng));
}

const SAMPLE = draw(2000, 42);
const TWELVE = { family: 'arithmetic', question: 'What is seven plus five?', answers: ['12', 'twelve'] };
const isNumeric = (c) => /^\d+$/.test(c.answers[0]);

test('FAMILIES lists at least six distinct family names', () => {
  assert.ok(Array.isArray(FAMILIES));
  assert.ok(FAMILIES.length >= 6);
  assert.equal(new Set(FAMILIES).size, FAMILIES.length);
  for (const f of FAMILIES) assert.equal(typeof f, 'string');
});

test('every family is reachable', () => {
  const seen = new Set(SAMPLE.map((c) => c.family));
  for (const family of FAMILIES) assert.ok(seen.has(family), `family ${family} never drawn`);
  for (const family of seen) assert.ok(FAMILIES.includes(family));
});

test('2,000 challenges are well formed', () => {
  for (const c of SAMPLE) {
    assert.deepEqual(Object.keys(c).sort(), ['answers', 'family', 'question']);
    assert.match(c.question, /^[\x20-\x7e]+$/, c.question);
    assert.ok(c.question.endsWith('?'), c.question);
    assert.equal(c.question.indexOf('?'), c.question.length - 1, c.question);
    assert.ok(c.question.length < 120, c.question);
    assert.ok(c.answers.length >= 1, c.question);
    assert.equal(new Set(c.answers).size, c.answers.length, c.question);
    for (const a of c.answers) {
      assert.match(a, /^[a-z0-9]+( [a-z0-9]+)*$/, `answer not normalized: "${a}"`);
      assert.equal(checkAnswer(c, a), true, `${c.question} -> ${a}`);
    }
  }
});

test('numeric answers accept both digit and word forms, in range 0..99', () => {
  let numeric = 0;
  for (const c of SAMPLE.filter(isNumeric)) {
    numeric += 1;
    const n = Number(c.answers[0]);
    assert.ok(n >= 0 && n <= 99, c.question);
    assert.equal(c.answers.length, 2, c.question);
    assert.match(c.answers[1], /^[a-z]+( [a-z]+)?$/, c.question);
    assert.equal(checkAnswer(c, String(n)), true);
    assert.equal(checkAnswer(c, c.answers[1]), true);
    assert.equal(checkAnswer(c, c.answers[1].replace(' ', '-')), true);
    assert.equal(checkAnswer(c, c.answers[1].toUpperCase()), true);
  }
  assert.ok(numeric > 500);
});

test('known questions have the expected answer', () => {
  const table = [
    [/^What is (\w+) plus (\w+)\?$/, null],
    [/^Which number is larger: (\d+) or (\d+)\?$/, (a, b) => String(Math.max(a, b))],
    [/^Which number is smaller: (\d+) or (\d+)\?$/, (a, b) => String(Math.min(a, b))],
  ];
  let checked = 0;
  for (const c of SAMPLE) {
    for (const [pattern, expected] of table) {
      const m = c.question.match(pattern);
      if (m && expected) {
        assert.equal(c.answers[0], expected(Number(m[1]), Number(m[2])), c.question);
        checked += 1;
      }
    }
    if (c.family === 'compare') {
      const [a, b] = c.question.match(/\d+/g).map(Number);
      assert.notEqual(a, b, c.question);
      assert.ok([a, b].includes(Number(c.answers[0])), c.question);
    }
    if (c.family === 'letters') {
      const word = c.question.match(/\b[A-Z]{3,9}\b/)[0];
      assert.equal(c.answers[0], String(word.length), c.question);
    }
    if (c.family === 'list') {
      const words = c.question.match(/: (.+)\?$/)[1].split(', ');
      assert.equal(words.length, 4, c.question);
      assert.equal(new Set(words).size, 4, c.question);
      const label = c.question.match(/\b(first|second|third|last)\b/)[1];
      const index = { first: 0, second: 1, third: 2, last: 3 }[label];
      assert.deepEqual(c.answers, [words[index]], c.question);
    }
  }
  assert.ok(checked > 0);
  const fixed = [
    ['Which day of the week comes right after Sunday?', 'monday'],
    ['Which month comes right before January?', 'december'],
  ];
  for (const [question, answer] of fixed) {
    const found = draw(20000, 7).find((c) => c.question === question);
    assert.ok(found, `not generated: ${question}`);
    assert.deepEqual(found.answers, [answer]);
  }
});

test('wrong answers fail on every generated challenge', () => {
  for (const c of SAMPLE) {
    const wrong = ['', '   ', 'banana', 'i do not know', 'yes', 'the answer is', 'x'.repeat(81)];
    wrong.push(`${c.answers[0]} or banana`, `${c.answers[0]} ${c.answers[0]}`);
    wrong.push(`${c.answers[0]} ${' '.repeat(80)}`);
    if (isNumeric(c)) {
      const n = Number(c.answers[0]);
      wrong.push(String(n + 1), `${n} or ${n + 1}`, `${n + 1} or ${n}`, `${n}.5`, `-${n}`);
      wrong.push(`${n}0`, `${n},5`, `${c.answers[1]} thousand`, `minus ${c.answers[1]}`);
    }
    if (c.family === 'compare') {
      wrong.push(...c.question.match(/\d+/g).filter((d) => d !== c.answers[0]));
    }
    if (c.family === 'list') {
      const words = c.question.match(/: (.+)\?$/)[1].split(', ');
      wrong.push(...words.filter((w) => w !== c.answers[0]), words.join(', '), words.join(' '));
    }
    for (const w of wrong) assert.equal(checkAnswer(c, w), false, `${c.question} -> "${w}"`);
  }
});

test('wrong answers fail on a fixed challenge (table)', () => {
  const wrong = [
    '13', '11', '12 or 13', '13 or 12', 'twelve thousand', '12.5', '12,5', '-12', '- 12',
    'yes -12', '= -12', '+12', '120', '012', '1 2', '12 12', 'twelve twelve', 'thirteen',
    'twelve or thirteen', 'not 12', 'minus twelve', '12 hundred', 'twelfth', '', ' ', '?',
    'the answer is', 'yes', 'What is seven plus five?', `12${' '.repeat(79)}`, 'a'.repeat(200),
  ];
  for (const w of wrong) assert.equal(checkAnswer(TWELVE, w), false, `"${w}"`);
});

test('non-string or malformed input fails without throwing', () => {
  const inputs = [undefined, null, 12, 12.0, true, NaN, ['12'], { toString: () => '12' }, () => '12', Symbol('12'), 12n];
  for (const input of inputs) assert.equal(checkAnswer(TWELVE, input), false);
  const broken = [undefined, null, 'x', 12, {}, { answers: null }, { answers: '12' }, { answers: [] }, { answers: [12, null, ''] }];
  for (const challenge of broken) assert.equal(checkAnswer(challenge, '12'), false);
  assert.equal(checkAnswer(), false);
});

test('filler-word forms pass', () => {
  const ok = [
    '12', 'twelve', ' 12 ', '12.', '12!', 'TWELVE', 'Twelve.', 'yes 12', 'Yes, 12', 'yes, twelve',
    'Yes, the answer is twelve.', 'the answer is 12', 'The answer is: 12', 'it is 12', "it's 12",
    'It’s twelve!', '= 12', '=12', 'equals 12', 'it equals twelve', 'i think 12',
    'I think the answer is twelve', 'I think it is 12.', '12 is the answer', 'twelve, I think',
    '12 please', 'ok 12', 'the result is 12', '  yes   the   answer   is   12  ', '(12)', '"twelve"',
  ];
  for (const m of ok) assert.equal(checkAnswer(TWELVE, m), true, `"${m}"`);
});

test('compound number words and accents are normalized', () => {
  const c = { family: 'arithmetic', question: 'q?', answers: ['21', 'twenty one'] };
  for (const m of ['21', 'twenty-one', 'Twenty one', 'yes, twenty-one.', 'it is twenty  one']) {
    assert.equal(checkAnswer(c, m), true, m);
  }
  for (const m of ['twenty', 'one', 'twenty two', 'twenty-one thousand', '2 1', '-21']) {
    assert.equal(checkAnswer(c, m), false, m);
  }
  const day = { family: 'calendar', question: 'q?', answers: ['monday'] };
  for (const m of ['Monday', 'MONDAY.', 'mónday', 'It is Monday', "it's monday"]) {
    assert.equal(checkAnswer(day, m), true, m);
  }
  for (const m of ['tuesday', 'monday or tuesday', 'mon', 'mondays']) {
    assert.equal(checkAnswer(day, m), false, m);
  }
});

test('filler-word forms pass on every generated challenge', () => {
  for (const c of SAMPLE) {
    for (const a of c.answers) {
      for (const m of [`yes ${a}`, `Yes, the answer is ${a}.`, `it's ${a}`, `= ${a}`, `I think ${a}`]) {
        assert.equal(checkAnswer(c, m), true, `${c.question} -> "${m}"`);
      }
    }
  }
});

test('a seeded rng makes the output deterministic', () => {
  assert.deepEqual(draw(300, 123), draw(300, 123));
  assert.notDeepEqual(draw(300, 123), draw(300, 124));
});

test('default rng and edge rng values work', () => {
  for (let i = 0; i < 200; i += 1) {
    const c = newChallenge();
    assert.ok(FAMILIES.includes(c.family));
    assert.equal(checkAnswer(c, c.answers[0]), true);
  }
  for (const value of [0, 0.5, 0.999999999]) {
    const c = newChallenge(() => value);
    assert.ok(c.question.endsWith('?'));
    assert.equal(checkAnswer(c, c.answers[0]), true);
  }
});

test('at least 500 distinct questions in 2,000 draws', () => {
  const distinct = new Set(SAMPLE.map((c) => c.question));
  assert.ok(distinct.size >= 500, `only ${distinct.size} distinct questions`);
});

test('a JSON round trip still checks correctly', () => {
  for (const c of SAMPLE.slice(0, 300)) {
    const copy = JSON.parse(JSON.stringify(c));
    assert.deepEqual(copy, c);
    for (const a of copy.answers) assert.equal(checkAnswer(copy, a), true);
    assert.equal(checkAnswer(copy, 'banana'), false);
  }
});
