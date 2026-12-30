'use strict';
// Precondition: verified pair decision tree, terminal arithmetic on
// parameters in original order. Every call shares one classifier.
module.exports=function bounded(entry,hi) {
  let calls=0;
  function visit([op,,id,args],aLo,aHi,bLo,ordered) {
    if(op==='call') {
      calls++;
      // q = trunc(a/b). If b >= 1 and a >= 0 then 0 <= q <= a.
      return args[0][0]==='div' && bLo>=1 && (aLo>=0 || ordered) && aHi<2*hi;
    }
    if(op!=='if') return true;
    const [test,l,r]=args,[x,y]=test[3];
    if(test[0]==='lt') {
      if(y[0]==='const') {
        const k=y[2];
        if(x[2]===0) return visit(l,aLo,Math.min(aHi,k-1),bLo,ordered) &&
          visit(r,Math.max(aLo,k),aHi,bLo,ordered);
        return visit(l,aLo,aHi,bLo,ordered) && visit(r,aLo,aHi,Math.max(bLo,k),ordered);
      }
      if(x[2]===0 && y[2]===1)
        return visit(l,aLo,aHi,bLo,ordered) && visit(r,aLo,aHi,bLo,true);
    }
    return visit(l,aLo,aHi,bLo,ordered) && visit(r,aLo,aHi,bLo,ordered);
  }
  return visit(entry,-2147483648,2147483647,-2147483648,false) && calls>0;
};
