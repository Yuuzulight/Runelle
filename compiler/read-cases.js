'use strict';

const assert = require('node:assert/strict');
const { createRunner } = require('../runelle');

const modes = ['snapshot', 'read'].flatMap(op => ['invalid', 'overflow'].flatMap(kind =>
  ['now', 'later'].map(when => [op, kind, when].join('-'))));

function reverseReads(source) {
  return source.replace(/( +let snapshot = [^\r\n]+)(\r?\n)( +let prior = [^\r\n]+)/, '$3$2$1');
}

async function verifyRead(source, reversed, mode) {
  const [bad, kind, when] = mode.split('-');
  const order = reversed ? ['read', 'snapshot'] : ['snapshot', 'read'];
  const startsBoth = when === 'later' || bad === order[1];
  const expected = startsBoth ? order : [bad];
  const calls = [];
  let fail, acknowledge, signals = 0, reuse = false;
  function adapter(op) {
    return ({ signal }) => {
      calls.push(op);
      if (reuse) return op;
      if (op !== bad) return new Promise((_, reject) => {
        signal.addEventListener('abort', () => signals++);
        acknowledge = () => reject(Error('late'));
      });
      const value = kind === 'invalid' ? false : 'x'.repeat(17);
      if (when === 'now') return value;
      return new Promise(resolve => { fail = () => resolve(value); });
    };
  }
  const host = createRunner({
    authorize: () => true,
    page: { snapshot: adapter('snapshot') },
    note: { read: adapter('read') },
    compareDouble() { calls.push('compare'); return { text: 'answer', tokens: 1 }; },
    completion() { calls.push('cue'); return true; },
  });
  const pending = host.run(source);
  assert.deepEqual(calls, expected);
  if (fail) fail();
  const result = await pending;
  assert.equal(result.error.code, kind === 'invalid' ? 'Protocol' : 'Limit');
  assert.equal(result.value, undefined);
  assert.equal(result.stats.calls, expected.length);
  assert.equal(signals, Number(startsBoth));
  if (startsBoth) {
    assert.equal(result.stats.charged, 32);
    assert.equal((await host.run(source)).error.code, 'Unavailable');
    acknowledge();
  }
  await result.drained;
  assert.equal(result.stats.charged, 0);
  assert.deepEqual(calls, expected);
  reuse = true;
  const retried = await host.run(source);
  assert.equal(retried.value, 'answer');
  assert.deepEqual(calls, [...expected, ...order, 'compare', 'cue']);
  assert.equal(retried.stats.charged, 0);
  return [mode, expected.join(','), result.error.code].join(':');
}

module.exports = { modes, reverseReads, verifyRead };
