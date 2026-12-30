'use strict';
const assert=require('node:assert/strict');
const {compilePairBranch,compilePairInline}=require('../linux-x64');
module.exports=function cases({compile,program,check,pack}) {
  const min=-2147483648,max=2147483647,overflow=max+1,division=max+2;
  const pre='program fn echo(a:Int)->Int{return a} fn less(a:Int,b:Int)->Bool{return lt(a,b)} ';
  let count=0;
  function test(body,changed,rows) {
    const s=program(pre,body),buf=pack(s,rows);
    assert.equal(compilePairBranch(s,'linux-x64').object.equals(compilePairInline(s,'linux-x64').object),!changed);
    for(const v of [3,4]) {compile(s,v,null,true);check(buf);}
    count+=rows.length;
  }
  const grid=f=>[min,min+1,-1,0,1,max-1,max].flatMap(x=>
    [min,-1,0,1,max].map(y=>[x,y,f(x,y)]));
  test('if lt(x,y){echo(x)}else{y}',true,grid(Math.min));
  test('if eq(echo(x),y){x}else{echo(11)}',true,grid((x,y)=>x===y?x:11));
  test('if not(lt(x,y)){echo(x)}else{y}',false,grid(Math.max));
  test('if less(x,y){x}else{echo(y)}',false,grid(Math.min));
  test('if lt(add(x,1),div(1,y)){11}else{12}',true,
    [[max,0,overflow],[min,0,division],[min,-1,11],[-1,-1,12]]);
  test('if eq(div(x,y),add(x,1)){11}else{12}',true,
    [[max,0,division],[max,1,overflow],[min,-1,overflow],[-2,2,11]]);
  test('if eq(y,0){x}else{if lt(x,y){div(1,0)}else{add(x,1)}}',true,
    [[max,0,max],[min,0,min],[min,1,division],[max,-1,overflow],[1,1,2]]);
  console.error('branch cases',count);
};
