'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');

const min = -(1n << 63n), max = ~min;
const outside = x => x < min || x > max;
function oracle(row) {
  assert.equal(row.length, 14);
  assert(row.every(x => typeof x === 'bigint' && !outside(x)));
  const [left,right,n] = row.slice(11);
  // BigInt endpoint addition stays exact even for malformed i64 ranges.
  if (n < 0n || n > 11n || left < 0n || right < 0n ||
      left + n > 11n || right + n > 11n) return [0n,2n];
  const a = row.slice(Number(left), Number(left + n));
  const b = row.slice(Number(right), Number(right + n));
  let sum = 0n;
  for (let k = 0; k < a.length; k++) {
    const product = a[k] * b[k];
    if (outside(product)) return [0n,3n];
    sum += product;
    if (outside(sum)) return [0n,3n];
  }
  return [sum,0n];
}

module.exports = function windowRows(rc) {
  const small = [3n,-5n,7n,2n,-11n,13n,4n,-1n,8n,-6n,9n];
  const rows = [
    [...Array(11).fill(min),11n,11n,0n],
    [...small,0n,10n,1n], [...small,10n,0n,1n],
    [...small,0n,1n,3n], [...small,1n,0n,3n],
    [...small,0n,0n,11n]
  ];
  // Separate the windows with poison values that must never be read.
  function pair(a,b) {
    const gap = 11 - a.length - b.length;
    rows.push([...a,...Array(gap).fill(min),...b,0n,BigInt(11-b.length),BigInt(a.length)]);
  }
  pair([min],[1n]);
  pair([max],[1n]);
  pair([min],[-1n]);
  pair([max,min],[1n,1n]);
  // Ordered products or partial sums overflow before later cancellation.
  pair([max,max],[2n,-1n]);
  pair([min,min],[-1n,1n]);
  pair([max,1n,-1n],[1n,1n,1n]);
  pair([min,-1n,1n],[1n,1n,1n]);
  pair([1n,2n,max],[1n,1n,1n]);
  pair([min,3037000499n],[0n,3037000499n]);
  pair([0n,3037000500n],[min,3037000500n]);
  assert.deepEqual(rows.map(oracle), [
    [0n,0n],[27n,0n],[27n,0n],[-36n,0n],[-36n,0n],[575n,0n],
    [min,0n],[max,0n],[0n,3n],[-1n,0n],[0n,3n],[0n,3n],
    [0n,3n],[0n,3n],[0n,3n],[9223372030926249001n,0n],[0n,3n]
  ]);

  // Invalid ranges take precedence over any multiplication.
  const big = 1n << 32n;
  const invalid = [
    [0n,0n,-1n],[0n,0n,12n],[0n,0n,min],[0n,0n,max],[0n,0n,big+1n],
    [-1n,0n,0n],[0n,-1n,0n],[12n,0n,0n],[0n,12n,0n],[11n,0n,1n],
    [0n,11n,1n],[1n,0n,11n],[0n,1n,11n],[3n,4n,8n],[4n,3n,8n],
    [min,0n,1n],[0n,min,1n],[max,0n,2n],[0n,max,2n],[big,0n,1n],
    [0n,big,1n],[max,min,max],[0n,0n,1n<<61n],[min,max,-1n]
  ];
  for (const triple of invalid) {
    const row = [...Array(11).fill(min),...triple];
    assert.deepEqual(oracle(row),[0n,2n]);
    rows.push(row);
  }
  for (let s = 0; rows.length < 257; s++) {
    const n = s % 12, span = 12 - n, cycle = Math.floor(s / 12);
    const l = cycle === 0 ? 0 : (cycle * 5 + n) % span;
    const r = cycle === 0 ? span - 1 : (cycle * 7 + 1) % span;
    const values = small.map((x,k) => x * BigInt(s+1) + BigInt(k-3));
    if (n > 0 && cycle % 4 === 3) values[l] <<= 51n;
    rows.push([...values,BigInt(l),BigInt(r),BigInt(n)]);
  }
  assert.equal(rows.length,257);
  const answers = rows.map(oracle);
  if (rc) {
    const bytes = execFileSync(rc,['--target','wasm32',join(__dirname,'window.runelle')],{timeout:5000});
    const mod = new WebAssembly.Module(bytes);
    assert.deepEqual(WebAssembly.Module.imports(mod),[]);
    const {memory,window_dot} = new WebAssembly.Instance(mod).exports;
    const view = new DataView(memory.buffer,0,14*8);
    function check(row,[value,status],label) {
      row.forEach((x,k) => view.setBigInt64(k*8,x,true));
      if (status) assert.throws(() => window_dot(...row),WebAssembly.RuntimeError,label);
      else assert.equal(window_dot(...row),value,label);
    }
    rows.forEach((row,i) => check(row,answers[i],'row '+i));
    let count = 0;
    for (let n = 0n; n <= 11n; n++) {
      for (let l = 0n; l <= 11n-n; l++) {
        for (let r = 0n; r <= 11n-n; r++) {
          const row = [...small,l,r,n];
          const expected = oracle(row);
          assert.equal(expected[1],0n);
          check(row,expected,'window '+[l,r,n]);
          count++;
        }
      }
    }
    assert.equal(count,650);
  }
  const word = x => '0x' + BigInt.asUintN(64,x).toString(16) + 'ULL';
  return {input:rows.map(r => r.map(word)),expected:answers.map(r => r.map(word))};
};
