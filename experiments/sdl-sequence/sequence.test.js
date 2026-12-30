'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { sequence } = require('./sequence');
const { execute } = require('../sdl-completion/host');

const source = fs.readFileSync(require.resolve('../sdl-completion/notify.runelle'), 'utf8');
const grants = ['--allow-dummy-video', '--allow-dummy-audio', '--allow-synthetic-events'];
const pair = ['--first', ...grants, '--second', '--cancel', ...grants];
const recovery = ['--recover', ...grants];
const success = {status:0, stdout:Buffer.from('1024 1 768 256\n'), stderr:Buffer.alloc(0)};
const cancel = {status:1, stdout:Buffer.alloc(0), stderr:Buffer.from('Cancelled CooperativeCancel calls=1\n')};

test('no work on incomplete, inherited, duplicate or extra authorization', () => {
  const all = [...pair, ...recovery];
  let called = false;
  const cases = all.map((_, index) => all.filter((_, i) => i !== index));
  cases.push([...all, ...recovery], [...pair, '--recover'], [...pair, ...grants],
    [...pair.slice(0, 5), '--deny', ...grants], [...pair.slice(0, 6), ...grants.slice().reverse()]);
  for (const args of cases)
    assert.throws(() => sequence(args, source, () => { called = true; }), /grant|Expected|Unexpected/);
  assert.equal(called, false);
});

test('a pair never schedules recovery implicitly', () => {
  const names = [];
  const results = sequence(pair, source, job => {
    names.push(job.name);
    return job.name === 'first' ? success : cancel;
  });
  assert.deepEqual(names, ['first', 'second']);
  assert.deepEqual(results[1], {job:'second', calls:1, fault:'Cancelled CooperativeCancel'});
});

test('stale output, wrong fault, excess calls or forced stop veto recovery', () => {
  for (const bad of [success, {...cancel, stdout:success.stdout}, {...cancel, signal:'SIGKILL'},
    {...cancel, stderr:Buffer.from('Cancelled Forced calls=1\n')},
    {...cancel, stderr:Buffer.from('Cancelled CooperativeCancel calls=2\n')}]) {
    let launches = 0;
    assert.throws(() => sequence([...pair, ...recovery], source, () => ++launches === 1 ? success : bad),
      /second returned/);
    assert.equal(launches, 2);
  }
  assert.throws(() => sequence(pair, source, () => ({...success, stdout:Buffer.from('1024 1 768 0\n')})),
    /first returned/);
});

test('second job declaration and changed call or memory budgets fail preflight', () => {
  let calls = 0;
  for (const bad of [source + source.replace('job notify', 'job second'),
    source.replace('calls = 2', 'calls = 1'), source.replace('live = 32B', 'live = 64B')])
    assert.throws(() => sequence(pair, bad, () => calls++), /Syntax|Limit|budget/);
  assert.equal(calls, 0);
});

test('independent runner ledgers settle after success, refusal, failure and fresh success', async () => {
  let dispatched = 0;
  for (const [fault, calls, peak] of [[null,2,32], ['Denied',0,0], ['Unavailable',1,0], [null,2,32]]) {
    const out = await execute(source, () => fault !== 'Denied', () => {
      dispatched++;
      return {...success, code:fault ? 8 : 0};
    });
    assert.deepEqual(out.stats, {calls, peak, charged:0});
    if (fault) {
      assert.equal(out.error.code, fault);
      assert.equal(out.value, undefined);
    } else assert.equal(out.value, '1024 1 768 256');
  }
  assert.equal(dispatched, 3);
});
