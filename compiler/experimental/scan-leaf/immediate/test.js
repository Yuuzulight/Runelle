'use strict';
const assert=require('node:assert/strict');
const {compileMap}=require('../bytemap');
const {compileImmediate}=require('./index');
const verify=require('./proof');
const target='linux-x64';

exports.mutations=function mutations(old,plan,regs) {
  const at=plan.findIndex(o=>o[0]==='immBranch');
  assert.deepEqual(plan.filter(o=>o[0]==='immBranch').map(o=>o[4]),['le','ge']);
  for(const [offset,k,v] of [[0,1,3068],[0,2,1],[0,3,'slow'],[0,4,'ge'],[-1,1,3],[-2,1,35]]) {
    const bad=structuredClone(plan);
    bad[at+offset][k]=v;
    assert.equal(verify(old,bad,regs),false);
  }
  const temp=old[at][1],result=old[at+3][1];
  assert.equal(verify(old,plan,new Map(regs).set(temp,regs.get(plan[at][1]))),false);
  // Reintroduce an observable use of each removed definition on either edge.
  const insert=(ops,i,o)=>[...ops.slice(0,i),o,...ops.slice(i)];
  for(const use of [['load',temp],['load',result],['store',3068]]) {
    for(const taken of [false,true]) {
      const j=taken?plan.findIndex(o=>o[0]==='label'&&o[1]===plan[at][3])+1:at+1;
      assert.equal(verify(insert(old,j+6,use),insert(plan,j,use),regs),false);
    }
  }
};
exports.holdouts=function holdouts(check) {
  assert.throws(()=>compileImmediate('program return 1','linux-arm64'),/Unsupported target/);
  assert.throws(()=>compileImmediate('',target,{}),/Unsupported target/);
  const views=Array.from({length:257},(_,n)=>Buffer.alloc(n));
  for(const [expr,seed,ok] of [
    ['lt(x,128)',125,true],['lt(-129,x)',-127,true],['eq(1,x)',1,true],
    ['eq(x,-128)',-128,true],['lt(-2147483648,x)',-2147483648,true],
    ['lt(x,2147483647)',2147483646,true],['lt(x,i)',0,false],
    ['lt(add(x,1),0)',2147483647,true],['lt(0,add(x,1))',2147483647,false]
  ]) {
    const s='program input Bytes fn f(x:Int,i:Int)->Int{return if '+expr+
      ' {add(x,2)} else {sub(x,3)}} return repeat(length(input()),'+seed+',f)';
    const p=compileImmediate(s,target);
    const old=compileMap(s,target);
    assert.equal(p.ops.some(o=>o[0]==='immBranch'),ok,expr);
    if(ok) assert(verify(old.ops,p.ops,p.regs));
    else assert.deepEqual(p,old);
    check(s,p,views);
  }
};

// Separate mathematical model of the original module entry, including
// expression visits at the two distinct checked arithmetic faults.
exports.oracle=function oracle(bytes) {
  if(!bytes.length) return [1,6];
  let acc=0n,visits=9;
  for(const c of bytes) {
    if(acc===1n) {visits+=5;continue;}
    if(c<48||c>57) {visits+=c<48?28:30;acc=1n;continue;}
    visits+=35;
    acc*=10n;
    if(acc< -2147483648n) return [2147483648,visits];
    visits++;
    acc-=BigInt(c-48);
    if(acc< -2147483648n) return [2147483648,visits];
  }
  return [Number(acc),visits];
};
