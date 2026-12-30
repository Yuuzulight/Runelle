'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Tensor, scaledDotProductAttention: attention } = require('./index');

test('causal attention matches independent unmasked prefix calls for every batch and head', () => {
  let seed = 823;
  function generate(shape) {
    return Tensor.from(Array.from({length: shape.reduce((a, b) => a * b)}, () => {
      seed = seed * 48271 % 2147483647;
      return (seed % 113 - 56) / 13;
    }), shape);
  }
  for (const batch of [[3], [2, 3]]) {
    const q = generate([...batch, 5, 3]);
    const k = generate([...batch, 5, 3]);
    const v = generate([...batch, 5, 2]);
    const inputs = [q, k, v].map(t => t.toArray());
    const out = attention(q, k, v, {causal: true});
    assert.deepEqual(out.shape, v.shape);
    assert.equal(out.dtype, 'f64');
    assert.ok(Object.isFrozen(out));
    assert.ok(out.equals(attention(q, k, v, {causal: true})));
    assert.ok(attention(q, k, v).equals(attention(q, k, v, {causal: false})));
    const prefixes = batch.reduce((ps, n) =>
      ps.flatMap(p => Array.from({length: n}, (_, i) => [...p, i])), [[]]);
    for (const p of prefixes) for (let i = 0; i < 5; i++) {
      function take(t, from, count) {
        const width = t.shape.at(-1);
        const data = Array.from({length: count * width}, (_, j) =>
          t.at(...p, from + Math.floor(j / width), j % width));
        return Tensor.from(data, [1, count, width]);
      }
      const ref = attention(take(q, i, 1), take(k, 0, i + 1), take(v, 0, i + 1));
      for (let c = 0; c < 2; c++) assert.equal(out.at(...p, i, c), ref.at(0, 0, c));
    }
    assert.deepEqual([q, k, v].map(t => t.toArray()), inputs);
  }
});

test('future keys cannot overflow a masked dot or influence the prefix denominator', () => {
  const tensor = data => Tensor.from(data, [1, 3, 1]);
  const q = tensor([Number.MAX_VALUE, 0, 1]);
  const k = tensor([-1, 0, 2]);
  const v = tensor([4, 8, 1000]);
  assert.throws(() => attention(q, k, v), /NonFinite/);
  const out = attention(q, k, v, {causal: true});
  assert.deepEqual(out.toArray().slice(0, 2), [4, 6]);
  const other = attention(q, tensor([-1, 0, -2]), tensor([4, 8, -1000]), {causal: true});
  assert.deepEqual(other.toArray().slice(0, 2), [4, 6]);
  assert.notEqual(out.at(0, 2, 0), other.at(0, 2, 0));
  assert.throws(() => attention(q, tensor([2, 0, 0]), v, {causal: true}), /NonFinite/);
});

test('causal mode always includes self and refuses custom masks, empty and unequal lengths', () => {
  const one = Tensor.ones([1, 1, 1]);
  const two = Tensor.ones([1, 2, 1]);
  assert.ok(attention(one, one, one, {causal: true, maxFuel: 6}).equals(one));
  assert.throws(() => Tensor.zeros([1, 0, 1]), /DimensionError/);
  assert.throws(() => attention(one, two, two, {causal: true}), /ShapeMismatch/);
  assert.throws(() => attention(two, one, one, {causal: true}), /ShapeMismatch/);
  assert.throws(() => attention(two, Tensor.ones([2, 2, 1]), two, {causal: true}), /ShapeMismatch/);
  assert.throws(() => attention(two, two, Tensor.ones(two.shape, {dtype: 'i32'}), {causal: true}), /DTypeMismatch/);
  const mask = Tensor.zeros([1, 2, 2], {dtype: 'i32'});
  assert.throws(() => attention(two, two, two, {causal: true, mask}), /DimensionError/);
  for (const causal of [0, 1, undefined, null, 'true', {}, []]) {
    assert.throws(() => attention(two, two, two, {causal}), /DimensionError/);
  }
  assert.throws(() => attention(two, two, two, Object.create({causal: true})), /DimensionError/);
});

test('causal attention charges only visible pairs but retains dense score shape limits', () => {
  const q = Tensor.ones([2, 2, 3, 2]);
  const v = Tensor.ones([2, 2, 3, 1]);
  const options = {causal: true, maxElements: 36, maxFuel: 168};
  assert.ok(attention(q, q, v, options).equals(v));
  assert.throws(() => attention(q, q, v, {...options, maxFuel: 167}), e => {
    assert.deepEqual(e.detail, {code: 'FuelExhausted', op: 'scaledDotProductAttention',
      required: 168, maxFuel: 167});
    return true;
  });
  assert.throws(() => attention(q, q, v, {...options, maxElements: 35}), /ElementLimit/);
  const wide = Tensor.ones([1, 256, 16]);
  assert.throws(() => attention(wide, wide, wide, {causal: true, maxElements: 65536}), /FuelExhausted/);
  const long = Tensor.ones([1, 257, 1]);
  assert.throws(() => attention(long, long, long, {causal: true, maxElements: 65536}), /ElementLimit/);
});
