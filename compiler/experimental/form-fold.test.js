'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fold,all,wide}=require('./form-ir');
const {foldLayout,validateFold}=require('./form-wide-layout');
const fixtures=require('./form-fold-cases');
const {ordered,plus,alternate,nested,flags,storage,filled}=fixtures;
test('scalar fold against source visits including empty seeds and shared copy slots',()=>{
  const digits=require('node:fs').readFileSync(require('node:path').join(__dirname,
    '../../examples/statistics/digits.runelle'),'utf8');
  assert(digits.split(/\r?\n/).includes(plus));
  const comparisons=require('./form-collection-oracle')(fixtures,fold,foldLayout);
  console.log({foldPrograms:fixtures.cases.length,comparisons});
  const evaluate=s=>fold.prepare(s,fold.lower(s));
  const step=evaluate(ordered);
  assert.deepEqual(step(),{value:37,spent:21});
  assert.deepEqual(step(20),{fault:'Limit',spent:20});
  assert.deepEqual(evaluate(storage)(),{fault:'Storage',spent:3067});
  assert.deepEqual(evaluate(filled)(),{value:4065,spent:3070});
  for (const old of [all,wide])
    assert.throws(()=>old.lower(ordered),e=>e.detail?.code==='UnsupportedCollectionProfile');
  for (const b of [-1,0.5,10001]) assert.throws(()=>step(b));
});

test('typed seed, callback identity and lexical argument order',()=>{
  const edits=[
    x=>x[0]='All1',x=>x[1][0][2]=9,x=>x[1][0][1]='Bool',
    x=>x[2][0][0].pop(),x=>x[2][0][0][2]='Bool',x=>x[2][0][1]='Bool',
    (x,n)=>n[0]='all',(x,n)=>n[1]='Bool',(x,n)=>n[2][0]='Other',
    ...[-1,1,2,null,0.5,'step'].map(k=>(x,n)=>n[2][1]=k),
    (x,n)=>n[2].push(0),(x,n)=>n[3].pop(),(x,n)=>n[3].reverse(),
    (x,n)=>n[3][1]=['const','Bool',1,[]],(x,n)=>n[3][0][3][1][1]='Bool'
  ];
  for (const edit of edits) {
    const x=JSON.parse(fold.lower(ordered));
    edit(x,x[2][1][2]);
    assert.throws(()=>fold.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const other=JSON.parse(fold.lower(alternate));
  other[2][2][2][2][1]=1;
  const redirected=JSON.stringify(other);
  fold.verify(redirected);
  assert.throws(()=>fold.prepare(alternate,redirected),/Invalid form IR/);
  const loop=JSON.parse(fold.lower(nested));
  loop[2][1][2][2][1]=1;
  assert.throws(()=>fold.verify(JSON.stringify(loop)),/Invalid form IR/);
  const cross=JSON.parse(fold.lower(flags));
  cross[2][0][0]=['Bool','Int','Int'];
  assert.throws(()=>fold.verify(JSON.stringify(cross)),/Invalid form IR/);
  console.log({malformedFold:edits.length+2});
});

test('independent fold site order, displacements and peak stack',()=>{
  const {plan}=foldLayout(ordered,fold.lower(ordered));
  const [,,calls,peaks,sites]=JSON.parse(plan);
  assert.deepEqual(calls[0],[[['Int',48,16],['Int',32,16],['Int',16,16]],'Int',16]);
  assert.deepEqual(peaks,[32,144]);
  assert.deepEqual(sites,[[1,'N',0,[[0,4],[1,8],[2,12],[3,16],[4,20],[5,24],[6,28],[7,32]]]]);
  for (const edit of [
    x=>x[2][0][0].reverse(),x=>x[3][1]-=16,x=>x[4].pop(),x=>x[4][0][2]=1,
    x=>x[4][0][3].reverse(),x=>x[4][0][3][7][1]=36,x=>x[4][0][3][0][0]=1,
    x=>x[4][0][3].pop(),x=>x[1][0][1][1]=7,x=>x[4][0][3][1][1]=4
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validateFold(ordered,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
  const mixed=JSON.parse(foldLayout(nested,fold.lower(nested)).plan);
  assert.deepEqual(mixed[4].map(s=>s[2]),[0,0,1]);
  mixed[4].reverse();
  assert.throws(()=>validateFold(nested,JSON.stringify(mixed)),/Invalid wide collection layout/);
});

test('source arity, index type, callback kind and scalar-only limits',()=>{
  const base='program collection N(Int,8) ';
  for (const [fn,code] of [
    ['','Unknown'],['fn p(x:Int,i:Int)->Int{return x}','Type'],
    ['fn p(a:Bool,x:Int,i:Int)->Bool{return a}','Type'],
    ['fn p(a:Int,x:Bool,i:Int)->Int{return a}','Type'],
    ['fn p(a:Int,x:Int,i:Bool)->Int{return a}','Type'],
    ['fn p(a:Int,x:Int,i:Int)->Bool{return true}','Type'],
    ['fn p<T>(x:T)->T{return x}','GenericCallback']
  ]) assert.throws(()=>fold.lower(base+fn+' return N().fold(0,p)'),e=>e.detail?.code===code);
  const aggregate=base+'fn p(a:N,x:Int,i:Int)->N{return a.push(x)} return N().fold(N(),p).size()';
  assert.equal(require('../../runelle/pure').run(aggregate),0);
  assert.throws(()=>fold.lower(aggregate),/Invalid form IR/);
});
