'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {lower}=require('./bytes-ir-v1');
const {expand}=require('./bytes-explicit-v3');
const {allocate,verifyAllocation}=require('./bytes-allocation');
const {prefix,expressions,divisions,literals,repeats,reusablePCM}=require('./bytes-general-fixtures');

function proof(source) {
  const wire=lower(source), plan=expand(wire), allocation=allocate(wire,plan);
  assert.equal(allocation,allocate(wire,plan));
  const homes=verifyAllocation(wire,plan,allocation);
  function reject(edit) {
    const p=JSON.parse(allocation);
    edit(p[2],p);
    const bad=JSON.stringify(p);
    assert.notEqual(bad,allocation);
    assert.throws(()=>verifyAllocation(wire,plan,bad),/Invalid allocation/);
  }
  return {homes,reject,wire,plan,allocation};
}

test('all 95 schedules and the pinned PCM loop have independently checked homes',t=>{
  const corpus=[...expressions,...divisions,...literals,...repeats,...reusablePCM];
  assert.equal(corpus.length,95);
  for (const {source} of corpus) proof(source);
  const {homes,wire,plan,reject}=proof(reusablePCM[0].source);
  assert.equal(wire,require('./bytes-native-v1').compile('pcm16').wire);
  const loop=JSON.parse(plan)[1].find(r=>r[0]==='loop');
  const [,id,,,,acc,index]=loop;
  assert.equal(homes.get(acc),'r10d');
  assert.equal(homes.get(index),'r11d');
  assert.equal(homes.get('n'+id),0);
  assert.equal(Math.max(...[...homes.values()].filter(Number.isInteger)),2);
  const at=(r,x)=>r.find(([key])=>key===x);
  const first=JSON.parse(plan)[1].find(row=>row[0]==='byte')[1];
  for (const x of [acc,index,'n'+id])
    reject(r=>at(r,first)[1]=at(r,x)[1]);
  reject(r=>at(r,index)[1]=at(r,acc)[1]);
  reject(r=>at(r,'n'+id)[1]='esi');
  t.diagnostic(homes.size+' PCM definitions, three distinct spill slots');
});

test('overlap, inline call aliases, division scratch and one-sided clobber',()=>{
  const {reject,homes,wire,plan,allocation}=proof(prefix+
    'fn pick(a:Int,b:Int)->Int{return if lt(b,4) {div(b,2)} else {mul(b,3)}} '+
    'return add(length(input()),pick(7,byte(input(),0)))');
  const rows=JSON.parse(plan)[1];
  const left=rows.find(r=>r[0]==='length')[1];
  for (const op of ['byte','lt','div','mul','merge']) {
    const id=rows.find(r=>r[0]===op)[1];
    reject(r=>r.find(x=>x[0]===id)[1]=homes.get(left));
  }
  for (const loc of ['eax','ecx','edx','edi','r8d','r9d','ebx','rsp','r12d','r10',-1,224,0.5,null])
    reject(r=>r[0][1]=loc);
  reject(r=>r.reverse());
  reject(r=>r.pop());
  reject(r=>r.push(r[0]));
  reject((r,p)=>p[1]='');
  const other=lower(prefix+'return 1');
  assert.throws(()=>verifyAllocation(other,expand(other),allocation),/Invalid allocation/);
  const bad=JSON.parse(plan);
  bad[1].find(r=>r[0]==='yield')[3]=left;
  assert.throws(()=>verifyAllocation(wire,JSON.stringify(bad),allocation),
    e=>e.detail?.code==='InvalidExplicitValues');
});

test('branch-exclusive reuse and pressure across step activations',()=>{
  const {homes}=proof(prefix+'return if eq(length(input()),0) {add(1,2)} else {sub(4,3)}');
  assert.equal(new Set(homes.values()).size,1);
  const nested=proof(prefix+'fn inner(a:Int,i:Int)->Int{return add(a,i)} '+
    'fn outer(a:Int,i:Int)->Int{return add(repeat(i,a,inner),i)} '+
    'return add(length(input()),repeat(5,1,outer))');
  const loops=JSON.parse(nested.plan)[1].filter(r=>r[0]==='loop');
  const keys=loops.flatMap(r=>['n'+r[1],r[5],r[6]]);
  assert.equal(new Set(keys.map(k=>nested.homes.get(k))).size,6);
  for (const k of keys.slice(0,3))
    nested.reject(r=>r.find(x=>x[0]===keys[4])[1]=nested.homes.get(k));
  nested.reject(r=>r.find(x=>x[0]===keys[5])[1]=r[0][1]);
  const repeated=proof(prefix+'fn f(a:Int)->Int{return add(div(a,2),a)} '+
    'return f(byte(input(),0))');
  repeated.reject(r=>r[1][1]=r[0][1]);
});

test('bounded spills and forged assignments fail closed at native entry',()=>{
  const {compileAllocated}=require('./bytes-native-v1');
  const params=Array.from({length:16},(_,i)=>'a'+i+':Int').join(',');
  const head=prefix+'fn f('+params+')->Int{return a0} return ';
  let expr='length(input())';
  for (let i=0;i<15;i++) expr='f('+'length(input()),'.repeat(15)+expr+')';
  expr='add(length(input()),'+expr+')';
  const {wire,plan,allocation,homes}=proof(head+expr);
  assert(homes.has(1));
  assert.equal(Math.max(...[...homes.values()].filter(Number.isInteger)),223);
  const code=compileAllocated(wire,plan,allocation);
  assert(code.includes(Buffer.from('898424fc030000','hex')));
  const forged=JSON.parse(allocation);
  forged[2][0][1]='eax';
  assert.throws(()=>compileAllocated(wire,plan,JSON.stringify(forged)),/Invalid allocation/);
  const more=lower(head+'add(length(input()),'+expr+')');
  assert.throws(()=>allocate(more,expand(more)),/Allocation capacity/);
});
