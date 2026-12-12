import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RULES, createTarpit, sleep } from '../src/tarpit.js';

function fakeClock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => {
    t += ms;
  };
  return now;
}

const RULES = {
  a: { free: 2, windowMs: 1000, stepMs: 100, maxMs: 350 },
  b: { free: 0, windowMs: 500, stepMs: 10, maxMs: 25 },
};

const expected = (rule, earlier) =>
  earlier < rule.free ? 0 : Math.min(rule.maxMs, rule.stepMs * (earlier - rule.free + 1));

test('DEFAULT_RULES has the five kinds with the exact numbers', () => {
  assert.deepEqual(DEFAULT_RULES, {
    chat: { free: 10, windowMs: 600_000, stepMs: 500, maxMs: 8000 },
    money: { free: 3, windowMs: 300_000, stepMs: 2000, maxMs: 8000 },
    write: { free: 8, windowMs: 300_000, stepMs: 500, maxMs: 5000 },
    signup: { free: 2, windowMs: 600_000, stepMs: 2000, maxMs: 8000 },
    challenge: { free: 1, windowMs: 300_000, stepMs: 1500, maxMs: 6000 },
  });
});

test('free hits cost 0, then delays grow by stepMs and stop at maxMs', () => {
  const tables = [
    ...Object.entries(RULES).map(([kind, rule]) => ({ rules: RULES, kind, rule })),
    ...Object.entries(DEFAULT_RULES).map(([kind, rule]) => ({ rules: DEFAULT_RULES, kind, rule })),
  ];
  for (const { rules, kind, rule } of tables) {
    const now = fakeClock();
    const tp = createTarpit({ rules, now });
    const total = rule.free + Math.ceil(rule.maxMs / rule.stepMs) + 30;
    for (let i = 0; i < total; i++) {
      assert.equal(tp.hit(kind, 'bob'), expected(rule, i), `${kind} hit #${i + 1}`);
      now.advance(1);
    }
    assert.equal(tp.hit(kind, 'bob'), rule.maxMs, `${kind} stays at the cap`);
  }
});

test('explicit sequence for a small rule', () => {
  const tp = createTarpit({ rules: RULES, now: fakeClock() });
  const got = Array.from({ length: 8 }, () => tp.hit('a', 'k'));
  assert.deepEqual(got, [0, 0, 100, 200, 300, 350, 350, 350]);
});

test('hits older than windowMs no longer count', () => {
  const cases = [
    // [gaps before each hit], expected delays
    { gaps: [0, 0, 0, 1000], want: [0, 0, 100, 0] }, // everything expired
    { gaps: [0, 0, 0, 999], want: [0, 0, 100, 200] }, // nothing expired yet
    { gaps: [0, 600, 0, 500, 0], want: [0, 0, 100, 100, 200] }, // only the first expired
    { gaps: [0, 0, 0, 0, 0, 0, 5000, 0, 0], want: [0, 0, 100, 200, 300, 350, 0, 0, 100] },
  ];
  for (const { gaps, want } of cases) {
    const now = fakeClock();
    const tp = createTarpit({ rules: RULES, now });
    const got = gaps.map((gap) => {
      now.advance(gap);
      return tp.hit('a', 'k');
    });
    assert.deepEqual(got, want, JSON.stringify(gaps));
  }
});

test('the delay decays by itself for a capped key', () => {
  const now = fakeClock();
  const tp = createTarpit({ rules: RULES, now });
  for (let i = 0; i < 500; i++) tp.hit('a', 'k');
  assert.equal(tp.peek('a', 'k'), 350);
  now.advance(1000);
  assert.equal(tp.peek('a', 'k'), 0);
  assert.equal(tp.size(), 0);
});

test('different keys and different kinds are independent', () => {
  const tp = createTarpit({ rules: RULES, now: fakeClock() });
  for (let i = 0; i < 6; i++) tp.hit('a', 'alice');
  assert.equal(tp.peek('a', 'alice'), 350);
  assert.equal(tp.peek('a', 'bob'), 0);
  assert.equal(tp.hit('a', 'bob'), 0);
  assert.equal(tp.peek('b', 'alice'), 10);
  assert.equal(tp.hit('b', 'alice'), 10);
  assert.equal(tp.hit('b', 'alice'), 20);
  assert.equal(tp.peek('a', 'alice'), 350);
});

test('peek does not record', () => {
  const tp = createTarpit({ rules: RULES, now: fakeClock() });
  for (let i = 0; i < 50; i++) assert.equal(tp.peek('a', 'k'), 0);
  assert.equal(tp.size(), 0);
  tp.hit('a', 'k');
  tp.hit('a', 'k');
  for (let i = 0; i < 50; i++) assert.equal(tp.peek('a', 'k'), 100);
  assert.equal(tp.hit('a', 'k'), 100);
  assert.equal(tp.peek('a', 'k'), 200);
});

test('penalize adds once, is consumed by the next hit and respects the cap', () => {
  const cases = [
    { before: 0, ms: 120, want: 120, next: 0 }, // on a free hit
    { before: 2, ms: 120, want: 220, next: 200 }, // on top of the progressive delay
    { before: 0, ms: 99_999, want: 350, next: 0 }, // capped
    { before: 4, ms: 200, want: 350, next: 350 }, // base 300 + 200 capped
  ];
  for (const { before, ms, want, next } of cases) {
    const tp = createTarpit({ rules: RULES, now: fakeClock() });
    for (let i = 0; i < before; i++) tp.hit('a', 'k');
    tp.penalize('a', 'k', ms);
    assert.equal(tp.peek('a', 'k'), want, 'peek sees the pending penalty');
    assert.equal(tp.hit('a', 'k'), want);
    assert.equal(tp.hit('a', 'k'), next, 'penalty was consumed');
  }
});

test('penalties accumulate up to the cap and only touch their own kind and key', () => {
  const tp = createTarpit({ rules: RULES, now: fakeClock() });
  tp.penalize('a', 'k', 100);
  tp.penalize('a', 'k', 100);
  assert.equal(tp.peek('a', 'k'), 200);
  tp.penalize('a', 'k', 1000);
  assert.equal(tp.peek('a', 'k'), 350);
  assert.equal(tp.peek('a', 'other'), 0);
  assert.equal(tp.peek('b', 'k'), 10); // free: 0 -> plain first step, no penalty leaked
  for (const bad of [-5, 0, NaN, Infinity, '100', null, undefined, {}]) {
    tp.penalize('a', 'clean', bad);
  }
  assert.equal(tp.peek('a', 'clean'), 0);
});

test('unknown kinds return 0 and record nothing', () => {
  const tp = createTarpit({ rules: RULES, now: fakeClock() });
  for (const kind of ['nope', '', 'constructor', '__proto__', 'toString', null, undefined, 42, {}, Symbol('x')]) {
    for (let i = 0; i < 20; i++) assert.equal(tp.hit(kind, 'k'), 0);
    assert.equal(tp.peek(kind, 'k'), 0);
    assert.doesNotThrow(() => tp.penalize(kind, 'k', 1000));
  }
  assert.equal(tp.size(), 0);
});

test('odd keys never throw and share the "anonymous" key', () => {
  const tp = createTarpit({ rules: RULES, now: fakeClock() });
  const odd = [undefined, null, '', 0, 42, NaN, {}, [], () => {}, Symbol('s'), 10n, true, Object.create(null)];
  const got = odd.map((key) => tp.hit('a', key));
  assert.deepEqual(got.slice(0, 6), [0, 0, 100, 200, 300, 350]);
  assert.equal(tp.size(), 1);
  assert.equal(tp.peek('a', 'anonymous'), 350);
  assert.doesNotThrow(() => tp.penalize('a', Symbol('s'), 10));
  assert.equal(tp.hit('a', 'x'.repeat(1_000_000)), 0);
  assert.equal(tp.hit('a', 'weird\nkey\u0000'), 0);
});

test('odd options never throw', () => {
  assert.doesNotThrow(() => createTarpit());
  assert.doesNotThrow(() => createTarpit({}));
  const broken = [
    { rules: null },
    { rules: { a: null, b: 'x', c: { free: -1, windowMs: NaN, stepMs: 'x' } } },
    { maxKeys: 0 },
    { maxKeys: NaN },
    { now: () => NaN },
    { now: () => { throw new Error('clock down'); } },
  ];
  for (const options of broken) {
    const tp = createTarpit(options);
    for (const kind of ['a', 'b', 'c', 'chat']) {
      assert.equal(typeof tp.hit(kind, 'k'), 'number');
      assert.equal(typeof tp.peek(kind, 'k'), 'number');
      assert.doesNotThrow(() => tp.penalize(kind, 'k', 5));
    }
    assert.equal(typeof tp.size(), 'number');
  }
});

test('a flood of distinct keys stays bounded and fast', () => {
  const now = fakeClock();
  const tp = createTarpit({ rules: DEFAULT_RULES, now, maxKeys: 1000 });
  const started = performance.now();
  let peak = 0;
  for (let i = 0; i < 100_000; i++) {
    tp.hit('signup', `attacker-${i}`);
    if (tp.size() > peak) peak = tp.size();
    now.advance(1);
  }
  const elapsed = performance.now() - started;
  assert.ok(peak <= 1000, `peak size ${peak}`);
  assert.ok(tp.size() <= 1000 && tp.size() >= 900, `final size ${tp.size()}`);
  assert.ok(elapsed < 2000, `took ${elapsed.toFixed(0)} ms`);
});

test('eviction drops the least recently used keys first', () => {
  const tp = createTarpit({ rules: RULES, now: fakeClock(), maxKeys: 10 });
  for (let i = 0; i < 10; i++) tp.hit('a', `k${i}`);
  tp.hit('a', 'k0'); // k0 becomes the most recently used
  tp.hit('a', 'new'); // 11 keys -> down to 9: k1 and k2 go
  assert.equal(tp.size(), 9);
  assert.equal(tp.peek('a', 'k0'), 100); // still remembers its 2 hits
  tp.hit('a', 'k1');
  assert.equal(tp.peek('a', 'k1'), 0); // forgotten: only this one hit is known
});

test('one key hammered a million times keeps a bounded history', () => {
  const now = fakeClock();
  const tp = createTarpit({ rules: DEFAULT_RULES, now });
  const started = performance.now();
  for (let i = 0; i < 1_000_000; i++) tp.hit('chat', 'bot');
  assert.ok(performance.now() - started < 2000);
  assert.equal(tp.size(), 1);
  assert.equal(tp.peek('chat', 'bot'), 8000);
  now.advance(DEFAULT_RULES.chat.windowMs);
  assert.equal(tp.hit('chat', 'bot'), 0);
});

test('a normal user never waits with DEFAULT_RULES', () => {
  const now = fakeClock();
  const tp = createTarpit({ now });
  const session = [
    ['signup', 'sess-1'],
    ['chat', 'sess-1'],
    ['write', 'alice'],
    ['money', 'alice'],
    ['chat', 'sess-1'],
    ['write', 'alice'],
    ['money', 'alice'],
    ['chat', 'sess-1'],
    ['write', 'alice'],
  ];
  for (const pace of [0, 50, 20_000]) {
    const fresh = createTarpit({ now });
    for (const [kind, key] of session) {
      assert.equal(fresh.peek(kind, key), 0);
      assert.equal(fresh.hit(kind, key), 0, `${kind} at pace ${pace}`);
      now.advance(pace);
    }
  }
  assert.equal(tp.size(), 0);
});

test('sleep resolves', async () => {
  assert.equal(await sleep(0), undefined);
});
