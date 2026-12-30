'use strict';
const assert=require('node:assert/strict');
const enumerate=require('../fuel/proof');
const registers=require('../registers/proof');

// Independent forward path enumeration on the earlier step, with
// original checked instructions and exact continuation as witnesses.
module.exports=function proof(old,plan,regs) {
  try {
    const start=plan.findIndex(o=>o[0]==='reserve');
    assert(start>0&&old[start-1][0]==='finished');
    assert.deepEqual(plan[start],['reserve',plan[start][1],'firstSlow']);
    const join=plan.findIndex(o=>o[0]==='label'&&o[1]==='firstResume');
    const slow=plan.findIndex(o=>o[0]==='label'&&o[1]==='firstSlow');
    assert(slow>start&&join>slow);
    assert.deepEqual(plan[slow-1],['jmp','firstResume']);
    const cut=start+join-slow-1;
    assert.deepEqual(plan.slice(join+1),old.slice(cut));
    assert.deepEqual(plan.slice(0,start),old.slice(0,start));
    assert.equal(old[cut][0],'inc');
    assert.deepEqual(old[cut+1],['jmp',old[start-3][1]]);
    assert.deepEqual(old[cut+2],['label',old[start-1][2]]);
    // All internal labels are fresh and inaccessible from outside.
    const labels=new Set(),internal=new Set();
    for(const [i,[op,k]] of plan.entries()) if(op==='label') {
      assert(!labels.has(k));
      labels.add(k);
      if(i>=start&&i<=join) internal.add(k);
    }
    for(const [i,[op,k,t]] of plan.entries()) if(i<start||i>join) {
      if(['jmp','false'].includes(op)) assert(!internal.has(k));
      if(['finished','other','reserve'].includes(op)) assert(!internal.has(t??'slow'));
    }
    const prefix=plan.slice(0,join+2);
    prefix[start]=['reserve',plan[start][1]];
    prefix[slow-1]=['jmp','resume'];
    prefix[slow]=['label','slow'];
    prefix[join]=['label','resume'];
    const bound=enumerate(old.slice(0,cut+1),prefix);
    assert(bound>=2&&bound<=256);
    assert(registers(plan,regs));
    return bound;
  } catch(e) {
    if(e instanceof assert.AssertionError) return false;
    throw e;
  }
};
