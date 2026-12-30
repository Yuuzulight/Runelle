'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const { run, preflight } = require('./run');
const { frame, pcm } = require('./manifest.json');
const video = ['--allow-dummy-video','--allow-frame',frame.payloadSha256];
const audio = ['--allow-dummy-audio','--allow-pcm',pcm.payloadSha256];
const pair = [...video,...audio];
const ok = spec => ({status:0, stdout:Buffer.from(spec.receiptSha256+'\n'), stderr:Buffer.alloc(0)});

test('four source pins, detached records and expected checksums agree', preflight);

test('incomplete, repeated, swapped or surplus permissions start neither job', t => {
  const spawn = t.mock.method(child, 'spawnSync', () => ok(frame));
  const omissions = pair.map((_, i) => pair.filter((_, j) => i !== j));
  for (const args of [...omissions, video, audio, [...video,...video], [...audio,...audio],
    pair.with(2,pcm.payloadSha256), pair.with(5,frame.payloadSha256), [...pair,...video],
    [...pair,'untrusted'], [...video,'--failure',...audio], [...video,'--cancel',...audio,'--cancel']])
    assert.throws(() => run(args), /Denied/);
  assert.equal(spawn.mock.callCount(), 0);
});

test('each child receives only its own grants and emits its own receipt', t => {
  const spawn = t.mock.method(child, 'spawnSync', (_, args) => ok(args[1] === video[0] ? frame : pcm));
  const results = run([...audio,...video]);
  assert.deepEqual(spawn.mock.calls.map(call => call.arguments[1].slice(1)), [audio,video]);
  assert.deepEqual(results, [{job:'pcm',sha256:pcm.receiptSha256},{job:'frame',sha256:frame.receiptSha256}]);
});

test('only the exact requested failure permits the other job to proceed', t => {
  const cancelled = {status:1, stdout:Buffer.alloc(0), stderr:Buffer.from('Cancelled after verified cleanup\n')};
  const args = [...audio,'--cancel',...video];
  let first;
  const spawn = t.mock.method(child, 'spawnSync', (_, flags) => flags[1] === audio[0] ? first : ok(frame));
  for (first of [ok(pcm), {...cancelled, stdout:ok(pcm).stdout}, {...cancelled,signal:'SIGKILL'},
    {...cancelled, stderr:Buffer.from('Native failure or unverified cleanup\n')}]) {
    const before = spawn.mock.callCount();
    assert.throws(() => run(args), /Unverified pcm/);
    assert.equal(spawn.mock.callCount(), before+1);
  }
  first = cancelled;
  assert.deepEqual(run(args), [{job:'pcm',fault:'Cancelled after verified cleanup'},
    {job:'frame',sha256:frame.receiptSha256}]);
  first = ok(frame);
  assert.throws(() => run([...audio,...video]), /Unverified pcm/);
});
