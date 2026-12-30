'use strict';
const {compileSequence}=require('../sequence');
const {encode}=require('../machine');
const {object}=require('../object');
const proof=require('./proof');

// Interpret only a tiny total expression fragment on a byte domain.
// No user source evaluations, calls, byte accesses or checked arithmetic.
function table(body) {
  const labels=new Map();
  body.forEach(([op,k],i)=>{if(op==='label') labels.set(k,i);});
  const result=[];
  for(let byte=0;byte<256;byte++) {
    let value=byte,cost=0;
    const locals=new Map();
    for(let pc=0;pc<body.length;pc++) {
      const [op,k]=body[pc];
      if(['load','eq','lt'].includes(op)&&!locals.has(k)) return;
      switch(op) {
        case 'imm':value=k;break;
        case 'store':locals.set(k,value);break;
        case 'load':value=locals.get(k);break;
        case 'eq':value=Number(value===locals.get(k));break;
        case 'lt':value=Number(value<locals.get(k));break;
        case 'visits':cost+=k;break;
        case 'label':break;
        case 'jmp':case 'false':
          if(!(labels.get(k)>pc)) return;
          if(op==='jmp'||value===0) pc=labels.get(k);
          break;
        default:return;
      }
    }
    if((value!==0&&value!==1)||cost<1||cost>127) return;
    result.push(2*cost+value);
  }
  return result;
}

exports.compileClass=function compileClass(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileSequence(source,target);
  const {ops,regs}=prior;
  // Reserve space for the lookup and inline data even if no bytes were removed.
  if(prior.object.length+280>65536||!regs||[...regs.values()].includes(11)) return prior;
  // One bounded region. Stop before the consumer's Boolean branch.
  for(let start=1;start<ops.length;start++) {
    if(ops[start-1][0]!=='read') continue;
    let tests=0;
    for(let end=start;end<ops.length&&end-start<=96;end++) {
      const op=ops[end][0];
      if(!['store','load','imm','eq','lt','visits','false','label','jmp'].includes(op)) break;
      if(op!=='false'||++tests<3) continue;
      const entries=table(ops.slice(start,end));
      if(!entries) continue;
      const plan=[...ops.slice(0,start),['lookup',entries],...ops.slice(end)];
      if(!proof(ops,plan,regs)) continue;
      return {ops:plan,regs,object:object(encode(plan,regs))};
    }
  }
  return prior;
};
