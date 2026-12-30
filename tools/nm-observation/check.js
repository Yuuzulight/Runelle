'use strict';

// Synthetic control only. No tool runs or retries here.
const assert = require('node:assert/strict');
const {observe} = require('./observe');
const options = {timeout:5000};
const args = ['-S','main'];
const bytes = Buffer.from('private fixture');
const fault = Object.assign(new Error('private fixture'), {
  code:'ETIMEDOUT', signal:'SIGTERM', status:null, stdout:bytes, stderr:Buffer.alloc(0),
});
let calls = 0;
const probe = observe(function (file, actualArgs, actualOptions) {
  calls++;
  assert.equal(file,'nm');
  assert.equal(actualOptions,options);
  if (calls === 1) return bytes;
  assert.equal(actualArgs,args);
  if (calls === 2) return bytes;
  throw fault;
}, 8);
assert.equal(probe.call('nm',['--version'],options),bytes);
assert.equal(probe.report().total,0);
assert.equal(probe.call('nm',args,options),bytes);
assert.throws(() => probe.call('nm',args,options), error => error === fault);
assert.equal(calls,3);
const row = probe.report();
assert.equal(row.total,2);
assert.equal(row.zero,1);
assert.equal(row.deadlineMismatches,0);
assert.equal(row.failures.length,1);
const {us,...failure} = row.failures[0];
assert(Number.isSafeInteger(us) && us >= 0);
assert.deepEqual(failure,{ordinal:2, code:'ETIMEDOUT', status:null,
  signal:'SIGTERM', stdoutBytes:bytes.length, stderrBytes:0});
fault.code = fault.signal = 'private fixture';
for (let i=0;i<6;i++) assert.throws(() => probe.call('nm',args,options), e => e === fault);
assert.equal(probe.report().failures.length,3);
assert(!JSON.stringify(probe.report()).includes('private fixture'));
console.log('Observer control passed');
