'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {any,all}=require('./form-ir');
const {anyLayout,validateAny}=require('./form-wide-layout');
const fixtures=require('./form-any-cases');
const {alternate,alias,stop,storage}=fixtures;

test('Any1 synthetic signed samples, aliased flags and exact first-fault cuts',()=>{
  const comparisons=require('./form-collection-oracle')(fixtures,any,anyLayout);
  console.log({anyPrograms:fixtures.cases.length,comparisons});
  const run=s=>any.prepare(s,any.lower(s));
  assert.deepEqual(run(alias)(),{value:129,spent:38});
  assert.deepEqual(run(stop)(3063),{fault:'Limit',spent:3063});
  assert.deepEqual(run(stop)(3064),{value:true,spent:3064});
  assert.deepEqual(run(storage)(),{fault:'Storage',spent:3069});
  for (const b of [-1,0.5,10001]) assert.throws(()=>run(alias)(b));
});

test('Any1 nominal receiver, static predicate identity and earlier declarations',()=>{
  for (const edit of [
    x=>x[0]='All1',x=>x[1][0][2]=9,x=>x[1][0][1]='Bool',
    x=>x[2][0][0].pop(),x=>x[2][0][0][1]='Bool',x=>x[2][0][1]='Int',
    (x,n)=>n[0]='all',(x,n)=>n[1]='Int',(x,n)=>n[2][0]='Other',
    ...[-1,2,3,null,0.5,'p'].map(i=>(x,n)=>n[2][1]=i),
    (x,n)=>n[3].pop(),(x,n)=>n[3].push(n[3][0]),
    (x,n)=>n[3][0][1]='Bool'
  ]) {
    const x=JSON.parse(any.lower(alternate));
    edit(x,x[2][2][2]);
    assert.throws(()=>any.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const twin=JSON.parse(any.lower(alternate.replace('fn p','collection Other(Int,8) fn p')));
  twin[2][2][2][2][0]='Other';
  assert.throws(()=>any.verify(JSON.stringify(twin)),/Invalid form IR/);
  const other=any.lower(alternate.replace('any(p)','any(q)'));
  any.verify(other);
  assert.throws(()=>any.prepare(alternate,other),/Invalid form IR/);
  const loop=JSON.parse(any.lower(fixtures.nested));
  loop[2][1][2][2][1]=1;
  assert.throws(()=>any.verify(JSON.stringify(loop)),/Invalid form IR/);
});

test('AnySlots1 checks each live lane before callback and preserves stack ownership',()=>{
  const {plan}=anyLayout(alternate,any.lower(alternate));
  const [version,,calls,,sites]=JSON.parse(plan);
  assert.equal(version,'AnySlots1');
  assert.deepEqual(calls[0],[[['Int',32,16],['Int',16,16]],'Bool',16]);
  assert.deepEqual(sites,[[2,'N',0,[[0,4],[1,8],[2,12],[3,16],[4,20],[5,24],[6,28],[7,32]]]]);
  for (const edit of [
    x=>x[0]='AllSlots1',x=>x[2][0][0].reverse(),x=>x[3][2]-=16,
    x=>x[4].pop(),x=>x[4][0][2]=1,x=>x[4][0][3].reverse(),
    x=>x[4][0][3][7][1]=36,x=>x[4][0][3][0][0]=1,
    x=>x[4][0][3].pop(),x=>x[1][0][1][1]=7,x=>x[4][0][3][1][1]=4
  ]) {
    const x=JSON.parse(plan); edit(x);
    assert.throws(()=>validateAny(alternate,JSON.stringify(x)),/Invalid wide collection layout/);
  }
});

test('Any1 refuses unsupported widths, shapes and predicates without changing All1',()=>{
  const refused=e=>e.detail?.code==='UnsupportedCollectionProfile';
  const spans=require('node:fs').readFileSync(require('node:path').join(__dirname,
    '../../examples/iterators/empty-span.runelle'),'utf8');
  assert.equal(require('../../runelle/pure').run(spans),true);
  const contracted=alternate.replace('Bool{return','Bool requires true {return');
  assert.throws(()=>any.lower(contracted),e=>e.detail?.code==='UnsupportedFormProfile');
  assert.throws(()=>any.lower(alternate.replace('Int,8','Int,3')),refused);
  for (const s of [spans,alternate.replace('Int,8','Int,9'),alternate.replace('.any(','.all(')])
    assert.throws(()=>any.lower(s),refused);
  assert.throws(()=>all.lower(alternate),refused);
  for (const [fn,code] of [
    ['','Unknown'],['fn p(x:Int)->Bool{return true}','Type'],
    ['fn p(x:Bool,i:Int)->Bool{return x}','Type'],
    ['fn p(x:Int,i:Int)->Int{return x}','Type'],
    ['fn p<T>(x:T)->T{return x}','GenericCallback']
  ]) assert.throws(()=>any.lower('program collection N(Int,8) '+fn+' return N().any(p)'),e=>e.detail?.code===code);
});
