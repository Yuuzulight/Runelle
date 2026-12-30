'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateModule,IRValidationError } = require('../../../ir/validator');
const { evaluateModule } = require('../../../ir/evaluator');
const { fromScalarIR } = require('../../../ir/schema');
const { lower } = require('../../scalar');
const { lowerSlots,compileSlots } = require('./index');
const { fixed,entry,literal,copy,charge,boundary,nested,shared } = require('./fixtures');

test('shared definitions have one slot each and captures preserve identity',()=>{
  const m=shared(1,1), before=JSON.stringify(m);
  const p=lowerSlots(m);
  assert.equal(p.slots.length,new Set(p.slots.map(s=>s.id)).size);
  const [base,square,alias,,,,,branch,sub]=p.body.steps;
  assert.equal(square.left,base.out);
  assert.equal(square.right,base.out);
  assert.equal(alias.left,square.out);
  assert.notEqual(alias.out,square.out);
  assert.equal(branch.yes.steps[0].left,alias.out);
  assert.equal(branch.yes.steps[0].right,square.out);
  assert.equal(branch.no.result,base.out);
  assert.equal(sub.left,branch.out);
  assert.equal(sub.right,alias.out);
  assert.equal(p.body.result,sub.out);
  assert.equal(JSON.stringify(m),before);
  const used=evaluateModule(m).fuelUsed;
  assert.equal(used,17);
  assert.equal(evaluateModule(m,{fuel:used-1}).fault,'Limit');
  assert.equal(evaluateModule(m,{fuel:used}).value,49);
});

test('typed validator rejects dangling, duplicate, sibling, escaping and ill-typed uses',()=>{
  for(const [change,code] of [
    [a=>{a[0].op='read';},'UNKNOWN_OPCODE'],
    [a=>{a[0].capability='read';},'EXTRA_FIELD'],
    [a=>{a[1].rhs='alias';},'DANGLING_BINDING'],
    [a=>{a[2].id='base';},'DUPLICATE_BINDING'],
    [a=>{a[2].type='Bool';},'TYPE_ERROR'],
    [a=>{a[4].value=2;},'TYPE_ERROR'],
    [a=>{a[7].else.terminator.value='twice';},'DANGLING_BINDING'],
    [a=>{a[7].else.terminator.value='chosen';},'DANGLING_BINDING'],
    [a=>{a[8].lhs='nested';},'DANGLING_BINDING'],
    [a=>{a[7].else.instructions[0].cost=0;},'FUEL_BUDGET_ERROR'],
  ]){
    const m=shared(1,1);
    change(m.functions[0].body.instructions);
    assert.throws(()=>compileSlots(m,'linux-x64'),e=>e instanceof IRValidationError && e.code===code);
  }
});

test('one over each bound fails before emission, including unused functions and untaken arms',()=>{
  const tooMany=boundary();
  tooMany.functions[0].body.instructions.push(charge(1));
  for (const [m,reason] of [
    [tooMany,/instruction limit/],
    [entry(Array.from({length:33},(_,i)=>literal('n'+i,i)),'n0'),/value limit/],
    [nested(5),/branch depth/],
    [fromScalarIR(lower('program fn unused()->Int{return 0} return 1')),/one entry/],
    [fromScalarIR(lower('program fn f()->Int{return 0} return f()')),/one entry/],
    [fromScalarIR(lower('program fn s(x:Int,i:Int)->Int{return x} return repeat(2,0,s)')),/one entry/],
  ]){
    validateModule(m);
    assert.throws(()=>compileSlots(m,'linux-x64'),reason);
  }
  const bad=shared(1,1);
  bad.functions[0].body.instructions[7].else.instructions=Array.from({length:33},(_,i)=>copy('slot'+i,'base'));
  validateModule(bad);
  assert.throws(()=>lowerSlots(bad),/value limit/);
  assert.throws(()=>compileSlots(boundary(),'win32-x64'),/Unsupported slots target/);
});

test('fixed modules including optimized source cases give deterministic plans and text',()=>{
  const rows=fixed();
  assert.equal(rows.length,28);
  for(const [name,m,want] of rows){
    const detached=JSON.parse(JSON.stringify(m));
    const outcome=evaluateModule(m);
    assert.equal(outcome.ok?outcome.value:outcome.fault,want,name);
    assert.deepEqual(lowerSlots(m),lowerSlots(detached));
    assert.deepEqual(compileSlots(m,'linux-x64'),compileSlots(detached,'linux-x64'));
  }
});
