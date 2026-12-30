'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runStdlibProof, STDLIB_SPECS, UNSUPPORTED_STDLIB } = require('./stdlib-proof');

test('all 9/9 stdlib modules compile natively with exact parity (incl. math & signed via extended SROA)', () => {
  const { results, rejected } = runStdlibProof();
  assert.equal(results.length, 9);
  assert.equal(results.length, STDLIB_SPECS.length);
  assert.equal(rejected.length, 0);
  assert.equal(UNSUPPORTED_STDLIB.length, 0);
  for (const r of results) {
    assert(r.frames >= 1);
    assert(r.textBytes > 0);
    assert(r.wasmBytes > 0);
    assert(r.observations > 0);
  }
});
