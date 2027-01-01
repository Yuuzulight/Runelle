'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');

const min = -(1n << 63n), max = ~min;
const outside = x => x < min || x > max;
function oracle(row) {
  assert.equal(row.length,14);
  assert(!row.some(outside));
  const [i,j] = row.slice(12);
  if (i < 0n || i > 1n || j < 0n || j > 1n) return [0n,2n];
  const left = i === 0n ? row.slice(0,3) : row.slice(3,6);
  const right = j === 0n ? [row[6],row[8],row[10]] : [row[7],row[9],row[11]];
  let sum = 0n;
  for (let k = 0; k < 3; k++) {
    const product = left[k] * right[k];
    if (outside(product)) return [0n,3n];
    sum += product;
    if (outside(sum)) return [0n,3n];
  }
  return [sum,0n];
}

module.exports = function matrixRows(rc) {
  const rows = [];
  // Emit all four row-major cells together for each pair of matrices.
  function group(a,b) {
    for (const i of [0n,1n]) for (const j of [0n,1n]) rows.push([...a,...b,i,j]);
  }
  group([1n,2n,3n,4n,5n,6n], [7n,8n,9n,10n,11n,12n]);
  // The second term overflows before the third can cancel it.
  group([max,1n,-1n,min,-1n,1n], [1n,1n,1n,0n,1n,0n]);
  // The first product overflows even though the exact final sum fits.
  group([max,max,0n,min,min,0n], [2n,-1n,-1n,1n,0n,0n]);
  // A zero multiplier keeps MIN valid. Also exercise final-add overflow.
  group([0n,max,1n,0n,min,-1n], [min,min,1n,1n,1n,0n]);
  group([0n,min,0n,0n,0n,max], [0n,0n,-1n,1n,1n,2n]);
  for (let s = 1n; s <= 57n; s++) {
    const a = [s-29n, 3n*s-80n, -s, -2n*s, s%7n, 61n-s];
    const b = [s, -s, 3n-s, s%13n, 17n-s, s+9n];
    // Vary magnitude independently of signs and cell selection.
    a[Number(s%6n)] <<= s%3n === 0n ? 55n : 32n;
    b[Number((s+1n)%6n)] <<= s%4n === 0n ? 32n : 8n;
    group(a,b);
  }
  // Every cell would overflow. Invalid coordinates must take precedence,
  // including i64 values that look like valid indices after truncation.
  for (const [i,j] of [[-1n,0n],[0n,-1n],[2n,1n],[1n,2n],[min,max],[max,0n],
    [1n,min],[1n<<32n,0n],[0n,(1n<<32n)+1n]]) {
    rows.push([...Array(6).fill(min),...Array(6).fill(-1n),i,j]);
  }
  assert.equal(rows.length,257);
  const answers = rows.map(oracle);
  assert.deepEqual(answers.slice(0,20), [
    [58n,0n],[64n,0n],[139n,0n],[154n,0n],
    [0n,3n],[max,0n],[0n,3n],[min,0n],
    [0n,3n],[0n,0n],[0n,3n],[0n,3n],
    [0n,3n],[max,0n],[0n,3n],[min,0n],
    [0n,3n],[min,0n],[max,0n],[0n,3n]
  ]);
  assert(answers.slice(-9).every(([,status]) => status === 2n));
  if (rc) {
    const bytes = execFileSync(rc, ['--target','wasm32',join(__dirname,'matrix.runelle')], {timeout:5000});
    const mod = new WebAssembly.Module(bytes);
    assert.deepEqual(WebAssembly.Module.imports(mod),[]);
    const {memory,matrix} = new WebAssembly.Instance(mod).exports;
    const view = new DataView(memory.buffer,0,14*8);
    for (const [i,row] of rows.entries()) {
      row.forEach((x,k) => view.setBigInt64(k*8,x,true));
      const [value,status] = answers[i];
      if (status) assert.throws(() => matrix(...row),WebAssembly.RuntimeError,'row '+i);
      else assert.equal(matrix(...row),value,'row '+i);
    }
  }
  const word = x => '0x' + BigInt.asUintN(64,x).toString(16) + 'ULL';
  return {input:rows.map(r => r.map(word)),expected:answers.map(r => r.map(word))};
};
