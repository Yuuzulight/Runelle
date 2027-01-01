'use strict';
// Fixed fixtures for the same verify.cpp launch and sentinel checks as score.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const profile = process.argv[2];
assert([3,4].includes(process.argv.length) && (profile === 'f32' || profile === 'f64'));
const narrow = profile === 'f32';
function pinned(ext, digest) {
  const bytes = fs.readFileSync(path.join(__dirname, profile + ext));
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), digest);
  return bytes.toString('ascii');
}
pinned('.runelle', narrow
  ? 'b74a7254d40f45e4489cf446e4d89d00e80cab61413adeaa12ce91c21580fcbe'
  : 'fb758e3b5740cd6ff026383b8224649c16deb5df2e1c7bc37db88c77fec29ec4');
const ptx = pinned('.ptx', narrow
  ? '312a5f8f733db10ce3ca34819aa39235017ddc37ce06446a35bfecd41aed66b0'
  : '605b8612d871d678a6e31501028dadc9d71e27c954995584272f980bb3cb5108');

const eps = narrow ? 2 ** -23 : Number.EPSILON;
const tiny = narrow ? 2 ** -149 : Number.MIN_VALUE;
const max = narrow ? (2 - eps) * 2 ** 127 : Number.MAX_VALUE;
const round = narrow ? Math.fround : x => x;
const rows = [
  [1, 1, 0, -1], [0, 1, tiny, 1], [0, 1, -tiny, 2], [0, 1, 3*tiny, 2],
  [1, 2, 0, -0], [max, 2, -max, 1], [1+eps, 1.5, -0.5-eps, 1]
];
// Small exact integers and powers of two make every additional row exact.
for (let i = rows.length; i < 257; i++)
  rows.push([i - 131, i % 13 - 1, i * i, 2 ** (i % 7)]);
const answers = rows.map(([x, scale, bias, divisor]) =>
  round(round(round(round(x * scale) + bias) - x) / divisor));
assert.deepEqual(answers.slice(0, 7), [-0, tiny, -0, 2*tiny, -Infinity, Infinity, 0]);
const view = new DataView(new ArrayBuffer(8));
function word(x) {
  if (narrow) view.setFloat32(0, x, true);
  else view.setFloat64(0, x, true);
  return '0x' + view.getBigUint64(0, true).toString(16) + 'ULL';
}
// Optional cross-backend check from a trusted compiler build.
if (process.argv.length === 4) {
  const bytes = require('node:child_process').execFileSync(process.argv[3],
    ['--target','wasm32',path.join(__dirname,profile+'.runelle')]);
  const {residual} = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  for (const [i,row] of rows.entries()) {
    assert.equal(word(residual(...row)),word(answers[i]),profile+' row '+i);
  }
}
fs.writeFileSync('fixture.h', [
  'static const char kernel[] = ' + JSON.stringify(ptx) + ';',
  'static const uint64_t inputs[] = {' + rows.flat().map(word).join(',\n') + '};',
  'static const uint64_t expected[] = {' + answers.map(x => word(x) + ', 0ULL').join(',\n') + '};', ''
].join('\n'), {flag:'wx'});
console.log(profile, 'verified PTX pin and prepared 257 CPU reference rows. No GPU was accessed.');
