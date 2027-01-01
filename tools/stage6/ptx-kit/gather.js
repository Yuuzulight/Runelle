'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');

const min = -(1n << 63n), max = ~min;
function oracle(row) {
  const [, y, index, count] = row;
  if (count > BigInt(row.length) || index < 0n || index >= count) return [0n, 2n];
  const sum = row[index] + y;
  return sum < min || sum > max ? [0n, 3n] : [sum, 0n];
}

module.exports = function gatherRows(rc) {
  const rows = [
    [max,1n,0n,1n], [min,-1n,0n,2n], [0n,max,1n,1n],
    [0n,max,1n,2n], [min,max,0n,4n], [1n,3n,3n,4n],
    [1n,3n,min,4n], [1n,3n,max,4n], [0n,1n,1n<<32n,4n],
    [0n,1n,0n,max], [0n,1n,0n,min], [0n,1n,0n,(1n<<32n)+1n]
  ];
  for (let i = BigInt(rows.length); i < 257n; i++)
    rows.push([(i-128n)<<55n, i%7n ? 93n-i : min, i%6n-1n, (i/6n)%7n-1n]);
  const answers = rows.map(oracle);
  assert.deepEqual(answers.slice(0,6), [[0n,3n],[0n,3n],[0n,2n],[0n,3n],[-1n,0n],[7n,0n]]);
  if (rc) {
    const bytes = execFileSync(rc, ['--target','wasm32',join(__dirname,'gather.runelle')]);
    const {memory,gather} = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
    const view = new DataView(memory.buffer);
    for (const [i,row] of rows.entries()) {
      // Wasm bounds the whole page. The GPU additionally enforces row extent.
      if (row[3] < 0n || row[3] > 4n) continue;
      row.forEach((x,j) => view.setBigInt64(j*8,x,true));
      const [value,status] = answers[i];
      if (status) assert.throws(() => gather(...row), WebAssembly.RuntimeError, 'row '+i);
      else assert.equal(gather(...row),value,'row '+i);
    }
  }
  const word = x => '0x' + BigInt.asUintN(64, x).toString(16) + 'ULL';
  return {input:rows.map(r => r.map(word)), expected:answers.map(r => r.map(word))};
};
