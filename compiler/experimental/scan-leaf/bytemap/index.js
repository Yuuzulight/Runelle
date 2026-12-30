'use strict';
const {compileBaseline}=require('../negative');
const {encode}=require('../machine');
const {object}=require('../object');
const verify=require('./proof');

// Enumerate only closed, forward, checked transformations of a read byte.
// Require a signed-byte result in eax and one live destination at a join.
function evaluate(body,dest) {
  const labels=new Map();
  body.forEach(([op,k],i)=>{if(op==='label') labels.set(k,i);});
  const words=[];
  for(let x=0;x<256;x++) {
    let a=x,cost=0;
    const slots=new Map();
    for(let i=0;i<body.length;i++) {
      const [op,k]=body[i];
      const b=slots.get(k);
      if(['load','lt','eq','sub','add'].includes(op)&&b===undefined) return;
      switch(op) {
        case 'load':a=b;break;
        case 'imm':a=k;break;
        case 'store':slots.set(k,a);break;
        case 'lt':a=+(a<b);break;
        case 'eq':a=+(a===b);break;
        case 'add':a+=b;break;
        case 'sub':a-=b;break;
        case 'visits':cost+=k;break;
        case 'label':break;
        case 'false':case 'jmp':
          if(!(labels.get(k)>i)) return;
          if(op==='jmp'||!a) i=labels.get(k);
          break;
        default:return;
      }
      if((a|0)!==a) return;
    }
    if(a!==slots.get(dest)||a< -128||a>127||cost<1||cost>255) return;
    words.push(cost*256+(a&255));
  }
  return words;
}
exports.compileMap=function compileMap(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileBaseline(source,target);
  const {ops,regs}=prior;
  if(!regs||[...regs.values()].includes(11)||prior.object.length+560>65536) return prior;
  const guard=ops.findIndex(o=>o[0]==='reserve');
  if(guard<0) return prior;
  const start=ops.findIndex((o,i)=>i>guard&&o[0]==='read')+1;
  if(!start) return prior;
  for(let end=Math.min(start+96,ops.length-1);end>start;end--) {
    if(ops[end-1][0]!=='label') continue;
    const body=ops.slice(start,end);
    if(!body.some(o=>o[0]==='sub'||o[0]==='add')) continue;
    const dest=body.findLast(o=>o[0]==='store')?.[1];
    const table=evaluate(body,dest);
    if(!table) continue;
    const plan=[...ops.slice(0,start),['mapByte',table],['store',dest],...ops.slice(end)];
    if(verify(ops,plan,regs)) return {ops:plan,regs,object:object(encode(plan,regs))};
  }
  return prior;
};
