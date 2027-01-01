'use strict';

// Run with node check-arena.js /absolute/path/to/trusted/rc6_3.
// Each raw export expects only BigInt arguments. JS maps the u64 bits
// through i64, so a host must range-check arguments before invoking Wasm.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const path = require('node:path');

function checkArena(rc) {
  const build = () => execFileSync(rc,
    ['--target', 'wasm32', path.join(__dirname, 'arena.runelle')], {timeout: 5000});
  const bytes = build();
  assert.deepEqual(bytes, build());
  assert(WebAssembly.validate(bytes));
  const mod = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod), []);
  const names = ['alloc', 'length', 'load', 'store', 'release'];
  assert.deepEqual(WebAssembly.Module.exports(mod), [
    {name: 'memory', kind: 'memory'},
    ...names.map(op => ({name: 'arena_' + op, kind: 'function'}))
  ]);
  const fresh = () => new WebAssembly.Instance(mod).exports;
  const api = fresh();
  const {memory, arena_alloc: alloc, arena_length: length,
    arena_load: load, arena_store: store, arena_release: release} = api;
  assert.equal(memory.buffer.byteLength, 65536);
  assert.throws(() => memory.grow(1), RangeError);
  const page = new Uint8Array(memory.buffer);
  const snapshot = () => Buffer.from(page);
  function refused(action) {
    const before = snapshot();
    assert.throws(action, WebAssembly.RuntimeError);
    assert.deepEqual(snapshot(), before);
  }
  function invalidHandle(h) {
    refused(() => length(h));
    refused(() => load(h, 0n));
    refused(() => store(h, 0n, 7n));
    refused(() => release(h));
  }

  for (const n of [0n, 127n, -1n, 1n << 32n]) refused(() => alloc(n));
  for (const h of [0n, 63n, 64n, -1n, 1n << 63n]) invalidHandle(h);
  const handles = [];
  for (let i = 0n; i < 64n; i++) {
    const h = alloc(126n);
    assert.equal(h, 64n + i);
    handles.push(h);
    assert.equal(length(h), 126n);
    for (let j = 0n; j < 126n; j++) {
      assert.equal(load(h, j), 0n);
      assert.equal(store(h, j, (i << 32n) + j + 1n), 0n);
    }
  }
  const full = snapshot();
  assert.equal(alloc(1n), 0n);
  assert.deepEqual(snapshot(), full);
  for (const h of [handles[0], handles[63]]) {
    for (const i of [126n, 127n, 1n << 61n, -1n]) {
      refused(() => load(h, i));
      refused(() => store(h, i, 0n));
    }
  }
  invalidHandle(handles[0] + 64n);
  const other = fresh();
  assert.throws(() => other.arena_length(handles[0]), WebAssembly.RuntimeError);
  // Numbers can coincide across instances. The pages must still be isolated.
  const sameNumber = other.arena_alloc(1n);
  assert.equal(sameNumber, handles[0]);
  assert.equal(other.arena_load(sameNumber, 0n), 0n);
  other.arena_store(sameNumber, 0n, 19n);
  assert.deepEqual(snapshot(), full);

  for (let i = 0n; i < 64n; i++) {
    const h = handles[i];
    for (let j = 0n; j < 126n; j++) {
      assert.equal(load(h, j), (i << 32n) + j + 1n);
    }
  }
  const old = handles[31];
  assert.equal(release(old), 0n);
  assert.deepEqual(page.slice(31 * 1024 + 8, 32 * 1024), new Uint8Array(1016));
  invalidHandle(old);
  const small = alloc(1n);
  assert.equal(small, old + 64n);
  assert.equal(length(small), 1n);
  assert.equal(load(small, 0n), 0n);
  refused(() => store(small, 1n, 42n));
  refused(() => load(small, 1n));
  invalidHandle(old);
  for (const value of [0n, 1n << 63n, (1n << 64n) - 1n]) {
    store(small, 0n, value);
    assert.equal(BigInt.asUintN(64, load(small, 0n)), value);
  }
  release(small);
  const large = alloc(126n);
  invalidHandle(small);
  for (let i = 0n; i < 126n; i++) assert.equal(load(large, i), 0n);
  // Compare both adjacent ranges to the populated page, including byte 65535.
  assert.deepEqual(snapshot().subarray(0, 31 * 1024), full.subarray(0, 31 * 1024));
  assert.deepEqual(snapshot().subarray(32 * 1024), full.subarray(32 * 1024));

  // Use a separate test page to reach the last generation without 2^57 cycles.
  // This is fixture setup only. The allocator itself never receives a page.
  const end = fresh();
  const view = new DataView(end.memory.buffer);
  const last = (1n << 57n) - 1n;
  view.setBigUint64(0, last - 1n, true);
  const finalHandle = end.arena_alloc(1n);
  assert.equal(finalHandle, last << 6n);
  assert.equal(end.arena_release(finalHandle), 0n);
  assert.equal(end.arena_alloc(1n), 65n);
  assert.throws(() => end.arena_length(finalHandle), WebAssembly.RuntimeError);
  assert.equal(view.getBigUint64(0, true), last);

  // A malformed length must never let a store spill into the next slot.
  view.setBigUint64(1024 + 8, 127n, true);
  const saved = Buffer.from(new Uint8Array(end.memory.buffer));
  assert.throws(() => end.arena_store(65n, 126n, 1n), WebAssembly.RuntimeError);
  assert.deepEqual(Buffer.from(end.memory.buffer), saved);
}
module.exports = checkArena;
if (require.main === module) checkArena(process.argv[2]);
