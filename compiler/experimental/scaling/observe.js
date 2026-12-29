'use strict';
// Private, fixed-fixture timing driver. Install test-only observers before
// module destructuring. Never substitute a parsed tree or verified result.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const clock = process.hrtime.bigint;
let sample;
function observe(mod, name) {
  const fn = mod[name];
  mod[name] = (...args) => {
    const start = clock();
    const result = fn(...args);
    const ns = Number(clock()-start);
    assert.equal(sample[name],undefined);
    sample[name] = ns;
    return result;
  };
}
const pure = require('../../../runelle/pure');
observe(pure,'parseScalar');
const scalar = require('../../scalar');
observe(scalar,'lower');
observe(scalar,'verify');
const { compile } = require('../linux-x64');
const send = data => fs.writeSync(1,JSON.stringify(data)+'\n');
function build() {
  sample = {};
  const source = fs.readFileSync('fold.runelle','utf8');
  const start = clock();
  const {object,type} = compile(source,'linux-x64');
  const total = Number(clock()-start);
  assert.equal(type,'Int');
  sample.object = total-sample.lower-sample.verify;
  sample.lower -= sample.parseScalar;
  assert(Object.values(sample).every(n=>n>0) && Object.keys(sample).length===4);
  fs.writeFileSync('fold.o',object,{flag:'wx'});
  send(sample);
}
if (process.argv[2] === 'session') {
  const cmd = Buffer.alloc(1);
  send('ready');
  while (fs.readSync(0,cmd,0,1,null)) {
    assert.equal(cmd[0],1);
    build();
  }
} else {
  assert.equal(process.argv.length,2);
  build();
}
