'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pairMap,pairFilter,pairAny}=require('./form-ir');
const {pairMapLayout,validatePairMap,decodeMapped}=require('./form-wide-layout');
const fixtures=require('./form-pair-map-cases');
const {example,alternate,distinct,storage,competing}=fixtures;

test('PairMap1 exact output, eager map, short-circuit all, storage and tight fuel',()=>{
  const comparisons=require('./form-collection-oracle')(fixtures,pairMap,pairMapLayout);
  console.log({pairMapPrograms:fixtures.cases.length,comparisons});
  const run=s=>pairMap.prepare(s,pairMap.lower(s));
  assert.deepEqual(run(example)(34),{fault:'Limit',spent:34});
  assert.deepEqual(run(example)(35),{value:true,spent:35});
  assert.deepEqual(run(storage)(4095),{fault:'Storage',spent:4095});
  assert.deepEqual(run(competing)(4105),{fault:'Limit',spent:4105});
  assert.deepEqual(run(competing)(4106),{fault:'Division',spent:4106});
  for (const b of [-1,0.5,10001]) assert.throws(()=>run(example)(b));
});

test('PairMap1 nominal inputs, declared result capacity, predicate and mapper identity',()=>{
  for (const edit of [
    x=>x[0]='PairFilter1',x=>x[1][2][2]=7,x=>x[1][2][2]=9,x=>x[1][2][1]='Bool',
    x=>x[2][0][0].reverse(),x=>x[2][0][1]='Bool',x=>x[2][1][0][1]='Bool',
    (x,a,m)=>m[0]='filter',(x,a,m)=>m[1]='Spans',(x,a,m)=>m[2][0]='Offsets',
    (x,a,m)=>m[2][1]=1,(x,a,m)=>m[3].pop(),(x,a)=>a[2][1]=2,
    (x,a)=>a[0]='any',(x,a)=>a[1]='Int'
  ]) {
    const ir=JSON.parse(pairMap.lower(example)),all=ir[2][2][2];
    edit(ir,all,all[3][0]);
    assert.throws(()=>pairMap.verify(JSON.stringify(ir)),/Invalid form IR/);
  }
  const twin=JSON.parse(pairMap.lower(distinct));
  twin[1].find(row=>row[0]==='Result')[1]='R';
  assert.throws(()=>pairMap.verify(JSON.stringify(twin)),/Invalid form IR/);
  const other=pairMap.lower(alternate.replace('map(V,a)','map(V,b)'));
  pairMap.verify(other);
  assert.throws(()=>pairMap.prepare(alternate,other),/Invalid form IR/);
});

test('PairMap1 independent site order, displacements and frame bounds',()=>{
  const {plan}=pairMapLayout(example,pairMap.lower(example));
  const [version,,calls,peaks,sites]=JSON.parse(plan);
  assert.equal(version,'PairMapSlots1');
  assert.deepEqual(calls[0],[[['Span',32,16],['Int',16,16]],'Int',16]);
  assert.deepEqual(peaks,[16,32,224]);
  const slots=[[0,8],[1,16],[2,24],[3,32],[4,40],[5,48],[6,56],[7,64]];
  assert.deepEqual(sites,[[2,'Spans',0,slots,'Offsets'],[2,'Offsets',1,slots]]);
  for (const edit of [
    x=>x[0]='PairAnySlots1',x=>x[1][0][1][1][2]=0,x=>x[1][2][1][3][0]=4,
    x=>x[2][0][0].reverse(),x=>x[3][2]-=16,x=>x[4].reverse(),x=>x[4].pop(),
    x=>x[4][0][3][5][1]=40,x=>x[4][1][3][7][1]=72,x=>x[4][0][4]='Spans'
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validatePairMap(example,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
});

test('PairMap1 canonical padded scalars, records and immutable snapshots',()=>{
  const {encode}=pairMapLayout(distinct,pairMap.lower(distinct));
  const decode=(type,b)=>decodeMapped(distinct,type,type,b);
  const b=encode('Flags',true,false),snapshot=decode('Flags',b);
  b.fill(0);
  assert.deepEqual(snapshot.items,[true,false]);
  assert.throws(()=>snapshot.items[0]=false);
  const ints=[-2147483648,0,2147483647];
  assert.deepEqual(decode('V',encode('V',...ints)).items,ints);
  const row=['Out','x',-1,'ok',true];
  assert.deepEqual(decode('Result',encode('Result',row)).items,[row]);
  assert.throws(()=>encode('Rows',row));
  assert.throws(()=>encode('Flags',1));
  assert.throws(()=>encode('V',2147483648));
  assert.throws(()=>decodeMapped(distinct,'Flags','V',b));
  for (const i of [0,4,8,12,20,24,63,72,79]) {
    const bad=encode('Flags',true,false); bad[i]=9;
    assert.throws(()=>decode('Flags',bad));
  }
});

test('PairMap1 capacity and source refusals, earlier profiles unchanged',()=>{
  const refused=e=>e.detail?.code==='UnsupportedCollectionProfile';
  for (const old of [pairAny,pairFilter]) assert.throws(()=>old.lower(example),refused);
  assert.throws(()=>pairMap.lower(example.replace('Offsets(Int,8)','Offsets(Int,7)')),e=>e.detail?.code==='Capacity');
  assert.throws(()=>pairMap.lower(example.replace('Offsets(Int,8)','Offsets(Bool,8)')),e=>e.detail?.code==='Type');
  assert.throws(()=>pairMap.lower(example.replace('Offsets(Int,8)','Offsets(Int,9)')),refused);
  assert.throws(()=>pairMap.lower('program collection I(Int,8) fn f(x:Int,i:Int)->Int{return x} return I().map(f).size()'),refused);
  assert.throws(()=>pairMap.lower(example.replace('.all(','.any(')),refused);
});
