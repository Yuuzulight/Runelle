'use strict';
const assert=require('node:assert/strict');
const proof=require('./proof');

// These deliberately invalid plans exercise only the verifier. They
// never reach assembly, linkage or native execution.
module.exports=function negative(old,plan,regs) {
  const at=plan.findIndex(o=>o[0]==='boundedRead');
  const header=old.findIndex(o=>o[0]==='finished');
  const index=old[header-1][1],limit=old[header][1];
  const replace=(ops,i,...items)=>[...ops.slice(0,i),...items,...ops.slice(i+1)];
  const insert=(ops,i,...items)=>[...ops.slice(0,i),...items,...ops.slice(i)];
  const deny=(edit,r=regs)=>assert.equal(proof(edit(old),edit(plan),r),false);
  const length=old.findIndex(o=>o[0]==='length');
  deny(ops=>replace(ops,length,['imm',256]));
  deny(ops=>replace(ops,at-2,['load',limit]));
  deny(ops=>insert(ops,at,['imm',0]));
  deny(ops=>insert(ops,at-2,['inc',index]));
  // Alias written on one incoming arm only. The good path alone is insufficient.
  for(const slot of [index,limit]) {
    const alias=3068;
    const map=new Map(regs).set(alias,regs.get(slot));
    deny(ops=>insert(ops,at-2,['false','join'],['inc',alias],['label','join']),map);
  }
  // A later iteration can invalidate the length even if the first one is safe.
  const back=old.findLastIndex(o=>o[0]==='inc');
  deny(ops=>insert(ops,back,['inc',limit]));
  deny(ops=>insert(insert(ops,at,['label','bypass']),header-1,['false','bypass']));
  const fallback=old.findLastIndex(o=>o[0]==='read');
  assert(fallback>at);
  assert.equal(proof(old,replace(old,fallback,['boundedRead']),regs),false);
  assert.equal(proof(old,replace(plan,at-1,['visits',0]),regs),false);
};
