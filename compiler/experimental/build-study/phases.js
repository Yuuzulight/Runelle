'use strict';
// Observe one cold invocation. Hook dependencies before destructuring.
// Used only in diagnostic processes, never for clean-build timings.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const source = fs.readFileSync('fold.runelle','utf8');
const clock = process.hrtime.bigint;
const sample = {};
function observe(mod,key) {
  const original = mod[key];
  mod[key] = (...args) => {
    const start = clock();
    const result = original(...args);
    assert.equal(sample[key],undefined);
    sample[key] = Number(clock()-start);
    return result;
  };
}
const pure = require('../../../runelle/pure');
observe(pure,'parseScalar');
if (process.argv[2] === 'direct') {
  const scalar = require('../../scalar');
  observe(scalar,'lower');
  const backend = require('../linux-x64');
  const start = clock();
  const {object} = backend.compile(source,'linux-x64');
  const end = clock();
  sample.object = Number(end-start)-sample.lower;
  sample.lower -= sample.parseScalar;
  assert.deepEqual(object,fs.readFileSync('fold.o'));
} else if (process.argv[2] === 'reference') {
  const ir = require('../../scalar').lower(source);
  require('../../scalar').verify(ir);
  fs.writeFileSync('ref.s',require('../reference').assembly(ir));
  try { console.log(pure.run(source)); }
  catch (e) { console.log(e.detail.code); }
  return;
} else {
  const backend = require('../../pure');
  const start = clock();
  const {rust} = backend.emitPureWithType(source);
  sample.emitRust = Number(clock()-start)-sample.parseScalar;
  assert.equal(rust,fs.readFileSync('scalar.rs','utf8'));
}
assert(sample.parseScalar > 0);
console.log(JSON.stringify(sample));
