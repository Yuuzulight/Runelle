'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PROFILE_SCHEMA, profilePure } = require('./index');

const rootDir = path.join(__dirname, '..', '..');

test('profiles Runelle pure programs with deterministic step counts, fuel, watermarks, and JSON output', () => {
  const sumSrc = fs.readFileSync(path.join(rootDir, 'sum.runelle'), 'utf8');
  const p1 = profilePure(sumSrc);
  const p2 = profilePure(sumSrc);

  assert.equal(p1.schema, PROFILE_SCHEMA);
  assert.equal(p1.status, 'ok');
  assert.equal(p1.value, 10);
  assert.equal(p1.steps > 0, true);
  assert.equal(p1.fuel.used, p1.steps);
  assert.equal(p1.fuel.remaining, 10000 - p1.fuel.used);
  assert.equal(p1.memory.maxCallDepth, 2);
  assert.equal(p1.functions.step.calls, 10);
  assert.equal(p1.functions.choose.calls, 10);
  assert.equal(p1.trace.truncated, false);
  // Byte-for-byte deterministic JSON trace output.
  assert.equal(p1.toJSON(), p2.toJSON());
});

test('tracks collection slot, UTF-8 string, and byte-input memory watermarks', () => {
  const colSrc = `
    program
    collection Nums(Int, 4)
    return Nums().push(10).push(20).push(30).size()
  `;
  const cp = profilePure(colSrc);
  assert.equal(cp.status, 'ok');
  assert.equal(cp.value, 3);
  assert.equal(cp.memory.peakSlotsUsed, 1 + 2 + 3);

  const strSrc = `
    program strings
    fn greet(n: Int) -> String { return "count=\${n}" }
    return greet(42)
  `;
  const sp = profilePure(strSrc);
  assert.equal(sp.status, 'ok');
  assert.equal(sp.value, 'count=42');
  assert.equal(sp.memory.peakTextBytesUsed, 8);
  assert.equal(sp.fuel.used > sp.steps, true);

  const scanSrc = fs.readFileSync(path.join(rootDir, 'scan.runelle'), 'utf8');
  const bp = profilePure(scanSrc, { input: Buffer.from('12345+6') });
  assert.equal(bp.status, 'ok');
  assert.equal(bp.value, 5);
  assert.equal(bp.memory.inputBytes, 7);
});

test('records faults and enforces trace event truncation deterministically', () => {
  const ovf = profilePure('program return add(2147483647, 1)');
  assert.equal(ovf.status, 'fault');
  assert.equal(ovf.fault.code, 'Overflow');
  assert.equal(ovf.trace.events.some(e => e.kind === 'fault' && e.code === 'Overflow'), true);

  const sumSrc = fs.readFileSync(path.join(rootDir, 'sum.runelle'), 'utf8');
  const capped = profilePure(sumSrc, { maxTraceEvents: 2 });
  assert.equal(capped.status, 'ok');
  assert.equal(capped.trace.events.length, 2);
  assert.equal(capped.trace.truncated, true);
  assert.equal(capped.trace.totalRecorded > 2, true);
});

test('regression P1-5: rejects spoofed input length, SharedArrayBuffer, and non-integer fuel', () => {
  const bytesSrc = 'program input Bytes return length(input())';
  const spoofed = new Uint8Array(300);
  Object.defineProperty(spoofed, 'length', { value: 1 });
  assert.throws(
    () => profilePure(bytesSrc, { input: spoofed }),
    err => err.detail?.code === 'InputLimit',
  );

  const shared = new Uint8Array(new SharedArrayBuffer(4));
  assert.throws(
    () => profilePure(bytesSrc, { input: shared }),
    err => err.detail?.code === 'InputType',
  );

  // Non-integer and negative fuel must be rejected instead of bypassing decrement checks.
  for (const badFuel of [0.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => profilePure('program return 1', { maxFuel: badFuel }),
      err => err.detail?.code === 'Limit',
    );
  }
});

test('regression R2-P2-4: rejects detached and out-of-bounds resizable ArrayBuffer views with InputType', () => {
  const bytesSrc = 'program input Bytes return length(input())';

  // Out-of-bounds view after shrinking a resizable ArrayBuffer
  const resizable = new ArrayBuffer(16, { maxByteLength: 32 });
  const oobView = new Uint8Array(resizable, 8, 4);
  resizable.resize(4);
  assert.throws(
    () => profilePure(bytesSrc, { input: oobView }),
    err => err.detail?.code === 'InputType',
  );

  // Detached ArrayBuffer view after transfer()
  const detachable = new ArrayBuffer(8);
  const detachedView = new Uint8Array(detachable);
  detachable.transfer();
  assert.throws(
    () => profilePure(bytesSrc, { input: detachedView }),
    err => err.detail?.code === 'InputType',
  );
});
