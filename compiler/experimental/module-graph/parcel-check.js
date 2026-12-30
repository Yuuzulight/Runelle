'use strict';
// Review only. Accept already resolved strings, never paths, packages or binaries.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {parse,run,evaluate,snapshotInput,parseScalarBytesV1} = require('../../../runelle/pure');
const {profilePure} = require('../../../tools/profiler');
const {encode,decode} = require('../form-input');
const linux = require('../typed-slots/source');
const wasm = require('../typed-wasm');
const {moduleInput} = require('../form-ir');

const digest = source => createHash('sha256').update(source,'utf8').digest('hex');
const fault = (fn,code,line) => assert.throws(fn,e =>
  e.detail?.code===code && (line===undefined || e.detail.line===line),code);

function checkParcel(entry,libs) {
  // Private readings, outbound, returns and tariff files in that order.
  assert.deepEqual([entry,...libs].map(digest),[
    '6ac55a30e14ac52f8c6dd0c810b5533ff2914769e665f5d4e972c087385db472',
    'b8005e12bddcfc4dedbbf8061a7b587634d2ed6c49002969c7f77a05d5d4e8a8',
    '4d38f72e6c616515d53d0310c9863cbd690ec0fcae695a4bddafb8397d59a282',
    '7f12039dfa327a80197a445b5e6506792fc935cb71eeeb5121c61e26596ef7a3'
  ]);
  const sample = Uint8Array.of(13,34,7);
  for (const units of [libs,[...libs].reverse()]) {
    const {root,functions,hasInput} = parse(entry,units);
    assert.equal(hasInput,true);
    const ship = functions.get('ship').body, collect = functions.get('collect').body;
    assert.deepEqual([ship.args[0].value,collect.args[0].value],[225,120]);
    assert(ship.args[1].fn && ship.args[1].fn===collect.args[1].fn);
    // Static values in each source frame, counting both arms and treating
    // a call as one value plus its arguments. No inlining or IR synthesis.
    const size = n => 1+(n.args || []).reduce((sum,arg)=>sum+size(arg),0);
    const frames = [root,ship,collect,functions.get('grams').body,ship.args[1].fn.body];
    assert.deepEqual(frames.map(size),[17,4,4,5,7]);
    for (const [input,cost,want] of [[sample,64,1025],[new Uint8Array(0),6,-1]]) {
      for (const maxFuel of [0,cost-1,cost,cost+1,10000]) {
        const p = profilePure(entry,{sources:units,input,maxFuel});
        assert.equal(p.fuel.used,Math.min(cost,maxFuel));
        assert.equal(p.fuel.remaining,Math.max(0,maxFuel-cost));
        if (maxFuel<cost) assert.equal(p.fault.code,'Limit');
        else assert.equal(p.value,want);
      }
    }
    assert.equal(run(entry,sample,units),1025);
    fault(()=>wasm.compileModule16(entry,units,'wasm32-unknown-unknown'),'UnsupportedBytes',1);
    fault(()=>wasm.bindModule16(entry,units),'UnsupportedBytes',1);
    if (process.platform==='linux' && process.arch==='x64')
      fault(()=>linux.compileModule16(entry,units,'linux-x64'),'UnsupportedBytes',1);
  }
  fault(()=>moduleInput.lower(JSON.stringify([entry,libs])),'ModuleFoldProfile');
  fault(()=>parseScalarBytesV1(entry),'UnsupportedModules');
  fault(()=>run(entry,undefined,libs.slice(0,2)),'MissingModule');
  const detached = new Uint8Array(1);
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  for (const [value,code] of [[undefined,'MissingInput'],[new Uint8Array(257),'InputLimit'],
    [null,'InputType'],[[13,34,7],'InputType'],[new Int8Array(3),'InputType'],
    [detached,'InputType'],[new Uint8Array(new SharedArrayBuffer(257)),'InputType']]) {
    fault(()=>run(entry,value,libs),code);
    fault(()=>encode(value),code);
    fault(()=>profilePure(entry,{sources:libs,input:value,maxFuel:0}),code);
  }

  const {root} = parse(entry,libs);
  let cases = 0;
  function check(input) {
    const want = input.length===3 ?
      570+65*Array.from(input,x=>Math.ceil(x/10)).reduce((a,b)=>a+b) : -1;
    assert.equal(run(entry,input,libs),want);
    const p = profilePure(entry,{sources:libs,input,maxTraceEvents:0});
    assert.equal(p.value,want);
    assert.equal(p.fuel.used,input.length===3?64:6);
    assert.equal(p.opCounts.byte ?? 0,input.length===3?3:0);
    const snapshot = snapshotInput(true,input);
    const frame = encode(input);
    input.fill(0);
    const owned = decode(frame);
    frame.fill(0);
    assert(Object.isFrozen(owned));
    assert.deepEqual(owned,Array.from(snapshot));
    assert.equal(evaluate(root,[],snapshot),want);
    assert.equal(evaluate(root,[],owned),want);
    cases++;
  }
  for (let n=0;n<=256;n++) check(new Uint8Array(n).fill(255));
  for (let i=0;i<3;i++) for (let b=0;b<=255;b++) {
    const input = sample.slice();
    input[i] = b;
    check(input);
  }
  return {interpreterCases:cases,compiled:false};
}
module.exports = {checkParcel};
