'use strict';
// Prepare only this exact reviewed compiler artifact. No CUDA access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
assert.equal(process.argv.length, 2);
function pinned(file, expected) {
  const bytes = fs.readFileSync(path.join(__dirname, file));
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), expected);
  return bytes.toString('ascii');
}
pinned('score.runelle', '60a507f4e5479a53ab14493bbf928e489b9b98b0a604e174a74063e626983f28');
const ptx = pinned('score.ptx', '0202ab68194b0fad0437046a2042f0498649ac786cdceda0f523b0c8cdd8364f');
const min = -(1n << 63n), max = ~min;
function expected([x, scale, bias, divisor]) {
  if (scale < 0n) return [0n, 2n];
  const product = x * scale;
  if (product < min || product > max) return [0n, 3n];
  const y = product + bias;
  if (y < min || y > max || divisor === 0n || (y === min && divisor === -1n))
    return [0n, 3n];
  return [y / divisor, 0n];
}
const rows = [
  [min, -1n, max, 0n], [min, 1n, 0n, -1n], [max, 2n, -max, 1n],
  [min, 1n, -1n, 2n], [max, 1n, 1n, -2n], [min, 1n, 0n, 1n],
  [max, 1n, 0n, 1n], [min, 0n, 0n, 0n], [-7n, 3n, 1n, 3n]
];
for (let i = 9n; i < 257n; i++)
  rows.push([(i - 131n) << 48n, i % 13n - 1n, i * i, i % 17n - 8n]);
const answers = rows.map(expected);
assert.deepEqual(answers.slice(0, 9), [
  [0n,2n], [0n,3n], [0n,3n], [0n,3n], [0n,3n], [min,0n], [max,0n], [0n,3n], [-6n,0n]
]);
const words = data => data.flat().map(v => '0x' + BigInt.asUintN(64, v).toString(16) + 'ULL').join(',\n');
fs.writeFileSync('fixture.h', [
  'static const char kernel[] = ' + JSON.stringify(ptx) + ';',
  'static const uint64_t inputs[] = {' + words(rows) + '};',
  'static const uint64_t expected[] = {' + words(answers) + '};', ''
].join('\n'), {flag:'wx'});
console.log('Verified PTX pin and prepared 257 CPU reference rows. No GPU was accessed.');
