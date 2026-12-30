'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { validateModule,IRValidationError } = require('../../../ir/validator');
const { evaluateModule } = require('../../../ir/evaluator');
const { fromScalarIR,MAX_REPEAT } = require('../../../ir/schema');
const { optimizeModule } = require('../../../ir/optimizer');
const { lower } = require('../../scalar');
const { cases } = require('../../scalar-cases');
const { fixed } = require('./fixtures');
const { callCases,typed } = require('./call-fixtures');
const { repeatCases,indices } = require('./repeat-fixtures');
const { lowerRepeats,compileRepeats,compileCalls } = require('./index');

const emit=m=>compileRepeats(m,'linux-x64');
const hash=text=>createHash('sha256').update(text).digest('hex');
const source='fn s(x:Int,i:Int)->Int{return add(x,i)} return ';

test('older 28 and 34 ordered native bodies match pinned artifacts on repeat path',()=>{
  for(const [rows,count,digest] of [
    [fixed(),28,'9508771a6666d28cfeffd7abd055c50431f053c62339dfbda7458e6ebaf1e232'],
    [callCases(),34,'4a43f731c2354c5a2fac8cc207573bea424e10eaaa392456eb6d5b6e05788c7a'],
  ]){
    assert.equal(rows.length,count);
    const hashes=rows.map(([,m])=>hash(emit(m).text));
    assert.equal(hash(hashes.join('\n')),digest);
  }
});

test('27 checked and optimized fixtures, exactly eight additional admissions per pass',()=>{
  assert.equal(cases.length,27);
  for(const [i,[raw,want]] of cases.entries()){
    const m=fromScalarIR(lower(/^(program|system)\b/.test(raw)?raw:'program '+raw));
    for(const item of [m,optimizeModule(m).module]){
      const actual=emit(item);
      const r=evaluateModule(item);
      assert.equal(r.ok?r.value:r.fault,want);
      assert.equal(actual.type,item.functions[item.entry].returnType);
      if(indices.includes(i)) assert.throws(()=>compileCalls(item,'linux-x64'),/Unsupported slots/);
      else assert.deepEqual(actual,compileCalls(item,'linux-x64'));
    }
  }
});

test('typed count, seed, result and step point to separate checked slots and frames',()=>{
  const m=typed('fn f(x:Bool,i:Int)->Bool{return not(x)} return repeat(5,false,f)');
  const {frames:[f,main]}=lowerRepeats(m);
  const step=main.body.steps.at(-1);
  assert.deepEqual(f.params,['Bool','Int']);
  assert.equal(f.type,'Bool');
  assert.deepEqual(step,{op:'repeat',cost:0,count:0,seed:1,callee:0,out:2});
  assert.deepEqual(main.slots.map(v=>v.type),['Int','Bool','Bool']);
  step.callee=1;
  assert.equal(lowerRepeats(m).frames[1].body.steps.at(-1).callee,0);
  assert.throws(()=>compileRepeats(m,'win32-x64'),/Unsupported slots target/);
});

test('reject repeated sites, nested calls to loops and loops in unused helpers',()=>{
  for(const raw of [
    source+'repeat(2,repeat(1,1,s),s)',
    source+'if true {repeat(1,1,s)} else {repeat(2,1,s)}',
    'fn s(x:Int,i:Int)->Int{return x} fn t(x:Int,i:Int)->Int{return repeat(i,x,s)} return repeat(2,1,t)',
    'fn s(x:Int,i:Int)->Int{return x} fn t()->Int{return repeat(1,1,s)} return 0',
  ]){
    const m=typed(raw);
    validateModule(m);
    assert.throws(()=>emit(m),/Unsupported slots instruction: repeat/);
  }
});

test('validator refuses recursion, effects, invalid step signature, counts and seeds',()=>{
  for(const [mutate,code] of [
    [r=>{r.callee=1;},'INVALID_CONTROL_FLOW'],
    [r=>{r.count=r.seed;},'TYPE_ERROR'],
    [r=>{r.seed=r.count;},'TYPE_ERROR'],
    [r=>{r.count=r.id;},'DANGLING_BINDING'],
    [r=>{r.cost=-1;},'FUEL_BUDGET_ERROR'],
    [(r,f)=>{f.params.pop();},'INVALID_CONTROL_FLOW'],
    [(r,f)=>{f.params[1].type='Bool';},'INVALID_CONTROL_FLOW'],
    [(r,f)=>{f.body.instructions[0].op='write';},'UNKNOWN_OPCODE'],
  ]){
    const m=typed('fn f(x:Bool,i:Int)->Bool{return x} return repeat(5,false,f)');
    mutate(m.functions[1].body.instructions.at(-1),m.functions[0]);
    assert.throws(()=>emit(m),e=>e instanceof IRValidationError && e.code===code,code);
  }
});

test('count faults preserve fuel, failed charges clear it, last index and fault order match',()=>{
  assert.equal(MAX_REPEAT,10000);
  const m=typed(source+'repeat(-1,42,s)');
  assert.equal(evaluateModule(m,{fuel:10}).fuelRemaining,7);
  assert.equal(evaluateModule(m,{fuel:2}).fuelRemaining,0);
  const rows=repeatCases();
  assert.equal(rows.length,31);
  for(const [name,item,want] of rows){
    const saved=JSON.stringify(item);
    const r=evaluateModule(item);
    assert.equal(r.ok?r.value:r.fault,want,name);
    assert.deepEqual(emit(item),emit(JSON.parse(saved)));
    assert.equal(JSON.stringify(item),saved);
  }
});
