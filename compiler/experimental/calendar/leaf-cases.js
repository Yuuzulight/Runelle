'use strict';
const assert=require('node:assert/strict');
module.exports=function cases({program,pre,compile,check,pack}) {
  const min=-2147483648,max=2147483647,overflow=max+1,division=max+2;
  let count=0;
  function verify(s,eligible,rows) {
    const buf=pack(s,rows);
    compile(s,2,null,null);check(buf);
    compile(s,3,null,eligible);check(buf);
    count+=rows.length;
  }
  const first='program fn first(a:Int,b:Int)->Int{return a} ';
  verify(program(first,'first(add(x,1),div(x,y))'),true,
    [[max,0,overflow],[min,-1,overflow],[min,0,division],[0,1,1]]);
  verify(program(first,'first(div(x,y),add(x,1))'),true,
    [[max,0,division],[max,1,overflow],[-11,3,-3]]);
  verify(program(first,'if lt(y,0){mul(x,y)}else{first(mul(x,y),div(x,y))}'),true,
    [[min,-1,overflow],[max,2,overflow],[min,0,division],[-3,-7,21],[min,1,min]]);
  const nested='program fn choose(t:Bool,a:Int,b:Int)->Int{return if not(t){sub(a,b)}else{div(b,a)}} '+
    'fn apply(a:Int,b:Int)->Int{return choose(lt(b,0),a,b)} ';
  const rows=[];
  for(const x of [min,min+1,-37,-1,0,1,53,max-1,max])
    for(const y of [min,-3,-1,0,1,9,max]) {
      const value=y<0 && x!==0?Number(BigInt(y)/BigInt(x)):x-y;
      rows.push([x,y,y<0 && x===0?division:value<min||value>max?overflow:value]);
    }
  verify(program(nested,'apply(x,y)'),true,rows);
  // Exercise the last red-zone slot and one slot beyond it.
  for(const n of [20,21]) verify(program(first,'add(1,'.repeat(n)+'x'+')'.repeat(n)),
    n===20,[[min,0,min+n],[max,0,overflow],[0,0,n]]);
  // 3 root + 3 adds + 8 call/argument visits + 1000 expanded body visits.
  const core='add(add(f7(x),f5(x)),add(f3(x),f1(x)))';
  const pad=n=>'add('.repeat(n)+core+',0)'.repeat(n);
  const exact=program(pre,pad(5));
  assert.equal(require('../../../tools/profiler').profilePure(exact).fuel.used,1024);
  verify(exact,true,[[1,0,170],[-1,0,-170],[max,0,overflow]]);
  verify(program(pre,'if eq(y,0){'+pad(3)+'}else{0}'),false,
    [[1,0,170],[max,0,overflow],[max,1,0]]);
  console.error('leaf cases',count);
};
