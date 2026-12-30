'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Tensor, TensorFault, add, sub, mul, HARD_MAX_ELEMENTS } = require('./index');
const enabled = {broadcast:true};
const i32 = {dtype:'i32'};
const fault = code => e => e instanceof TensorFault && e.detail.code === code;

// Nested data, explicit target shapes and repeated subtrees form the oracle.
// No runtime strides or flattened-coordinate arithmetic are used.
function expand(tree, rank, target) {
  if (!target.length) return [tree];
  const children = rank < target.length ? [tree] : tree;
  const values = [];
  for (let i=0; i<target[0]; i++) {
    const child = children.length === 1 ? children[0] : children[i];
    values.push(...expand(child, Math.min(rank,target.length-1), target.slice(1)));
  }
  return values;
}

test('generated nested tensors match independent exact expansion for ranks zero through four', () => {
  let seed = 27;
  function make(shape) {
    if (shape.length) return Array.from({length:shape[0]},() => make(shape.slice(1)));
    seed = (seed*48271)%2147483647;
    return BigInt(seed%257-128);
  }
  for (const [a,b,target] of [
    [[],[],[]], [[],[4],[4]], [[3],[1],[3]], [[3],[2,3],[2,3]],
    [[3,1],[1,4],[3,4]], [[1,3,1],[2,1,4],[2,3,4]],
    [[2,3,4],[2,3,4],[2,3,4]], [[2,1,4],[3,1],[2,3,4]],
    [[2,1,4,1],[1,3,1,5],[2,3,4,5]], [[1,1,1,1],[],[1,1,1,1]],
    [[2,3,1,4],[3,5,1],[2,3,5,4]], [[2,3,4,5],[5],[2,3,4,5]],
  ]) {
    for (const [l,r] of [[a,b],[b,a]]) for (const dtype of ['i32','f64']) {
      const factor = dtype === 'i32' ? 1 : 16;
      const tensor = (tree,shape) =>
        Tensor.from([tree].flat(Infinity).map(n => Number(n)/factor),shape,{dtype});
      const left = make(l), right = make(r);
      const x = tensor(left,l), y = tensor(right,r);
      const xs = expand(left,l.length,target), ys = expand(right,r.length,target);
      for (const fn of [add,sub,mul]) {
        const expected = xs.map((v,i) => {
          if (fn === mul) return Number(v*ys[i])/(factor*factor);
          return Number(fn === add ? v+ys[i] : v-ys[i])/factor;
        });
        const actual = fn(x,y,enabled);
        assert.deepEqual(actual.toJSON(),{backend:'cpu',dtype,shape:target,data:expected});
        if (l.join() === r.join()) assert.ok(actual.equals(fn(x,y)));
        else assert.throws(() => fn(x,y),fault('ShapeMismatch'));
      }
    }
  }
});

test('channel scaling and bias preserve immutable sources and independent outputs', () => {
  const raw = Int32Array.from([2,-1,3,4,0,5]);
  const x = Tensor.from(raw,[1,2,3],i32);
  const factors = Tensor.vector([2,-1,3],i32);
  const bias = Tensor.vector([1,5,-2],i32);
  raw.fill(0);
  const scaled = mul(x,factors,enabled);
  const result = add(scaled,bias,enabled);
  result.toArray().fill(0);
  assert.deepEqual(result.toArray(),[5,6,7,9,5,13]);
  assert.deepEqual(result.strides,[6,3,1]);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.shape));
  assert.deepEqual(x.toArray(),[2,-1,3,4,0,5]);
  assert.ok(sub(result,bias,enabled).equals(scaled));
});

test('shape, dtype and explicit option checks refuse malformed inputs', () => {
  const x = Tensor.ones([2,3]), y = Tensor.ones([3]);
  for (const fn of [add,sub,mul]) {
    for (const opts of [{broadcast:false},Object.create(enabled)])
      assert.throws(() => fn(x,y,opts),fault('ShapeMismatch'));
    for (const broadcast of ['true',1,null,undefined,[]])
      assert.throws(() => fn(x,y,{broadcast}),fault('DimensionError'));
    for (const shape of [[2],[3,2],[1,4,3]])
      assert.throws(() => fn(x,Tensor.ones(shape),enabled),fault('ShapeMismatch'));
    assert.throws(() => fn(x,Tensor.ones([],i32),enabled),fault('DTypeMismatch'));
    assert.throws(() => fn(x,Object.create(Tensor.prototype),enabled),fault('DTypeMismatch'));
    assert.throws(() => fn(x,1,enabled),fault('DTypeMismatch'));
    let reads = 0;
    fn(x,y,{get broadcast() { reads++; return true; }});
    assert.equal(reads,1);
  }
  for (const shape of [[0,3],[-1],[1.5],[NaN]])
    assert.throws(() => Tensor.zeros(shape),fault('DimensionError'));
  assert.throws(() => Tensor.zeros([1,1,1,1,1]),fault('RankLimit'));
});

test('expanded caps and fuel are enforced before arithmetic', () => {
  const x = Tensor.ones([256,1],i32), y = Tensor.ones([256],i32);
  const cap = {...enabled,maxElements:HARD_MAX_ELEMENTS};
  assert.throws(() => add(x,y,{...enabled,maxFuel:1}),fault('ElementLimit'));
  assert.throws(() => sub(x,Tensor.ones([257],i32),cap),fault('ElementLimit'));
  assert.throws(() => mul(x,y,{...cap,maxFuel:65535}),e =>
    fault('FuelExhausted')(e) && e.detail.required === 65536);
  const out = add(x,y,{...cap,maxFuel:65536});
  assert.equal(out.size,65536);
  assert.equal(out.at(255,255),2);
  const max = Tensor.from([2147483647],[],i32);
  assert.throws(() => add(max,y,{...enabled,maxFuel:255}),fault('FuelExhausted'));
  assert.throws(() => add(max,y,{...enabled,maxElements:255}),fault('ElementLimit'));
});

test('row-major first fault, signed endpoints and finite-only floating point', () => {
  const min = -2147483648, max = 2147483647;
  const x = Tensor.from([max,min],[2,1],i32);
  const y = Tensor.vector([-1,1],i32);
  assert.throws(() => add(x,y,enabled),e => fault('Overflow')(e) && e.detail.value===2147483648);
  assert.throws(() => sub(Tensor.from([min],[],i32),y,enabled),e =>
    fault('Overflow')(e) && e.detail.value===-2147483649);
  assert.throws(() => mul(x,y,enabled),e => fault('Overflow')(e) && e.detail.value===2147483648);
  assert.deepEqual(add(x,Tensor.zeros([],i32),enabled).toArray(),[max,min]);
  const big = Tensor.from([Number.MAX_VALUE],[]);
  for (const [fn,v] of [[add,Number.MAX_VALUE],[sub,-Number.MAX_VALUE],[mul,2]])
    assert.throws(() => fn(big,Tensor.vector([0,v]),enabled),fault('NonFinite'));
  assert.deepEqual(mul(Tensor.from([-1],[]),Tensor.zeros([2]),enabled).toArray(),[0,0]);
});
