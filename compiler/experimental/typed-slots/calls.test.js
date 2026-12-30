'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const hash = data=>require('node:crypto').createHash('sha256').update(data).digest('hex');
const { validateModule,IRValidationError } = require('../../../ir/validator');
const { evaluateModule } = require('../../../ir/evaluator');
const { fromScalarIR } = require('../../../ir/schema');
const { optimizeModule } = require('../../../ir/optimizer');
const { lower } = require('../../scalar');
const { cases } = require('../../scalar-cases');
const { lowerCalls,compileCalls,compileSlots } = require('./index');
const { fixed,charge } = require('./fixtures');
const { alias,chain,typed,callCases } = require('./call-fixtures');
const emit=m=>compileCalls(m,'linux-x64');

test('all 28 earlier native bodies retain their exact pinned bytes on both paths',()=>{
  const hashes=fixed().map(([,m])=>{
    const old=compileSlots(m,'linux-x64');
    assert.deepEqual(emit(m),old);
    return hash(old.text);
  });
  assert.equal(hashes.length,28);
  // Ordered text digests in the 69a1ebd native qualification log.
  assert.equal(hash(hashes.join('\n')),'9508771a6666d28cfeffd7abd055c50431f053c62339dfbda7458e6ebaf1e232');
});

test('local parameter and result identity, captures, aliases and repeated calls',()=>{
  const mod=alias(1), plan=lowerCalls(mod);
  const [callee,main]=plan.frames;
  assert.deepEqual(callee.params,['Bool','Int','Int']);
  assert.equal(callee.body.steps[4].yes.steps[0].left,callee.body.steps[3].out);
  assert.deepEqual(main.body.steps[3].args,[0,1,2]);
  assert.deepEqual(main.body.steps[5].args,[0,3,3]);
  assert.equal(main.body.steps[6].right,3);
  assert.equal(main.body.steps[6].left,4);
  assert.notEqual(main.slots,callee.slots);
  assert.equal(main.slots[3].id,callee.slots[3].id);
  const original=emit(mod);
  plan.frames[1].body.steps[3].callee=99;
  assert.deepEqual(emit(mod),original);
  assert.throws(()=>compileSlots(mod,'linux-x64'),/one entry/);
});

test('earlier target, arity, argument and return types, scope and effects are checked before emission',()=>{
  for(const [change,code] of [
    [(a,b)=>{b[3].callee=1;},'INVALID_CONTROL_FLOW'],
    [(a,b)=>{b[3].callee=-1;},'INVALID_CONTROL_FLOW'],
    [a=>{a[4].else.instructions[0].op='call';delete a[4].else.instructions[0].lhs;
      delete a[4].else.instructions[0].rhs;Object.assign(a[4].else.instructions[0],{callee:1,args:[]});},'INVALID_CONTROL_FLOW'],
    [(a,b)=>{b[3].args.pop();},'TYPE_ERROR'],
    [(a,b)=>{b[3].args[0]='lhs';},'TYPE_ERROR'],
    [(a,b)=>{b[3].args[2]='sum';},'DANGLING_BINDING'],
    [(a,b)=>{b[3].type='Bool';},'TYPE_ERROR'],
    [a=>{a[0].index=3;},'DANGLING_BINDING'],
    [a=>{a[0].type='Int';},'TYPE_ERROR'],
    [a=>{a[4].else.instructions[0].op='write';},'UNKNOWN_OPCODE'],
    [(a,b)=>{b[3].external='io';},'EXTRA_FIELD'],
  ]) {
    const m=alias(1);
    change(...m.functions.map(f=>f.body.instructions));
    assert.throws(()=>emit(m),e=>e instanceof IRValidationError && e.code===code);
  }
});

test('profile bounds reject excess and unsupported work even when unused',()=>{
  const middle=typed('fn f()->Int{return 0} return 1');
  middle.entry=0;
  const excess=typed('fn f()->Int{return 0} return 1');
  excess.functions[0].body.instructions.push(...Array.from({length:64},()=>charge(1)));
  for(const [m,msg] of [
    [middle,/entry last/],[excess,/instruction limit/],
    [typed(chain(9,1,'x0')),/eight functions/],[typed(chain(2,9,'x0')),/parameter limit/],
    [typed('fn s(x:Int,i:Int)->Int{return x} return if true {1} else {repeat(1,2,s)}'),/Unsupported slots/],
  ]){
    validateModule(m);
    assert.throws(()=>emit(m),msg);
  }
  assert.throws(()=>compileCalls(alias(1),'win32-x64'),/Unsupported slots target/);
});

test('ordinary and optimized coverage is 19 admitted, eight repeat refusals each',()=>{
  const original=[],optimized=[];
  for(const [i,[text]] of cases.entries()){
    const m=fromScalarIR(lower(/^(program|system)\b/.test(text)?text:'program '+text));
    for (const [item,refused] of [[m,original],[optimizeModule(m).module,optimized]]){
      if([1,2,3,7,14,15,16,17].includes(i)){
        assert.throws(()=>emit(item),/Unsupported slots instruction/);
        refused.push(i);
      }else assert.equal(emit(item).type,m.functions[m.entry].returnType);
    }
  }
  assert.equal(cases.length,27);
  assert.equal(original.length,8);
  assert.deepEqual(original,optimized);
});

test('fixed multi-frame cases agree with expected typed outcomes',()=>{
  const rows=callCases();
  assert.equal(rows.length,34);
  for(const [name,m,want] of rows){
    const before=JSON.stringify(m);
    const r=evaluateModule(m);
    assert.equal(r.ok?r.value:r.fault,want,name);
    assert.deepEqual(emit(m),emit(JSON.parse(before)));
    assert.equal(JSON.stringify(m),before);
  }
});
