'use strict';
const assert=require('node:assert/strict');
const verify=require('../../scan-leaf/registers/proof');
module.exports=function test({native,fast,prior,pack,check}) {
  const min=-2147483648,max=2147483647;
  const loop=`program
struct State(x:Int,y:Int)
fn step(s:State,i:Int)->State {
  return if eq(i,0) { State(s.y,s.x) } else { State(div(s.x,s.y),add(s.y,1)) }
}
fn entry(a:Int,b:Int)->Int { return repeat(2,State(a,b),step).x }
return entry(0,0)
`;
  const cases=[
    [loop,[[0,max,max+2],[-1,min,max+1],[max,0,max+1],[2,-9,-4],[-3,10,-3]]],
    [`program
fn inc(x:Int,i:Int)->Int { return add(x,i) }
fn outer(x:Int,i:Int)->Int { return add(repeat(4,x,inc),i) }
fn entry(a:Int,b:Int)->Int { return sub(repeat(3,a,outer),b) }
return entry(0,0)
`,[[1,2,20],[max,1,max+1],[0,min,max+1],[min,21,min]]]
  ];
  for(const [s,rows] of cases) {
    for(const api of [prior,fast]) {
      native(s,api,api===fast);
      check(pack(s,rows));
    }
  }
  const {ops,regs}=fast(loop,'linux-x64');
  assert(verify(ops,regs,true));
  for(const bad of [0,1,2,3,4,5,11,12]) assert(!verify(ops,new Map([[0,bad]]),true));
  const reject=(code,pairs)=>assert.equal(verify(code,new Map(pairs),true),false);
  reject([['argument',0],['store',0],['argument',1]],[[0,6]]);
  reject([['store',0],['store',4],['div',0]],[[0,7],[4,7]]);
  reject([['store',0],['false',1],['store',4],['label',1],['load',0]],[[0,8],[4,8]]);
  reject([['store',0],['label',1],['load',0],['store',4],['jmp',1]],[[0,9],[4,9]]);
  reject([['unknown']],[]);
};
