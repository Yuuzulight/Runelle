'use strict';

// Accounting only, operating solely on the already pinned #219 input.
// No extra capacity is passed to either Runelle component.
const assert=require('node:assert/strict');
function layout(ranges) {
  const occupied=new Uint8Array(65536);
  let end=0;
  for (const [start,n] of ranges) {
    assert(Number.isSafeInteger(start) && start>=0 && Number.isSafeInteger(n) && n>0);
    assert(n<=occupied.length-start);
    for (let i=start;i<start+n;i++) {
      assert.equal(occupied[i],0);
      occupied[i]=1;
    }
    end=Math.max(end,start+n);
  }
  return end;
}
function audit(snapshot) {
  assert.equal(snapshot.length,31545);
  const src=snapshot.toString('ascii');
  const arts=new Set(Array.from(src.matchAll(/\bart ([a-z]+)\(\)/g),m=>m[1]));
  const n=arts.size;
  assert.equal(n,91);
  let calls=-n,other=0;
  for (const [,name] of src.matchAll(/([a-z]+)\s*\(/g)) {
    if (arts.has(name)) calls++;
    else other++;
  }
  const literals=src.match(/-?\d+/g).length;
  const nodes=calls+other+literals;
  assert.deepEqual([calls,literals,nodes],[861,1814,4434]);
  // Hypothetical separate workspaces. Reserve one cell per source byte,
  // one EOF probe and one index per node. These are NOT whole ASTs.
  assert.equal(layout([[0,492],[492,n],[583,n],[674,snapshot.length],[32219,1],[32220,nodes]]),36654);
  assert.equal(layout([[0,2164],[2164,n+1],[2256,n]]),2347);
  // Reusing v6/v7 arity starts or missing the EOF slot overlaps live data.
  for (const ranges of [[[492,n],[533,n]],[[2164,n+1],[2206,n]],[[674,31546],[32219,nodes]],
    [[65535,2]],[[0,-1]]]) assert.throws(()=>layout(ranges));
  // With current encoding even minimal literal bodies cannot all fit.
  // Frame + visit + literal = 6 + 9 + 5 bytes. The separate scalar entry
  // is included. The real source also needs recursive calls and control.
  assert.equal((n+1)*(6+9+5),1840);
  assert(n+1>63 && (n+1)*20>1488 && snapshot.length>8192);
  assert.equal(nodes*9,39906);
}
module.exports={audit};
