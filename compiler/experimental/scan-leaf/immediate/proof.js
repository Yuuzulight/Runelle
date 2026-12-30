'use strict';
const {isDeepStrictEqual:same}=require('node:util');

// Check a proposed plan against a verified #348 plan. Reconstruct every
// rewrite and then solve backward physical liveness on the NEW graph.
module.exports=function prove(old,plan,regs) {
  const home=k=>regs.has(k)?'r'+regs.get(k):'s'+k;
  const removed=[],labels=new Map();
  const guard=old.findIndex(o=>o[0]==='reserve');
  const slow=old.findIndex(o=>o[0]==='label'&&o[1]==='slow');
  if(guard<0||slow<=guard) return false;
  let i=0;
  for(let j=0;j<plan.length;j++) {
    const [op,k]=plan[j];
    if(op==='label') labels.set(k,j);
    if(op==='immBranch') return false;
    if(op!=='visits'||plan[j+1]?.[0]!=='immBranch') {
      if(!same(plan[j],old[i++])) return false;
      continue;
    }
    const [,word,n,dest,cc]=plan[++j];
    if(i<=guard||i+8>slow||!regs.has(word)||!Number.isInteger(n)||n< -2147483648||n>2147483647) return false;
    const temp=old[i+1][1],result=old[i+4][1];
    if(home(temp)===home(word)) return false;
    const pairs={
      le:[['load',temp],['lt',word]],
      ge:[['load',word],['lt',temp]],
      ne:old[i+2][1]===temp?[['load',temp],['eq',word]]:[['load',word],['eq',temp]]
    };
    if(!Object.hasOwn(pairs,cc)||!same(old.slice(i,i+8),[
      ['imm',n],['store',temp],...pairs[cc],['store',result],['load',result],
      ['visits',k],['false',dest]])) return false;
    removed.push([j,home(temp),home(result)]);
    i+=8;
  }
  if(!removed.length||i!==old.length) return false;
  const live=Array.from({length:plan.length+1},()=>new Set());
  live.at(-1).add('eax');
  const edges=plan.map(([op,k,b,d],j)=>{
    if(op==='jmp') return k==='tag'?[]:[labels.get(k)];
    if(op==='immBranch') return [j+1,labels.get(d)];
    if(op==='reserve') return [j+1,labels.get(b??'slow')];
    if(['false','finished','other'].includes(op)) return [j+1,labels.get(b??k)];
    return [j+1];
  });
  if(edges.some(xs=>xs.some(x=>!live[x]))) return false;
  // Fault exits consume only edx, which is identical in both plans.
  for(let round=0;;round++) {
    if(round>=64) return false;
    let changed=false;
    for(let j=plan.length-1;j>=0;j--) {
      const [op,k]=plan[j],next=new Set();
      for(const dest of edges[j]) for(const x of live[dest]) next.add(x);
      switch(op) {
        case 'store':next.delete(home(k));next.add('eax');break;
        case 'imm':case 'length':next.delete('eax');break;
        case 'load':next.delete('eax');next.add(home(k));break;
        case 'inc':case 'immBranch':next.add(home(k));break;
        case 'eq':case 'lt':case 'add':case 'sub':case 'mul':case 'finished':
          next.add(home(k));next.add('eax');break;
        case 'mapByte':case 'false':case 'other':case 'read':case 'count':next.add('eax');break;
        case 'visits':case 'charge':case 'reserve':case 'jmp':case 'label':break;
        default:return false;
      }
      if(next.size!==live[j].size) changed=true;
      live[j]=next;
    }
    if(!changed) break;
  }
  return removed.every(([j,t,b])=>edges[j].every(dst=>
    !live[dst].has('eax')&&!live[dst].has(t)&&!live[dst].has(b)));
};
