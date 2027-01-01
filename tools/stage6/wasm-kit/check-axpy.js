'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {grantAxpy, runAxpy} = require('./axpy');

function checkAxpy(rc) {
  const build = () => execFileSync(rc, ['--target', 'wasm32', path.join(__dirname, 'axpy.runelle')],
    {timeout:5000});
  const bytes = build();
  assert.deepEqual(bytes, build());
  assert(WebAssembly.validate(bytes));
  const mod = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod), []);
  assert.deepEqual(WebAssembly.Module.exports(mod), [
    {name:'memory',kind:'memory'}, {name:'axpy',kind:'function'}
  ]);
  assert.throws(() => grantAxpy(bytes.subarray(1)), TypeError);
  const cap = grantAxpy(bytes);
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => grantAxpy(bytes), /module hash/);

  const a = Float64Array.of(1, 2, 3);
  const b = Float64Array.of(2, 4, 6);
  const out = Float64Array.of(1, -0, -2);
  const saved = Buffer.from(new Uint8Array(out.buffer));
  function refused(pattern, ...args) {
    assert.throws(() => runAxpy(...args), pattern);
    assert.deepEqual(Buffer.from(out.buffer), saved);
  }
  for (const denied of [null, {}, mod, Object.create(cap)])
    refused(/capability/, denied, 3, 1, a, b, out);
  for (const n of [0, -1, 1.5, 3n, 2731])
    refused(/Count/, cap, n, 1, a, b, out);
  for (const bad of [new Float32Array(3), new Float64Array(2), new Float64Array(4), [1,2,3]]) {
    refused(/exactly/, cap, 3, 1, bad, b, out);
    refused(/exactly/, cap, 3, 1, a, bad, out);
    refused(/exactly/, cap, 3, 1, a, b, bad);
  }
  const short = new Float64Array(1);
  Object.defineProperty(short, 'length', {value:3});
  refused(/exactly/, cap, 3, 1, short, b, out);
  const same = new Float64Array(out.buffer);
  refused(/distinct/, cap, 3, 1, a, a, out);
  refused(/distinct/, cap, 3, 1, same, b, out);
  refused(/distinct/, cap, 3, 1, a, same, out);
  for (const buf of [new SharedArrayBuffer(24), new ArrayBuffer(24, {maxByteLength:48})])
    refused(/private/, cap, 3, 1, new Float64Array(buf), b, out);
  for (const v of [NaN, Infinity, -Infinity]) {
    const invalid = Float64Array.of(0, 0, v);
    refused(/scale/, cap, 3, v, a, b, out);
    refused(/input/, cap, 3, 1, invalid, b, out);
    refused(/input/, cap, 3, 1, a, invalid, out);
  }
  // The first two results are written into Wasm before the final overflow.
  // Compare the raw trap with the adapter's all-or-nothing host output.
  const raw = new WebAssembly.Instance(mod).exports;
  const page = new DataView(raw.memory.buffer);
  page.setFloat64(0, 2, true);
  page.setFloat64(8, 4, true);
  page.setFloat64(16, Number.MAX_VALUE, true);
  assert.throws(() => raw.axpy(3n, 2), WebAssembly.RuntimeError);
  assert.equal(page.getFloat64(43680, true), 4);
  assert.equal(page.getFloat64(43688, true), 8);
  refused(WebAssembly.RuntimeError, cap, 3, 2, Float64Array.of(2, 4, Number.MAX_VALUE), b, out);
  runAxpy(cap, 3, 2, a, b, out);
  assert.deepEqual(out, Float64Array.of(4, 8, 12));

  for (const n of [1, 3, 127, 2730]) {
    const x = Float64Array.from({length:n}, (_, i) => (i - 17) / 3);
    const y = Float64Array.from({length:n}, (_, i) => (i % 13) / 7);
    x[0] = -0;
    y[0] = -0;
    if (n > 1) { x[1] = Number.MIN_VALUE; y[1] = 0; }
    const expected = x.map((v, i) => 1.25 * v + y[i]);
    const storage = new Float64Array(n + 2).fill(-42);
    runAxpy(cap, n, 1.25, x, y, storage.subarray(1, n + 1));
    assert.deepEqual(storage.subarray(1, n + 1), expected);
    assert.equal(storage[0], -42);
    assert.equal(storage[n + 1], -42);
  }
}
module.exports = checkAxpy;
if (require.main === module) checkAxpy(process.argv[2]);
