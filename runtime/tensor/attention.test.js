'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Tensor, batchedTranspose, scaledDotProductAttention: attention, reduce,
} = require('./index');

test('batched transpose swaps only the last axes, with checked size and fuel', () => {
  for (const dtype of ['i32', 'f64']) {
    const x = Tensor.from(Array.from({length: 24}, (_, i) => i - 12), [2, 2, 2, 3], {dtype});
    const y = batchedTranspose(x, {maxFuel: 24, maxElements: 24});
    assert.deepEqual(y.shape, [2, 2, 3, 2]);
    assert.equal(y.dtype, dtype);
    for (let i = 0; i < 4; i++) {
      const b = Math.floor(i / 2), h = i % 2;
      for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) {
        assert.equal(y.at(b, h, c, r), x.at(b, h, r, c));
      }
    }
    assert.ok(batchedTranspose(y).equals(x));
    assert.throws(() => batchedTranspose(x, {maxFuel: 23}), /FuelExhausted/);
    assert.throws(() => batchedTranspose(x, {maxElements: 23}), /ElementLimit/);
    assert.throws(() => x.transpose(), /ShapeMismatch/);
  }
  assert.throws(() => batchedTranspose(Tensor.ones([2, 3])), /ShapeMismatch/);
});

// Bounded logits allow direct unshifted exponentials. Sum weighted values
// before division, using coordinates instead of transposition or matmul.
test('attention matches direct reference for independent batches, heads and unequal lengths', () => {
  let seed = 459;
  function generate(shape) {
    const n = shape.reduce((a, b) => a * b);
    return Tensor.from(Array.from({length: n}, () => {
      seed = seed * 48271 % 2147483647;
      return (seed % 33 - 16) / 8;
    }), shape);
  }
  for (const batch of [[2], [2, 3]]) {
    const q = generate([...batch, 3, 5]);
    const k = generate([...batch, 4, 5]);
    const v = generate([...batch, 4, 2]);
    const originals = [q, k, v].map(x => x.toArray());
    const result = attention(q, k, v);
    assert.deepEqual(result.shape, [...batch, 3, 2]);
    assert.equal(result.dtype, 'f64');
    assert.ok(Object.isFrozen(result));
    assert.ok(result.equals(attention(q, k, v)));
    const prefixes = batch.reduce((ps, n) =>
      ps.flatMap(p => Array.from({length: n}, (_, i) => [...p, i])), [[]]);
    for (const p of prefixes) for (let i = 0; i < 3; i++) {
      const weights = Array.from({length: 4}, (_, j) => {
        let dot = 0;
        for (let d = 0; d < 5; d++) dot += q.at(...p, i, d) * k.at(...p, j, d);
        return Math.exp(dot / Math.sqrt(5));
      });
      const total = weights.reduce((a, b) => a + b);
      for (let c = 0; c < 2; c++) {
        const sum = weights.reduce((s, w, j) => s + w * v.at(...p, j, c), 0);
        assert.ok(Math.abs(result.at(...p, i, c) - sum / total) <= 4e-15);
      }
    }
    assert.deepEqual([q, k, v].map(x => x.toArray()), originals);
  }
});

test('attention handles ties, opposite extreme scores and a singleton key', () => {
  const q = Tensor.from([1, 0, -1], [1, 3, 1]);
  const k = Tensor.from([Number.MAX_VALUE, -Number.MAX_VALUE], [1, 2, 1]);
  const v = Tensor.from([4, 0, 0, 4], [1, 2, 2]);
  const out = attention(q, k, v);
  assert.deepEqual(out.toArray(), [4, 0, 2, 2, 0, 4]);
  assert.deepEqual(reduce(out, 'argmax', {axis: 2}).toArray(), [0, 0, 1]);
  const single = Tensor.ones([1, 1, 1]);
  assert.deepEqual(attention(q, single, single).toArray(), [1, 1, 1]);
});

test('attention refuses incompatible shapes, types, empty dimensions and unsupported options', () => {
  const x = Tensor.ones([2, 3, 4]);
  for (const shape of [[3, 4], [1, 3, 4], [2, 3, 5], [2, 2, 4], [2, 1, 3, 4]]) {
    assert.throws(() => attention(x, Tensor.ones(shape), x), /ShapeMismatch/);
  }
  const matrix = Tensor.ones([2, 2]);
  assert.throws(() => attention(matrix, matrix, matrix), /ShapeMismatch/);
  assert.throws(() => attention(x, x, Tensor.ones([1, 3, 4])), /ShapeMismatch/);
  assert.throws(() => attention(x, x, Tensor.ones(x.shape, {dtype: 'i32'})), /DTypeMismatch/);
  assert.throws(() => attention(x, Object.create(Tensor.prototype), x), /DTypeMismatch/);
  assert.throws(() => Tensor.zeros([1, 0, 2]), /DimensionError/);
  for (const opts of [Object.create({mask: x}), {mask: x}, {broadcast: true}, {epsilon: 1}, {scale: 0}, null]) {
    assert.throws(() => attention(x, x, x, opts), /DimensionError/);
  }
});

test('attention preflights total fuel, all shapes and intermediate nonfinite products or sums', () => {
  const q = Tensor.ones([1, 3, 2]), k = Tensor.ones([1, 5, 2]), v = Tensor.ones([1, 5, 4]);
  // 10 transpose + 30 dot + 15 scale + 45 softmax + 60 weighted value.
  assert.deepEqual(attention(q, k, v, {maxFuel: 160}).shape, [1, 3, 4]);
  assert.throws(() => attention(q, k, v, {maxFuel: 159}), e => {
    assert.deepEqual(e.detail, {code: 'FuelExhausted', op: 'scaledDotProductAttention',
      required: 160, maxFuel: 159});
    return true;
  });
  assert.throws(() => attention(q, k, v, {maxElements: 19}), /ElementLimit/);
  const long = Tensor.ones([1, 65, 1]);
  const one = Tensor.ones([1, 1, 1]);
  assert.throws(() => attention(long, long, long), /ElementLimit/);
  assert.throws(() => attention(long, one, Tensor.ones([1, 1, 65])), /ElementLimit/);
  const huge = Tensor.from([Number.MAX_VALUE, Number.MAX_VALUE], [1, 1, 2]);
  const twice = Tensor.from([2, -2], huge.shape);
  assert.throws(() => attention(huge, twice, one, {maxFuel: 8}), /FuelExhausted/);
  assert.throws(() => attention(huge, twice, one), /NonFinite/);
  assert.throws(() => attention(huge, Tensor.ones(huge.shape), one), /NonFinite/);
});
