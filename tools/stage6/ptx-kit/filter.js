'use strict';
// Shared fixed rows for PTX and Vulkan. Compute the iteration count directly
// so the reference does not duplicate the compiler's branch structure.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');

const min = -(1n << 63n), max = ~min;
function oracle([x, n, skip, stop]) {
  if (n < 0n || n > 4096n) return [0n, 2n];
  // A continue at the stop index suppresses that break.
  const last = stop !== skip && stop > 0n && stop <= n ? stop - 1n : n;
  const count = last - BigInt(skip > 0n && skip <= last);
  // Repeated addition of x is monotone, so this catches intermediate overflow.
  const result = count * x;
  return result < min || result > max ? [0n, 3n] : [result, 0n];
}

module.exports = function filterRows(rc) {
  const rows = [
    [max, 4097n, 0n, 0n], [min, -1n, 0n, 0n], [max, 0n, 1n, 1n],
    [3n, 5n, 2n, 4n], [3n, 5n, 2n, 2n], [-7n, 5n, 5n, 1n],
    [max, 2n, 1n, 0n], [min, 2n, 0n, 2n], [min, 2n, 0n, 0n],
    [max, 3n, 0n, 3n], [max, 3n, 2n, 2n], [1n, 4096n, 4096n, 0n],
    [-1n, 4096n, 0n, 0n], [min / 4096n, 4096n, 0n, 0n],
    [max / 4096n + 1n, 4096n, 0n, 0n], [min, max, 1n, 1n]
  ];
  for (let i = BigInt(rows.length); i < 257n; i++) {
    const n = (i * 97n) % 4097n;
    const skip = (i * 73n) % (n + 2n);
    const stop = i % 4n === 0n ? skip : (i * 31n) % (n + 2n);
    rows.push([(i - 129n) << (i % 7n === 0n ? 51n : 38n), n, skip, stop]);
  }
  const answers = rows.map(oracle);
  assert.deepEqual(answers.slice(0, 16), [
    [0n,2n], [0n,2n], [0n,0n], [6n,0n], [12n,0n], [0n,0n],
    [max,0n], [min,0n], [0n,3n], [0n,3n], [0n,3n], [4095n,0n],
    [-4096n,0n], [min,0n], [0n,3n], [0n,2n]
  ]);
  if (rc) {
    const bytes = execFileSync(rc, ['--target', 'wasm32', join(__dirname, 'filter.runelle')]);
    const {filter} = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
    for (const [i, row] of rows.entries()) {
      const [value, status] = answers[i];
      // Wasm uses unreachable for both faults. Check distinct codes on GPU.
      if (status) assert.throws(() => filter(...row), WebAssembly.RuntimeError, 'row ' + i);
      else assert.equal(filter(...row), value, 'row ' + i);
    }
  }
  const word = x => '0x' + BigInt.asUintN(64, x).toString(16) + 'ULL';
  return {input:rows.map(r => r.map(word)), expected:answers.map(r => r.map(word))};
};
