'use strict';
const assert=require('node:assert/strict');
const {compilePairRankRange}=require('./linux-x64');
module.exports=function cases({closed,source,qualify,verifyBatch,pack,ranked,ranged,corpus,lower,guarded}) {
  const min=-2147483648,max=2147483647,overflow=max+1,division=max+2;
  assert.equal(require('node:crypto').createHash('sha256').update(ranged.build(source).object).digest('hex'),
    '43b0b19f998571d89d018453c17f903c31a902e4fd939301fcc9e35c90379ccd');
  for(const [s] of corpus) assert.deepEqual(ranged.build(s),ranked.build(s));
  for(const target of ['linux-arm64','darwin-x64','win32-x64',undefined])
    assert.throws(()=>compilePairRankRange(source,target),/Unsupported target/);
  assert.throws(()=>ranged.build(source.replace('f(0,0)','f(1,0)')),/Invalid pair entry/);
  const bad=lower(source);bad[0][2][1]='Bool';
  assert.throws(()=>require('../x64').sysvRankRangeText(bad),/Invalid scalar IR/);
  let n=0;
  const call='g(div(a,b))';
  function test(start,body,changed,oracle) {
    const cuts=[0,1,2,3].map(i=>2**(start+i));
    const tree=cuts.reduceRight((s,k,i)=>'if lt(t,'+k+'){'+(i-2)+'}else{'+s+'}','2');
    const s=closed(body,'fn g(t:Int)->Int{return '+tree+'} ');
    assert.equal(ranged.build(s).object.equals(ranked.build(s).object),!changed);
    const xs=new Set([min,-1,0,1,max,...cuts.concat(2*cuts[3]).flatMap(k=>[k-1,k,k+1]).filter(x=>x<=max)]);
    const rows=[];
    for(const a of xs) for(const b of [min,-1,0,1,2,3,17,max]) {
      const rank=x=>cuts.filter(k=>k<=x).length-2;
      const div=()=>!b?division:a===min&&b===-1?overflow:rank(Number(BigInt(a)/BigInt(b)));
      rows.push([a,b,oracle(a,b,div,rank)]);
    }
    const data=pack(s,rows);
    for(const api of guarded?[ranged,guarded]:[ranked,ranged]) {qualify(s,api);verifyBatch(data);}
    n+=rows.length;
  }
  for(const start of [1,7,8,9,17,26,27]) {
    const cap=2**(start+4);
    const bound=cap>max?call:'if lt(a,'+cap+'){'+call+'}else{9}';
    test(start,'if lt(a,0){9}else{if lt(b,1){9}else{'+bound+'}}',true,
      (a,b,div)=>a<0||b<1||a>=cap?9:div());
  }
  const guard='if lt(a,b){9}else{if lt(b,1){9}else{if lt(a,32){'+call+'}else{9}}}';
  const expected=(a,b,div)=>a<b||b<1||a>=32?9:div();
  test(1,guard,true,expected);
  test(1,'if eq(a,1){'+guard+'}else{'+guard+'}',true,expected);
  test(1,'if eq(a,0){'+call+'}else{'+guard+'}',false,(a,b,d)=>a===0?d():expected(a,b,d));
  test(1,guard.replace('a,32','a,33'),false,(a,b,d)=>a<b||b<1||a>=33?9:d());
  test(1,guard.replace('b,1','b,0'),false,(a,b,d)=>a<b||b<0||a>=32?9:d());
  test(1,guard.replace('a,b','b,a'),false,(a,b,d)=>b<a||b<1||a>=32?9:d());
  test(1,guard.replace('div','add'),false,(a,b,d,f)=>a<b||b<1||a>=32?9:f(a+b));
  test(1,call,false,(a,b,d)=>d());
  test(1,'g(div(add(a,1),b))',false,(a,b,d,f)=>a===max?overflow:!b?division:f(Math.trunc((a+1)/b)));
  console.error(n,'range holdouts per revision');
};
