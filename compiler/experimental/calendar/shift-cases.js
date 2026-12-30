'use strict';
// Closed, trusted arithmetic fixtures. No file or command input.
const assert=require('node:assert/strict');
module.exports=function cases({compile,check,pack,program,pre,pad}) {
  const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
  const simple=body=>program('program fn echo(t:Int)->Int{return t} ',body);
  let count=0;
  function verify(s,changed,rows) {
    const buf=pack(s,rows);
    for(const version of [1,2]) {compile(s,version,changed);check(buf);}
    count+=rows.length;
  }
  // Use exact signed BigInt division, independent of x86 shift behavior.
  for(let bits=0;bits<=30;bits++) {
    const d=2**bits;
    const xs=new Set([min,min+1,min+2,-1,0,1,max-1,max]);
    for(const k of [-3,-2,-1,1,2,3]) for(const off of [-1,0,1]) {
      const x=k*d+off;
      if(x>=min && x<=max) xs.add(x);
    }
    const s=simple('div(echo(x),'+d+')');
    verify(s,true,[...xs].map(x=>[x,0,Number(BigInt(x)/BigInt(d))]));
  }
  verify(simple('if eq(y,0){echo(42)}else{div(div(x,y),4)}'),true,
    [[min,0,42],[min,-1,overflow],[min,1,-536870912],[-15,2,-1]]);
  verify(simple('add(div(add(x,1),8),div(x,y))'),true,
    [[max,0,overflow],[min,0,division],[min,-1,overflow],[-10,2,-6]]);
  verify(simple('div(echo(x),-1)'),false,[[min,0,overflow],[1,1,-1]]);
  verify(simple('div(echo(x),0)'),false,[[max,1,division]]);
  verify(simple('div(echo(x),3)'),false,[[-10,0,-3],[max,0,715827882]]);
  verify(simple('div(echo(x),y)'),false,[[min,-1,overflow],[-10,2,-5],[1,0,division]]);
  // Same 10000 and 10001 visit paths with a candidate division present.
  verify(program(pre,'div('+pad(4)+',2)'),true,[[1,0,833],[-1,0,-833],[max,0,overflow]]);
  verify(program(pre,'if not(eq(y,0)){7}else{div('+pad(2)+',2)}'),false,
    [[0,0,limit],[0,1,7],[max,0,overflow]]);
  verify(program('program fn step(a:Int,i:Int)->Int{return div(a,2)} ','repeat(x,y,step)'),false,
    [[-1,min,limit],[1,-3,-1],[10000,max,limit]]);
  assert(count>600);
  console.error('signed division checks',count);
};
