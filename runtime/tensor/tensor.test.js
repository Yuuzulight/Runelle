'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Tensor,
  TensorFault,
  add,
  sub,
  mul,
  scale,
  dot,
  matmul,
  reduce,
} = require('./index');

test('CPU tensor shape validation, rank limits, and max-element caps', () => {
  const t = Tensor.from([1, 2, 3, 4, 5, 6], [2, 3], { dtype: 'i32' });
  assert.deepEqual(t.shape, [2, 3]);
  assert.equal(t.at(1, 2), 6);
  assert.deepEqual(t.reshape([3, 2]).shape, [3, 2]);
  assert.deepEqual(t.transpose().toArray(), [1, 4, 2, 5, 3, 6]);
  assert.equal(t.toJSON().backend, 'cpu');

  assert.throws(
    () => Tensor.zeros([1, 2, 3, 4, 5]),
    err => err instanceof TensorFault && err.detail.code === 'RankLimit',
  );
  assert.throws(
    () => Tensor.zeros([10, 10], { maxElements: 50 }),
    err => err instanceof TensorFault && err.detail.code === 'ElementLimit',
  );
  assert.throws(
    () => Tensor.from([1, 2], [3]),
    err => err instanceof TensorFault && err.detail.code === 'ShapeMismatch',
  );
  assert.throws(
    () => t.at(2, 0),
    err => err instanceof TensorFault && err.detail.code === 'IndexBounds',
  );
});

test('checked dot and matmul enforce shape rules, i32 overflow, f64 finiteness, and output caps', () => {
  const v1 = Tensor.vector([1, 2, 3], { dtype: 'i32' });
  const v2 = Tensor.vector([4, 5, 6], { dtype: 'i32' });
  assert.equal(dot(v1, v2), 32);

  // i32 overflow in dot product
  const big = Tensor.vector([2147483647, 1], { dtype: 'i32' });
  const ones = Tensor.vector([1, 1], { dtype: 'i32' });
  assert.throws(
    () => dot(big, ones),
    err => err instanceof TensorFault && err.detail.code === 'Overflow',
  );

  // 2D matmul
  const a = Tensor.from([1, 2, 3, 4, 5, 6], [2, 3], { dtype: 'i32' });
  const b = Tensor.from([7, 8, 9, 10, 11, 12], [3, 2], { dtype: 'i32' });
  const c = matmul(a, b);
  assert.deepEqual(c.shape, [2, 2]);
  assert.deepEqual(c.toArray(), [58, 64, 139, 154]);

  // Output element cap checked before allocation
  assert.throws(
    () => matmul(a, b, { maxElements: 3 }),
    err => err instanceof TensorFault && err.detail.code === 'ElementLimit',
  );
  // Fuel cap checked before execution
  assert.throws(
    () => matmul(a, b, { maxFuel: 11 }),
    err => err instanceof TensorFault && err.detail.code === 'FuelExhausted',
  );
  // Incompatible inner dimensions
  assert.throws(
    () => matmul(a, a),
    err => err instanceof TensorFault && err.detail.code === 'ShapeMismatch',
  );

  // Non-finite f64 rejected and -0 canonicalized to +0
  assert.throws(
    () => Tensor.vector([1, Number.NaN], { dtype: 'f64' }),
    err => err instanceof TensorFault && err.detail.code === 'NonFinite',
  );
  assert.throws(
    () => add(Tensor.vector([1e308]), Tensor.vector([1e308])),
    err => err instanceof TensorFault && err.detail.code === 'NonFinite',
  );
  const negZero = scale(Tensor.vector([-1]), 0);
  assert.equal(Object.is(negZero.at(0), 0), true);
});

test('elementwise arithmetic and global/axis reductions are deterministic and checked', () => {
  const m = Tensor.from([1, 4, 2, 8, 3, 6], [2, 3], { dtype: 'i32' });
  const n = Tensor.from([10, 10, 10, 10, 10, 10], [2, 3], { dtype: 'i32' });
  assert.deepEqual(add(m, n).toArray(), [11, 14, 12, 18, 13, 16]);
  assert.deepEqual(sub(n, m).toArray(), [9, 6, 8, 2, 7, 4]);
  assert.deepEqual(mul(m, Tensor.ones([2, 3], { dtype: 'i32' })).toArray(), m.toArray());

  assert.equal(reduce(m, 'sum'), 24);
  assert.equal(reduce(m, 'min'), 1);
  assert.equal(reduce(m, 'max'), 8);
  assert.equal(reduce(m, 'argmax'), 3);

  assert.deepEqual(reduce(m, 'sum', { axis: 0 }).toArray(), [9, 7, 8]);
  assert.deepEqual(reduce(m, 'sum', { axis: 1 }).toArray(), [7, 17]);
  assert.deepEqual(reduce(m, 'argmax', { axis: 1 }).toArray(), [1, 0]);

  const f = Tensor.from([1, 2, 3, 4], [2, 2], { dtype: 'f64' });
  assert.equal(reduce(f, 'mean'), 2.5);
  assert.deepEqual(reduce(f, 'mean', { axis: 1 }).toArray(), [1.5, 3.5]);
});

test('regression P1-4: hostile shape iterator cannot diverge from indexed dimensions', () => {
  const hostileShape = [2, 2];
  let iteratorCalled = false;
  hostileShape[Symbol.iterator] = function* () {
    iteratorCalled = true;
    yield 100000;
    yield 100000;
  };
  const t = Tensor.from([1, 2, 3, 4], hostileShape, { dtype: 'i32' });
  assert.equal(iteratorCalled, false);
  assert.deepEqual(t.shape, [2, 2]);
  assert.equal(t.size, 4);
  assert.equal(t.at(1, 1), 4);
});

test('regression R2-P2-5: zeros, ones, and reshape read shape getters only once', () => {
  function makeCountingShape(values) {
    const reads = new Array(values.length).fill(0);
    const arr = new Array(values.length);
    for (let i = 0; i < values.length; i++) {
      Object.defineProperty(arr, i, {
        enumerable: true,
        get() {
          reads[i]++;
          // Return a huge dimension on any second read to prove getters are never re-read.
          return reads[i] === 1 ? values[i] : 999999;
        },
      });
    }
    return { arr, reads };
  }

  const s1 = makeCountingShape([2, 3]);
  const z = Tensor.zeros(s1.arr, { dtype: 'i32' });
  assert.deepEqual(s1.reads, [1, 1]);
  assert.deepEqual(z.shape, [2, 3]);

  const s2 = makeCountingShape([2, 3]);
  const o = Tensor.ones(s2.arr, { dtype: 'i32' });
  assert.deepEqual(s2.reads, [1, 1]);
  assert.deepEqual(o.shape, [2, 3]);

  const s3 = makeCountingShape([3, 2]);
  const r = o.reshape(s3.arr);
  assert.deepEqual(s3.reads, [1, 1]);
  assert.deepEqual(r.shape, [3, 2]);
});

test('regression RC-P2: Tensor backing storage is private and immutable, and non-finite values cannot corrupt reduce(min/max)', () => {
  const src = new Float64Array([3, 1, 2]);
  const t = Tensor.vector(src, { dtype: 'f64' });

  // Backing storage is not exposed via _data or any own property.
  assert.equal(t._data, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(t, '_data'), false);
  assert.equal(Object.getOwnPropertyNames(t).includes('_data'), false);

  // Mutating original input array or defensive toArray() copy cannot affect the frozen Tensor.
  src[0] = Number.NaN;
  const copy = t.toArray();
  copy[1] = Number.NaN;
  assert.deepEqual(t.toArray(), [3, 1, 2]);
  assert.equal(reduce(t, 'min'), 1);
  assert.equal(reduce(t, 'max'), 3);
  assert.equal(reduce(t, 'argmax'), 0);
  assert.deepEqual(t.toJSON().data, [3, 1, 2]);

  // Non-finite inputs remain rejected up front.
  assert.throws(
    () => Tensor.vector([1, Number.NaN, 2], { dtype: 'f64' }),
    err => err instanceof TensorFault && err.detail.code === 'NonFinite',
  );
  assert.throws(
    () => Tensor.from([Number.POSITIVE_INFINITY, 2], [2], { dtype: 'f64' }),
    err => err instanceof TensorFault && err.detail.code === 'NonFinite',
  );
});
