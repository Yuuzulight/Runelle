'use strict';
const {compileCarry}=require('../carry');
const {encode}=require('../machine');
const {object}=require('../object');
const proof=require('./proof');

// Propose just one local change in a guarded step. Never lower a
// supplied plan. The physical verifier decides whether it is safe.
exports.compileBounds=function compileBounds(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileCarry(source,target);
  const {ops,regs}=prior;
  const guard=ops.findIndex(o=>o[0]==='reserve');
  if(!regs||guard<2||guard!==ops.findLastIndex(o=>o[0]==='reserve')||
      ops[guard-1][0]!=='finished'||ops[guard-2][0]!=='load') return prior;
  const limit=ops[guard-1][1],index=ops[guard-2][1];
  if(!ops.some(([op,k],i)=>op==='store'&&k===limit&&ops[i-1]?.[0]==='length')) return prior;
  let at=guard+1;
  while(['branch','load','visits'].includes(ops[at]?.[0])) at++;
  if(ops[at]?.[0]!=='read'||ops[at-2][0]!=='load'||ops[at-2][1]!==index||
     ops[at-1][0]!=='visits') return prior;
  const plan=ops.slice();
  plan[at]=['boundedRead'];
  if(!proof(ops,plan,regs)) return prior;
  return {ops:plan,regs,object:object(encode(plan,regs))};
};
