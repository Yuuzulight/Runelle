'use strict';
const {isDeepStrictEqual:same}=require('node:util');

// Forward must-analysis of the original, already verified physical plan.
// L: limit home equals the immutable snapshot length
// A: eax contains that length   I: eax contains the zero-extended index
// B: unsigned index < snapshot length   G: guarded fast edge taken
module.exports=function proof(old,plan,regs) {
  const at=plan.findIndex(o=>o[0]==='boundedRead');
  if(at<2||!same(plan[at],['boundedRead'])||!same(old[at],['read'])||
     !same(old.slice(0,at),plan.slice(0,at))||!same(old.slice(at+1),plan.slice(at+1))) return false;
  const header=old.findLastIndex((o,i)=>i<at&&o[0]==='finished');
  if(header<1||old[header-1][0]!=='load'||old[header+1][0]!=='reserve') return false;
  const home=k=>regs.has(k)?'r'+regs.get(k):'s'+k;
  const index=home(old[header-1][1]),limit=home(old[header][1]);
  if(limit===index) return false;
  const labels=new Map();
  old.forEach(([op,k],i)=>{if(op==='label') labels.set(k,i);});
  const slow=labels.get(old[header+1][2]??'slow');
  if(!(slow>at)) return false;
  const L=1,A=2,I=4,B=8,G=16;
  const incoming=[0],queue=[0];
  let valid=true;
  function reach(pc,state) {
    if(pc===old.length) return;
    if(!Number.isInteger(pc)||!old[pc]) {valid=false;return;}
    const before=incoming[pc];
    const meet=before===undefined?state:before&state;
    if(before!==meet) {incoming[pc]=meet;queue.push(pc);}
  }
  while(queue.length&&valid) {
    const pc=queue.pop();
    let s=incoming[pc];
    const [op,k,b,dest]=old[pc];
    switch(op) {
      case 'length':s=(s&~I)|A;break;
      case 'load':
        s&=~(A|I);
        if(home(k)===index) s|=I;
        if(home(k)===limit&&(s&L)) s|=A;
        break;
      case 'store':case 'inc':
        if(home(k)===limit) {
          s&=~(L|B);
          if(op==='store'&&(s&A)) s|=L;
        }
        if(home(k)===index) s&=~(I|B);
        break;
      case 'finished':
        s&=~(B|G);
        reach(labels.get(b),s);
        if(pc===header&&(s&(L|I))===(L|I)) s|=B;
        break;
      case 'reserve':
        s&=~G;
        reach(labels.get(b??'slow'),s);
        if(pc===header+1) s|=G;
        break;
      case 'branch':reach(labels.get(dest),s);break;
      case 'false':case 'other':reach(labels.get(b??k),s);break;
      case 'jmp':
        if(k!=='tag') reach(labels.get(k),s&~(B|G));
        continue;
      case 'lookup':
        if(limit==='r11'||index==='r11') return false;
        s&=~(I|A);break;
      case 'imm':case 'read':case 'add':case 'sub':case 'mul':case 'lt':case 'eq':
        s&=~(I|A);break;
      case 'label':case 'charge':case 'count':case 'visits':break;
      default:return false;
    }
    reach(pc+1,s);
  }
  const need=L|I|B|G;
  return valid&&(incoming[at]&need)===need;
};
