'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, parseScalar, parseScalarConstants, parseScalarModules, run, evaluate } = require('../runelle/pure');
const { lower, lowerModules } = require('./scalar');
const { emitPure, emitPureModules, emitPureConstants } = require('./pure');
const { native, nativeModules } = require('./native');
const { object } = require('./x64');
const cases = require('../examples/modules/compiled-cases');
const { verify } = require('../runelle/verify');
const { replayReport } = require('../runelle/replay');

const fault=(fn,code)=>assert.throws(fn,e=>e.detail?.code===code,code);
function outcome(fn,expected) {
  if (typeof expected==='string') fault(fn,expected);
  else assert.equal(fn(),expected);
}
test('explicit module linking preserves ordinary checked scalar controls, byte-identical object and Rust',()=>{
  for(const {source,sources,inline,expected,name} of cases) {
    const original=parse(source,sources);
    const a=parseScalarModules(source,sources);
    const b=parseScalarModules(source,[...sources].reverse());
    // Distinct parse and link do not mutate the interpreter's local slots.
    assert.notEqual(a.root,original.root,name);
    assert.deepEqual(a,b,name);
    outcome(()=>run(source,undefined,sources),expected);
    outcome(()=>run(inline),expected);
    outcome(()=>a.root.type==='Bool'?Boolean(evaluate(a.root,[])):evaluate(a.root,[]),expected);
    const ir=lowerModules(source,sources);
    assert.deepEqual(ir,lower(inline),name);
    assert.deepEqual(ir,lowerModules(source,[...sources].reverse()),name);
    assert.equal(emitPureModules(source,sources),emitPure(inline),name);
    assert.deepEqual(object(ir),object(lower(inline)),name);
  }
  const {source,sources}=cases[0];
  const linked=parseScalarModules(source,sources);
  assert.equal(linked.functions.size,6);
  const [base,lift,leftHelper,left,rightHelper,right]=linked.functions.values();
  assert.equal(lift.body.fn,base);
  assert.equal(left.body.args[0].fn,lift);
  assert.equal(right.body.args[0].fn,lift);
  assert.equal(left.body.fn,leftHelper);
  assert.equal(right.body.fn,rightHelper);
  assert.notEqual(leftHelper,rightHelper);
});
test('strict profile rejects feature declarations in every unit, without affecting ordinary interpreter',()=>{
  const entry='program import A.ok return ok()';
  const lib='module A export fn ok()->Int { return 5 }';
  const checks=[
    ['program input Bytes import A.ok return ok()',[lib],'UnsupportedBytes'],
    ['program strings import A.ok return ok()',[lib],'UnsupportedStrings'],
    ['system wards access A.ok return ok()',[lib],'UnsupportedWard'],
    ['system weaves access A.ok return ok()',[lib],'UnsupportedWeave'],
    ['program import A.ok const X:Int=div(1,0); return ok()',[lib],'UnsupportedConstants'],
    [entry,['module A const X:Int=div(1,0); export fn ok()->Int { return 5 }'],'UnsupportedConstants'],
    [entry,['module A strings export fn ok()->Int { return 5 }'],'UnsupportedStrings'],
    [entry,['module A struct S(x:Int) export fn ok()->Int { return 5 }'],'UnsupportedData'],
    [entry,['module A collection L(Int,4) export fn ok()->Int { return 5 }'],'UnsupportedCollection'],
    [entry,['module A trait T export fn ok()->Int { return 5 }'],'UnsupportedTraits'],
    [entry,['module A fn private<T>(x:T)->T { return x } export fn ok()->Int { return 5 }'],'UnsupportedGenerics'],
    [entry,['module A fn private(x:Int)->Int requires true { return x } export fn ok()->Int { return 5 }'],'UnsupportedContracts'],
    [entry,['domain A art private(x:Int)->Int geis true { return x } export art ok()->Int { return 5 }'],'UnsupportedContracts'],
    [entry,['module A fn private(x:Int)->Int ensures true { return x } export fn ok()->Int { return 5 }'],'UnsupportedContracts'],
  ];
  for(const [source,sources,code] of checks)
    for(const target of [parseScalarModules,lowerModules,emitPureModules,nativeModules])
      fault(()=>target(source,sources),code);
  assert.equal(run(entry,undefined,[lib]),5);
  // The themed words remain ordinary names outside their grammar positions.
  const named='domain A art geis(invoke:Int)->Int { return invoke } export art ok()->Int { return geis(5) }';
  assert.equal(run(entry,undefined,[named]),5);
  assert.deepEqual(lowerModules(entry,[named]),lower('program fn f(x:Int)->Int { return x } fn ok()->Int { return f(5) } return ok()'));
});
test('module graph diagnostics remain fail-closed and bounded with exact entry-only legacy APIs',()=>{
  const entry='program import A.ok return ok()';
  const lib='module A export fn ok()->Int { return 5 }';
  const checks=[
    [entry,[],'MissingModule'], [entry,['module A fn ok()->Int { return 5 }'],'PrivateExport'],
    [entry,['module A export fn nope()->Int { return 5 }'],'MissingExport'],
    [entry,[lib,lib],'DuplicateModule'],
    [entry,[lib,'module B export fn unused()->Int { return 0 }'],'UnusedModule'],
    [entry,['module A import A.ok export fn nope()->Int { return 5 }'],'ModuleCycle'],
    [entry,['module A import B.ok export fn nope()->Int { return 5 }','module B import A.nope export fn ok()->Int { return 1 }'],'ModuleCycle'],
    [entry,['program return 1'],'ModuleHeader'],
    [entry,Array.from({length:17},(_,i)=>'module M'+i),'ModuleLimit'],
    [entry,[lib+' '.repeat(8192)],'Source'],
    [entry,[lib,...Array.from({length:4},(_,i)=>'module M'+i+' '.repeat(8190-('module M'+i).length))],'ModuleLimit'],
    [entry,{},'ModuleLimit'],
    ['program import A.ok import B.ok return ok()',[lib,'module B export fn ok()->Int { return 1 }'],'DuplicateImport'],
    ['program import A.ok return ok(true)',[lib],'Type'],
    [entry,['module A export fn ok()->Int { return ok() }'],'Unknown'],
    [entry,['module A fn dead()->Int { return true } export fn ok()->Int { return 5 }'],'Type'],
    [entry,['module A export fn ok()->Int { return if true { 5 } else { missing() } }'],'Unknown'],
  ];
  for(const [source,sources,code] of checks)
    fault(()=>lowerModules(source,sources),code);
  for(const api of [parseScalar,parseScalarConstants,lower,emitPure,emitPureConstants,native,verify,replayReport])
    fault(()=>api(entry,[]),'UnsupportedModules');
  // Exactly 16 dependencies form an acyclic bounded chain.
  const chain=Array.from({length:16},(_,i)=>i===15 ?
    'module M15 export fn f15()->Int { return 1 }':
    'module M'+i+' import M'+(i+1)+'.f'+(i+1)+' export fn f'+i+'()->Int { return f'+(i+1)+'() }');
  const source='program import M0.f0 return f0()';
  assert.equal(run(source,undefined,chain),1);
  assert.equal(lowerModules(source,chain).length,17);
});
