'use strict';
const assert = require('node:assert/strict');
const {createRunner} = require('./runelle');
const source = require('node:fs').readFileSync('example.runelle', 'utf8');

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
(async () => {
  for (const seed of [0, 17, 61, 0, 17, 61]) await replay(seed);
  console.log('PASS');
})().catch(err => { console.error(err); process.exitCode = 1; });
