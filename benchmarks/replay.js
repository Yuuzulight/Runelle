'use strict';
const assert = require('node:assert/strict');
const {createRunner} = require('./runelle/index.js');
const source = require('node:fs').readFileSync(__dirname + '/example.runelle', 'utf8');

async function replay(seed) {
  const payload = 'x'.repeat(seed % 62) + '\u20ac';
  let calls = 0;
  let release;
  const runner = createRunner({
    authorize: op => op === 'read',
    note: {read() {
      calls++;
      if (calls === 1) return new Promise(resolve => { release = resolve; });
      return payload;
    }}
  });
  const ctl = new AbortController();
  const pending = runner.run(source, {signal: ctl.signal});
  ctl.abort();
  ctl.abort();
  const out = await pending;
  assert.equal(out.error.code, 'Cancelled');
  assert.equal((await runner.run(source)).error.code, 'Unavailable');
  assert.equal(calls, 1);
  release('late');
  await out.drained;
  assert.equal(out.stats.charged, 0);
  for (const delta of [-1, 0]) {
    const n = Buffer.byteLength(payload) + delta;
    const result = await runner.run(source.replaceAll('64B', n + 'B'));
    await result.drained;
    assert.equal(result.stats.charged, 0);
    assert.equal(result.stats.peak, n);
    if (delta) assert.equal(result.error.code, 'Limit');
    else assert.equal(result.value, payload);
  }
  assert.equal(calls, 3);
}
const workflow = source
  .replace('input:', 'p: Host.Read<Snapshot>, c: Host.Transform<Compare>, q: Host.Notify<Completion>, input:')
  .replace('calls = 1, tokens = 0', 'calls = 4, tokens = 2')
  .replace('return Ok(move greeting)', `
    let s = await p.snapshot(max = 4B)?
    let x = await c.compare(&s, &greeting, max = 2tok)?
    drop s
    await q.cue(Completion)?
    return Ok(move x)`);

async function interrupt(stage) {
  let block, entered;
  const trace = [];
  function step(name, value) {
    trace.push(name);
    if (name !== stage || !block) return value;
    entered.resolve();
    return block.promise;
  }
  const runner = createRunner({
    authorize: () => true,
    note: {read: () => step('read', 'b')},
    page: {snapshot: () => step('snapshot', 'a')},
    compareDouble: (a, b) => step('compare', {text: a + b, tokens: 2}),
    completion: () => step('cue', true),
  });
  const steps = ['read', 'snapshot', 'compare', 'cue'];
  for (let i = 0; i < 4; i++) {
    trace.length = 0;
    block = Promise.withResolvers();
    entered = Promise.withResolvers();
    const ctl = new AbortController();
    const pending = runner.run(workflow, {signal: ctl.signal});
    await entered.promise;
    ctl.abort();
    const out = await pending;
    assert.equal(out.error.code, 'Cancelled');
    assert.equal((await runner.run(workflow)).error.code, 'Unavailable');
    if (i % 2) block.reject(Error('late'));
    else block.resolve(stage === 'cue' ? true : {text: 'ab', tokens: 2});
    await out.drained;
    assert.equal(out.stats.charged, 0);
    assert.equal(require('node:events').getEventListeners(ctl.signal, 'abort').length, 0);
    assert.deepEqual(trace, steps.slice(0, steps.indexOf(stage) + 1));
    block = null;
    trace.length = 0;
    const retry = await runner.run(workflow);
    await retry.drained;
    assert.equal(retry.value, 'ab');
    assert.equal(retry.stats.charged, 0);
    assert.deepEqual(trace, steps);
  }
}

(async () => {
  let ticks = 0, reads = 0;
  const {signal} = new AbortController();
  const setup = createRunner({
    now() { if (++ticks === 2) throw Error('clock'); return 0; },
    authorize: () => true, note: {read() { reads++; return 'ok'; }},
  });
  for (const expected of ['Engine', 'ok']) {
    const out = await setup.run(source, {signal});
    await out.drained;
    assert.equal(out.error?.code ?? out.value, expected);
    const count = expected === 'Engine' ? 0 : 1;
    assert.deepEqual(out.stats, {calls: count, peak: count * 64, charged: 0});
    assert.equal(reads, count);
    assert.equal(require('node:events').getEventListeners(signal, 'abort').length, 0);
  }
  for (const stage of ['compare', 'cue']) await interrupt(stage);
  for (const [read, code] of [
    [() => { throw Error('hidden'); }, 'Engine'],
    [() => 42, 'Protocol'],
  ]) {
    const out = await createRunner({authorize: () => true, note: {read}}).run(source);
    await out.drained;
    assert.equal(out.error.code, code);
    assert.equal(out.stats.charged, 0);
  }
  for (const seed of [0, 17, 61, 0, 17, 61]) await replay(seed);
  console.log('PASS');
})().catch(err => { console.error(err); process.exitCode = 1; });
