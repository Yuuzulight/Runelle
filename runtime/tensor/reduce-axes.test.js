'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Tensor, TensorFault, reduce, HARD_MAX_ELEMENTS } = require('./index');
const fault = code => e => e instanceof TensorFault && e.detail.code === code;

// Walk all source coordinates and group by retained coordinates, separately
// from the runtime's output-first offsets. Values are exact sixteenths.
function reference(input, axes, op) {
  const groups = new Map();
  function visit(coords) {
    if (coords.length < input.rank) {
      for (let i=0; i<input.shape[coords.length]; i++) visit([...coords,i]);
      return;
    }
    const key = coords.filter((_,i) => !axes.includes(i)).join(',');
    const value = BigInt(input.at(...coords)*16);
    if (!groups.has(key)) groups.set(key,value);
    else if (op === 'sum') groups.set(key,groups.get(key)+value);
    else if (value > groups.get(key)) groups.set(key,value);
  }
  visit([]);
  return {
    backend:'cpu', dtype:input.dtype,
    shape:input.shape.filter((_,i) => !axes.includes(i)),
    data:Array.from(groups.values(),x => Number(x)/16),
  };
}

test('sum and max over every nonempty axis subset match exact grouped values', () => {
  let seed = 701;
  for (const shape of [[5],[2,3],[2,1,3],[2,3,2,4]]) {
    for (const dtype of ['i32','f64']) {
      const data = Array.from({length:shape.reduce((x,y) => x*y)},() => {
        seed = (seed*48271)%2147483647;
        return (seed%131-73)/(dtype==='i32' ? 1 : 16);
      });
      const a = Tensor.from(data,shape,{dtype});
      for (let mask=1; mask<(1<<shape.length); mask++) {
        const axes = shape.map((_,i) => i).filter(i => mask & (1<<i));
        for (const op of ['sum','max']) {
          const expected = reference(a,axes,op);
          const out = reduce(a,op,{axis:axes});
          assert.deepEqual(out.toJSON(),expected);
          assert.ok(out.equals(reduce(a,op,{axis:[...axes].reverse()})));
          if (axes.length===1) assert.ok(out.equals(reduce(a,op,{axis:axes[0]})));
          if (axes.length===a.rank) assert.equal(out.at(),reduce(a,op));
        }
      }
    }
  }
});

test('f64 joint sum uses source order without reassociation or intermediate tensors', () => {
  const a = Tensor.from([1e16,1,-1e16,1],[2,2]);
  for (const axis of [[0,1],[1,0]]) assert.equal(reduce(a,'sum',{axis}).at(),1);
  assert.equal(reduce(reduce(a,'sum',{axis:1}),'sum'),0);
  const large = Tensor.from([1e308,1e308,-1e308,-1e308],[2,2]);
  assert.throws(() => reduce(large,'sum',{axis:[1,0]}),fault('NonFinite'));
  assert.equal(reduce(large,'max',{axis:[0,1]}).at(),1e308);
  assert.equal(reduce(Tensor.from([-9,-4,-6,-7],[2,2]),'max',{axis:[0,1]}).at(),-4);
});

test('output-first faults preserve signed extremes and checked intermediates', () => {
  const min = -2147483648, max = 2147483647;
  const opts = {dtype:'i32'};
  // The second output would underflow earlier in a flat scatter pass.
  const a = Tensor.from([max,min,0,-1,1,0,-1,1],[2,2,2],opts);
  for (const axis of [[0,1],[1,0]]) {
    assert.throws(() => reduce(a,'sum',{axis}),e =>
      fault('Overflow')(e) && e.detail.value===2147483648);
    assert.deepEqual(reduce(a,'max',{axis}).toArray(),[max,1]);
  }
  const b = Tensor.from([min,-1,1],[1,3],opts);
  assert.throws(() => reduce(b,'sum',{axis:[0,1]}),e =>
    fault('Overflow')(e) && e.detail.value===-2147483649);
  const edge = Tensor.from([min,max],[1,1,2],opts);
  for (const op of ['sum','max'])
    assert.deepEqual(reduce(edge,op,{axis:[0,1]}).toArray(),[min,max]);
});

test('validate axes once and reject invalid axis lists and unsupported operations', () => {
  const a = Tensor.ones([2,2,2]);
  for (const axis of [[],[0,0],[0,-0],[-1],[3],[0.5],[true],['0'],[NaN],[null],
    [0,1,2,3],Array(1),Array(5)]) {
    assert.throws(() => reduce(a,'sum',{axis}),fault('DimensionError'));
  }
  for (const op of ['argmax','min','mean','unknown'])
    assert.throws(() => reduce(a,op,{axis:[0,2]}),fault('DimensionError'));
  const scalar = Tensor.from([2],[]);
  assert.equal(reduce(scalar,'sum'),2);
  assert.throws(() => reduce(scalar,'sum',{axis:[0]}),fault('DimensionError'));
  assert.throws(() => Tensor.zeros([2,0,3]),fault('DimensionError'));
  assert.throws(() => reduce(Object.create(Tensor.prototype),'sum',{axis:[0]}),fault('DTypeMismatch'));
  let reads = 0;
  const axes = [0,2];
  Object.defineProperty(axes,0,{get() { return reads++ === 0 ? 0 : 7; }});
  axes[Symbol.iterator] = () => { throw Error('unexpected iterator'); };
  assert.deepEqual(reduce(a,'sum',{axis:axes}).toArray(),[4,4]);
  assert.equal(reads,1);
});

test('fuel precedes axis validation and output checks precede arithmetic', () => {
  const a = Tensor.from([2147483647,1,1,1],[1,2,2],{dtype:'i32'});
  assert.throws(() => reduce(a,'sum',{axis:[],maxFuel:3}),e =>
    fault('FuelExhausted')(e) && e.detail.required===4 && e.detail.op==='reduce:sum');
  assert.throws(() => reduce(a,'sum',{axis:[0,2],maxElements:1}),fault('ElementLimit'));
  const cap = {maxElements:HARD_MAX_ELEMENTS};
  const big = Tensor.ones([1,256,256,1],cap);
  const axis = [0,3];
  assert.throws(() => reduce(big,'max',{axis}),fault('ElementLimit'));
  assert.throws(() => reduce(big,'max',{axis,...cap,maxFuel:65535}),fault('FuelExhausted'));
  const out = reduce(big,'max',{axis,...cap,maxFuel:65536});
  assert.equal(out.size,65536);
  assert.equal(out.at(255,255),1);
  assert.equal(reduce(big,'sum',{axis:[3,0,2,1],maxElements:1}).at(),65536);
});

test('inputs, axes and returned copies have independent lifetimes', () => {
  const source = Int32Array.from([1,2,3,4,5,6,7,8]);
  const a = Tensor.from(source,[2,2,2],{dtype:'i32'});
  const axis = [2,0];
  const out = reduce(a,'sum',{axis});
  source.fill(0);
  axis.fill(1);
  out.toArray().fill(0);
  assert.ok(Object.isFrozen(out) && Object.isFrozen(out.shape));
  assert.deepEqual(out.toArray(),[14,22]);
  assert.deepEqual(a.toArray(),[1,2,3,4,5,6,7,8]);
});
