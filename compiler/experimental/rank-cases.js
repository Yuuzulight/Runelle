'use strict';
const assert=require('node:assert/strict');
const {compilePairRank}=require('./linux-x64');
const {createHash}=require('node:crypto');
module.exports=function cases({closed,source,qualify,check,pack,optimized,ranked,corpus,lower}) {
  const min=-2147483648,max=2147483647,overflow=max+1,division=max+2;
  const sha=api=>createHash('sha256').update(api.build(source).object).digest('hex');
  assert.equal(sha(optimized),'af4b37f2a6bd284dbab31b82f5f62d3dcbf5807c48e9c09a9036a42496f49283');
  assert.equal(sha(ranked),'ffe9021c0941de7b1f88678d8a71fb67ba1ee15d307852b430da38968fd53c45');
  for(const [s] of corpus) assert.deepEqual(ranked.build(s),optimized.build(s));
  assert.throws(()=>compilePairRank(source,'linux-arm64'),/Unsupported target/);
  assert.throws(()=>ranked.build(source.replace('f(0,0)','f(1,0)')),/Invalid pair entry/);
  const bad=lower(source);bad[0][2][1]='Bool';
  assert.throws(()=>require('../x64').sysvRankText(bad),/Invalid scalar IR/);
  let count=0;
  function test(tree,body,changed,rows) {
    const s=closed(body,'fn g(t:Int)->Int{return '+tree+'} ');
    assert.equal(ranked.build(s).object.equals(optimized.build(s).object),!changed);
    const data=pack(s,rows);
    for(const api of [optimized,ranked]) {qualify(s,api);check(data);}
    count+=rows.length;
  }
  const basic='if lt(t,2){-2}else{if lt(t,4){-1}else{if lt(t,8){0}else{if lt(t,16){1}else{2}}}}';
  test(basic,'if eq(a,0){b}else{g(div(a,b))}',true,
    [[min,-1,overflow],[max,0,division],[0,0,0],[min,1,-2],[max,1,2],[9,2,0],[-1,1,-2]]);
  test(basic,'g(mul(a,b))',true,[[max,2,overflow],[min,-1,overflow],[3,5,1]]);
  test(basic,'g(sub(a,b))',true,[[min,1,overflow],[max,-1,overflow],[3,1,-1]]);
  test(basic,'g(div(add(a,1),b))',false,[[max,0,overflow],[3,0,division],[7,1,1]]);
  for(const [start,base] of [[1,0],[5,1031],[13,-540],[27,max-4],[3,min],[1,min]]) {
    const cuts=[0,1,2,3].map(i=>2**(i+start));
    const tree=cuts.reduceRight((s,k,i)=>'if lt(t,'+k+'){'+(base+i)+'}else{'+s+'}',String(base+4));
    const xs=[min,-1,0,1,max,...cuts.flatMap(k=>[k-1,k,k+1])];
    const rows=xs.map(x=>[x,0,base+cuts.filter(k=>k<=x).length]);
    test(tree,'g(add(a,b))',base!==min||start===1,[...rows,[max,1,overflow]]);
  }
  for(const s of [basic.replace('t,4','t,5'),basic.replace('t,4','t,2'),
    basic.replace('t,2','t,1'),basic.replace('t,4','t,8'),basic.replace('{1}','{9}'),
    basic.replace('lt(t,4)','eq(t,4)'),basic.replace('t,2','t,0')])
    test(s,'g(add(a,b))',false,[[min,0,-2],[max,0,2],[max,1,overflow]]);
  console.error(count,'rank holdouts per revision');
};
