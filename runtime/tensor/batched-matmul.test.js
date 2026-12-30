'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Tensor, TensorFault, batchedMatmul, matmul, reduce,
  HARD_MAX_ELEMENTS, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL,
} = require('./index');

const fault = code => e => e instanceof TensorFault && e.detail.code === code;
const i32 = {dtype:'i32'};

// Enumerate coordinates through the public accessor, independently of the
// kernel's flattened offsets. All generated values are exact eighths.
function reference(a,b) {
  const values = [];
  const depth = a.shape.at(-1);
  function visit(prefix) {
    if (prefix.length < a.rank - 2) {
      for (let i=0;i<a.shape[prefix.length];i++) visit([...prefix,i]);
      return;
    }
    for (let row=0;row<a.shape.at(-2);row++) {
      for (let col=0;col<b.shape.at(-1);col++) {
        let sum = 0n;
        for (let k=0;k<depth;k++) {
          sum += BigInt(a.at(...prefix,row,k)*8) * BigInt(b.at(...prefix,k,col)*8);
        }
        values.push(Number(sum)/64);
      }
    }
  }
  visit([]);
  return values;
}

test('rank 3 and 4 products match a coordinate-based exact rational oracle', () => {
  let seed = 23;
  function make(shape,dtype) {
    const data = Array.from({length:shape.reduce((x,y) => x*y)},() => {
      seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
      return ((seed%101)-50)/(dtype==='i32' ? 1 : 8);
    });
    return Tensor.from(data,shape,{dtype});
  }
  for (const dtype of ['i32','f64']) {
    for (const batch of [[1],[3],[1,2],[2,3]]) {
      for (const m of [1,3]) for (const k of [1,2,5]) for (const n of [1,4]) {
        const a = make([...batch,m,k],dtype);
        const b = make([...batch,k,n],dtype);
        const expected = reference(a,b);
        const out = batchedMatmul(a,b);
        assert.deepEqual(out.toJSON(),{backend:'cpu',dtype,shape:[...batch,m,n],data:expected});
        assert.ok(out.equals(batchedMatmul(a,b)));
      }
    }
  }
});

test('batch scores feed axis argmax and preserve private input and result storage', () => {
  const input = Int32Array.from([2,1,1,3]);
  const a = Tensor.from(input,[2,1,2],i32);
  const b = Tensor.from([1,0,1,0,1,0, 1,0,0,0,1,0],[2,2,3],i32);
  input.fill(99);
  const scores = batchedMatmul(a,b);
  scores.toArray().fill(-1);
  assert.deepEqual(a.toArray(),[2,1,1,3]);
  assert.deepEqual(scores.toArray(),[2,1,2,1,3,0]);
  assert.deepEqual(reduce(scores,'argmax',{axis:2}).toArray(),[0,1]);
  assert.ok(Object.isFrozen(scores) && Object.isFrozen(scores.shape));
});

test('reject rank, inner dimension, broadcast and same-size mismatched batch prefixes', () => {
  const z = shape => Tensor.zeros(shape);
  for (const [left,right] of [
    [[],[]],[[2],[2]],[[2,2],[2,2]],[[2,1,2],[2,2]],[[1,1,2],[2,2,1]],
    [[2,2,1],[2,3,1]],[[2,3,1,1],[3,2,1,1]],[[2,3,1,1],[6,1,1]],
  ]) assert.throws(() => batchedMatmul(z(left),z(right)),fault('ShapeMismatch'));
  const a = z([1,2,2]);
  assert.throws(() => matmul(a,a),fault('ShapeMismatch'));
  assert.throws(() => batchedMatmul(a,Tensor.zeros(a.shape,i32)),fault('DTypeMismatch'));
  assert.throws(() => batchedMatmul(Object.create(Tensor.prototype),a),fault('DTypeMismatch'));
  assert.throws(() => batchedMatmul(a,null),fault('DTypeMismatch'));
});

test('output cap precedes fuel and arithmetic, with exact hard boundaries', () => {
  const a = Tensor.ones([1,256,1],i32);
  const b = Tensor.ones([1,1,256],i32);
  assert.throws(() => batchedMatmul(a,b,{maxFuel:1}),fault('ElementLimit'));
  const cap = {maxElements:HARD_MAX_ELEMENTS};
  const out = batchedMatmul(a,b,cap);
  assert.equal(out.size,65536);
  assert.equal(out.at(0,255,255),1);
  for (const maxElements of [0,65535,65537,NaN])
    assert.throws(() => batchedMatmul(a,b,{maxElements}),fault('ElementLimit'));
  assert.throws(() => batchedMatmul(a,Tensor.ones([1,1,257],i32),cap),fault('ElementLimit'));
  const edge = batchedMatmul(a,Tensor.ones([1,1,16],i32));
  assert.equal(edge.size,DEFAULT_MAX_ELEMENTS);
  const x = Tensor.ones([2,50,100],cap);
  const y = Tensor.ones([2,100,100],cap);
  assert.equal(batchedMatmul(x,y,cap).at(1,49,99),100);
  assert.throws(() => batchedMatmul(x,y,{...cap,maxFuel:DEFAULT_MAX_FUEL-1}),e =>
    fault('FuelExhausted')(e) && e.detail.op==='batchedMatmul' && e.detail.required===1000000);
  for (const maxFuel of [0,1.5,1000001])
    assert.throws(() => batchedMatmul(x,y,{...cap,maxFuel}),fault('FuelExhausted'));
});

test('checked intermediate products and sums fault in batch and depth order', () => {
  const a = Tensor.from([1,0,0,2147483647,1,-1],[2,1,3],i32);
  const b = Tensor.ones([2,3,1],i32);
  assert.throws(() => batchedMatmul(a,b,{maxFuel:5}),fault('FuelExhausted'));
  assert.throws(() => batchedMatmul(a,b,{maxFuel:6}),e =>
    fault('Overflow')(e) && e.detail.value===2147483648);
  const c = Tensor.from([2147483647,-2147483647],[1,1,2],i32);
  const d = Tensor.from([2,2],[1,2,1],i32);
  assert.throws(() => batchedMatmul(c,d),e => fault('Overflow')(e) && e.detail.value===4294967294);
  const limits = Tensor.from([-2147483648,2147483647],[2,1,1],i32);
  assert.ok(batchedMatmul(limits,Tensor.ones([2,1,1],i32)).equals(limits));
  assert.throws(() => batchedMatmul(limits,Tensor.from([-1,2],[2,1,1],i32)),e =>
    fault('Overflow')(e) && e.detail.value===2147483648);
});

test('f64 preserves left-to-right rounding and refuses nonfinite intermediates', () => {
  const a = Tensor.from([1e16,1,-1e16,1e16,-1e16,1],[2,1,3]);
  assert.deepEqual(batchedMatmul(a,Tensor.ones([2,3,1])).toArray(),[0,1]);
  const big = Tensor.from([1e308,1e308],[1,1,2]);
  assert.throws(() => batchedMatmul(big,Tensor.ones([1,2,1])),fault('NonFinite'));
  assert.throws(() => batchedMatmul(big,Tensor.from([2,-2],[1,2,1])),fault('NonFinite'));
});
