'use strict';
const assert=require('node:assert/strict');
const {validateModule}=require('../../../ir/validator');
const {lowerAllocated,lowerWindowsAllocated}=require('./index');

// Independent oracle. Enumerate all static call paths in the original
// instruction trees (including both branches), without memoization or
// relying on planner step order to decide which loops can overlap.
function verify(mod,windows=false){
  const lower=windows?lowerWindowsAllocated:lowerAllocated;
  validateModule(mod);
  const before=JSON.stringify(mod);
  const plan=lower(mod);
  const activation=8+8+128+(windows?32+16*8:0);
  const ordinal=new Map();
  function each(block,visit){
    for(const op of block.instructions){
      if(op.op==='if'){each(op.then,visit);each(op.else,visit);}
      if(op.op==='repeat'||op.op==='call')visit(op);
    }
  }
  for(const [frame,fn] of mod.functions.entries()){
    each(fn.body,ins=>{
      if(ins.op!=='repeat')return;
      const n=ordinal.size;
      ordinal.set(ins,n);
      const site=plan.sites[n];
      assert.equal(site.frame,frame);
      assert.equal(site.callee,ins.callee);
      assert.equal(plan.frames[frame].slots[site.out].id,ins.id);
    });
  }
  assert.equal(ordinal.size,plan.sites.length);
  const conflicts=Array(ordinal.size).fill(0);
  for(const root of mod.functions.keys()){
    let live=0,own=0,reachable=0,stack=0;
    function walk(frame,active,bytes){
      stack=Math.max(stack,bytes);
      each(mod.functions[frame].body,ins=>{
        if(ins.op==='call'){
          const padded=ins.args.length+(ins.args.length%2);
          walk(ins.callee,active,bytes+activation+(windows?0:8*padded));
        }else{
          const n=ordinal.get(ins);
          if(frame===root)own|=1<<n;
          reachable|=1<<n;
          for(const outer of active){
            conflicts[n]|=1<<outer;
            conflicts[outer]|=1<<n;
          }
          live=Math.max(live,active.length+1);
          walk(ins.callee,[...active,n],bytes+activation+(windows?0:16));
        }
      });
    }
    walk(root,[],activation);
    assert.deepEqual(plan.frames[root].layout,{own,reachable,stack,live,scratchWords:own?2:0});
  }
  assert.deepEqual(plan.sites.map(s=>s.conflicts),conflicts);
  assert.equal(JSON.stringify(mod),before);
  assert.deepEqual(plan,lower(structuredClone(mod)));
  return plan.sites.length;
}
module.exports={verify};
