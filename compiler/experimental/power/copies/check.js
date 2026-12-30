'use strict';
const assert=require('node:assert/strict');
const proof=require('./proof');
module.exports=function checkCases({native,check,pack,fast,prior}) {
  const regs=new Map([[0,7],[4,8],[8,7]]);
  const ops=[['load',0],['store',8],['load',4],['label',1],['store',4]];
  assert(proof(ops,regs,new Set([0,1])));
  for(const bad of [[0],[2],[3],[4],[0,1,2],[5]]) assert(!proof(ops,regs,new Set(bad)));
  assert(!proof([['load',12]],regs,new Set([0])));
  assert(!proof([['load',0],['store',4],['load',0]],regs,new Set([1])));
  // Exhaust every sequence of five loads/stores over three registers.
  const trim=require('./index');
  const slots=new Map([[0,7],[4,8],[8,9]]);
  for(let code=0;code<6**5;code++) {
    let n=code;
    const run=Array.from({length:5},()=>{
      const op=[n%2?'store':'load',4*(Math.floor(n/2)%3)];
      n=Math.floor(n/6);
      return op;
    });
    const skip=trim(run,slots);
    assert(proof(run,slots,skip));
    function execute(remove) {
      const words=[-2147483648,-1,0,2147483647];
      for(const [i,[op,slot]] of run.entries()) if(!remove.has(i)) {
        const r=slots.get(slot)-6;
        if(op==='load') words[0]=words[r];
        else words[r]=words[0];
      }
      return words;
    }
    assert.deepEqual(execute(skip),execute(new Set()));
  }
  const s=`program
struct Duo(a:Int,b:Int)
fn step(s:Duo,i:Int)->Duo {
  return if eq(i,0) { Duo(s.b,s.a) } else { Duo(div(s.a,s.b),add(s.b,1)) }
}
fn entry(a:Int,b:Int)->Int { return repeat(2,Duo(a,b),step).a }
return entry(0,0)
`;
  const min=-2147483648,max=2147483647;
  assert(fast(s,'linux-x64').skip.size);
  for(const api of [prior,fast]) {
    native(s,api,api===fast);
    check(pack(s,[[min,-1,0],[-1,min,max+1],[max,1,max+1],[0,7,max+2],[-3,11,-3],[2,9,4]]));
  }
};
