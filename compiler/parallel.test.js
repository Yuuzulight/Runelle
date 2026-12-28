'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRunner } = require('../runelle');
const { emitRust } = require('./aot');
const source = require('node:fs').readFileSync(__dirname + '/parallel.runelle', 'utf8');

test('reject conflicting children and overcommit before dispatch', async () => {
  let checks = 0;
  const runner = createRunner({ authorize() { checks++; return true; } });
  for (const [from, to, code] of [
    ['note.read', 'page.snapshot', 'Conflict'],
    ['await note.read(max = 16B)?', 'pass(move snapshot)', 'Conflict'],
    ['live = 64B', 'live = 31B', 'Limit'],
    ['calls = 4', 'calls = 3', 'Limit'],
    ['drop moved', 'drop prior', 'OWN02'],
  ]) {
    const invalid = source.replace(from, to);
    assert.throws(() => emitRust(invalid), { message: code });
    assert.equal((await runner.run(invalid)).error.code, code);
  }
  assert.equal(checks, 0);
});

test('parallel abort holds both reservations until both children acknowledge', async () => {
  const events = [];
  const parent = new AbortController();
  parent.signal.addEventListener('abort', event => event.stopImmediatePropagation());
  const children = [];
  function read({ signal }) {
    const child = Promise.withResolvers();
    children.push(child);
    signal.addEventListener('abort', () => events.push('abort'));
    return child.promise;
  }
  const runner = createRunner({
    authorize: () => true, page: { snapshot: read }, note: { read },
    compareDouble() { events.push('compare'); },
    completion() { events.push('cue'); },
  });
  const result = runner.run(source, { signal: parent.signal });
  parent.abort();
  const out = await result;
  assert.equal(out.error.code, 'Cancelled');
  children[0].reject(Error('late'));
  await require('node:timers/promises').setImmediate();
  assert.deepEqual(out.stats, { calls: 2, peak: 32, charged: 32 });
  assert.equal((await runner.run(source)).error.code, 'Unavailable');
  children[1].resolve('late');
  await out.drained;
  assert.deepEqual(events, ['abort', 'abort']);
  assert.deepEqual(out.stats, { calls: 2, peak: 32, charged: 0 });
});
