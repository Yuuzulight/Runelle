'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Tensor, layerNorm, HARD_MAX_ELEMENTS, mul, add } = require('./index');

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) <= 4e-15 * Math.max(1, Math.abs(expected)),
    [actual, expected].join(' vs '));
}

// Integer inputs and epsilon. Calculate n^2 * (variance + epsilon)
// exactly using raw moments, then round only for the square root and ratio.
function reference(slice, epsilon) {
  const xs = slice.map(BigInt);
  const n = BigInt(xs.length);
  const sum = xs.reduce((s, x) => s + x, 0n);
  const squares = xs.reduce((s, x) => s + x * x, 0n);
  const denom = Math.sqrt(Number(n * squares - sum * sum + n * n * BigInt(epsilon)));
  return xs.map(x => Number(n * x - sum) / denom);
}

test('layerNorm agrees with exact integer moments on all axes and large offsets', () => {
  let seed = 717;
  for (const shape of [[17], [7, 3], [2, 1, 7], [3, 4, 2, 5]]) {
    const coords = shape.reduce((rows, n) =>
      rows.flatMap(row => Array.from({length: n}, (_, i) => [...row, i])), [[]]);
    const values = coords.map(() => {
      seed = seed * 48271 % 2147483647;
      return seed % 401 - 200;
    });
    for (const offset of [0, 2 ** 52, -(2 ** 52)]) {
      const shifted = values.map(x => x + offset);
      const input = Tensor.from(shifted, shape);
      for (let axis = 0; axis < shape.length; axis++) {
        const epsilon = 3;
        const out = layerNorm(input, {axis, epsilon});
        assert.deepEqual(out.shape, shape);
        assert.equal(out.dtype, 'f64');
        assert.ok(out.equals(layerNorm(input, {axis, epsilon})));
        if (axis === shape.length - 1) assert.ok(out.equals(layerNorm(input, {epsilon})));
        for (const coord of coords.filter(c => c[axis] === 0)) {
          const slice = coords.filter(c => c.every((x, i) => i === axis || x === coord[i]));
          const expected = reference(slice.map(c => input.at(...c)), epsilon);
          slice.forEach((c, i) => close(out.at(...c), expected[i]));
        }
      }
      assert.deepEqual(input.toArray(), shifted);
    }
  }
});

test('layerNorm handles extreme ranges, near ties, subnormals and constant slices', () => {
  const m = Number.MAX_VALUE;
  const t = Number.MIN_VALUE;
  const normalize = (values, epsilon) => layerNorm(Tensor.vector(values), {epsilon}).toArray();
  assert.deepEqual(normalize([m, -m], m), [1, -1]);
  assert.deepEqual(normalize([m, m - 2 ** 971], t), [1, -1]);
  assert.deepEqual(normalize([-m, -m, -m], t), [0, 0, 0]);
  assert.deepEqual(normalize([0, t], t), [-(2 ** -538), 2 ** -538]);
  assert.deepEqual(normalize([0, 0], m), [0, 0]);
  const out = normalize([-1, 1], m);
  assert.ok(Math.abs(out[1] * Math.sqrt(m) - 1) < 1e-15);
  assert.equal(out[0], -out[1]);
});

test('layerNorm composes with explicit broadcast affine parameters and owns output', () => {
  const norm = layerNorm(Tensor.from([1, 3, 4, 4], [2, 2]), {epsilon: 3});
  assert.ok(Object.isFrozen(norm));
  norm.toArray()[0] = 22;
  const scaled = mul(norm, Tensor.vector([2, 4]), {broadcast: true});
  const output = add(scaled, Tensor.vector([1, 3]), {broadcast: true});
  output.toArray().forEach((x, i) => close(x, [0, 5, 1, 3][i]));
  close(norm.at(0, 0), -0.5);
});

test('layerNorm refuses invalid epsilon, axes, shapes and dtypes', () => {
  const a = Tensor.ones([2, 3]);
  for (const epsilon of [undefined, null, '0.1', true]) {
    assert.throws(() => layerNorm(a, {epsilon}), /DTypeMismatch/);
  }
  for (const epsilon of [0, -0, -1]) assert.throws(() => layerNorm(a, {epsilon}), /DimensionError/);
  for (const epsilon of [Infinity, -Infinity, NaN]) {
    assert.throws(() => layerNorm(a, {epsilon}), /NonFinite/);
    assert.throws(() => Tensor.vector([epsilon]), /NonFinite/);
  }
  for (const axis of [-1, 2, 0.5, Infinity, NaN, '0', false, null, [0], []]) {
    assert.throws(() => layerNorm(a, {axis, epsilon: 1}), /DimensionError/);
  }
  assert.throws(() => layerNorm(Tensor.ones([]), {epsilon: 1}), /DimensionError/);
  assert.throws(() => Tensor.zeros([0, 2]), /DimensionError/);
  assert.throws(() => layerNorm(Tensor.ones([1], {dtype: 'i32'}), {epsilon: 1}), /DTypeMismatch/);
  assert.throws(() => layerNorm(Object.create(Tensor.prototype), {epsilon: 1}), /DTypeMismatch/);
});

test('layerNorm enforces allocation and four-pass fuel bounds on a sparse slice', () => {
  const n = HARD_MAX_ELEMENTS;
  const values = new Float64Array(n).fill(Number.MAX_VALUE);
  values[0] = -Number.MAX_VALUE;
  const input = Tensor.from(values, [n], {maxElements: n});
  const epsilon = 1e-5;
  assert.throws(() => layerNorm(input, {epsilon}), /ElementLimit/);
  for (const maxElements of [0, n - 1, n + 1]) {
    assert.throws(() => layerNorm(input, {epsilon, maxElements, maxFuel: 1}), /ElementLimit/);
  }
  const maxFuel = 4 * n - 1;
  assert.throws(() => layerNorm(input, {epsilon, maxElements: n, maxFuel}), e => {
    assert.deepEqual(e.detail, {code: 'FuelExhausted', op: 'layerNorm', required: 4 * n, maxFuel});
    return true;
  });
  const out = layerNorm(input, {epsilon, maxElements: n, maxFuel: 4 * n});
  close(out.at(0), -Math.sqrt(n - 1));
  close(out.at(n - 1), 1 / Math.sqrt(n - 1));
});
