'use strict';
const {compileFuel}=require('../fuel');
const {object}=require('../object');
const {encode}=require('../machine');

const memory=new Set(['load','store','add','sub','mul','eq','lt','finished','inc']);
const faults=new Set(['add','sub','mul','read']);

// One forward-only #303 fast step. Preserve externally named words,
// including state and index. The checked step uses the same scratch words
// and source operands, so any incoming reads must also be pinned.
function coalesce(ops) {
  const first=ops.findIndex(o=>o[0]==='reserve')+1;
  if(!first) return;
  const end=ops.findIndex(o=>o[0]==='label'&&o[1]==='slow')-1;
  const resume=ops.findIndex(o=>o[0]==='label'&&o[1]==='resume');
  if(end<=first||resume<=end||ops[resume+1]?.[0]!=='inc') return;
  const body=ops.slice(first,end);
  const fixed=new Set();
  for(const [op,k] of [...ops.slice(0,first),...ops.slice(resume)])
    if(memory.has(op)) fixed.add(k);
  const labels=new Map();
  body.forEach(([op,k],i)=>{if(op==='label') labels.set(k,i);});
  const edges=body.map((o,i)=>{
    const target=labels.get(o.at(-1));
    if(o[0]==='jmp') return [target];
    if(['false','other'].includes(o[0])) return [i+1,target];
    return [i+1];
  });
  if(edges.some((xs,i)=>xs.some(x=>!(x>i)))) return;
  const conflicts=new Map();
  const acc=-1;
  function backwards(record) {
    // The common increment, back edge and loop-header load kill eax.
    const live=[];
    live[body.length]=fixed;
    for(let i=body.length-1;i>=0;i--) {
      const [op,k]=body[i];
      const set=new Set();
      for(const j of edges[i]) for(const word of live[j]) set.add(word);
      if(op==='store') {
        if(record) {
          const copy=body[i-1]?.[0]==='load'?body[i-1][1]:undefined;
          for(const other of set) if(other!==k&&other!==copy&&other!==acc) {
            if(!conflicts.has(k)) conflicts.set(k,new Set());
            conflicts.get(k).add(other);
          }
        }
        set.delete(k);
      }
      if(memory.has(op)&&op!=='store') set.add(k);
      if(['imm','load','length'].includes(op)) set.delete(acc);
      if(['store','false','other','eq','lt'].includes(op)||faults.has(op)) set.add(acc);
      if(faults.has(op)) for(const word of fixed) set.add(word);
      live[i]=set;
    }
    return live;
  }
  for(const word of backwards(false)[0]) if(word!==acc) fixed.add(word);
  const live=backwards(true);
  const groups=new Map();
  for(const [op,k] of body) if(memory.has(op)) groups.set(k,new Set([k]));
  // Prefer the final state destinations. Never merge two fixed words.
  for(let i=body.length-2;i>=0;i--) {
    if(body[i][0]!=='load'||body[i+1][0]!=='store') continue;
    const x=groups.get(body[i][1]),y=groups.get(body[i+1][1]);
    if(x===y||([...x].some(v=>fixed.has(v))&&[...y].some(v=>fixed.has(v)))) continue;
    if([...x].some(a=>[...y].some(b=>conflicts.get(a)?.has(b)||conflicts.get(b)?.has(a)))) continue;
    for(const v of y) {x.add(v);groups.set(v,x);}
  }
  const mapped=body.map(o=>{
    if(!memory.has(o[0])) return o;
    const words=[...groups.get(o[1])];
    return [o[0],words.find(v=>fixed.has(v))??words[0]];
  });
  const result=[];
  for(let i=0;i<mapped.length;i++) {
    const [op,k]=mapped[i];
    if(op==='load'&&mapped[i+1]?.[0]==='store'&&mapped[i+1][1]===k) {
      if(live[i+2].has(acc)) result.push(mapped[i]);
      i++;
    } else result.push(mapped[i]);
  }
  if(result.length===body.length) return;
  return [...ops.slice(0,first),...result,...ops.slice(end)];
}

exports.compileCopy=function compileCopy(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileFuel(source,target);
  const ops=coalesce(prior.ops);
  return ops&&require('./proof')(prior.ops,ops)?{ops,object:object(encode(ops))}:prior;
};

// Internal pass for the standalone checked decimal experiment.
exports.coalesce=coalesce;
