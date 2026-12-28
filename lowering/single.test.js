'use strict';

// Run as a standalone Node script so the reference bridge captures the
// counter before its first require. Neither production API takes a test hook.
const assert = require('node:assert/strict');
const pure = require('../runelle/pure');
const result = require('../runelle/result');
const { verify } = require('../compiler/scalar');
const originalRun = pure.run;
const originalDetach = result.detach;
let scalar = 0, producers = 0, detached;
try {
  pure.run = (...args) => {
    scalar++;
    return originalRun(...args);
  };
  result.detach = (data,type,produce) => {
    assert.equal(type,'Output');
    detached = originalDetach(data,type,() => {
      producers++;
      return produce();
    });
    return detached;
  };
  const reference = require('./bridge');
  const single = require('./single');
  assert.ok(single.source.length <= 8192);
  assert.equal(single.source,reference.prefix+'return lower(tree())');

  function compare(input,calls) {
    scalar = producers = 0;
    detached = undefined;
    const expected = reference.compile(input);
    assert.equal(scalar,calls);
    assert.equal(producers,0);
    scalar = 0;
    const actual = single.compile(input);
    assert.equal(producers,1);
    assert.equal(scalar,0);
    assert.deepEqual(actual,expected);
    assert.equal(Object.getPrototypeOf(detached),null);
    assert.ok(Object.isFrozen(detached));
    assert.ok(Buffer.byteLength(JSON.stringify(detached)) <= 4096);
    if (detached.fault < 0) {
      assert.deepEqual(actual,{fault:detached.fault});
      assert.equal(detached.code.length,0);
      return;
    }
    assert.equal(detached.fault,0);
    assert.ok(Object.isFrozen(detached.code));
    assert.equal(detached.code.length,actual.records.length);
    for (const n of detached.code) {
      assert.ok(Object.isFrozen(n));
      assert.equal(Object.getPrototypeOf(n),null);
      assert.deepEqual(Object.keys(n),['op','ty','imm','l','r','start','stop']);
    }
    verify(actual.ir);
    return actual;
  }

  const literal = compare(Buffer.from('program return 1'),8);
  const sum = compare(Buffer.from('program return add(1,0)'),22);
  assert.notDeepEqual(literal.ir,sum.ir);
  assert.deepEqual(sum.records,[
    [10,1,1,0,0,19,20],[10,1,0,0,0,21,22],[11,1,0,1,2,15,23],
  ]);
  const view = Buffer.from('!program return 007!').subarray(1,-1);
  Object.defineProperty(view,'length',{value:1});
  compare(view,8);
  for (const text of ['program return add(999,999)','program return add ( 001 , 02 ) ',
    'program return add ( 1 , 2 ) ']) compare(Buffer.from(text),22);
  for (const text of ['', 'program return 1ms','program return add(1,',
    'program return add(1,2) x','program return add ( 1 , 2 ) 9ms',
    'program return 1000','program return 1\0','x'.repeat(256)])
    compare(Buffer.from(text),1);

  const reject = (code,action) => assert.throws(action,e => e.detail?.code === code);
  producers = 0;
  reject('ResultType',() => pure.runResult(single.source,Buffer.alloc(0),'Parse'));
  assert.equal(producers,0);
  reject('InputLimit',() => single.compile(Buffer.alloc(257)));
  reject('InputType',() => single.compile(new Uint8Array(new SharedArrayBuffer(1))));
  // One shared fuel budget must cover the entire front end and producer.
  const charged = n => pure.runResult(reference.prefix+
    'fn keep(o:Output,i:Int)->Output{return o}return repeat('+n+',lower(tree()),keep)',
    Buffer.from('program return add ( 001 , 02 ) '),'Output');
  producers = 0;
  assert.equal(charged(4349).code.length,3);
  assert.equal(producers,1);
  reject('Limit',() => charged(4350));
  assert.equal(producers,2);
  console.log('Single producer fixtures passed',single.source.length);
} finally {
  pure.run = originalRun;
  result.detach = originalDetach;
}
