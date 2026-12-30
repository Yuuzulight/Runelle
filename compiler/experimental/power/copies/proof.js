'use strict';
// Interpret each straight-line window twice from unconstrained distinct
// register symbols. Require all six registers equal at every boundary,
// even where the subsequent instruction will overwrite a register.
module.exports=function verify(ops,regs,skip) {
  const initial=[0,6,7,8,9,10];
  const state=()=>new Map(initial.map(i=>[i,i]));
  let full=state(),kept=state(),count=0;
  const agree=()=>initial.every(i=>full.get(i)===kept.get(i));
  for(const [i,[op,slot]] of ops.entries()) {
    if(!regs.has(slot)||!['load','store'].includes(op)) {
      if(skip.has(i)||!agree()) return false;
      full=state();kept=state();continue;
    }
    const r=regs.get(slot);
    if(!r||!full.has(r)) return false;
    const [dst,src]=op==='store'?[r,0]:[0,r];
    full.set(dst,full.get(src));
    if(skip.has(i)) count++;
    else kept.set(dst,kept.get(src));
  }
  return count===skip.size&&agree();
};
