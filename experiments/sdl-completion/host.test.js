'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { execute } = require('./host');
const file = path.join(__dirname, 'notify.runelle');
const source = fs.readFileSync(file, 'utf8');
const ok = {code:0, stdout:Buffer.from('1024 1 768 256\n'), stderr:Buffer.alloc(0)};

test('stock CLI checks the source but does not grant the notification', () => {
  const cli = path.join(__dirname, '../../cli.js');
  const run = mode => spawnSync(process.execPath, [cli, mode, file], {encoding:'utf8', timeout:5000});
  const checked = run('check');
  assert.equal(checked.status, 0);
  assert.equal(checked.stdout, 'OK\n');
  const denied = run('run');
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /Denied/);
});

test('no subset of the three host grants enables the native launcher', () => {
  const grants = ['--allow-dummy-video', '--allow-dummy-audio', '--allow-synthetic-events'];
  const bad = Array.from({length:7}, (_, mask) => grants.filter((_, i) => mask & (1 << i)));
  bad.push([...grants, 'extra'], ['--verify-failures'], [grants[0], grants[0], grants[2]]);
  for (const args of bad) {
    const result = spawnSync(process.execPath, [require.resolve('./run'), ...args],
      {encoding:'utf8', timeout:5000});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Requires dummy video, dummy audio and synthetic events/);
  }
});

test('both grants must survive dispatch, and a repeated cue never starts', async () => {
  let calls = 0;
  const notify = () => { calls++; return ok; };
  for (const denied of ['cue', 'read']) {
    const out = await execute(source, op => op !== denied, notify);
    assert.equal(out.error.code, 'Denied');
  }
  const twice = source.replace('calls = 2', 'calls = 3')
    .replace('  let summary', '  await window.cue(Completion)?\n  let summary');
  await assert.rejects(execute(twice, () => true, notify), /Denied/);
  assert.equal(calls, 0);
  const revoked = await execute(source, () => calls === 0, notify);
  assert.equal(revoked.error.code, 'Denied');
  assert.equal(revoked.value, undefined);
  assert.equal(calls, 1);
});

test('only exact clean output is released as a receipt', async () => {
  for (const bad of [{...ok, stdout:Buffer.from('1024 1 768 0\n')},
    {...ok, stderr:Buffer.from('warning')}, {...ok, code:7}]) {
    const out = await execute(source, () => true, () => bad);
    assert.equal(out.error.code, bad.code ? 'Unavailable' : 'Protocol');
    assert.equal(out.stats.calls, 1);
    assert.equal(out.value, undefined);
  }
  const out = await execute(source, () => true, () => ok);
  assert.equal(out.value, '1024 1 768 256');
  assert.deepEqual(out.stats, {calls:2, peak:32, charged:0});
});

test('cancelled execution waits for the adapter to settle before returning', async () => {
  const controller = new AbortController();
  let finished = false;
  const out = await execute(source, () => true, async signal => {
    controller.abort();
    assert.equal(signal.aborted, true);
    await new Promise(resolve => setImmediate(resolve));
    finished = true;
    return ok;
  }, controller.signal);
  assert.equal(finished, true);
  assert.equal(out.error.code, 'Cancelled');
  assert.equal(out.value, undefined);
});
