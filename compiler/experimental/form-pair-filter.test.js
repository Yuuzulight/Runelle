'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pairFilter,pairAny}=require('./form-ir');
const {pairFilterLayout,validatePairFilter,decodePairs}=require('./form-wide-layout');
const fixtures=require('./form-pair-filter-cases');
const {example,alternate,storage,exact}=fixtures;

test('PairFilter1 visible width, compact indices, alias isolation and first faults',()=>{
  const comparisons=require('./form-collection-oracle')(fixtures,pairFilter,pairFilterLayout);
  console.log({pairFilterPrograms:fixtures.cases.length,comparisons});
  const run=s=>pairFilter.prepare(s,pairFilter.lower(s));
  assert.deepEqual(run(example)(32),{fault:'Limit',spent:32});
  assert.deepEqual(run(example)(33),{value:5,spent:33});
  assert.deepEqual(run(storage)(4097),{fault:'Limit',spent:4097});
  assert.deepEqual(run(storage)(4098),{fault:'Storage',spent:4098});
  assert.deepEqual(run(exact)(4099),{value:true,spent:4099});
  for (const b of [-1,0.25,10001]) assert.throws(()=>run(example)(b));
});

test('PairFilter1 static predicate, nominal receiver, accumulator and fold order',()=>{
  for (const edit of [
    x=>x[0]='PairAny1',x=>x[1][0][1][1][1]='Int',x=>x[1][1][2]=9,
    x=>x[2][0][0].reverse(),x=>x[2][1][0][1]='Int',x=>x[2][1][1]='Bool',
    (x,n,f)=>f[0]='any',(x,n,f)=>f[1]='Token',(x,n,f)=>f[2][0]='Token',
    (x,n,f)=>f[2][1]=1,(x,n,f)=>f[3].pop(),(x,n)=>n[2][1]=2,
    (x,n)=>n[3].reverse(),(x,n)=>n[3][1][1]='Bool',(x,n)=>n[1]='Bool'
  ]) {
    const ir=JSON.parse(pairFilter.lower(example)),fold=ir[2][2][2];
    edit(ir,fold,fold[3][0]);
    assert.throws(()=>pairFilter.verify(JSON.stringify(ir)),/Invalid form IR/);
  }
  const twin=JSON.parse(pairFilter.lower(example.replace('collection Tokens','struct Twin(width:Int,hidden:Bool) collection Tokens')));
  twin[1][2][1]='Twin';
  assert.throws(()=>pairFilter.verify(JSON.stringify(twin)),/Invalid form IR/);
  const redirected=pairFilter.lower(alternate.replace('filter(p)','filter(q)'));
  pairFilter.verify(redirected);
  assert.throws(()=>pairFilter.prepare(alternate,redirected),/Invalid form IR/);
});

test('PairFilter1 independent site, field, displacement and stack bounds',()=>{
  const {plan,encode}=pairFilterLayout(example,pairFilter.lower(example));
  const [version,,calls,peaks,sites]=JSON.parse(plan);
  assert.equal(version,'PairFilterSlots1');
  assert.deepEqual(calls[1],[[['Int',48,16],['Token',32,16],['Int',16,16]],'Int',16]);
  assert.deepEqual(peaks,[0,16,208]);
  const slots=[[0,8],[1,16],[2,24],[3,32],[4,40],[5,48],[6,56],[7,64]];
  assert.deepEqual(sites,[[2,'Tokens',0,slots],[2,'Tokens',1,slots]]);
  for (const edit of [
    x=>x[0]='PairAnySlots1',x=>x[1][0][1][1][2]=0,x=>x[1][1][1][3][0]=4,
    x=>x[2][1][0].reverse(),x=>x[3][2]-=16,x=>x[4].reverse(),x=>x[4].pop(),
    x=>x[4][0][3][5][1]=40,x=>x[4][1][3][7][1]=72,x=>x[4][1][2]=0
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validatePairFilter(example,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
  const row=['Token','width',-3,'hidden',true],b=encode('Tokens',row);
  const copy=decodePairs(example,'Tokens','Tokens',b);
  b.fill(0);
  assert.deepEqual(copy.items,[row]);
  for (const i of [0,4,12,16,71,79]) {
    const bad=encode('Tokens',row); bad[i]=9;
    assert.throws(()=>decodePairs(example,'Tokens','Tokens',bad));
  }
});

test('PairFilter1 refuses unsupported shapes and keeps PairAny1 separate',()=>{
  const refused=e=>e.detail?.code==='UnsupportedCollectionProfile';
  assert.throws(()=>pairAny.lower(example),refused);
  for (const s of [require('./form-pair-any-cases').example,example.replace('Token,8','Token,9'),
    example.replace('Token,8','Token,3'),example.replace('.filter(visible).fold(0,width)','.all(visible)')])
    assert.throws(()=>pairFilter.lower(s),refused);
  assert.throws(()=>pairFilter.lower(example.replace('.filter(visible)','')),/Invalid form IR/);
  for (const bad of [example.replace('fold(0','fold(false'),example.replace('visible(t:Token','visible(t:Int').replace('not(t.hidden)','true')])
    assert.throws(()=>pairFilter.lower(bad),e=>e.detail?.code==='Type');
});
