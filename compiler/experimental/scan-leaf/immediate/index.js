'use strict';
const {compileMap}=require('../bytemap');
const {encode}=require('../machine');
const {object}=require('../object');
const prove=require('./proof');

// Select a direct register/immediate branch for either operand order.
// Only propose rewrites in the already guarded fast step.
exports.compileImmediate=function compileImmediate(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileMap(source,target);
  const {ops,regs}=prior;
  const first=ops.findIndex(o=>o[0]==='reserve');
  const slow=ops.findIndex(o=>o[0]==='label'&&o[1]==='slow');
  if(!regs||first<0||slow<=first) return prior;
  const plan=ops.slice(0,first+1);
  for(let i=first+1;i<slow;i++) {
    if(ops[i][0]==='imm'&&i+7<slow) {
      const [[,n],[store,k],[load,x],[cond,y],[save,b],[reload,z],[cost,v],[branch,label]]=ops.slice(i,i+8);
      if(store==='store'&&load==='load'&&['lt','eq'].includes(cond)&&save==='store'&&
         reload==='load'&&z===b&&cost==='visits'&&branch==='false'&&((x===k)!==(y===k))) {
        const input=k===x?y:x;
        if(regs.has(input)) {
          const jump=cond==='eq'?'ne':k===x?'le':'ge';
          plan.push(['visits',v],['immBranch',input,n,label,jump]);
          i+=7;
          continue;
        }
      }
    }
    plan.push(ops[i]);
  }
  if(plan.length===slow) return prior;
  plan.push(...ops.slice(slow));
  if(!prove(ops,plan,regs)) return prior;
  return {ops:plan,regs,object:object(encode(plan,regs))};
};
