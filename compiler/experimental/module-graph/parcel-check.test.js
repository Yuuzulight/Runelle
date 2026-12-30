'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {run,snapshotInput,evaluate,parse} = require('../../../runelle/pure');
const {profilePure} = require('../../../tools/profiler');
const {encode,decode} = require('../form-input');
const {checkParcel} = require('./parcel-check');

// Independent fault controls. The original parcel guards every byte read.
const libs = ['domain Scale rune factor:Int=2; export art scale(x:Int)->Int{return mul(x,factor)}'];
const prefix = 'system input Bytes access Scale.scale art read(i:Int)->Int{return byte(input(),i)} return ';
const fault = code => e=>e.detail?.code===code;

test('link and snapshot checks precede fuel, then first failing operand wins',()=>{
  for (const [body,code,cost] of [
    ['add(invoke scale(read(1)),div(1,0))','Bounds',7],
    ['add(div(1,0),invoke scale(read(1)))','Division',4],
    ['add(invoke scale(2147483647),read(1))','Overflow',6]
  ]) {
    const source = prefix+body, input = Uint8Array.of(7);
    const profile = (input,maxFuel,sources=libs)=>profilePure(source,{input,maxFuel,sources});
    assert.throws(()=>profile(undefined,0,[]),fault('MissingModule'));
    assert.throws(()=>profile(undefined,0),fault('MissingInput'));
    assert.throws(()=>profile(new Uint8Array(257),0),fault('InputLimit'));
    assert.throws(()=>profile(null,0),fault('InputType'));
    assert.throws(()=>run(source,input,libs),fault(code));
    for (const budget of [0,cost-1,cost,10000]) {
      const p = profile(input,budget);
      assert.equal(p.fault.code,budget<cost?'Limit':code);
      assert.equal(p.fuel.used,Math.min(budget,cost));
    }
  }
});

test('one owned snapshot per call, malformed private frames refused before evaluation',()=>{
  const source = prefix+'invoke scale(read(0))';
  const {root} = parse(source,libs);
  const bytes = Uint8Array.of(0,255,0).subarray(1,2);
  const snapshot = snapshotInput(true,bytes), frame = encode(bytes);
  bytes.fill(1);
  const owned = decode(frame);
  assert(Object.isFrozen(owned));
  for (const [i,value] of [[0,2],[5,2],[9,1],[263,1]]) {
    const broken = frame.slice();
    broken[i] = value;
    assert.throws(()=>decode(broken),/Invalid input frame/);
  }
  assert.throws(()=>decode(frame.subarray(1)),/Invalid input frame/);
  frame.fill(0);
  assert.equal(evaluate(root,[],owned),510);
  assert.equal(evaluate(root,[],snapshot),510);
  assert.equal(run(source,bytes,libs),2);
  assert.throws(()=>checkParcel(source,libs),assert.AssertionError);
});
