'use strict';
const assert=require('node:assert/strict');
module.exports=function checkRange({source,fast,prior,grid,call,profilePure,native,pack,check}) {
  const result=fast(source,'linux-x64');
  assert(result.regs?.size);
  // Fully expanded source: 99 nodes with both arms and one body of
  // each repeat included. Width increases at most once per iteration
  // from 0 or 1. Index is nonnegative on the digit path.
  assert.equal(prior(source,'linux-x64').ops.filter(o=>o[0]==='charge').length,99);
  assert.equal(result.bound,99+9*15+9*3);
  for(const [x,i] of grid) assert(profilePure(call(source,x,i)).fuel.used<=result.bound);
  const min=-2147483648,max=2147483647,limit=max+3;
  const guarded=`program
fn step(x:Int,i:Int)->Int { return x }
fn gate(z:Int,v:Int,t:Int)->Bool { return if lt(v,t) { false } else { lt(v,z) } }
fn valid(x:Int)->Bool { return gate(5,x,0) }
fn entry(a:Int,b:Int)->Int { return if valid(b) { repeat(sub(4,b),div(1,a),step) } else { -1 } }
return entry(0,0)
`;
  const qualify=(s,eligible,rows)=>{
    assert.equal(fast(s,'linux-x64').bound<=10000,eligible);
    for(const api of [prior,fast]) {
      native(s,api);
      check(pack(s,rows));
    }
  };
  qualify(guarded,true,[[0,min,-1],[0,4,max+2],[1,5,-1],[1,1,1],[1,max,-1]]);
  qualify(guarded.replace('valid(b)','valid(a)'),false,[[1,-9999,limit],[1,min,max+1]]);
  qualify(guarded.replace('valid(b)','valid(add(b,1))'),false,[[1,-1,1],[1,max,max+1]]);
  qualify(guarded.replace('gate(5,x,0)','gate(5,x,x)'),false,[[1,-9999,limit]]);
  qualify(guarded.replace('{ false }','{ true }'),false,[[1,-9999,limit],[0,min,max+1]]);
  const nested=`program
fn step(x:Int,i:Int)->Int { return x }
fn outer(x:Int,i:Int)->Int { return repeat(add(i,1),x,step) }
fn entry(a:Int,b:Int)->Int { return repeat(4,add(a,b),outer) }
return entry(0,0)
`;
  qualify(nested,true,[[5,-3,2],[max,1,max+1]]);
  qualify(nested.replace('add(i,1)','x'),false,[[9999,0,limit],[-1,0,limit]]);
};
