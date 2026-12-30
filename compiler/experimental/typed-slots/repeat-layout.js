'use strict';

// Private planner for already checked, acyclic SSA frames. One bit per
// static instruction, including unused functions and both arms. Conflict
// rows cover loops potentially suspended across *any* call chain.
const maxSites=Uint16Array.BYTES_PER_ELEMENT*8;
function allocate(plan,windows=false){
  // Win64 includes its home and outgoing areas in the fixed frame.
  // Both layouts count the return address and saved frame pointer.
  const frameBytes=windows?304:144;
  const sites=[],conflicts=new Uint16Array(maxSites);
  for(const [id,frame] of plan.frames.entries()){
    let own=0,reachable=0,live=0,childBytes=0;
    function visit(block){
      for(const step of block.steps){
        if(step.op==='if'){visit(step.yes);visit(step.no);}
        if(step.op!=='call' && step.op!=='repeat')continue;
        const child=plan.frames[step.callee].layout;
        reachable|=child.reachable;
        const loop=step.op==='repeat';
        live=Math.max(live,child.live+Number(loop));
        // Callee return address, saved rbp and locals are in child.stack.
        const outgoing=windows?0:loop?16:16*Math.ceil(step.args.length/2);
        childBytes=Math.max(childBytes,outgoing+child.stack);
        if(!loop)continue;
        const n=sites.length;
        if(n>=maxSites)throw Error('Repeat layout capacity exceeded');
        const bit=1<<n;
        own|=bit;
        conflicts[n]=child.reachable;
        for(let j=0;j<n;j++)if(child.reachable&(1<<j))conflicts[j]|=bit;
        step.site=n;
        sites.push({frame:id,out:step.out,callee:step.callee});
      }
    }
    visit(frame.body);
    // No same-frame continuation runs until the previous step returned.
    // A new activation supplies fresh storage for every suspended loop.
    frame.layout={own,reachable:own|reachable,live,stack:frameBytes+childBytes,
      scratchWords:own?2:0};
    if(live>id || frame.layout.stack>(windows?8*304:8*144+7*128))
      throw Error('Invalid repeat frame bound');
  }
  for(const [n,site] of sites.entries()){
    if(conflicts[n]&plan.frames[site.frame].layout.own)
      throw Error('Repeat scratch collision');
    site.conflicts=conflicts[n];
  }
  return {...plan,sites};
}
module.exports={allocate,maxSites};
