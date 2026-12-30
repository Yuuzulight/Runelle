'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { encodePcm16Wav: encode, decodePcm16Wav: decode, encodeWav, decodeWav,
  PCM16_FORMATS, WavFault } = require('./index');

const profiles = [
  ['8000-mono', 8000, 1, 1024],
  ['44100-mono', 44100, 1, 8192],
  ['44100-stereo', 44100, 2, 8192],
  ['48000-mono', 48000, 1, 8192],
  ['48000-stereo', 48000, 2, 8192],
];

function fault(fn, code) {
  assert.throws(fn, e => e instanceof WavFault && e.code === code);
}

test('independent header fields and interleaved frame order across five profiles', () => {
  assert.ok(Object.isFrozen(PCM16_FORMATS) && PCM16_FORMATS.every(Object.isFrozen));
  assert.deepEqual(PCM16_FORMATS.map(f => f.profile), profiles.map(p => p[0]));
  for (const [profile, sampleRate, channels, limit] of profiles) {
    for (const frames of [1, sampleRate / 100, limit - 1, limit]) {
      const values = Array.from({length: frames * channels}, (_, i) => ((i * 997) % 65536) - 32768);
      const wav = encode(profile, values);
      const stride = 2 * channels;
      assert.equal(wav.length, 44 + stride * frames);
      assert.equal(wav.readUInt32LE(4), wav.length - 8);
      assert.equal(wav.readUInt16LE(22), channels);
      assert.equal(wav.readUInt32LE(24), sampleRate);
      assert.equal(wav.readUInt32LE(28), sampleRate * stride);
      assert.equal(wav.readUInt16LE(32), stride);
      assert.equal(wav.readUInt32LE(40), stride * frames);
      values.forEach((x, i) => assert.equal(wav.readInt16LE(44 + 2 * i), x));
      const block = decode(wav);
      assert.deepEqual(block, {profile, sampleRate, channels, frames, samples: values});
      assert.ok(Object.isFrozen(block) && Object.isFrozen(block.samples));
      assert.deepEqual(encode(block.profile, block.samples), wav);
      if (sampleRate === 8000) assert.deepEqual(encodeWav(values), wav);
      else fault(() => decodeWav(wav), wav.length > 2092 ? 'ByteLimit' : 'UnsupportedFormat');
    }
    fault(() => encode(profile, Array((limit + 1) * channels)), 'SampleLimit');
    const tooLong = Buffer.concat([encode(profile, Array(limit * channels).fill(0)), Buffer.alloc(2 * channels)]);
    tooLong.writeUInt32LE(tooLong.length - 8, 4);
    tooLong.writeUInt32LE(tooLong.length - 44, 40);
    fault(() => decode(tooLong), 'ByteLimit');
  }
});

test('reject noncanonical metadata, partial frames, truncated data and extra chunks', () => {
  const name = '48000-stereo';
  const good = encode(name, [-32768, 32767, -1, 0]);
  for (const key of ['8000-stereo', '96000-mono', 48000, null, {}, new String(name)]) {
    fault(() => encode(key, []), 'UnsupportedFormat');
  }
  fault(() => encode(name, [1]), 'DataSize');
  fault(() => encode(name, [0, 32768]), 'InvalidSample');
  for (const [offset, value, width] of [[16,18,4],[20,3,2],[22,0,2],[22,3,2],[22,65535,2],
    [24,0xffffffff,4],[24,44100,4],[28,96000,4],[32,2,2],[34,24,2]]) {
    const data = Buffer.from(good);
    data.writeUIntLE(value, offset, width);
    fault(() => decode(data), 'UnsupportedFormat');
  }
  const unsupported = Buffer.from(good);
  unsupported.writeUInt32LE(8000, 24);
  unsupported.writeUInt32LE(32000, 28);
  fault(() => decode(unsupported), 'UnsupportedFormat');
  for (let n = 0; n < good.length; n++) {
    fault(() => decode(good.subarray(0, n)), n < 44 ? 'TruncatedHeader' : 'RiffSize');
  }
  const partial = Buffer.from(good.subarray(0, 50));
  partial.writeUInt32LE(42, 4);
  partial.writeUInt32LE(6, 40);
  fault(() => decode(partial), 'DataSize');
  for (const trailing of [Buffer.alloc(4), Buffer.from('data\0\0\0\0'), Buffer.from('LIST\0\0\0\0')]) {
    const copy = Buffer.concat([good, trailing]);
    fault(() => decode(copy), 'RiffSize');
    copy.writeUInt32LE(copy.length - 8, 4);
    fault(() => decode(copy), 'DataSize');
  }
});

test('profile CLI requires the named format on both pipes and never emits partial refusals', () => {
  function pipe(args, input, code) {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), ...args],
      {input, timeout: 5000, maxBuffer: 65536});
    assert.ifError(r.error);
    assert.equal(r.status, code ? 1 : 0, r.stderr.toString());
    assert.equal(r.stderr.toString().trim(), code || '');
    if (code) assert.equal(r.stdout.length, 0);
    return r.stdout;
  }
  const raw = Buffer.from('0080ff7f0000ffff', 'hex');
  for (const [name, rate] of profiles) {
    const wav = pipe(['encode-pcm16', name], raw);
    assert.deepEqual(wav, encode(name, [-32768, 32767, 0, -1]));
    assert.deepEqual(pipe(['decode-pcm16', name], wav), raw);
    if (rate !== 8000) pipe(['decode'], wav, 'UnsupportedFormat');
  }
  pipe(['decode-pcm16', '44100-stereo'], encode('48000-stereo', [1, 2]), 'UnsupportedFormat');
  pipe(['encode-pcm16', '48000-stereo'], raw.subarray(0, 6), 'DataSize');
  pipe(['encode-pcm16', '48000-stereo'], Buffer.alloc(32769), 'ByteLimit');
  pipe(['decode-pcm16', '48000-stereo'], Buffer.alloc(32813), 'ByteLimit');
  pipe(['encode-pcm16', '8000-stereo'], raw, 'UnsupportedFormat');
});
