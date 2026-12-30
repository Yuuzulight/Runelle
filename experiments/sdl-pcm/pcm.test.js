'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runResult } = require('../../runelle/pure');
const { prepare, encode } = require('./pcm');
const source = fs.readFileSync(require.resolve('./probes.runelle'), 'utf8');
const expected = '6cd86456a298b230ebe2f2059771b2647700200d20e243676edf7471fa42e30c';
const grant = ['--allow-dummy-audio', '--allow-pcm', expected];

// Independent channel lists and arithmetic splitting, without writeInt16LE.
function reference() {
  const left = [-32768,0,1,0x1234,-257,255,32767,0];
  const right = [32767,-1,0,-0x1234,256,-256,-32768,0];
  const raw = [];
  for (let i = 0; i < 8; i++)
    for (const n of [left[i],right[i]]) raw.push(n & 255, (n >> 8) & 255);
  return Buffer.from(raw);
}

test('typed source agrees with independent interleaving and a single checked receipt', async () => {
  assert.deepEqual(encode(runResult(source, undefined, 'Pcm')), reference());
  let calls = 0;
  const dispatch = prepare(grant, async packet => {
    calls++;
    assert.equal(packet.length, 44);
    assert.equal(packet.subarray(0,12).toString('hex'), '52504331401f021001010800');
    assert.deepEqual(packet.subarray(12), reference());
    return reference();
  });
  assert.equal(await dispatch(new AbortController()), expected);
  await assert.rejects(dispatch(new AbortController()), /Denied/);
  assert.equal(calls, 1);
});

test('wrong format, lengths, sample domain and same-size substitutions are refused', () => {
  for (const [before, after, reason] of [
    ['8000','16000',/format/], [',2,16',',1,16',/format/], [',16,true',',8,true',/format/],
    ['true,true','false,true',/format/], ['true,true','true,false',/format/],
    ['left:Int','other:Int',/schema/], ['.push(Stereo(0,0))','',/length/],
    ['-32768','-32769',/range/], ['32767','32768',/range/],
    ['4660,-4660','-4660,4660',/fixture/], ['-257','-258',/fixture/],
  ]) assert.throws(() => encode(runResult(source.replace(before,after), undefined,'Pcm')), reason);
  assert.throws(() => runResult(source.replace('Frames()', 'Frames().push(Stereo(0,0))'), undefined, 'Pcm'));
});

test('no changed, missing or extra reply bytes and no retries', async () => {
  const changed = reference();
  changed[31] ^= 1;
  for (const echo of [changed, reference().subarray(1), Buffer.concat([reference(),Buffer.of(0)]), null]) {
    const dispatch = prepare(grant, async () => echo);
    await assert.rejects(dispatch(new AbortController()), /Protocol/);
    await assert.rejects(dispatch(new AbortController()), /Denied/);
  }
});

test('cancellation waits for adapter settlement, skips receipt and spends the job', async () => {
  let closed = false;
  const dispatch = prepare(grant, async (packet, mode, signal, controller) => {
    controller.abort();
    assert.ok(signal.aborted);
    await new Promise(resolve => setImmediate(resolve));
    closed = true;
    return reference();
  });
  await assert.rejects(dispatch(new AbortController()), /Cancelled/);
  assert.equal(closed, true);
  await assert.rejects(dispatch(new AbortController()), /Denied/);
});

test('unauthorized preflight, stock checker and stock denial', () => {
  for (const args of [[], grant.slice(0,2), grant.with(0,'--allow-dummy-video'),
    grant.with(2,'0'.repeat(64)), [...grant,'file']]) assert.throws(() => prepare(args), /Denied/);
  const invoke = args => spawnSync(process.execPath, args,
    {encoding:'utf8', timeout:5000, cwd:path.resolve(__dirname, '../..')});
  const file = require.resolve('./submit.runelle');
  const checked = invoke([require.resolve('../../cli'),'check',file]);
  assert.equal(checked.status, 0);
  assert.equal(checked.stdout, 'OK\n');
  const refused = invoke([require.resolve('../../cli'),'run',file]);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, 'Denied\n');
  if (process.platform === 'linux' && process.arch === 'x64') {
    const bad = invoke(['--permission','--allow-fs-read=.',require.resolve('./run'), ...grant.with(2,'wrong')]);
    assert.equal(bad.status, 1);
    assert.equal(bad.stderr, 'Denied\n');
  }
});
