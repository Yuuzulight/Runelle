'use strict';
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit','Capacity','Bounds','Storage'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
module.exports=function compare({cases,filled,over,capacityFirst},{lower,prepare},layout) {
  let comparisons=0;
  for (const [s,want] of cases) {
    const w=lower(s),evaluate=prepare(s,w);
    layout(s,w);
    assert.equal(lower(s),w);
    assert.throws(()=>require('../pure').emitPure(s),e=>e.detail?.code==='UnsupportedCollection');
    const {spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    assert.deepEqual(answer,oracle(s));
    comparisons++;
    const start=s.lastIndexOf('return');
    const budgets=spent>128?[spent-1,spent,spent+1]:Array.from({length:spent+2},(_,i)=>i);
    for (const b of budgets) {
      if (b>9996) continue;
      const padded=s.slice(0,start)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+s.slice(start+6)+'}else{'+(JSON.parse(w)[2].at(-1)[1]==='Bool'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
    assert.deepEqual(evaluate(spent-1),{fault:'Limit',spent:spent-1});
    assert.deepEqual(evaluate(),{...answer,spent});
    if ([filled,over,capacityFirst].includes(s)) console.log({spent,...answer});
  }
  return comparisons;
};
