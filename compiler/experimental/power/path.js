'use strict';
// Internal only, after full numeric validation and expansion. No facts
// enter a different lexical scope, including from the ABI placeholders.
function bound(n,upper=new Map()) {
  const a=n.args||[];
  if(n.kind==='if') {
    const yes=new Map(upper),no=new Map(upper);
    if(a[0].kind==='lt') {
      const [l,r]=a[0].args;
      if(l.kind==='param'&&r.kind==='const')
        yes.set(l.index,Math.min(upper.get(l.index)??Infinity,r.value-1));
      if(l.kind==='const'&&r.kind==='param')
        no.set(r.index,Math.min(upper.get(r.index)??Infinity,l.value));
    }
    return Math.min(10001,1+bound(a[0],upper)+Math.max(bound(a[1],yes),bound(a[2],no)));
  }
  let total=1;
  for(const child of a) total+=bound(child,upper);
  if(n.kind==='call') total+=bound(n.fn.body);
  if(n.kind==='repeat') {
    const count=a[0];
    const cap=count.kind==='const'?count.value:count.kind==='param'?upper.get(count.index):undefined;
    if(cap===undefined||cap>10000) return 10001;
    // Negative counts evaluate both arguments then fault with zero steps.
    total+=Math.max(0,cap)*bound(n.fn.body);
  }
  return Math.min(total,10001);
}
module.exports=bound;
