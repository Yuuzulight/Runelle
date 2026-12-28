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
  const capped = text.replace('tokens = 2', 'tokens = 512').replace('2tok', '512tok');
  const effects = [];
  const adapters = {
    note: { read: () => { effects.push('read'); return 'abc'; } },
    page: { snapshot: () => { effects.push('snapshot'); return 'a'; } },
    compareDouble: () => { effects.push('compare'); return { text: 'ok', tokens: 512 }; },
    completion: () => { effects.push('cue'); return true; },
    limits: { tokens: 513 },
  };
  for (const denied of ['read', 'snapshot', 'compare', 'cue']) {
    const runner = createRunner({ ...adapters, authorize: op => op !== denied });
    const blocked = await runner.run(capped);
    await blocked.drained;
    assert.equal(blocked.error.code, 'Denied');
    assert.deepEqual(blocked.stats, { calls: 0, peak: 0, charged: 0 });
  }
  const runner = createRunner({ ...adapters, authorize: () => true });
  assert.equal((await runner.run(capped.replaceAll('512', '513'))).error.code, 'Limit');
  assert.equal((await runner.run(capped.replace('Host.Read<Snapshot>', 'Arcana.Read<Folio,Fixture>'))).error.code, 'Denied');
  assert.deepEqual(effects, []);
  assert.equal((await runner.run(capped)).value, 'ok');
  assert.deepEqual(effects, ['read', 'snapshot', 'compare', 'cue']);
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

test('pure moves preserve checked plan, ownership and budgets', async () => {
  const fn = 'fn pass(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x } ';
  const moved = fn + source.replace('return Ok(move greeting)',
    'let a = pass(move greeting) let b = pass(move a) return Ok(move b)');
  assert.deepEqual(check(moved), check(source));
  const out = await createRunner(host).run(moved);
  assert.equal(out.value, 'abc');
  assert.equal(out.stats.calls, 1);
  assert.equal(out.stats.peak, 64);
  assert.throws(() => check(moved.replace('Ok(move b)', 'Ok(move a)')), /OWN02/);
  assert.throws(() => check(moved.replace('return Ok', 'drop b return Ok')), /OWN02/);
  assert.throws(() => check(fn + moved), /Duplicate/);
  assert.throws(() => check(moved.replace('move x', 'move greeting')), /Type/);
  for (const invalid of ['await input.read()', 'pass(move x)', 'move x drop x'])
    assert.throws(() => check(moved.replace('move x', invalid)), /Syntax/);
  assert.throws(() => check(moved.replace('PrivateText', 'Bool')), /Syntax/);
});

const { getEventListeners } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const withCue = source.replace('input:', 'q: Host.Notify<Completion>, input:')
  .replace('calls = 1', 'calls = 2')
  .replace('return', 'await q.cue(Completion)? return');

test('clock failure rolls back subscription and lease before retry', async () => {
  let ticks = 0, reads = 0, cues = 0;
  const { signal } = new AbortController();
  const runner = createRunner({
    ...host,
    now() {
      if (++ticks === 2) throw Error('private clock failure');
      return 0;
    },
    note: { read() { reads++; return 'ok'; } },
    completion() { cues++; return true; },
  });
  const out = await runner.run(withCue, { signal });
  assert.equal(out.error.code, 'Engine');
  await out.drained;
  assert.deepEqual(out.stats, { calls: 0, peak: 0, charged: 0 });
  assert.deepEqual([ticks, reads, cues, getEventListeners(signal, 'abort').length], [2, 0, 0, 0]);
  const retry = await runner.run(withCue, { signal });
  await retry.drained;
  assert.equal(retry.value, 'ok');
  assert.deepEqual(retry.stats, { calls: 2, peak: 64, charged: 0 });
  assert.deepEqual([reads, cues, getEventListeners(signal, 'abort').length], [1, 1, 0]);
});

for (const scenario of ['blocked abort', 'timer', 'completion race']) {
  test(scenario + ' preserves lease and drains exactly once', { timeout: 5000 }, async () => {
    let reads = 0, cues = 0, pending, internal;
    const runner = createRunner({
      ...host,
      // Freeze guard time so only the real timer can expire.
      now: () => 0,
      note: { read({ signal }) {
        reads++;
        internal = signal;
        pending = Promise.withResolvers();
        return pending.promise;
      } },
      completion() { cues++; return true; },
    });
    for (let i = 0; i < 3; i++) {
      const controller = new AbortController();
      const { signal } = controller;
      signal.addEventListener('abort', event => event.stopImmediatePropagation());
      const program = scenario === 'timer' ? withCue.replace('2s', '10ms') : withCue;
      const result = runner.run(program, { signal });
      if (scenario === 'completion race') pending.resolve('too late');
      if (scenario !== 'timer') controller.abort();
      const out = await result;
      assert.equal(out.error.code, scenario === 'timer' ? 'Deadline' : 'Cancelled');
      assert.equal(internal.aborted, true);
      assert.equal(getEventListeners(signal, 'abort').length, 1);
      if (scenario !== 'completion race') {
        let drained = false;
        out.drained.then(() => { drained = true; });
        await nextTurn();
        assert.equal(drained, false);
        assert.deepEqual(out.stats, { calls: 1, peak: 64, charged: 64 });
        assert.equal((await runner.run(withCue)).error.code, 'Unavailable');
        pending.reject(Error('late rejection'));
      }
      await out.drained;
      await nextTurn();
      assert.deepEqual(out.stats, { calls: 1, peak: 64, charged: 0 });
      assert.deepEqual([reads, cues], [2 * i + 1, i]);
      const retry = runner.run(withCue);
      pending.resolve('ok');
      const success = await retry;
      await success.drained;
      assert.equal(success.value, 'ok');
      assert.deepEqual(success.stats, { calls: 2, peak: 64, charged: 0 });
      assert.deepEqual([reads, cues], [2 * i + 2, i + 1]);
    }
  });
}

test('drop after two moves frees exact UTF-8 capacity for a second read', async () => {
  const fn = 'fn pass(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x } ';
  const program = fn + withCue.replaceAll('64B', '3B').replace('calls = 2', 'calls = 3')
    .replace('await q.', 'let a = pass(move greeting) let b = pass(move a) drop b let c = await input.read(max = 3B)? await q.')
    .replace('Ok(move greeting)', 'Ok(move c)');
  let reads = 0, cues = 0;
  const runner = createRunner({ ...host,
    note: { read() { return ++reads % 2 ? '\u20ac' : 'abc'; } },
    completion() { cues++; return true; },
  });
  const out = await runner.run(program);
  await out.drained;
  assert.equal(out.value, 'abc');
  assert.deepEqual(out.stats, { calls: 3, peak: 3, charged: 0 });
  assert.deepEqual([reads, cues], [2, 1]);
  const full = await runner.run(program.replace('drop b', ''));
  await full.drained;
  assert.equal(full.error.code, 'Limit');
  assert.deepEqual(full.stats, { calls: 1, peak: 3, charged: 0 });
  assert.deepEqual([reads, cues], [3, 1]);
});

test('invalid clock before setup, after subscription and after timer rolls back', async () => {
  for (const badTick of [1, 2, 3]) {
    let ticks = 0, reads = 0;
    const { signal } = new AbortController();
    const runner = createRunner({ ...host, now: () => ++ticks === badTick ? NaN : 0,
      note: { read() { reads++; return 'ok'; } } });
    const out = await runner.run(source, { signal });
    assert.equal(out.error.code, 'Engine');
    if (badTick > 1) {
      await out.drained;
      assert.deepEqual(out.stats, { calls: 0, charged: 0, peak: 0 });
    }
    assert.equal(reads, 0);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    assert.equal((await runner.run(source, { signal })).value, 'ok');
    assert.equal(reads, 1);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
  }
});

test('absolute caps apply even with higher host limits', async () => {
  let time = 0, reads = 0, cues = 0;
  const runner = createRunner({ ...host, now: () => time,
    limits: { calls: 17, live: 3 * 2 ** 20, elapsed: 11000 },
    note: { read() { reads++; return 'ok'; } },
    completion() { cues++; return true; } });
  const exact = withCue.replace('calls = 2', 'calls = 16')
    .replace('return', 'await q.cue(Completion)? '.repeat(14) + 'return')
    .replaceAll('64B', '2MiB').padEnd(8192);
  for (const [program, code] of [
    [exact + ' ', 'Source'],
    [exact.replaceAll('2MiB', '3MiB'), 'Limit'],
    [exact.trim().replace('16', '17').replace('return', 'await q.cue(Completion)? return'), 'Limit'],
  ]) assert.equal((await runner.run(program)).error.code, code);
  assert.deepEqual([reads, cues], [0, 0]);
  const out = await runner.run(exact);
  await out.drained;
  assert.equal(out.value, 'ok');
  assert.deepEqual(out.stats, { calls: 16, peak: 2 ** 21, charged: 0 });
  assert.deepEqual([reads, cues], [1, 15]);
  for (const delta of [9999, 10000]) {
    const timed = createRunner({ ...host, now: () => time, limits: { elapsed: 11000 },
      note: { read() { time += delta; return 'ok'; } } });
    const result = await timed.run(source.replace('2s', '11s'));
    await result.drained;
    assert.equal(result.error?.code ?? result.value, delta === 9999 ? 'ok' : 'Deadline');
    assert.equal(result.stats.charged, 0);
  }
});
