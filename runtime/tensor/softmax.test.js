'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Tensor, TensorFault, softmax, HARD_MAX_ELEMENTS } = require('./index');

// Direct exp(n/8) via positive Taylor terms and reciprocal, with 60
// fractional decimal digits. No binary64 exponentials or max shifting.
const unit = 10n ** 60n;
function expEighth(n) {
  let term = unit;
  let total = term;
  for (let k = 1n; term; k++) {
    term = term * BigInt(Math.abs(n)) / (8n * k);
    total += term;
  }
  return n < 0 ? unit * unit / total : total;
}

function close(value, expected) {
  assert.ok(Math.abs(value - expected) <= 3e-15 * expected, [value, expected].join(' vs '));
}

test('softmax matches fixed-point reference across ranks, axes and shifts', () => {
  let seed = 83;
  for (const shape of [[13], [3, 7], [2, 1, 5], [2, 3, 4, 5]]) {
    const coords = shape.reduce((rows, n) =>
      rows.flatMap(row => Array.from({length: n}, (_, i) => [...row, i])), [[]]);
    const logits = coords.map(() => {
      seed = (seed * 48271) % 2147483647;
      return (seed % 129 - 64) / 8;
    });
    const weights = logits.map(x => expEighth(x * 8));
    const input = Tensor.from(logits, shape);
    for (let axis = 0; axis < shape.length; axis++) {
      const result = softmax(input, {axis});
      assert.deepEqual(result.shape, shape);
      assert.equal(result.dtype, 'f64');
      assert.ok(result.equals(softmax(input, {axis})));
      if (axis === shape.length - 1) assert.ok(result.equals(softmax(input)));
      for (const shift of [-10000, 10000]) {
        const shifted = Tensor.from(logits.map(x => x + shift), shape);
        assert.ok(result.equals(softmax(shifted, {axis})));
      }
      const groups = new Map();
      coords.forEach((coord, i) => {
        const key = coord.filter((_, d) => d !== axis).join(',');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(i);
      });
      for (const indices of groups.values()) {
        const denom = indices.reduce((s, i) => s + weights[i], 0n);
        let sum = 0;
        for (const i of indices) {
          const p = result.at(...coords[i]);
          close(p, Number(weights[i]) / Number(denom));
          sum += p;
        }
        close(sum, 1);
      }
    }
    assert.deepEqual(input.toArray(), logits);
  }
});

test('softmax handles opposite extremes, negative ties and subnormal tails', () => {
  const m = Number.MAX_VALUE;
  const values = [-m, m, m, -m, -m, -m, -m, -1, -m];
  const result = softmax(Tensor.from(values, [3, 3]));
  const third = 1 / 3;
  assert.deepEqual(result.toArray(), [0, .5, .5, third, third, third, 0, 1, 0]);
  assert.deepEqual(softmax(Tensor.vector([-745, -746, 0])).toArray(), [Number.MIN_VALUE, 0, 1]);
  const copy = result.toArray();
  copy[0] = 1;
  assert.equal(result.at(0, 0), 0);
  assert.ok(Object.isFrozen(result));
});

test('softmax refuses malformed axes, unsupported inputs and nonfinite data', () => {
  const input = Tensor.ones([2, 3]);
  for (const axis of [-1, 2, 1.5, NaN, Infinity, '0', null, false, [], [1]]) {
    assert.throws(() => softmax(input, {axis}), {name: 'TensorFault', message: 'DimensionError'});
  }
  assert.throws(() => softmax(Tensor.ones([])), /DimensionError/);
  assert.throws(() => Tensor.zeros([2, 0]), /DimensionError/);
  assert.throws(() => softmax(Tensor.ones([1], {dtype: 'i32'})), /DTypeMismatch/);
  assert.throws(() => softmax(Object.create(Tensor.prototype)), /DTypeMismatch/);
  for (const x of [NaN, Infinity, -Infinity]) assert.throws(() => Tensor.vector([x]), /NonFinite/);
});

test('softmax checks caps before work and retains small tails at maximum length', () => {
  const n = HARD_MAX_ELEMENTS;
  const values = new Float64Array(n).fill(-38);
  values[0] = 0;
  const input = Tensor.from(values, [n], {maxElements: n});
  assert.throws(() => softmax(input), /ElementLimit/);
  for (const maxElements of [n - 1, n + 1, 0]) {
    assert.throws(() => softmax(input, {maxElements, maxFuel: 1}), /ElementLimit/);
  }
  const maxFuel = 3 * n - 1;
  assert.throws(() => softmax(input, {maxElements: n, maxFuel}), e => {
    assert.ok(e instanceof TensorFault);
    assert.deepEqual(e.detail, {code: 'FuelExhausted', op: 'softmax', required: 3 * n, maxFuel});
    return true;
  });
  const out = softmax(input, {maxElements: n, maxFuel: 3 * n});
  const tail = expEighth(-38 * 8);
  const denom = Number(unit + BigInt(n - 1) * tail);
  close(out.at(0), Number(unit) / denom);
  close(out.at(n - 1), Number(tail) / denom);
});
