'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Tensor, TensorFault, batchedMatmul, matmul, HARD_MAX_ELEMENTS } = require('./index');

const enabled = { broadcast: true };
const i32 = { dtype: 'i32' };
const fault = code => e => e instanceof TensorFault && e.detail.code === code;

// Explicit pairings of source matrices in expected row-major output order.
// Each tuple holds the two input prefixes, output prefix and index lists.
const cases = [
  [[], [3], [3], [0,0,0], [0,1,2]],
  [[3], [], [3], [0,1,2], [0,0,0]],
  [[1], [3], [3], [0,0,0], [0,1,2]],
  [[3], [1], [3], [0,1,2], [0,0,0]],
  [[2], [2], [2], [0,1], [0,1]],
  [[2,1], [1,3], [2,3], [0,0,0,1,1,1], [0,1,2,0,1,2]],
  [[1,3], [2,1], [2,3], [0,1,2,0,1,2], [0,0,0,1,1,1]],
  [[2,3], [3], [2,3], [0,1,2,3,4,5], [0,1,2,0,1,2]],
  [[3], [2,3], [2,3], [0,1,2,0,1,2], [0,1,2,3,4,5]],
  [[2,1], [3], [2,3], [0,0,0,1,1,1], [0,1,2,0,1,2]],
  [[], [2,3], [2,3], [0,0,0,0,0,0], [0,1,2,3,4,5]],
  [[2,3], [], [2,3], [0,1,2,3,4,5], [0,0,0,0,0,0]],
  [[2,3], [2,3], [2,3], [0,1,2,3,4,5], [0,1,2,3,4,5]],
  [[1,1], [2,3], [2,3], [0,0,0,0,0,0], [0,1,2,3,4,5]],
];

test('generated products follow explicit matrix pairings in both dtypes', () => {
  let seed = 91;
  for (const dtype of ['i32','f64']) {
    const scale = dtype === 'i32' ? 1 : 8;
    const make = (prefix,m,n) => Array.from({length:prefix.reduce((a,b) => a*b,1)}, () =>
      Array.from({length:m}, () => Array.from({length:n}, () => {
        seed = (seed*48271) % 2147483647;
        return BigInt(seed%103-51);
      })));
    for (const [ap,bp,shape,left,right] of cases) {
      for (const [m,k,n] of [[1,1,1],[2,3,4],[3,1,2],[1,5,3]]) {
        const a = make(ap,m,k), b = make(bp,k,n);
        const values = data => data.flat(2).map(x => Number(x)/scale);
        const x = Tensor.from(values(a),[...ap,m,k],{dtype});
        const y = Tensor.from(values(b),[...bp,k,n],{dtype});
        const expected = [];
        for (const [batch,index] of left.entries()) {
          const matrix = b[right[batch]];
          for (const row of a[index]) {
            for (let col=0;col<n;col++) {
              const sum = row.reduce((acc,v,i) => acc + v*matrix[i][col],0n);
              expected.push(Number(sum)/(scale*scale));
            }
          }
        }
        const out = batchedMatmul(x,y,enabled);
        assert.deepEqual(out.toJSON(),{backend:'cpu',dtype,shape:[...shape,m,n],data:expected});
        if (ap.join() === bp.join()) assert.ok(out.equals(batchedMatmul(x,y)));
        else assert.throws(() => batchedMatmul(x,y),fault('ShapeMismatch'));
      }
    }
  }
});

test('broadcasting is explicit, right-aligned and restricted to batch axes', () => {
  const z = shape => Tensor.zeros(shape);
  const x = z([2,1,2]), y = z([2,3]);
  for (const options of [{}, {broadcast:false}, Object.create(enabled)])
    assert.throws(() => batchedMatmul(x,y,options),fault('ShapeMismatch'));
  for (const broadcast of [null,1,'true',{},undefined])
    assert.throws(() => batchedMatmul(x,y,{broadcast}),fault('DimensionError'));
  let reads = 0;
  batchedMatmul(x,y,{get broadcast() { reads++; return true; }});
  assert.equal(reads,1);
  assert.throws(() => matmul(x,y,enabled),fault('ShapeMismatch'));
  for (const [a,b] of [
    [[],[1,1,1]], [[1,1,1],[1]], [[1,1],[1,1]], [[2,1,1],[3,1,1]],
    [[2,3,1,1],[2,1,1]], [[1,3,2,1],[2,1,2,1]], [[2,3,2,3],[3,2,3,1]],
  ]) assert.throws(() => batchedMatmul(z(a),z(b),enabled),fault('ShapeMismatch'));
  for (const shape of [[0,2,2],[2,0,1],[1,-2,1],[1,1.5,2]])
    assert.throws(() => z(shape),fault('DimensionError'));
  assert.throws(() => z([1,1,1,1,1]),fault('RankLimit'));
  assert.throws(() => batchedMatmul(x,Tensor.ones([2,3],i32),enabled),fault('DTypeMismatch'));
});

test('expanded output and work are bounded before numeric allocation and arithmetic', () => {
  const a = Tensor.ones([256,1,1,1],i32);
  const b = Tensor.ones([1,256,1,1],i32);
  const cap = {...enabled,maxElements:HARD_MAX_ELEMENTS};
  assert.throws(() => batchedMatmul(a,b,{...enabled,maxFuel:1}),fault('ElementLimit'));
  assert.throws(() => batchedMatmul(a,Tensor.ones([1,257,1,1],i32),cap),fault('ElementLimit'));
  const out = batchedMatmul(a,b,{...cap,maxFuel:65536});
  assert.equal(out.size,65536);
  assert.equal(out.at(255,255,0,0),1);
  const x = Tensor.ones([100,1,1,100],cap);
  const y = Tensor.ones([1,100,100,1],cap);
  assert.throws(() => batchedMatmul(x,y,{...cap,maxFuel:999999}),e =>
    fault('FuelExhausted')(e) && e.detail.required===1000000);
  assert.equal(batchedMatmul(x,y,cap).at(99,99,0,0),100);
});

test('broadcast preserves signed limits, first checked fault and input ownership', () => {
  const min = -2147483648, max = 2147483647;
  const source = Int32Array.from([min,max]);
  const a = Tensor.from(source,[2,1,1,1],i32);
  const b = Tensor.ones([1,3,1,1],i32);
  source.fill(0);
  const out = batchedMatmul(a,b,enabled);
  out.toArray().fill(0);
  assert.deepEqual(out.toArray(),[min,min,min,max,max,max]);
  const multipliers = Tensor.from([1,-1,2],[1,3,1,1],i32);
  assert.throws(() => batchedMatmul(a,multipliers,{...enabled,maxFuel:5}),fault('FuelExhausted'));
  assert.throws(() => batchedMatmul(a,multipliers,enabled),e =>
    fault('Overflow')(e) && e.detail.value===2147483648);
  assert.deepEqual(a.toArray(),[min,max]);
  const rows = Tensor.from([0,1,-1,max,1,-1],[2,1,3],i32);
  assert.throws(() => batchedMatmul(rows,Tensor.ones([3,1],i32),enabled),fault('Overflow'));
  const f = Tensor.from([1e16,1,-1e16,1e16,-1e16,1],[2,1,3]);
  assert.deepEqual(batchedMatmul(f,Tensor.ones([3,1]),enabled).toArray(),[0,1]);
  assert.throws(() => batchedMatmul(Tensor.from([1e308],[1,1]),
    Tensor.from([1,2],[2,1,1]),enabled),fault('NonFinite'));
});
