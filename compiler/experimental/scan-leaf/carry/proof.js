'use strict';
const {isDeepStrictEqual:same}=require('node:util');

// Starting from a validated class plan, reconstruct the exact removed
// instructions. Check physical deadness on the new graph so another
// deleted store cannot spuriously kill a difference.
module.exports=function proof(old,plan,regs) {
  const labels=new Map(),removed=[];
  const loc=k=>regs.has(k)?'r'+regs.get(k):'s'+k;
  let i=0;
  for(let j=0;j<plan.length;j++,i++) {
    const [op,k,b,dest,kind]=plan[j];
    if(op==='label') labels.set(k,j);
    if(op!=='branch') {
      if(op==='visits'&&plan[j+1]?.[0]==='branch') continue;
      if(!same(old[i],plan[j])) return false;
      continue;
    }
    const start=i-1;
    if(!['lt','eq'].includes(kind)||plan[j-2]?.[0]!=='reserve'||
       plan[j-1]?.[0]!=='visits'||!regs.has(k)||!regs.has(b)) return false;
    const tmp=old[start+2]?.[1];
    if(!same(old.slice(start,start+6),[['load',k],[kind,b],['store',tmp],
        ['load',tmp],plan[j-1],['false',dest]])) return false;
    removed.push([j,loc(tmp)]);
    i+=4;
  }
  if(i!==old.length||!removed.length) return false;
  for(const [j,word] of removed) {
    // Bit one tracks eax, bit two the former Boolean's physical home.
    const seen=new Uint8Array(plan.length);
    const work=[[j+1,3],[labels.get(plan[j][3]),3]];
    while(work.length) {
      let [pc,dirty]=work.pop();
      if(pc===plan.length) {
        if(dirty&1) return false; // returned eax
        continue;
      }
      if(!plan[pc]) return false;
      if(!(dirty&~seen[pc])) continue;
      seen[pc]|=dirty;
      const [op,k,b,dest]=plan[pc];
      const stale=x=>(dirty&2)&&loc(x)===word;
      switch(op) {
        case 'branch':
          if(stale(k)||stale(b)) return false;
          work.push([labels.get(dest),dirty]);break;
        case 'load':if(stale(k)) return false;
          dirty&=2;break;
        case 'imm':case 'length':dirty&=2;break;
        case 'store':
          if(dirty&1) return false;
          if(stale(k)) dirty&=1;
          break;
        case 'inc':if(stale(k)) return false;break;
        case 'finished':case 'eq':case 'lt':case 'add':case 'mul':case 'sub':
          if((dirty&1)||stale(k)) return false;
          if(op==='finished') work.push([labels.get(b),dirty]);
          break;
        case 'reserve':work.push([labels.get(b??'slow'),dirty]);break;
        case 'jmp':
          if(k!=='tag') work.push([labels.get(k),dirty]);
          continue;
        case 'other':case 'false':
          if(dirty&1) return false;
          work.push([labels.get(b??k),dirty]);break;
        case 'read':case 'count':case 'lookup':if(dirty&1) return false;break;
        case 'label':case 'charge':case 'visits':break;
        default:return false;
      }
      if(dirty) work.push([pc+1,dirty]);
    }
  }
  return true;
};
