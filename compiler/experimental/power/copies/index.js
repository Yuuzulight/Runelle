'use strict';
// Only after verified allocation. Every non-register move, label and
// control instruction is a barrier. Do not infer liveness across joins.
module.exports=function trim(ops,regs) {
  const skip=new Set();
  let equal=new Set(),pending=-1;
  for(const [i,[op,k]] of ops.entries()) {
    const r=regs.get(k);
    if(r===undefined||(op!=='load'&&op!=='store')) {
      equal.clear();pending=-1;
    } else if(equal.has(r)) {
      skip.add(i); // EAX and r already contain the same word
    } else if(op==='store') {
      equal.add(r);pending=-1; // the store observes EAX
    } else {
      if(pending!==-1) skip.add(pending); // overwritten before use
      pending=i;equal=new Set([r]);
    }
  }
  return skip;
};
