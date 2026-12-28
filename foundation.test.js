'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const source = require('node:fs').readFileSync(__dirname + '/example.runelle', 'utf8');
const { createRunner } = require('./runelle');
const { check } = require('./runelle/check');
const host = { authorize: () => true, note: { read: () => 'abc' } };

test('static failures precede policy', async () => {
  let calls = 0;
  const runner = createRunner({ authorize: () => ++calls });
  for (const [from, to, code] of [
    ['64B', '1GB', 'Unit'], ['Text', 'Unknown', 'Grant'],
    ['move greeting', 'move other', 'Type'], ['return', 'drop greeting return', 'OWN02'],
    ['return', 'let b = await input.read(max = 1B)? return', 'Limit'],
  ]) assert.equal((await runner.run(source.replace(from, to))).error.code, code);
  assert.equal(calls, 0);
});

test('authority, revocation, deadline, host caps and sanitized failures', async () => {
  let allowed = true;
  for (const [options, code] of [
    [{ authorize: undefined }, 'Denied'],
    [{ note: { read() { allowed = false; return 'x'; } }, authorize: () => allowed }, 'Denied'],
    [{ limits: { elapsed: 0 } }, 'Deadline'],
    [{ limits: { calls: 0 } }, 'Limit'],
    [{ note: { read() { throw Error('hidden'); } } }, 'Engine'],
  ]) assert.deepEqual((await createRunner({ ...host, ...options }).run(source)).error.code, code);
});

test('UTF-8 reservations and cleanup', async () => {
  const runner = createRunner({ ...host, note: { read: () => '\u20ac' } });
  for (const n of [2, 3]) {
    const out = await runner.run(source.replaceAll('64B', n + 'B'));
    await out.drained;
    assert.equal(out.stats.charged, 0);
    assert.equal(out.stats.peak, n);
    assert.equal(out.error?.code ?? out.value, n === 2 ? 'Limit' : '\u20ac');
  }
});

test('cancellation retains lease until late completion', async () => {
  let resolve;
  const runner = createRunner({ ...host, note: { read: () => new Promise(r => { resolve = r; }) } });
  const controller = new AbortController();
  const pending = runner.run(source, { signal: controller.signal });
  controller.abort();
  controller.abort();
  const out = await pending;
  assert.equal(out.error.code, 'Cancelled');
  assert.equal((await runner.run(source)).error.code, 'Unavailable');
  resolve('late');
  await out.drained;
  assert.equal(out.stats.charged, 0);
  const retry = runner.run(source);
  resolve('ok');
  assert.equal((await retry).value, 'ok');
});

test('typed comparisons, token caps, drops and completion', async () => {
  const text = source.replace('input:', 'p: Host.Read<Snapshot>, c: Host.Transform<Compare>, q: Host.Notify<Completion>, input:')
    .replace('calls = 1, tokens = 0', 'calls = 4, tokens = 2')
    .replace('return Ok(move greeting)', `
      let s = await p.snapshot(max = 4B)?
      let x = await c.compare(&s, &greeting, max = 2tok)?
      drop s
      await q.cue(Completion)?
      return Ok(move x)`);
  assert.throws(() => check(text.replace('&s', '&greeting')), /Type/);
  let cues = 0;
  for (const tokens of [3, 2]) {
    const out = await createRunner({ ...host, page: { snapshot: () => 'a' },
      compareDouble: (a, b) => ({ text: a + b, tokens }),
      completion: () => { cues++; return true; },
    }).run(text);
    assert.equal(out.error?.code ?? out.value, tokens === 3 ? 'Limit' : 'aabc');
  }
  assert.equal(cues, 1);
});
