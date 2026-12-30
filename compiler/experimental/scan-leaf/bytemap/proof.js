'use strict';
const {isDeepStrictEqual:same}=require('node:util');

// Independently check the emitted physical locations, not virtual locals.
// Partition the domain by actual control flow, following the selected arm.
module.exports=function proof(old,ops,regs) {
  const start=ops.findIndex(o=>o[0]==='mapByte');
  const end=start+2+old.length-ops.length;
  if(start<1||end<=start||end-start>96||old[start-1][0]!=='read'||ops[start+1]?.[0]!=='store'||
     !same(old.slice(0,start),ops.slice(0,start))||!same(old.slice(end),ops.slice(start+2))||
     [...regs.values()].includes(11)) return false;
  const packed=ops[start][1];
  if(!Array.isArray(packed)||packed.length!==256) return false;
  const loc=k=>regs.has(k)?'r'+regs.get(k):'s'+k;
  const labels=new Map(),writes=new Set();
  old.forEach(([op,k],i)=>{if(op==='label') labels.set(k,i);});
  const guard=old.findLastIndex((o,i)=>i<start&&o[0]==='reserve');
  if(guard<0||!(labels.get(old[guard][2]??'slow')>end)) return false;
  function edges(i) {
    const [op,k,b]=old[i];
    if(op==='jmp') return k==='tag'?[]:[labels.get(k)];
    if(op==='reserve') return [i+1,labels.get(b??'slow')];
    if(['false','other','finished'].includes(op)) return [i+1,labels.get(b??k)];
    return [i+1];
  }
  for(let i=0;i<old.length;i++) {
    const [op,k]=old[i];
    const inside=i>=start&&i<end;
    for(const j of edges(i)) {
      if(!inside&&j>=start&&j<end&&i!==start-1) return false;
      if(inside&&!(j>i&&j<=end)) return false;
    }
    if(inside) {
      if(!['sub','add','imm','lt','eq','load','store','label','jmp','false','visits'].includes(op)) return false;
      if(op==='store') writes.add(loc(k));
    }
  }
  // No removed write may reach a read before being overwritten. Include
  // both guards, slow paths, all joins and subsequent iterations.
  const dest=loc(ops[start+1][1]);
  writes.delete(dest); // restored explicitly from the verified result
  for(const word of writes) {
    const seen=new Set(),work=[end];
    while(work.length) {
      const pc=work.pop();
      if(pc===old.length||seen.has(pc)) continue;
      seen.add(pc);
      if(pc===start) {work.push(end);continue;}
      const [op,k]=old[pc];
      if(loc(k)===word) {
        if(op==='store') continue;
        if(['inc','load','lt','eq','finished','add','sub','mul'].includes(op)) return false;
      }
      work.push(...edges(pc));
    }
  }
  const states=Array.from({length:end-start+1},()=>[]);
  for(let x=0;x<256;x++) states[0].push({x,eax:x,visits:0,words:new Map()});
  for(let pc=start;pc<end;pc++) {
    const [op,k]=old[pc];
    for(const s of states[pc-start]) {
      let dest=pc+1;
      if(op==='store') s.words.set(loc(k),s.eax);
      if(op==='imm') s.eax=k;
      if(op==='visits') s.visits+=k;
      if(op==='jmp'||(op==='false'&&!s.eax)) dest=labels.get(k);
      if(op==='add'||op==='sub') {
        if(!s.words.has(loc(k))) return false;
        const b=BigInt(s.words.get(loc(k)));
        const a=BigInt(s.eax)+(op==='add'?b:-b);
        if(a< -2147483648n||a>2147483647n) return false;
        s.eax=Number(a);
      }
      if(['load','eq','lt'].includes(op)) {
        const right=s.words.get(loc(k));
        if(right===undefined) return false;
        s.eax=op==='load'?right:op==='eq'?+(right===s.eax):+(right>s.eax);
      }
      states[dest-start].push(s);
    }
  }
  return states.at(-1).length===256&&states.at(-1).every(({x,eax,visits,words})=>{
    const n=packed[x];
    return Number.isInteger(n)&&n>=256&&n<=65535&&((n<<24)>>24)===eax&&
      words.get(dest)===eax&&(n>>>8)===visits;
  });
};
