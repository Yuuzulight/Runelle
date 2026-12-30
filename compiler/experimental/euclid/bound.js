'use strict';
// Called on validated, inlined local-pair programs only. Count each call
// with all actuals, and the more expensive lazy arm. Saturate at failure.
module.exports=function bound(n) {
  const args=n.args||[];
  if(n.kind==='if') return Math.min(10001,1+bound(args[0])+Math.max(bound(args[1]),bound(args[2])));
  let cost=1;
  for(const a of args) cost+=bound(a);
  if(n.kind==='call') cost+=bound(n.fn.body);
  if(n.kind==='repeat') {
    if(args[0].kind!=='const'||args[0].value<0||args[0].value>10000) return 10001;
    cost+=args[0].value*bound(n.fn.body);
  }
  return Math.min(cost,10001);
};
