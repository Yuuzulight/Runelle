'use strict';
const {compileClass}=require('../byteclass');
const {encode}=require('../machine');
const {object}=require('../object');
const proof=require('./proof');

// Branch directly on comparisons at guarded step entry. Retain the
// original fast path if even one proposed deletion isn't proven dead.
exports.compileCarry=function compileCarry(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileClass(source,target);
  const {ops,regs}=prior;
  if(!regs) return prior;
  const plan=[];
  for(let i=0;i<ops.length;i++) {
    if(ops[i-1]?.[0]==='reserve'&&ops[i][0]==='load'&&
       ['lt','eq'].includes(ops[i+1]?.[0])&&ops[i+2]?.[0]==='store'&&
       ops[i+3]?.[0]==='load'&&ops[i+2][1]===ops[i+3][1]&&
       ops[i+4]?.[0]==='visits'&&ops[i+5]?.[0]==='false'&&
       regs.has(ops[i][1])&&regs.has(ops[i+1][1])) {
      plan.push(ops[i+4],['branch',ops[i][1],ops[i+1][1],ops[i+5][1],ops[i+1][0]]);
      i+=5;
    } else plan.push(ops[i]);
  }
  if(plan.length===ops.length||!proof(ops,plan,regs)) return prior;
  return {ops:plan,regs,object:object(encode(plan,regs))};
};
