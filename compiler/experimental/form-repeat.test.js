'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {repeat:m,moduleRepeat:linked,batch,moduleBatch}=require('./form-ir');
const {repeatLayout,validateRepeat,moduleRepeatLayout,decodeState}=require('./form-wide-layout');
const t=require('./form-repeat-cases');

test('state repeat evaluates both inputs before count validation and preserves the first fault',()=>{
  const comparisons=require('./form-collection-oracle')(t,m,repeatLayout);
  const evalAt=s=>m.prepare(s,m.lower(s));
  for (const [s,spent,fault] of [[t.loop(-1),6,'Limit'],[t.loop(10001),6,'Limit'],
    [t.loop(17),210,'Capacity'],[t.storage,2275,'Storage']]) {
    const f=evalAt(s);
    assert.deepEqual(f(spent-1),{fault:'Limit',spent:spent-1});
    assert.deepEqual(f(),{fault,spent});
    assert.deepEqual(f(),f(spent));
    for (const bad of [-1,0.5,10001]) assert.throws(()=>f(bad));
  }
  assert.deepEqual(evalAt(t.exact)(),{value:0,spent:10000});
  assert.deepEqual(evalAt(t.limit)(),{fault:'Limit',spent:10000});
  console.log({repeatPrograms:t.cases.length,comparisons});
});

test('source collect, block and finish carry both states across full blocks and tails',()=>{
  const {statistics,pack}=require('./form-module-cases');
  const [entry,units]=JSON.parse(t.sum);
  assert(entry.includes(statistics.slice(statistics.indexOf('fn digit'),statistics.indexOf('fn format'))));
  assert.throws(()=>linked.lower(pack(statistics,...units)));
  assert.throws(()=>moduleBatch.lower(t.sum));
  let comparisons=0;
  for (const [text,want] of t.modules) {
    const [s,libs]=JSON.parse(text),wire=linked.lower(text),evaluate=linked.prepare(text,wire);
    const {spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    const [,,calls,peaks,sites]=JSON.parse(moduleRepeatLayout(text,wire).plan);
    assert.deepEqual(calls[8],[[['Stats',32,16],['Int',16,16]],'Stats',16]);
    assert.equal(peaks.at(-1),608);
    assert.deepEqual(sites.filter(row=>row[3][0]==='repeat'),
      [[7,'Batch',2,['repeat',96,0,4,10000]],[9,'Stats',8,['repeat',16,0,4,10000]]]);
    assert.equal(linked.lower(pack(s,...libs.reverse())),wire);
    const at=s.lastIndexOf('return');
    const cuts=new Set([0,1,31,32,33,553,554,555,1066,1164,spent-1,spent,spent+1,10000]);
    for (const b of cuts) {
      const padded=b===10000?s:s.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+s.slice(at+6)+'}else{0}';
      let ref;
      try { ref={value:run(padded,undefined,libs)}; }
      catch (e) { ref={fault:e.detail.code}; }
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  assert.throws(()=>linked.prepare(t.count,linked.lower(t.sum)));
  console.log({repeatModules:t.modules.length,comparisons});
});

test('control block, state, index and callback stack are disjoint and source bound',()=>{
  const {plan,encodeState}=repeatLayout(t.last,m.lower(t.last));
  const [,,calls,peaks,sites]=JSON.parse(plan);
  assert.deepEqual(calls[0],[[['Batch',32,96],['Int',16,16]],'Batch',96]);
  assert.deepEqual(peaks,[192,336]);
  assert.deepEqual(sites,[[1,'Batch',0,['repeat',96,0,4,10000]]]);
  const bytes=encodeState('Batch',2,[1,2]);
  const old=decodeState(t.last,'Batch','Batch',bytes);
  for (const at of [4,16,28,95]) {
    const bad=Buffer.from(bytes);bad[at]=17;
    assert.throws(()=>decodeState(t.last,'Batch','Batch',bad));
  }
  bytes.fill(0);
  assert.deepEqual(old.fields[1][1].items,[1,2]);
  assert.throws(()=>old.fields[1][1].items.push(3));
  for (const edit of [x=>x[2][0][0][0][1]=16,x=>x[2][0][0].reverse(),x=>x[2][0][2]=16,
    x=>x[3][1]-=16,x=>x[4].pop(),x=>x[4][0][2]=1,x=>x[4][0][1]='Stats',
    ...[16,4,0,10001].map((v,i)=>x=>x[4][0][3][i+1]=v)]) {
    const bad=JSON.parse(plan);edit(bad);
    assert.throws(()=>validateRepeat(t.last,JSON.stringify(bad)));
  }
});

test('reject malformed callbacks, cross-nominal seeds, stale wires and unsupported carriers',()=>{
  const s=t.loop(2),w=m.lower(s);
  for (const edit of [
    (x,n)=>n[2]=1,(x,n)=>n[2]=-1,(x,n)=>n[2]=null,(x,n)=>n[1]='Stats',
    (x,n)=>n[3].reverse(),(x,n)=>n[3].pop(),(x,n)=>n[3][0]=['const','Bool',1,[]],
    (x,n)=>n[3][1][1]='Stats',x=>x[2][0][0].push('Int'),x=>x[2][0][0].reverse(),
    x=>x[2][0][1]='Stats',x=>x[1][0][2]=17,x=>x[0]='Batch1'
  ]) {
    const bad=JSON.parse(w);edit(bad,bad[2][1][2][3][0]);
    assert.throws(()=>m.verify(JSON.stringify(bad)),/Invalid form IR/);
  }
  assert.throws(()=>batch.lower(s));
  assert.throws(()=>m.prepare(t.loop(3),w));
  assert.throws(()=>m.lower(s.replace('fn step','struct Twin(pos:Int,items:N) fn step').replace('2,Batch','2,Twin')));
  for (const root of ['repeat(2,0,g)','repeat(2,N(),h).size()','repeat(2,R(1),f).x','Batch(1,N()).pos'])
    assert.throws(()=>m.lower('program collection N(Int,16) struct Batch(pos:Int,items:N) struct R(x:Int) '+
      'fn g(a:Int,i:Int)->Int{return a} fn h(a:N,i:Int)->N{return a} fn f(a:R,i:Int)->R{return a} return '+root));
});

test('early count Limit has a separate private result decoder',()=>{
  const {collectionResult,repeatResult}=require('./form-collection-layout');
  const r=Buffer.alloc(16);r.writeBigInt64LE(2147483650n);r.writeBigUInt64LE(6n,8);
  assert.throws(()=>collectionResult(r,'Int',7));
  assert.deepEqual(repeatResult(r,'Int',7),{fault:'Limit',spent:6});
  for (const b of [5,7.5,10001]) assert.throws(()=>repeatResult(r,'Int',b));
  assert.throws(()=>repeatResult(r,'Batch',7));
  r[8]=5;
  assert.throws(()=>repeatResult(r,'Int',7));
});
