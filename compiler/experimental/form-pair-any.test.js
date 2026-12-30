'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pairAny,any}=require('./form-ir');
const {pairAnyLayout,validatePairAny,decodePairs}=require('./form-wide-layout');
const fixtures=require('./form-pair-any-cases');
const {example,alternate,nested,stop,storage}=fixtures;

test('PairAny1 original empty-span, live prefix, shared fuel and slots',()=>{
  const comparisons=require('./form-collection-oracle')(fixtures,pairAny,pairAnyLayout);
  console.log({pairPrograms:fixtures.cases.length,comparisons});
  const run=s=>pairAny.prepare(s,pairAny.lower(s));
  assert.deepEqual(run(example)(17),{fault:'Limit',spent:17});
  assert.deepEqual(run(example)(18),{value:true,spent:18});
  assert.deepEqual(run(stop)(4099),{value:true,spent:4099});
  assert.deepEqual(run(storage)(4103),{fault:'Limit',spent:4103});
  assert.deepEqual(run(storage)(4104),{fault:'Storage',spent:4104});
  for (const b of [-1,0.5,10001]) assert.throws(()=>run(example)(b));
});

test('PairAny1 rejects malformed fields, owners, predicate types and schedules',()=>{
  for (const edit of [
    x=>x[0]='Any1',x=>x[1][0][1].pop(),x=>x[1][0][1][1][0]='start',
    x=>x[1][1][2]=9,x=>x[1][1][1]='Int',x=>x[1][0][1][1][1]='Bool',
    x=>x[2][0][0].reverse(),x=>x[2][0][1]='Int',x=>x[2][0][2][3][0][2][1]=2,
    (x,n)=>n[0]='all',(x,n)=>n[1]='Int',(x,n)=>n[2][0]='Span',
    (x,n)=>n[2][1]=1,(x,n)=>n[3].pop(),(x,n)=>n[3][0][3][1][3].pop()
  ]) {
    const ir=JSON.parse(pairAny.lower(example));
    edit(ir,ir[2][1][2]);
    assert.throws(()=>pairAny.verify(JSON.stringify(ir)),/Invalid form IR/);
  }
  const loop=JSON.parse(pairAny.lower(nested));
  loop[2][1][2][2][1]=1;
  assert.throws(()=>pairAny.verify(JSON.stringify(loop)),/Invalid form IR/);
  const twin=JSON.parse(pairAny.lower(example.replace('collection Spans','struct Twin(start:Int,width:Int) collection Spans')));
  twin[1][2][1]='Twin';
  assert.throws(()=>pairAny.verify(JSON.stringify(twin)),/Invalid form IR/);
  const wrong=pairAny.lower(example.replace('span.width','span.start'));
  pairAny.verify(wrong);
  assert.throws(()=>pairAny.prepare(example,wrong),/Invalid form IR/);
});

test('PairAnySlots1 verifies every field, slot, call and live receiver extent',()=>{
  const {plan}=pairAnyLayout(example,pairAny.lower(example));
  const [version,rows,calls,peaks,sites]=JSON.parse(plan);
  assert.equal(version,'PairAnySlots1');
  assert.deepEqual(rows[0],['Span',[['start','Int',0,4],['width','Int',4,4]]]);
  assert.deepEqual(calls[0],[[['Span',32,16],['Int',16,16]],'Bool',16]);
  assert.deepEqual(peaks,[16,144]);
  assert.deepEqual(sites,[[1,'Spans',0,[[0,8],[1,16],[2,24],[3,32],[4,40],[5,48],[6,56],[7,64]]]]);
  for (const edit of [
    x=>x[0]='AnySlots1',x=>x[1][0][1].reverse(),x=>x[1][0][1][1][2]=0,
    x=>x[1][1][1][3][0]=4,x=>x[1][1][1][3][7]=80,x=>x[2][0][0].reverse(),
    x=>x[3][1]-=16,x=>x[4].pop(),x=>x[4][0][2]=1,x=>x[4][0][3].reverse(),
    x=>x[4][0][3][7][1]=72,x=>x[4][0][3][0][0]=1,x=>x[4][0][3][1][1]=8
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validatePairAny(example,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
});

test('PairAnySlots1 owned copies, length, Bool, padding and signed limits',()=>{
  const {encode}=pairAnyLayout(alternate,pairAny.lower(alternate));
  const decode=b=>decodePairs(alternate,'Items','Items',b);
  const row=['Item','score',-2147483648,'active',true];
  const b=encode('Items',row);
  assert.equal(b.length,80);
  assert.equal(Buffer.from(b).toString('hex'),'01000000000000000000008001000000'+'00'.repeat(64));
  const snapshot=decode(b);
  row[2]=0; b.fill(0);
  assert.deepEqual(snapshot.items,[['Item','score',-2147483648,'active',true]]);
  assert.throws(()=>snapshot.items[0][2]=0);
  const full=Array.from({length:8},(_,i)=>['Item','score',2147483647-i,'active',i%2===0]);
  assert.deepEqual(decode(encode('Items',...full)).items,full);
  assert.throws(()=>encode('Items',...full,row));
  for (const [i,v] of [[0,'Twin'],[1,'active'],[2,2147483648],[3,'score'],[4,1]]) {
    const bad=row.slice(); bad[i]=v;
    assert.throws(()=>encode('Items',bad));
  }
  for (const i of [0,4,7,12,15,...Array.from({length:64},(_,j)=>16+j)]) {
    const bad=encode('Items',row); bad[i]=9;
    assert.throws(()=>decode(bad));
  }
  for (const bad of [b.subarray(1),new Uint8Array(81),new Uint8Array(new SharedArrayBuffer(80))])
    assert.throws(()=>decode(bad));
  assert.throws(()=>decodePairs(alternate,'Items','Other',b));
});

test('PairAny1 scope refuses unsupported shapes and preserves scalar Any1 refusal',()=>{
  const refused=e=>e.detail?.code==='UnsupportedCollectionProfile';
  assert.throws(()=>any.lower(example),refused);
  for (const s of [example.replace('Span,8','Span,9'),example.replace('Span,8','Span,3'),
    example.replace('.any(','.all('),require('./form-any-cases').alternate,
    'program struct F(x:Int) collection Fs(F,8) fn p(x:F,i:Int)->Bool{return true} return Fs().any(p)',
    'program struct F(x:Int,y:Int,z:Int) collection Fs(F,8) fn p(x:F,i:Int)->Bool{return true} return Fs().any(p)'])
    assert.throws(()=>pairAny.lower(s),refused);
  assert.throws(()=>pairAny.lower(alternate.replace('Item(1,true)','Item(true,1)')),e=>e.detail?.code==='Type');
});
