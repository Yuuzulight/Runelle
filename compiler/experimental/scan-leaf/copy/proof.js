'use strict';
const {isDeepStrictEqual:same}=require('node:util');

// Translation check, independent of liveness. Walk both step DAGs with
// distinct symbols per incoming word. No algebra or conditional folding.
// Unknown scratch reads, changes to observable operations, and excessive
// path counts all decline the optimization.
module.exports=function equivalent(before,after) {
  function split(ops) {
    const a=ops.findIndex(o=>o[0]==='reserve')+1;
    const b=ops.findIndex(o=>o[0]==='label'&&o[1]==='slow')-1;
    return [ops.slice(0,a),ops.slice(a,b),ops.slice(b)];
  }
  const [head,old,tail]=split(before),[prefix,candidate,suffix]=split(after);
  if(!same(head,prefix)||!same(tail,suffix)||!head.length||
     !same(tail[0],['jmp','resume'])) return false;
  const resume=tail.findIndex(o=>o[0]==='label'&&o[1]==='resume');
  if(resume<1||tail[resume+1]?.[0]!=='inc'||tail[resume+2]?.[0]!=='jmp'||
     !same(head.at(-4),['label',tail[resume+2][1]])||head.at(-3)[0]!=='load') return false;
  const initial=new Map();
  for(const [op,k] of [...head,...tail.slice(resume)])
    if(['load','store','lt','eq','add','sub','mul','inc','finished'].includes(op))
      initial.set(k,'input'+k);
  const symbols=new Map();
  function term(...parts) {
    const key=JSON.stringify(parts);
    if(!symbols.has(key)) symbols.set(key,symbols.size);
    return symbols.get(key);
  }
  const paths=[];
  // Ignore only moves and labels. Compare live values at every checked
  // operation and exit, plus exact branch predicates and charges.
  function trace(body) {
    const labels=new Map();
    for(const [i,[op,k]] of body.entries()) if(op==='label') labels.set(k,i);
    let budget=16384;
    const results=[];
    function walk(pc,m,eax,events) {
      const visible=()=>Array.from(initial.keys(),k=>m.get(k));
      while(pc<body.length) {
        if(--budget<0) return false;
        const [op,k,dest]=body[pc++];
        if(op==='label') continue;
        if(op==='load') {
          if(!m.has(k)) return false;
          eax=m.get(k);
        } else if(op==='store') m.set(k,eax);
        else if(op==='visits') events.push([op,k]);
        else if(op==='imm'||op==='length') eax=term(op,k);
        else if(['eq','lt','add','sub','mul','read'].includes(op)) {
          if(op!=='read'&&!m.has(k)) return false;
          eax=term(op,eax,m.get(k));
          if(op!=='eq'&&op!=='lt') events.push([op,eax,visible()]);
        } else if(['jmp','false','other'].includes(op)) {
          const target=labels.get(dest??k);
          if(!(target>=pc)) return false;
          if(op==='jmp') pc=target;
          else {
            events.push([op,eax,dest===undefined?null:k]);
            if(!walk(target,new Map(m),eax,events.slice())) return false;
          }
        } else return false;
      }
      results.push([events,visible()]);
      return true;
    }
    if(!walk(0,new Map(initial),'eax',[])) return false;
    paths.push(results);
    return true;
  }
  return trace(old)&&trace(candidate)&&same(paths[0],paths[1]);
};
