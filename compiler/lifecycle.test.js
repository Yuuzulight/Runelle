'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { createRunner } = require('../runelle');

const source = `job lifecycle(page: Host.Read<Snapshot>, view: Host.Notify<Completion>)
 -> Result<Owned<PrivateText>, Fault>
 limit { elapsed = 2s, live = 8B, calls = 2, tokens = 0 } {
 let first = await page.snapshot(max = 8B)?
 await view.cue(Completion)?
 return Ok(move first)
}`;

function fixture(now) {
  const counts = { calls: 0, cues: 0, cancellations: 0 };
  const pending = [];
  const host = createRunner({
    now, authorize: () => true,
    page: { snapshot({ signal }) {
      counts.calls++;
      signal.addEventListener('abort', () => counts.cancellations++);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    } },
    completion() { counts.cues++; return true; },
  });
  return { host, counts, pending };
}

test('earlier stopImmediatePropagation cannot strand a pending grant', async () => {
  const { host, pending, counts } = fixture();
  const parent = new AbortController();
  parent.signal.addEventListener('abort', event => event.stopImmediatePropagation());
  const result = host.run(source, { signal: parent.signal });
  parent.abort();
  const observed = counts.cancellations;
  pending[0].reject(Error('late'));
  const outcome = await result;
  await outcome.drained;
  assert.equal(observed, 1);
  assert.equal(outcome.error.code, 'Cancelled');
  assert.equal(outcome.stats.charged, 0);
  assert.equal(getEventListeners(parent.signal, 'abort').length, 1);
  assert.deepEqual(counts, { calls: 1, cues: 0, cancellations: 1 });
});

test('clock failure during setup releases the runner before retry', async () => {
  let ticks = 0;
  const { host, pending, counts } = fixture(() => {
    if (++ticks === 2) throw Error('private setup failure');
    return 0;
  });
  const parent = new AbortController();
  const failed = await host.run(source, { signal: parent.signal });
  assert.equal(failed.error.code, 'Engine');
  assert.equal(counts.calls, 0);
  assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
  const retry = host.run(source, { signal: parent.signal });
  pending[0].resolve('ok');
  assert.equal((await retry).value, 'ok');
  assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
  assert.deepEqual(counts, { calls: 1, cues: 1, cancellations: 0 });
});

test('real deadlines retain pending charges through late rejection and allow reuse',
  { timeout: 3000 }, async () => {
    const { host, pending, counts } = fixture();
    for (let i = 0; i < 3; i++) {
      const parent = new AbortController();
      const outcome = await host.run(source.replace('2s', '30ms'), { signal: parent.signal });
      assert.equal(outcome.error.code, 'Deadline');
      assert.equal(outcome.stats.charged, 8);
      assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
      assert.equal((await host.run(source)).error.code, 'Unavailable');
      pending[i].reject(Error('late'));
      await outcome.drained;
      assert.equal(outcome.stats.charged, 0);
      assert.deepEqual(counts, { calls: i + 1, cues: 0, cancellations: i + 1 });
    }
    const retry = host.run(source);
    pending[3].resolve('ok');
    assert.equal((await retry).value, 'ok');
    assert.deepEqual(counts, { calls: 4, cues: 1, cancellations: 3 });
  });

test('cancellation before a queued fulfillment wins, after delivery has no effect', async () => {
  const { host, pending, counts } = fixture();
  for (const i of [0, 1]) {
    const parent = new AbortController();
    const result = host.run(source, { signal: parent.signal });
    pending[i].resolve('ok');
    if (!i) parent.abort();
    const outcome = await result;
    parent.abort();
    await outcome.drained;
    assert.equal(outcome.stats.charged, 0);
    if (!i) assert.equal(outcome.error.code, 'Cancelled');
    else assert.equal(outcome.value, 'ok');
  }
  assert.deepEqual(counts, { calls: 2, cues: 1, cancellations: 1 });
});

test('drop a compacted slot and reuse its full byte budget before move', async () => {
  const job = source.replace('calls = 2', 'calls = 4').replace('max = 8B)?', `max = 4B)?
    let second = await page.snapshot(max = 4B)?
    drop first
    drop second
    let third = await page.snapshot(max = 8B)?`).replace('move first', 'move third');
  let calls = 0, cues = 0;
  const host = createRunner({ authorize: () => true,
    page: { snapshot({ maxBytes }) { calls++; return 'a'.repeat(maxBytes); } },
    completion() { cues++; return true; } });
  const failed = await host.run(job.replace('drop second', ''));
  assert.equal(failed.error.code, 'Limit');
  assert.equal(failed.stats.charged, 0);
  assert.deepEqual([calls, cues], [2, 0]);
  const success = await host.run(job);
  assert.equal(success.value, 'aaaaaaaa');
  assert.deepEqual(success.stats, { calls: 4, peak: 8, charged: 0 });
  assert.deepEqual([calls, cues], [5, 1]);
});
