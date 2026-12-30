'use strict';
const {compileRegisters}=require('../registers');
const {split}=require('../fuel');
const {encode}=require('../machine');
const {object}=require('../object');
const proof=require('./proof');

// Insert one additional guarded step at the preceding repeat only.
// split checks the shape, forward edges and visit bound. Keep the
// existing allocation and validate register identities on the new CFG.
exports.compileSequence=function compileSequence(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileRegisters(source,target);
  const {ops,regs}=prior;
  const last=ops.findIndex(o=>o[0]==='reserve');
  if(!regs||last<1||ops[last-1][0]!=='finished') return prior;
  const stop=ops.findLastIndex((o,i)=>i<last-1&&o[0]==='finished');
  if(stop<0) return prior;
  const end=ops.findIndex((o,i)=>i>stop&&o[0]==='inc');
  if(end<0||end+2>=last-3) return prior;
  const prefix=split(ops.slice(0,end+3));
  if(!prefix) return prior;
  const plan=prefix.map(o=>{
    if(o[0]==='reserve') return [...o,'firstSlow'];
    if(o[1]==='slow') return [o[0],'firstSlow'];
    if(o[1]==='resume') return [o[0],'firstResume'];
    return o;
  }).concat(ops.slice(end+3));
  if(!proof(ops,plan,regs)) return prior;
  return {ops:plan,regs,object:object(encode(plan,regs))};
};
