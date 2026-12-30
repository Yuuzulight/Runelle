'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { runResult } = require('../../runelle/pure');
const { prepare, encode, reference } = require('./frame');
const source = fs.readFileSync(require.resolve('./tile.runelle'), 'utf8');
const grants = ['--allow-dummy-video', '--allow-frame',
  'f7eff23014083332aee835f6d73a61d64e464841433cdb466608270d0af98892'];
const expected = '4c4546b5121fb787c643b385fedc4d29c4e9b8d342460b5dd7cb46525ec20306';
const frame = runResult(source, undefined, 'Frame');

// Independently specified rows, including the background at transparent pixels.
function golden() {
  const rgb = Buffer.alloc(9216, Buffer.from('0d1725', 'hex'));
  const rows = ['ff000000ff000000ff0d1725', '0102031163c90d1725ff8040', '000000ffffff55aa3307090b'];
  rows.forEach((row, i) => Buffer.from(row, 'hex').copy(rgb, 4314 + 192*i));
  return rgb;
}

test('actual detached tile, RDV2 bytes, independent RGB rows and checked digest', async () => {
  assert.deepEqual(reference(frame.pixels), golden());
  const dispatch = prepare(grants, async packet => {
    assert.equal(packet.length, 65);
    assert.equal(packet.subarray(0, 17).toString('hex'), '524456320101000040300d17251e160403');
    assert.equal(packet.subarray(17).toString('hex'),
      'ff0000ff00ff00ff0000ffffffffff00010203ff1163c9ff00000000ff8040ff000000ffffffffff55aa33ff07090bff');
    return golden();
  });
  assert.equal(await dispatch(new AbortController()), expected);
  await assert.rejects(dispatch(new AbortController()), /Denied/);
});

test('wrong schema, lengths, channel ranges and unsupported alpha fail before encoding', () => {
  for (const bad of [
    source.replace('Frame(4,3', 'Frame(3,4'),
    source.replace('.push(Pixel(7,9,11,255))', ''),
    source.replace('red:Int', 'r:Int'),
    source.replace('7,9,11,255','-1,9,11,255'),
    source.replace('7,9,11,255','7,256,11,255'),
    source.replace('7,9,11,255','7,9,11,128'),
  ]) assert.throws(() => encode(runResult(bad, undefined, 'Frame')), /Frame /);
  assert.throws(() => runResult(source.replace('Pixels()', 'Pixels().push(Pixel(1,2,3,255))'),
    undefined, 'Frame'));
});

test('wrong grant, frame, or extra input never starts a job', () => {
  for (const args of [[], grants.slice(0,2), grants.with(0,'--allow-dummy-audio'),
    grants.with(2,expected), [...grants,'file']]) assert.throws(() => prepare(args), /Denied/);
});

test('truncated, oversized and altered pixels fail with no retry', async () => {
  for (const offset of [-1,9216,0,4314,4323,9215]) {
    const rgb = golden();
    let calls = 0;
    const dispatch = prepare(grants, async () => {
      calls++;
      if (offset === -1) return rgb.subarray(1);
      if (offset === rgb.length) return Buffer.concat([rgb,Buffer.of(0)]);
      rgb[offset] ^= 1;
      return rgb;
    });
    await assert.rejects(dispatch(new AbortController()), /Protocol/);
    await assert.rejects(dispatch(new AbortController()), /Denied/);
    assert.equal(calls, 1);
  }
});

test('stock CLI checks the job and refuses its effect', () => {
  for (const mode of ['check','run']) {
    const out = spawnSync(process.execPath, [require.resolve('../../cli'),mode,require.resolve('./render.runelle')],
      {encoding:'utf8', timeout:5000});
    assert.equal(out.status, mode === 'check' ? 0 : 1);
    assert.equal(out.stdout + out.stderr, mode === 'check' ? 'OK\n' : 'Denied\n');
  }
});
