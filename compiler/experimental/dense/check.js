'use strict';
const assert=require('node:assert/strict');
// Independent source contract. Both signed range guards must remain.
function expected(ir) {
  const scale=ir[2][2];
  const cases=scale[3][2][3][2];
  return new Map([[cases[3],{param:0,first:0,values:Array.from({length:10},(_,i)=>10**i)}]]);
}
function test({native,fast,prior,check,pack}) {
  const lo=-2147483648,hi=2147483647;
  const values=[hi,-3,lo,0,42];
  const source=(first)=>`program
fn select(x:Int,y:Int)->Int {
  return if eq(y,${first}) { 2147483647 } else {
    if eq(y,${first+1}) { -3 } else {
      if eq(y,${first+2}) { -2147483648 } else {
        if eq(y,${first+3}) { 0 } else { 42 }
      }
    }
  }
}
fn entry(a:Int,b:Int)->Int { return add(a,select(a,b)) }
return entry(0,0)`;
  for(const first of [lo,-129,-128,-2,0,127,128,hi-3]) {
    const s=source(first);
    native(s,fast,ir=>new Map([[ir[0][2][3],{first,param:1,values}]]));
    const keys=[lo,hi,-1,0,1,first-1,first,first+1,first+2,first+3,first+4].filter(k=>k>=lo&&k<=hi);
    check(pack(s,keys.flatMap(k=>[lo,-1,0,1,hi].map(a=>{
      const sum=a+(values[k-first]??42);
      return [a,k,sum<lo||sum>hi?hi+1:sum];
    }))));
  }
  const src=source(1);
  // Repeated expansion of the same ladder at distinct call sites.
  const twice=src.replace('add(a,select(a,b))','add(select(a,b),select(b,a))');
  native(twice,fast,ir=>new Map([[ir[0][2][3],{first:1,param:1,values}]]));
  check(pack(twice,[[0,0,84],[1,1,hi+1],[2,4,-3],[3,2,hi+1],[4,3,lo]]));
  const chain=[src.split('fn entry')[0],'fn g0(x:Int)->Int { return select(x,x) }'];
  for(let i=1;i<=10;i++) chain.push('fn g'+i+'(x:Int)->Int { return add(g'+(i-1)+'(x),g'+(i-1)+'(x)) }');
  const big=chain.concat('fn entry(a:Int,b:Int)->Int { return g10(a) }','return entry(0,0)').join('\n');
  assert.deepEqual(fast(big,'linux-x64').object,prior(big,'linux-x64').object);
  native(big,fast,null);
  check(pack(big,[[4,0,hi+3],[1,0,hi+1]]));
  for(const changed of ['eq(x,2)','eq(y,1)','eq(y,6)','eq(y,x)']) {
    const s=src.replace('eq(y,2)',changed);
    assert.deepEqual(fast(s,'linux-x64').object,prior(s,'linux-x64').object);
  }
  for(const s of [src.replace('{ 42 }','{ div(1,0) }'),src.replace('{ -3 }','{ add(x,1) }')])
    assert.deepEqual(fast(s,'linux-x64').object,prior(s,'linux-x64').object);
}
module.exports={expected,test};
