'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {all,wide}=require('./form-ir');
const {allLayout,validateAll}=require('./form-wide-layout');
const fixtures=require('./form-all-cases');
const {sequential,alternate,nested,storage,stop}=fixtures;
test('original sequential source, empty, short circuit, aliases and shared budgets',()=>{
  const comparisons=require('./form-collection-oracle')(fixtures,all,allLayout);
  console.log({allPrograms:fixtures.cases.length,comparisons});
  const evaluate=s=>all.prepare(s,all.lower(s));
  const scan=evaluate(sequential);
  assert.deepEqual(scan(),{value:false,spent:17});
  assert.deepEqual(scan(16),{fault:'Limit',spent:16});
  assert.deepEqual(evaluate(storage)(),{fault:'Storage',spent:3069});
  assert.deepEqual(evaluate(stop)(),{value:false,spent:3064});
  assert.throws(()=>wide.lower(sequential),e=>e.detail?.code==='UnsupportedCollectionProfile');
  for (const b of [-1,1.5,10001]) assert.throws(()=>scan(b));
});

test('callback is an earlier concrete predicate bound to the checked receiver',()=>{
  const edits=[
    x=>x[0]='Collection2',x=>x[1][0][2]=9,x=>x[1][0][1]='Bool',
    x=>x[2][0][0].pop(),x=>x[2][0][0][1]='Bool',x=>x[2][0][1]='Int',
    (x,n)=>n[0]='any',(x,n)=>n[1]='Int',(x,n)=>n[2][0]='Other',
    ...[-1,1,2,null,0.5,'sequential'].map(k=>(x,n)=>n[2][1]=k),
    (x,n)=>n[2].push(0),(x,n)=>n[3].pop(),(x,n)=>n[3].push(n[3][0]),
    (x,n)=>n[3][0][1]='Int',(x,n)=>n[3][0][3][1][1]='Bool'
  ];
  for (const edit of edits) {
    const x=JSON.parse(all.lower(sequential));
    edit(x,x[2][1][2]);
    assert.throws(()=>all.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const other=JSON.parse(all.lower(alternate));
  other[2][2][2][2][1]=1;
  const redirected=JSON.stringify(other);
  all.verify(redirected);
  assert.throws(()=>all.prepare(alternate,redirected),/Invalid form IR/);
  const loop=JSON.parse(all.lower(nested));
  loop[2][1][2][2][1]=1;
  assert.throws(()=>all.verify(JSON.stringify(loop)),/Invalid form IR/);
  console.log({malformedAll:edits.length+1});
});

test('ordered callback sites, stack, length and argument offsets',()=>{
  const {plan}=allLayout(sequential,all.lower(sequential));
  const [,,calls,peaks,sites]=JSON.parse(plan);
  assert.deepEqual(calls[0],[[['Int',32,16],['Int',16,16]],'Bool',16]);
  assert.deepEqual(peaks,[16,112]);
  assert.deepEqual(sites,[[1,'Offsets',0,[[0,4],[1,8],[2,12],[3,16],[4,20],[5,24],[6,28],[7,32]]]]);
  for (const edit of [
    x=>x[2][0][0].reverse(),x=>x[3][1]-=16,x=>x[4].pop(),x=>x[4][0][2]=1,
    x=>x[4][0][3].reverse(),x=>x[4][0][3][7][1]=36,x=>x[4][0][3][0][0]=1,
    x=>x[4][0][3].pop(),x=>x[1][0][1][1]=7,x=>x[4][0][3][1][1]=4
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validateAll(sequential,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
});

test('source callback arity and generic, unknown and other iterator refusals',()=>{
  const base='program collection N(Int,8) ';
  for (const [fn,code] of [
    ['','Unknown'],['fn p(x:Int)->Bool{return true}','Type'],
    ['fn p(x:Bool,i:Int)->Bool{return x}','Type'],
    ['fn p(x:Int,i:Bool)->Bool{return i}','Type'],
    ['fn p(x:Int,i:Int)->Int{return x}','Type'],
    ['fn p<T>(x:T)->T{return x}','GenericCallback']
  ]) assert.throws(()=>all.lower(base+fn+' return N().all(p)'),e=>e.detail?.code===code);
  const negate=(n,x)=>'not('.repeat(n)+x+')'.repeat(n);
  const deep=n=>base+'fn leaf(v:Int,i:Int)->Bool{return '+negate(30,'eq(v,i)')+'} '+
    'fn wrap(v:Int,i:Int)->Bool{return '+negate(n,'leaf(v,i)')+'} '+
    'fn pred(v:Int,i:Int)->Bool{return wrap(v,i)} return N().push(0).all(pred)';
  const boundary=JSON.parse(all.lower(deep(29)));
  const body=boundary[2][2];
  body[2]=['not','Bool',null,[body[2]]];
  assert.throws(()=>all.verify(JSON.stringify(boundary)),/Invalid form IR/);
  assert.throws(()=>all.lower(deep(30)),e=>e.detail?.code==='Limit');
  assert.throws(()=>all.lower(sequential.replace('.all(','.any(')),e=>e.detail?.code==='UnsupportedCollectionProfile');
});
