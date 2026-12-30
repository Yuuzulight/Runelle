'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {run} = require('../../../runelle/pure');
const {graphs,graphs16} = require('./graphs');
const linux = require('../typed-slots/source');
const wasm = require('../typed-wasm');
const oldWeb = require('../module-runes-wasm').compileModulesWithConstants;
const targets = [
  [wasm.compileModule16,oldWeb,'wasm32-unknown-unknown'],
];
if (process.platform==='linux' && process.arch==='x64')
  targets.push([linux.compileModule16,linux.compileModulesWithConstants,'linux-x64']);

test('original 40 graphs keep exact bytes and the old gates stay closed at nine', () => {
  for (const [emit,old,target] of targets) {
    for (const {entry,libs} of graphs())
      assert.deepEqual(emit(entry,libs,target),old(entry,libs,target));
    const {entry,libs} = graphs16().next().value;
    assert.throws(() => old(entry,libs,target),/eight functions/);
    assert.throws(() => emit(entry,libs,'wrong'),/target/);
    assert.throws(() => emit(entry,libs,target,32),/options/);
  }
});

function chain(n) {
  return Array.from({length:n},(_,i) => 'module Unit'+i+' '+
    (i?'import Unit'+(i-1)+'.f'+(i-1)+' ':'')+
    'export fn f'+i+'()->Int{return '+(i?'f'+(i-1)+'()':'5')+'}');
}

test('12 active frames include entry, dead arms and repeat step calls', () => {
  for (const n of [10,11,12]) {
    const libs = chain(n), last = 'f'+(n-1);
    const prefix = 'program import Unit'+(n-1)+'.'+last+' ';
    for (const [tail,depth,value] of [
      ['return '+last+'()',n+1,5],
      ['return if false {0} else {'+last+'()}',n+1,5],
      ['return if true {0} else {'+last+'()}',n+1,0],
      ['fn step(x:Int,i:Int)->Int{return '+last+'()} return repeat(0,1,step)',n+2,1],
      ['fn step(x:Int,i:Int)->Int{return '+last+'()} return repeat(3,1,step)',n+2,5],
    ]) {
      const entry = prefix+tail;
      assert.equal(run(entry,undefined,libs),value);
      for (const [emit,,target] of targets) {
        if (depth>12) assert.throws(() => emit(entry,libs,target),/depth exceeds 12/);
        else assert.equal(emit(entry,libs,target).type,'Int');
      }
    }
  }
});

test('count even unused private functions independently of depth', () => {
  const entry = 'program import M.value return value()';
  for (const n of [16,17]) {
    const helpers = Array.from({length:n-2},(_,i) => 'fn local'+i+'()->Int{return 1}');
    const libs = ['module M '+helpers.join(' ')+' export fn value()->Int{return 2}'];
    assert.equal(run(entry,undefined,libs),2);
    for (const [emit,,target] of targets) {
      if (n===16) assert.equal(emit(entry,libs,target).type,'Int');
      else assert.throws(() => emit(entry,libs,target),/at most 16 functions/);
    }
  }
});

test('bounds on individual bodies, aggregate source and library count remain', () => {
  const entry = 'program import M.value return value()';
  const huge = 'module M export fn value()->Int{return '+'add(1,'.repeat(16)+'1'+')'.repeat(16)+'}';
  const units = chain(5).map(s => s.padEnd(7000));
  for (const [emit,,target] of targets) {
    assert.throws(() => emit(entry,[huge],target),/value limit/);
    for (const libs of [units,chain(17)])
      assert.throws(() => emit(entry,libs,target),e => e.detail?.code==='ModuleLimit');
  }
});
