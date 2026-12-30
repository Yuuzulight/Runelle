'use strict';
const {compileCopy}=require('../copy');
const {object}=require('../object');
const {encode}=require('../machine');
const verified=require('./proof');

function allocate(ops,numeric=false) {
  const labels=new Map(),counts=new Map(),conflicts=new Map();
  const memory=new Set(['load','store','eq','lt','add','sub','mul','inc','finished']);
  const ends=new Set(),beforeSecond=new Set();
  let second=false;
  if(numeric) memory.add('div');
  for(const [i,[op,k,t]] of ops.entries()) {
    if(numeric) {
      if(op==='argument'&&k===1) second=true;
      if(op==='store'&&!second) beforeSecond.add(k);
      if(op==='finished') ends.add(t);
      if(op==='label') ends.delete(k);
    }
    if(op==='label') labels.set(k,i);
    if(memory.has(op)) {
      counts.set(k,(ends.size?8:1)+(counts.get(k)||0));
      conflicts.set(k,new Set());
    }
  }
  const succ=ops.map(([op,k,t],i)=>{
    if(op==='jmp') return k==='tag'?[]:[labels.get(k)];
    if(op==='reserve') return [i+1,labels.get(t??'slow')];
    if(op==='false'||op==='other'||op==='finished') return [i+1,labels.get(t??k)];
    return [i+1];
  });
  const live=Array.from({length:ops.length+1},()=>new Set());
  // Monotone backward propagation includes loop back edges. Fault exits
  // return only the fault and visit count, never any local words.
  for(let pass=0;;pass++) {
    if(pass>=64) return;
    let changed=false;
    for(let i=ops.length-1;i>=0;i--) {
      const [op,k]=ops[i],before=live[i],n=before.size;
      for(const j of succ[i]) {
        if(!live[j]) return;
        for(const x of live[j]) if(op!=='store'||x!==k) before.add(x);
      }
      if(memory.has(op)&&op!=='store') before.add(k);
      if(n!==before.size) changed=true;
    }
    if(!changed) break;
  }
  if(live[0].size) return;
  for(const [i,[op,k]] of ops.entries()) if(op==='store'||op==='inc') {
    for(const x of live[i+1]) if(x!==k) {
      conflicts.get(k).add(x);
      conflicts.get(x).add(k);
    }
  }
  const regs=new Map();
  for(const [k] of [...counts].sort((a,b)=>b[1]-a[1])) {
    const used=new Set([...conflicts.get(k)].map(x=>regs.get(x)));
    if(beforeSecond.has(k)) used.add(6);
    // ECX holds the divisor, R11D saves EDX across signed division.
    const reg=(numeric?[7,8,9,10,6]:[1,6,7,8,9,10,11]).find(r=>!used.has(r));
    if(reg!==undefined) regs.set(k,reg);
  }
  return regs;
}

exports.compileRegisters=function compileRegisters(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileCopy(source,target);
  const regs=allocate(prior.ops);
  if(!regs?.size||!verified(prior.ops,regs)) return prior;
  return {ops:prior.ops,regs,object:object(encode(prior.ops,regs))};
};

// Internal pass for the standalone checked decimal experiment.
exports.allocate=allocate;
