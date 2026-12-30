'use strict';
// Called only after scalar verification and decision eligibility.
// In-order traversal must yield increasing cuts and consecutive results.
// No parameter of the entry function is visible inside this unary body.
module.exports=function ladder(body) {
  const cuts=[],values=[];
  function walk([op,,id,args]) {
    if(op==='const') {values.push(id);return true;}
    if(op!=='if') return false;
    const [test,yes,no]=args,[q,k]=test[3];
    if(test[0]!=='lt'||q[0]!=='param'||q[2]!==0||k[0]!=='const'||!walk(yes)) return false;
    cuts.push(k[2]);
    return walk(no);
  }
  if(!walk(body)||cuts.length<4) return;
  const first=cuts[0];
  if(first<2 || (first&(first-1))) return;
  for(let i=1;i<cuts.length;i++) if(cuts[i]!==2*cuts[i-1]) return;
  if(!values.every((v,i)=>v===values[0]+i)) return;
  const lo=first/2, bias=values[0]-(31-Math.clz32(lo));
  if(bias< -2147483648) return;
  return {lo,hi:cuts.at(-1),bias};
};
