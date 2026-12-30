'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { encodeWav, decodeWav, WavFault } = require('./index');

const samples = [-32768, -1, 0, 1, 32767];
const golden = Buffer.from('524946462e00000057415645666d74201000000001000100401f0000803e000002001000646174610a0000000080ffff00000100ff7f', 'hex');
function fault(fn, code) {
  assert.throws(fn, e => e instanceof WavFault && e.code === code);
}

test('canonical PCM16LE bytes, immutable decode and exact replay at every length', () => {
  assert.deepEqual(encodeWav(samples), golden);
  assert.deepEqual(decodeWav(golden), samples);
  let seed = 232;
  for (let n = 1; n <= 1024; n++) {
    const input = Array.from({length: n}, () => {
      seed = seed * 48271 % 2147483647;
      return (seed & 65535) - 32768;
    });
    const bytes = encodeWav(input);
    const result = decodeWav(bytes);
    assert.ok(Object.isFrozen(result));
    assert.deepEqual(result, input);
    assert.deepEqual(encodeWav(result), bytes);
    bytes.fill(0);
    assert.deepEqual(result, input);
  }
});

test('reject every truncation and single header byte change, extensions and bogus lengths', () => {
  const max = encodeWav(Array(1024).fill(1));
  for (let i = 0; i < max.length; i++) {
    fault(() => decodeWav(max.subarray(0, i)), i < 44 ? 'TruncatedHeader' : 'RiffSize');
  }
  for (let i = 0; i < 44; i++) {
    const copy = Buffer.from(golden);
    copy[i] ^= 128;
    assert.throws(() => decodeWav(copy), WavFault);
  }
  for (const n of [0, 1, 9, 11, 18]) {
    const copy = Buffer.alloc(44 + n);
    golden.copy(copy);
    copy.writeUInt32LE(copy.length - 8, 4);
    if (n !== 18) copy.writeUInt32LE(n, 40);
    fault(() => decodeWav(copy), 'DataSize');
  }
  for (const pos of [4, 16, 40]) {
    const copy = Buffer.from(golden);
    copy.writeUInt32LE(0xffffffff, pos);
    fault(() => decodeWav(copy), ({4:'RiffSize', 16:'UnsupportedFormat', 40:'DataSize'})[pos]);
  }
  fault(() => decodeWav(Buffer.alloc(2093)), 'ByteLimit');
  fault(() => encodeWav([]), 'SampleLimit');
  fault(() => encodeWav(Array(1025)), 'SampleLimit');
});

test('reject unsafe inputs without calling accessors or iterators', () => {
  const unexpected = () => assert.fail('unexpected callback');
  for (const v of [-32769, 32768, 0.5, NaN, Infinity, '0', null]) {
    fault(() => encodeWav([v]), 'InvalidSample');
  }
  fault(() => encodeWav(new Array(1)), 'InvalidSample');
  fault(() => encodeWav(Object.defineProperty([], 0, {get:unexpected})), 'InvalidSample');
  fault(() => encodeWav(new Proxy([1], {get:unexpected})), 'SampleType');
  for (const v of [new Uint16Array(1), new Uint8Array(new SharedArrayBuffer(54)),
    new Proxy(golden, {get:unexpected}), null]) fault(() => decodeWav(v), 'InputType');
  const view = Buffer.concat([Buffer.alloc(7), golden, Buffer.alloc(3)]).subarray(7, 7 + golden.length);
  for (const key of ['length', 'buffer', Symbol.iterator]) Object.defineProperty(view, key, {get:unexpected});
  assert.deepEqual(decodeWav(view), samples);
});

function pipe(args, input, refusal) {
  const child = spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), ...args],
    { input, timeout: 5000, maxBuffer: 16384 });
  assert.ifError(child.error);
  assert.equal(child.status, refusal ? 1 : 0, child.stderr.toString());
  assert.equal(child.stderr.toString().trim(), refusal || '');
  if (refusal) assert.equal(child.stdout.length, 0);
  return child.stdout;
}

test('binary CLI refuses malformed and oversize pipes without partial output', () => {
  assert.deepEqual(pipe(['encode'], golden.subarray(44)), golden);
  assert.deepEqual(pipe(['decode'], golden), golden.subarray(44));
  pipe(['encode'], Buffer.alloc(1), 'DataSize');
  pipe(['encode'], Buffer.alloc(2049), 'ByteLimit');
  pipe(['decode'], Buffer.alloc(2093), 'ByteLimit');
  pipe(['decode'], golden.subarray(0, 50), 'RiffSize');
  pipe(['decode', 'filename'], golden, 'Usage: node runtime/wav/cli.js encode|decode');
});

test('one full decoded block runs through the hosted Runelle CLI', () => {
  const data = Buffer.alloc(256);
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const x = i < 5 ? samples[i] : i * 421 - 30000;
    data.writeInt16LE(x, 2 * i);
    sum += x;
  }
  const block = pipe(['decode'], pipe(['encode'], data));
  assert.deepEqual(block, data);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wav-block-'));
  const file = path.join(dir, 'block.pcm');
  try {
    fs.writeFileSync(file, block);
    const child = spawnSync(process.execPath, [path.resolve(__dirname, '../../cli.js'), 'run',
      path.join(__dirname, 'sum-block.runelle'), file], {encoding:'utf8', timeout:5000});
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), String(sum));
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
