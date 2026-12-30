'use strict';

const MAX_RANK = 4;
const DEFAULT_MAX_ELEMENTS = 4096;
const HARD_MAX_ELEMENTS = 65536;
const DEFAULT_MAX_FUEL = 1000000;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

class TensorFault extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.name = 'TensorFault';
    this.detail = { code, ...detail };
  }
}

function resolveMaxElements(cap = DEFAULT_MAX_ELEMENTS) {
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > HARD_MAX_ELEMENTS) {
    throw new TensorFault('ElementLimit', { maxElements: cap, hardMax: HARD_MAX_ELEMENTS });
  }
  return cap;
}

function resolveMaxFuel(cap = DEFAULT_MAX_FUEL) {
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > DEFAULT_MAX_FUEL) {
    throw new TensorFault('FuelExhausted', { maxFuel: cap });
  }
  return cap;
}

function validateShape(shape, maxElements = DEFAULT_MAX_ELEMENTS) {
  const cap = resolveMaxElements(maxElements);
  if (!Array.isArray(shape)) {
    throw new TensorFault('DimensionError', { reason: 'ShapeMustBeArray' });
  }
  const rank = shape.length;
  if (!Number.isSafeInteger(rank) || rank < 0 || rank > MAX_RANK) {
    throw new TensorFault('RankLimit', { rank, maxRank: MAX_RANK });
  }
  // Materialize dimensions once via indexed access without invoking Symbol.iterator.
  const dims = new Array(rank);
  let size = 1;
  for (let i = 0; i < rank; i++) {
    const dim = shape[i];
    if (!Number.isSafeInteger(dim) || dim < 1) {
      throw new TensorFault('DimensionError', { axis: i, dim });
    }
    dims[i] = dim;
    if (size > Math.floor(cap / dim)) {
      throw new TensorFault('ElementLimit', { shape: dims.slice(0, i + 1), maxElements: cap });
    }
    size *= dim;
  }
  return { shape: Object.freeze(dims), size };
}

function checkedValue(dtype, value) {
  if (typeof value !== 'number') {
    throw new TensorFault('DTypeMismatch', { dtype, value });
  }
  if (dtype === 'i32') {
    if (!Number.isInteger(value)) {
      throw new TensorFault('DTypeMismatch', { dtype, value });
    }
    if (value < INT32_MIN || value > INT32_MAX) {
      throw new TensorFault('Overflow', { value });
    }
    return value | 0;
  }
  if (!Number.isFinite(value)) {
    throw new TensorFault('NonFinite', { value: String(value) });
  }
  // Canonicalize -0 to +0 for deterministic equality and JSON serialization.
  return Object.is(value, -0) ? 0 : value;
}

function checkedAdd(dtype, a, b) {
  return checkedValue(dtype, a + b);
}

function checkedSub(dtype, a, b) {
  return checkedValue(dtype, a - b);
}

function checkedMul(dtype, a, b) {
  return checkedValue(dtype, a * b);
}

function computeStrides(shape) {
  const strides = new Array(shape.length);
  let stride = 1;
  for (let i = shape.length - 1; i >= 0; i--) {
    strides[i] = stride;
    stride *= shape[i];
  }
  return Object.freeze(strides);
}

function assertCompatibleDTypes(a, b) {
  if (!(a instanceof Tensor) || !(b instanceof Tensor)) {
    throw new TensorFault('DTypeMismatch', { reason: 'ExpectedTensor' });
  }
  if (a.dtype !== b.dtype) {
    throw new TensorFault('DTypeMismatch', { left: a.dtype, right: b.dtype });
  }
}

function assertSameShape(a, b) {
  if (a.shape.length !== b.shape.length || a.shape.some((d, i) => d !== b.shape[i])) {
    throw new TensorFault('ShapeMismatch', { left: a.shape, right: b.shape });
  }
}

const TENSOR_STORAGE = new WeakMap();

function getStorage(tensor) {
  const storage = TENSOR_STORAGE.get(tensor);
  if (!storage) {
    throw new TensorFault('DTypeMismatch', { reason: 'ExpectedTensor' });
  }
  return storage;
}

class Tensor {
  constructor(shape, data, dtype = 'f64', { maxElements = DEFAULT_MAX_ELEMENTS } = {}) {
    if (dtype !== 'i32' && dtype !== 'f64') {
      throw new TensorFault('DTypeMismatch', { dtype });
    }
    const { shape: validatedShape, size } = validateShape(shape, maxElements);
    if (!data || data.length !== size) {
      throw new TensorFault('ShapeMismatch', { expected: size, actual: data?.length ?? -1 });
    }
    const storage = dtype === 'i32' ? new Int32Array(size) : new Float64Array(size);
    for (let i = 0; i < size; i++) {
      storage[i] = checkedValue(dtype, data[i]);
    }
    this.dtype = dtype;
    this.shape = validatedShape;
    this.strides = computeStrides(validatedShape);
    this.size = size;
    TENSOR_STORAGE.set(this, storage);
    Object.freeze(this);
  }

  static from(data, shape, { dtype = 'f64', maxElements = DEFAULT_MAX_ELEMENTS } = {}) {
    return new Tensor(shape, data, dtype, { maxElements });
  }

  static vector(values, { dtype = 'f64', maxElements = DEFAULT_MAX_ELEMENTS } = {}) {
    if (!Array.isArray(values) && !ArrayBuffer.isView(values)) {
      throw new TensorFault('DimensionError', { reason: 'ExpectedSequence' });
    }
    const len = values.length;
    const { size } = validateShape([len], maxElements);
    const copy = new Array(size);
    for (let i = 0; i < size; i++) copy[i] = values[i];
    return new Tensor([size], copy, dtype, { maxElements });
  }

  static zeros(shape, { dtype = 'f64', maxElements = DEFAULT_MAX_ELEMENTS } = {}) {
    const { shape: dims, size } = validateShape(shape, maxElements);
    const data = dtype === 'i32' ? new Int32Array(size) : new Float64Array(size);
    return new Tensor(dims, data, dtype, { maxElements });
  }

  static ones(shape, { dtype = 'f64', maxElements = DEFAULT_MAX_ELEMENTS } = {}) {
    const { shape: dims, size } = validateShape(shape, maxElements);
    const data = dtype === 'i32' ? new Int32Array(size) : new Float64Array(size);
    data.fill(1);
    return new Tensor(dims, data, dtype, { maxElements });
  }

  get rank() { return this.shape.length; }

  at(...indices) {
    if (indices.length !== this.shape.length) {
      throw new TensorFault('IndexBounds', { expectedRank: this.shape.length, actual: indices.length });
    }
    let flat = 0;
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= this.shape[i]) {
        throw new TensorFault('IndexBounds', { axis: i, index: idx, dim: this.shape[i] });
      }
      flat += idx * this.strides[i];
    }
    return getStorage(this)[flat];
  }

  toArray() {
    return Array.from(getStorage(this));
  }

  reshape(newShape, { maxElements = DEFAULT_MAX_ELEMENTS } = {}) {
    const { shape: dims, size } = validateShape(newShape, maxElements);
    if (size !== this.size) {
      throw new TensorFault('ShapeMismatch', { from: this.shape, to: dims });
    }
    return new Tensor(dims, getStorage(this), this.dtype, { maxElements });
  }

  transpose({ maxElements = DEFAULT_MAX_ELEMENTS } = {}) {
    if (this.shape.length !== 2) {
      throw new TensorFault('ShapeMismatch', { reason: 'TransposeRequires2D', shape: this.shape });
    }
    const src = getStorage(this);
    const [rows, cols] = this.shape;
    const out = this.dtype === 'i32' ? new Int32Array(this.size) : new Float64Array(this.size);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        out[c * rows + r] = src[r * cols + c];
      }
    }
    return new Tensor([cols, rows], out, this.dtype, { maxElements });
  }

  equals(other) {
    if (!(other instanceof Tensor)) return false;
    const left = TENSOR_STORAGE.get(this);
    const right = TENSOR_STORAGE.get(other);
    if (!left || !right) return false;
    if (this.dtype !== other.dtype || this.size !== other.size) return false;
    if (this.shape.length !== other.shape.length) return false;
    for (let i = 0; i < this.shape.length; i++) {
      if (this.shape[i] !== other.shape[i]) return false;
    }
    for (let i = 0; i < this.size; i++) {
      if (left[i] !== right[i]) return false;
    }
    return true;
  }

  toJSON() {
    return {
      backend: 'cpu',
      dtype: this.dtype,
      shape: [...this.shape],
      data: this.toArray(),
    };
  }
}

function broadcastOption(options, op) {
  const flag = Object.hasOwn(options, 'broadcast') ? options.broadcast : false;
  if (typeof flag !== 'boolean') throw new TensorFault('DimensionError', { op, field: 'broadcast' });
  return flag;
}

// Right-align the axes to be broadcast. Matrix products reserve their last
// two dimensions for the contraction, elementwise operations use all axes.
function broadcastShape(a, b, trailing, op) {
  const shape = [];
  const rank = Math.max(a.shape.length, b.shape.length);
  for (let axis = -rank; axis < -trailing; axis++) {
    const left = a.shape.at(axis) ?? 1;
    const right = b.shape.at(axis) ?? 1;
    if (left !== right && left !== 1 && right !== 1) {
      throw new TensorFault('ShapeMismatch', { op, left: a.shape, right: b.shape });
    }
    shape.push(Math.max(left, right));
  }
  return shape;
}

// A missing or singleton dimension contributes zero to the source offset.
function broadcastOffset(tensor, flat, shape, trailing) {
  let offset = 0;
  for (let axis = tensor.shape.length - trailing - 1, out = shape.length - 1; axis >= 0; axis--, out--) {
    if (tensor.shape[axis] !== 1) offset += (flat % shape[out]) * tensor.strides[axis];
    flat = Math.floor(flat / shape[out]);
  }
  return offset;
}

function elementwise(a, b, op, fn, options = {}) {
  const { maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = options;
  assertCompatibleDTypes(a, b);
  const broadcast = broadcastOption(options, op);
  if (!broadcast) assertSameShape(a, b);
  const aData = getStorage(a);
  const bData = getStorage(b);
  // Preflight expanded allocations. Keep the strict path's original fault order.
  const shape = broadcast ? broadcastShape(a, b, 0, op) : a.shape;
  const size = broadcast ? validateShape(shape, maxElements).size : a.size;
  const fuel = resolveMaxFuel(maxFuel);
  if (size > fuel) {
    throw new TensorFault('FuelExhausted', { required: size, maxFuel: fuel });
  }
  const out = a.dtype === 'i32' ? new Int32Array(size) : new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const left = broadcast ? broadcastOffset(a, i, shape, 0) : i;
    const right = broadcast ? broadcastOffset(b, i, shape, 0) : i;
    out[i] = fn(a.dtype, aData[left], bData[right]);
  }
  return new Tensor(shape, out, a.dtype, { maxElements });
}

function add(a, b, opts) { return elementwise(a, b, 'add', checkedAdd, opts); }
function sub(a, b, opts) { return elementwise(a, b, 'sub', checkedSub, opts); }
function mul(a, b, opts) { return elementwise(a, b, 'mul', checkedMul, opts); }

function scale(a, factor, { maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = {}) {
  if (!(a instanceof Tensor)) throw new TensorFault('DTypeMismatch', { reason: 'ExpectedTensor' });
  const aData = getStorage(a);
  const checkedFactor = checkedValue(a.dtype, factor);
  const fuel = resolveMaxFuel(maxFuel);
  if (a.size > fuel) throw new TensorFault('FuelExhausted', { required: a.size, maxFuel: fuel });
  const out = a.dtype === 'i32' ? new Int32Array(a.size) : new Float64Array(a.size);
  for (let i = 0; i < a.size; i++) {
    out[i] = checkedMul(a.dtype, aData[i], checkedFactor);
  }
  return new Tensor(a.shape, out, a.dtype, { maxElements });
}

function dot(a, b, { maxFuel = DEFAULT_MAX_FUEL } = {}) {
  assertCompatibleDTypes(a, b);
  const aData = getStorage(a);
  const bData = getStorage(b);
  if (a.shape.length !== 1 || b.shape.length !== 1 || a.shape[0] !== b.shape[0]) {
    throw new TensorFault('ShapeMismatch', { op: 'dot', left: a.shape, right: b.shape });
  }
  const fuel = resolveMaxFuel(maxFuel);
  if (a.size > fuel) {
    throw new TensorFault('FuelExhausted', { op: 'dot', required: a.size, maxFuel: fuel });
  }
  let acc = 0;
  for (let i = 0; i < a.size; i++) {
    const prod = checkedMul(a.dtype, aData[i], bData[i]);
    acc = checkedAdd(a.dtype, acc, prod);
  }
  return acc;
}

function matmul(a, b, opts = {}) {
  return matrixProduct(a, b, 'matmul', opts);
}

function batchedMatmul(a, b, opts = {}) {
  return matrixProduct(a, b, 'batchedMatmul', opts);
}

function matrixProduct(a, b, op, options) {
  const { maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = options;
  assertCompatibleDTypes(a, b);
  const aData = getStorage(a);
  const bData = getStorage(b);
  const broadcast = op === 'batchedMatmul' && broadcastOption(options, op);
  const leftRank = a.shape.length, rightRank = b.shape.length;
  const rank = Math.max(leftRank, rightRank);
  const mismatch = () => new TensorFault('ShapeMismatch', { op, left: a.shape, right: b.shape });
  if (leftRank < 2 || rightRank < 2 || (op === 'matmul' ? rank !== 2 : rank < 3) ||
      (!broadcast && leftRank !== rightRank) || a.shape[leftRank - 1] !== b.shape[rightRank - 2]) {
    throw mismatch();
  }
  const rows = a.shape[leftRank - 2], depth = a.shape[leftRank - 1], cols = b.shape[rightRank - 1];
  const batchShape = broadcast ? broadcastShape(a, b, 2, op) : a.shape.slice(0, -2);
  if (!broadcast && batchShape.some((dim, axis) => dim !== b.shape[axis])) throw mismatch();
  const outShape = [...batchShape, rows, cols];
  const { size: outSize } = validateShape(outShape, maxElements);
  const fuel = resolveMaxFuel(maxFuel);
  // Both factors are at most HARD_MAX_ELEMENTS, so this product is exact.
  const opsRequired = outSize * depth;
  if (opsRequired > fuel) {
    throw new TensorFault('FuelExhausted', { op, required: opsRequired, maxFuel: fuel });
  }
  const out = a.dtype === 'i32' ? new Int32Array(outSize) : new Float64Array(outSize);
  // Row-major batches are contiguous. Check each product before addition.
  const batches = outSize / (rows * cols);
  for (let batch = 0; batch < batches; batch++) {
    const left = broadcast ? broadcastOffset(a, batch, batchShape, 2) : batch * rows * depth;
    const right = broadcast ? broadcastOffset(b, batch, batchShape, 2) : batch * depth * cols;
    for (let i = 0; i < rows; i++) {
      const row = left + i * depth;
      const outRow = (batch * rows + i) * cols;
      for (let j = 0; j < cols; j++) {
        let acc = 0;
        for (let k = 0; k < depth; k++) {
          const prod = checkedMul(a.dtype, aData[row + k], bData[right + k * cols + j]);
          acc = checkedAdd(a.dtype, acc, prod);
        }
        out[outRow + j] = acc;
      }
    }
  }
  return new Tensor(outShape, out, a.dtype, { maxElements });
}

// The peak pass finishes before any writes, so a contiguous prefix can
// be normalized in place. Callers supply a nonempty slice.
function softmaxSlice(data, out, start, end, stride) {
  let peak = data[start];
  for (let p = start + stride; p < end; p += stride) peak = Math.max(peak, data[p]);

  let total = 0;
  let correction = 0;
  for (let p = start; p < end; p += stride) {
    const x = data[p];
    // Opposite signs can overflow subtraction. In this case the gap
    // exceeds 746 and exp(-746) is below half the smallest subnormal.
    const negligible = x < 0 && peak > 0 && (x < -746 || peak > 746);
    const weight = negligible ? 0 : checkedValue('f64', Math.exp(checkedSub('f64', x, peak)));
    out[p] = weight;
    // Kahan summation in increasing axis order retains small tails.
    const y = checkedSub('f64', weight, correction);
    const next = checkedAdd('f64', total, y);
    correction = checkedSub('f64', checkedSub('f64', next, total), y);
    total = next;
  }
  // At least one weight is exp(0) = 1.
  for (let p = start; p < end; p += stride) out[p] = checkedValue('f64', out[p] / total);
}

function softmax(a, { axis, maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = {}) {
  const data = getStorage(a);
  if (a.dtype !== 'f64') throw new TensorFault('DTypeMismatch', { op: 'softmax', dtype: a.dtype });
  const rank = a.shape.length;
  if (axis === undefined) axis = rank - 1;
  if (!Number.isSafeInteger(axis) || axis < 0 || axis >= rank) {
    throw new TensorFault('DimensionError', { axis, rank });
  }
  const { size } = validateShape(a.shape, maxElements);
  const fuel = resolveMaxFuel(maxFuel);
  const required = 3 * size;
  if (required > fuel) {
    throw new TensorFault('FuelExhausted', { op: 'softmax', required, maxFuel: fuel });
  }

  const out = new Float64Array(size);
  const stride = a.strides[axis];
  const span = stride * a.shape[axis];
  for (let block = 0; block < size; block += span) {
    const end = block + span;
    for (let start = block; start < block + stride; start++) {
      softmaxSlice(data, out, start, end, stride);
    }
  }
  return new Tensor(a.shape, out, 'f64', { maxElements });
}

function layerNorm(a, { axis, epsilon, maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = {}) {
  const data = getStorage(a);
  if (a.dtype !== 'f64') throw new TensorFault('DTypeMismatch', { op: 'layerNorm', dtype: a.dtype });
  const rank = a.shape.length;
  if (axis === undefined) axis = rank - 1;
  if (!Number.isSafeInteger(axis) || axis < 0 || axis >= rank) {
    throw new TensorFault('DimensionError', { axis, rank });
  }
  const eps = checkedValue('f64', epsilon);
  if (eps <= 0) throw new TensorFault('DimensionError', { op: 'layerNorm', field: 'epsilon' });
  const { size } = validateShape(a.shape, maxElements);
  const fuel = resolveMaxFuel(maxFuel);
  const required = 4 * size;
  if (required > fuel) {
    throw new TensorFault('FuelExhausted', { op: 'layerNorm', required, maxFuel: fuel });
  }

  const out = new Float64Array(size);
  const stride = a.strides[axis];
  const length = a.shape[axis];
  const span = stride * length;
  const rootEps = Math.sqrt(eps);
  for (let block = 0; block < size; block += span) {
    const end = block + span;
    for (let start = block; start < block + stride; start++) {
      let lo = data[start];
      let hi = lo;
      for (let p = start + stride; p < end; p += stride) {
        lo = Math.min(lo, data[p]);
        hi = Math.max(hi, data[p]);
      }
      // Shift before scaling to preserve small gaps near a large offset.
      // Never subtract opposite-sign extremes. Scaled offsets lie in [-1, 1].
      const mixed = lo < 0 && hi > 0;
      const origin = mixed ? 0 : lo;
      const extent = mixed ? Math.max(-lo, hi) : checkedSub('f64', hi, lo);
      const scale = Math.max(extent, rootEps);
      let sum = 0;
      let correction = 0;
      for (let p = start; p < end; p += stride) {
        out[p] = checkedValue('f64', checkedSub('f64', data[p], origin) / scale);
        const y = checkedSub('f64', out[p], correction);
        const next = checkedAdd('f64', sum, y);
        correction = checkedSub('f64', checkedSub('f64', next, sum), y);
        sum = next;
      }
      const mean = sum / length;
      let squares = 0;
      correction = 0;
      for (let p = start; p < end; p += stride) {
        const delta = checkedSub('f64', out[p], mean);
        out[p] = delta;
        const y = checkedSub('f64', checkedMul('f64', delta, delta), correction);
        const next = checkedAdd('f64', squares, y);
        correction = checkedSub('f64', checkedSub('f64', next, squares), y);
        squares = next;
      }
      // Either the scaled epsilon is one or the scaled range is at least one.
      const ratio = rootEps / scale;
      const denom = Math.sqrt(checkedAdd('f64', squares / length, checkedMul('f64', ratio, ratio)));
      for (let p = start; p < end; p += stride) out[p] = checkedValue('f64', out[p] / denom);
    }
  }
  return new Tensor(a.shape, out, 'f64', { maxElements });
}

function batchedTranspose(a, { maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = {}) {
  const data = getStorage(a);
  if (a.shape.length < 3) throw new TensorFault('ShapeMismatch', { op: 'batchedTranspose' });
  const rows = a.shape.at(-2), cols = a.shape.at(-1);
  const shape = [...a.shape.slice(0, -2), cols, rows];
  const { size } = validateShape(shape, maxElements);
  const fuel = resolveMaxFuel(maxFuel);
  if (size > fuel) {
    throw new TensorFault('FuelExhausted', { op: 'batchedTranspose', required: size, maxFuel: fuel });
  }
  const out = a.dtype === 'i32' ? new Int32Array(size) : new Float64Array(size);
  for (let base = 0; base < size; base += rows * cols) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) out[base + c * rows + r] = data[base + r * cols + c];
    }
  }
  return new Tensor(shape, out, a.dtype, { maxElements });
}

function causalAttention(q, k, v, output, maxElements, fuel) {
  const op = 'scaledDotProductAttention';
  const length = q.shape.at(-2), depth = q.shape.at(-1), width = v.shape.at(-1);
  const batches = q.size / (length * depth);
  // One checked dot, scale, three softmax visits and W weighted
  // multiply-adds per visible pair. Dense score shape was validated.
  const pairs = batches * length * (length + 1) / 2;
  const required = pairs * (depth + 4 + width);
  if (required > fuel) throw new TensorFault('FuelExhausted', { op, required, maxFuel: fuel });

  const query = getStorage(q), key = getStorage(k), value = getStorage(v);
  const weights = new Float64Array(length);
  const out = new Float64Array(output);
  const factor = 1 / Math.sqrt(depth);
  for (let batch = 0; batch < batches; batch++) {
    const base = batch * length;
    for (let i = 0; i < length; i++) {
      const row = (base + i) * depth;
      for (let j = 0; j <= i; j++) {
        const offset = (base + j) * depth;
        let dot = 0;
        for (let d = 0; d < depth; d++) {
          dot = checkedAdd('f64', dot, checkedMul('f64', query[row + d], key[offset + d]));
        }
        weights[j] = checkedMul('f64', dot, factor);
      }
      // Neither future keys nor stale weights from a previous head enter
      // the peak, denominator, or weighted value sum.
      softmaxSlice(weights, weights, 0, i + 1, 1);
      for (let c = 0; c < width; c++) {
        let acc = 0;
        for (let j = 0; j <= i; j++) {
          acc = checkedAdd('f64', acc, checkedMul('f64', weights[j], value[(base + j) * width + c]));
        }
        out[(base + i) * width + c] = acc;
      }
    }
  }
  return new Tensor(v.shape, out, 'f64', { maxElements });
}

function scaledDotProductAttention(q, k, v, options = {}) {
  const op = 'scaledDotProductAttention';
  // Refuse unsupported requests such as masking instead of silently
  // computing unrestricted attention.
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null) ||
      Reflect.ownKeys(options).some(key => key !== 'maxElements' && key !== 'maxFuel' && key !== 'causal')) {
    throw new TensorFault('DimensionError', { op, field: 'options' });
  }
  const { maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = options;
  const causal = Object.hasOwn(options, 'causal') ? options.causal : false;
  if (typeof causal !== 'boolean') throw new TensorFault('DimensionError', { op, field: 'causal' });
  for (const input of [q, k, v]) {
    getStorage(input);
    if (input.dtype !== 'f64') throw new TensorFault('DTypeMismatch', { op, dtype: input.dtype });
  }
  const batch = q.shape.slice(0, -2);
  const rows = q.shape.at(-2), depth = q.shape.at(-1);
  const keys = k.shape.at(-2), width = v.shape.at(-1);
  if (!batch.length || k.shape.length !== q.shape.length || v.shape.length !== q.shape.length ||
      batch.some((dim, i) => dim !== k.shape[i] || dim !== v.shape[i]) ||
      depth !== k.shape.at(-1) || keys !== v.shape.at(-2) || (causal && rows !== keys)) {
    throw new TensorFault('ShapeMismatch', { op, query: q.shape, key: k.shape, value: v.shape });
  }
  for (const input of [q, k, v]) validateShape(input.shape, maxElements);
  const scores = validateShape([...batch, rows, keys], maxElements).size;
  const output = validateShape([...batch, rows, width], maxElements).size;
  const fuel = resolveMaxFuel(maxFuel);
  if (causal) return causalAttention(q, k, v, output, maxElements, fuel);
  // Preflight all five stages before allocating. Products are bounded
  // by HARD_MAX_ELEMENTS squared and the sum is an exact safe integer.
  const required = k.size + scores * depth + scores + 3 * scores + output * keys;
  if (required > fuel) throw new TensorFault('FuelExhausted', { op, required, maxFuel: fuel });

  const kt = batchedTranspose(k, { maxElements, maxFuel: k.size });
  const dots = batchedMatmul(q, kt, { maxElements, maxFuel: scores * depth });
  const logits = scale(dots, 1 / Math.sqrt(depth), { maxElements, maxFuel: scores });
  const weights = softmax(logits, { maxElements, maxFuel: 3 * scores });
  return batchedMatmul(weights, v, { maxElements, maxFuel: output * keys });
}

function reduceSlice(values, dtype, op) {
  if (op === 'sum') {
    let acc = 0;
    for (let i = 0; i < values.length; i++) acc = checkedAdd(dtype, acc, values[i]);
    return acc;
  }
  if (op === 'min') {
    let best = checkedValue(dtype, values[0]);
    for (let i = 1; i < values.length; i++) {
      const v = checkedValue(dtype, values[i]);
      if (v < best) best = v;
    }
    return best;
  }
  if (op === 'max') {
    let best = checkedValue(dtype, values[0]);
    for (let i = 1; i < values.length; i++) {
      const v = checkedValue(dtype, values[i]);
      if (v > best) best = v;
    }
    return best;
  }
  if (op === 'mean') {
    if (dtype !== 'f64') {
      throw new TensorFault('DTypeMismatch', { op: 'mean', dtype });
    }
    let acc = 0;
    for (let i = 0; i < values.length; i++) acc = checkedAdd('f64', acc, values[i]);
    return checkedValue('f64', acc / values.length);
  }
  if (op === 'argmax') {
    let bestIdx = 0;
    let bestVal = checkedValue(dtype, values[0]);
    for (let i = 1; i < values.length; i++) {
      const v = checkedValue(dtype, values[i]);
      if (v > bestVal) {
        bestVal = v;
        bestIdx = i;
      }
    }
    return bestIdx;
  }
  throw new TensorFault('DimensionError', { op });
}

// Axis lists select a set, never a sequence of intermediate reductions.
function reduceAxes(a, data, op, axes, maxElements) {
  const rank = a.shape.length;
  const count = axes.length;
  if (!Number.isSafeInteger(count) || count < 1 || count > rank) {
    throw new TensorFault('DimensionError', { count, rank });
  }
  const selected = new Set();
  for (let i = 0; i < count; i++) {
    const axis = Object.hasOwn(axes, i) ? axes[i] : undefined;
    if (!Number.isSafeInteger(axis) || axis < 0 || axis >= rank || selected.has(axis)) {
      throw new TensorFault('DimensionError', { axis, rank });
    }
    selected.add(axis);
  }
  if (op !== 'sum' && op !== 'max') throw new TensorFault('DimensionError', { op });

  const kept = [], reduced = [];
  for (let i = 0; i < rank; i++) {
    if (selected.has(i)) reduced.push(i);
    else kept.push(i);
  }
  const outShape = kept.map(i => a.shape[i]);
  const { size } = validateShape(outShape, maxElements);
  const out = a.dtype === 'i32' ? new Int32Array(size) : new Float64Array(size);
  const terms = a.size / size;

  // Decode a row-major index over a subset of dimensions. At most four
  // coordinates, no per-element allocation or materialized slices.
  function offset(flat, dims) {
    let result = 0;
    for (let i = dims.length - 1; i >= 0; i--) {
      const axis = dims[i], length = a.shape[axis];
      result += (flat % length) * a.strides[axis];
      flat = Math.floor(flat / length);
    }
    return result;
  }

  // Complete one output before starting the next, as for integer axis.
  for (let i = 0; i < size; i++) {
    const base = offset(i, kept);
    let acc = op === 'sum' ? 0 : data[base];
    for (let j = op === 'sum' ? 0 : 1; j < terms; j++) {
      const value = data[base + offset(j, reduced)];
      if (op === 'sum') acc = checkedAdd(a.dtype, acc, value);
      else if (value > acc) acc = value;
    }
    out[i] = acc;
  }
  return new Tensor(outShape, out, a.dtype, { maxElements });
}

function reduce(a, op, { axis = null, maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL } = {}) {
  if (!(a instanceof Tensor)) throw new TensorFault('DTypeMismatch', { reason: 'ExpectedTensor' });
  const aData = getStorage(a);
  const fuel = resolveMaxFuel(maxFuel);
  if (a.size > fuel) {
    throw new TensorFault('FuelExhausted', { op: 'reduce:' + op, required: a.size, maxFuel: fuel });
  }
  if (axis === null) {
    return reduceSlice(aData, a.dtype, op);
  }
  if (Array.isArray(axis)) return reduceAxes(a, aData, op, axis, maxElements);
  if (!Number.isSafeInteger(axis) || axis < 0 || axis >= a.shape.length) {
    throw new TensorFault('DimensionError', { axis, rank: a.shape.length });
  }
  const outShape = a.shape.filter((_, idx) => idx !== axis);
  const { size: outSize } = validateShape(outShape, maxElements);
  const outDType = op === 'argmax' ? 'i32' : a.dtype;
  const out = outDType === 'i32' ? new Int32Array(outSize) : new Float64Array(outSize);

  const axisLen = a.shape[axis];
  const outerSize = a.shape.slice(0, axis).reduce((acc, d) => acc * d, 1);
  const innerSize = a.shape.slice(axis + 1).reduce((acc, d) => acc * d, 1);
  const slice = a.dtype === 'i32' ? new Int32Array(axisLen) : new Float64Array(axisLen);

  let outIdx = 0;
  for (let outer = 0; outer < outerSize; outer++) {
    for (let inner = 0; inner < innerSize; inner++) {
      for (let k = 0; k < axisLen; k++) {
        const flat = (outer * axisLen + k) * innerSize + inner;
        slice[k] = aData[flat];
      }
      out[outIdx++] = reduceSlice(slice, a.dtype, op);
    }
  }
  return new Tensor(outShape, out, outDType, { maxElements });
}

module.exports = {
  Tensor,
  TensorFault,
  add,
  sub,
  mul,
  scale,
  dot,
  matmul,
  batchedMatmul,
  softmax,
  layerNorm,
  batchedTranspose,
  scaledDotProductAttention,
  reduce,
  MAX_RANK,
  DEFAULT_MAX_ELEMENTS,
  HARD_MAX_ELEMENTS,
  DEFAULT_MAX_FUEL,
};
