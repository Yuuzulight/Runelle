'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');

const min = -(1n << 63n), max = ~min;
function oracle(row) {
  const n = row[3];
  if (n < 0n || n > 3n) return [0n, 2n];
  // The terms are nonnegative. A product or partial sum exceeds i64
  // exactly when the mathematical squared norm exceeds i64.
  const norm = row.slice(0, Number(n)).reduce((sum, v) => sum + v * v, 0n);
  return norm > max ? [0n, 3n] : [norm, 0n];
}

module.exports = function tensorRows(rc) {
  const edge = 3037000499n, half = 1n << 31n;
  const rows = [
    [min, max, min, 0n], [3n, max, min, 1n], [-3n, 4n, min, 2n],
    [3n, -4n, 12n, 3n], [min, max, 0n, -1n], [max, 0n, 0n, 4n],
    [-edge, 0n, 0n, 1n], [edge + 1n, 0n, 0n, 1n],
    [-half, half, 0n, 2n], [-half, half - 1n, 1n, 3n],
    [min, 0n, 0n, 1n], [0n, 0n, max, 3n], [1n, 2n, 3n, (1n << 32n) + 2n],
    [max, 0n, 0n, max], [min, max, 1n, min], [half, 0n, -half, 3n]
  ];
  for (let i = BigInt(rows.length); i < 257n; i++) {
    const n = i % 11n === 0n ? 4n : i % 4n;
    rows.push([(i - 130n) << 24n, (i % 29n - 15n) << 27n, i % 5n ? -i : min, n]);
  }
  const answers = rows.map(oracle);
  assert.deepEqual(answers.slice(0, 12), [
    [0n,0n], [9n,0n], [25n,0n], [169n,0n], [0n,2n], [0n,2n],
    [9223372030926249001n,0n], [0n,3n], [0n,3n], [9223372032559808514n,0n],
    [0n,3n], [0n,3n]
  ]);
  if (rc) {
    const bytes = execFileSync(rc, ['--target','wasm32',join(__dirname,'tensor.runelle')]);
    const {memory,tensor} = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
    const view = new DataView(memory.buffer, 0, 32);
    for (const [i,row] of rows.entries()) {
      row.forEach((x,j) => view.setBigInt64(j*8,x,true));
      const [value,status] = answers[i];
      if (status) assert.throws(() => tensor(...row), WebAssembly.RuntimeError, 'row '+i);
      else assert.equal(tensor(...row),value,'row '+i);
    }
  }
  const word = x => '0x' + BigInt.asUintN(64, x).toString(16) + 'ULL';
  return {input:rows.map(r => r.map(word)), expected:answers.map(r => r.map(word))};
};
