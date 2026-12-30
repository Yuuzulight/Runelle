'use strict';
const {compile}=require('../leaf');
const {encode}=require('../machine');
const {object}=require('../object');

// Only inspect the last emitted repeat, and only a single-entry forward
// body. Even unreachable arms count toward the maximum. Never accept IR
// from callers. #298 validates and emits the original program first.
function split(ops) {
  const start=ops.findLastIndex(([op])=>op==='finished')+1;
  if(!start||ops[start-3]?.[0]!=='label'||ops[start-2][0]!=='load') return;
  const end=ops.findIndex(([op],i)=>i>=start&&op==='inc');
  if(end<=start||ops[end+1]?.[0]!=='jmp'||ops[end+1][1]!==ops[start-3][1]||
     ops[end+2]?.[0]!=='label'||ops[end+2][1]!==ops[start-1][2]) return;
  const body=ops.slice(start,end);
  const labels=new Map();
  const fast=[],cost=[];
  cost[body.length]=0;
  for(let i=body.length-1;i>=0;i--) {
    const [op,a,b]=body[i];
    let value=cost[i+1];
    if(op==='charge') value++;
    if(op==='label') labels.set(a,i);
    if(op==='jmp'||op==='false'||op==='other') {
      const dest=op==='other'?b:a;
      if(!labels.has(dest)) return; // back edge, external or fault jump
      const target=cost[labels.get(dest)];
      value=op==='jmp'?target:Math.max(target,value);
    }
    if(op==='finished'||op==='count'||op==='inc') return;
    cost[i]=value;
  }
  if(cost[0]<2) return;
  for(const [i,[op,a,b]] of ops.entries()) {
    if(i>=start&&i<end) continue;
    if((['jmp','false'].includes(op)&&labels.has(a))||
       (['other','finished'].includes(op)&&labels.has(b))) return;
  }
  // Delay accounting only over total straight-line instructions.
  // Settle exactly before each possible fault, transfer and join.
  let pending=0;
  function flush() {
    if(pending) fast.push(['visits',pending]);
    pending=0;
  }
  for(const [op,a,b] of body) {
    if(op==='charge') {pending++;continue;}
    if(!['load','store','imm','eq','lt','length'].includes(op)) flush();
    if(['label','false','jmp'].includes(op)) fast.push([op,'fast'+a]);
    else if(op==='other') fast.push([op,a,'fast'+b]);
    else fast.push(a===undefined?[op]:[op,a]);
  }
  flush();
  return [...ops.slice(0,start),['reserve',cost[0]],...fast,['jmp','resume'],
    ['label','slow'],...body,['label','resume'],...ops.slice(end)];
}

exports.compileFuel=function compileFuel(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compile(source,target);
  const ops=split(prior.ops);
  if(!ops) return prior;
  return {ops,object:object(encode(ops))};
};

// Internal pass over an already compiled prefix, also used by sequence.
exports.split=split;
