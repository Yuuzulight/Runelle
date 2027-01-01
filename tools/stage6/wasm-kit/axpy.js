'use strict';
// A grant selects one reviewed computation. Neither the instance nor its
// mutable linear memory crosses this boundary.
const {createHash} = require('node:crypto');
const {types} = require('node:util');
const digest = 'bd003fcef70c00189fc4635b60c3ccd569940b53e0d39e52ceb57cc0428f5923';
const grants = new WeakMap();
const maxRows = 2730;
const stride = maxRows * 8;

// Use internal slots even when a view shadows length, buffer or set.
const typed = Object.getPrototypeOf(Float64Array.prototype);
const lengthOf = Object.getOwnPropertyDescriptor(typed, 'length').get;
const bufferOf = Object.getOwnPropertyDescriptor(typed, 'buffer').get;
const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable').get;

function grantAxpy(bytes) {
  if (!types.isUint8Array(bytes) || lengthOf.call(bytes) !== 509)
    throw new TypeError('Expected the reviewed axpy module');
  const snapshot = new Uint8Array(bytes);
  if (createHash('sha256').update(snapshot).digest('hex') !== digest)
    throw new Error('Unexpected axpy module hash');
  const mod = new WebAssembly.Module(snapshot);
  if (WebAssembly.Module.imports(mod).length) throw new Error('Unexpected imports');
  const cap = Object.freeze(Object.create(null));
  grants.set(cap, mod);
  return cap;
}

function runAxpy(cap, n, alpha, x, y, out) {
  const mod = grants.get(cap);
  if (!mod) throw new Error('Missing axpy capability');
  if (!Number.isInteger(n) || n < 1 || n > maxRows) throw new RangeError('Count');
  const buffers = new Set();
  for (const view of [x, y, out]) {
    if (!types.isFloat64Array(view) || lengthOf.call(view) !== n)
      throw new TypeError('Expected exactly n Float64 elements');
    const buf = bufferOf.call(view);
    if (types.isSharedArrayBuffer(buf) || resizable.call(buf) || buffers.has(buf))
      throw new TypeError('Expected distinct fixed private buffers');
    buffers.add(buf);
  }
  if (!Number.isFinite(alpha)) throw new RangeError('Nonfinite scale');
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i]))
      throw new RangeError('Nonfinite input');
  }

  const {memory, axpy} = new WebAssembly.Instance(mod).exports;
  const page = new DataView(memory.buffer);
  if (page.byteLength !== 65536) throw new Error('Unexpected memory size');
  for (let i = 0; i < n; i++) {
    page.setFloat64(i * 8, x[i], true);
    page.setFloat64(stride + i * 8, y[i], true);
    page.setFloat64(2 * stride + i * 8, NaN, true);
  }
  if (axpy(BigInt(n), alpha) !== BigInt(n)) throw new Error('Incomplete axpy');
  const staged = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const value = page.getFloat64(2 * stride + i * 8, true);
    if (!Number.isFinite(value) || !Object.is(value, alpha * x[i] + y[i]))
      throw new Error('Invalid axpy result');
    staged[i] = value;
  }
  typed.set.call(out, staged);
}
module.exports = {grantAxpy, runAxpy};
