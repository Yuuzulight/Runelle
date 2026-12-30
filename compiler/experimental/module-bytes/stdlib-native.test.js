'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runStdlibProof, STDLIB_SPECS, UNSUPPORTED_STDLIB } = require('./stdlib-proof');

test('all pure/Bytes stdlib modules compile natively with 3-way parity and struct modules fail closed', () => {
  const { results, rejected } = runStdlibProof();
  assert.equal(results.length, STDLIB_SPECS.length);
  assert.equal(rejected.length, UNSUPPORTED_STDLIB.length);
  for (const r of results) {
    assert(r.frames >= 1);
    assert(r.textBytes > 0);
    assert(r.wasmBytes > 0);
    assert(r.observations > 0);
  }
  for (const u of rejected) {
    assert.equal(u.fault, 'UnsupportedData');
  }
});
