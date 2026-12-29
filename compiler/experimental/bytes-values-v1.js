'use strict';

// Diagnostic only. Consume immutable canonical wire, never an input frame.
// IDs are local to a function. Calls and repeats remain opaque boundaries.
const {verify} = require('./bytes-ir-v1');

function analyze(wire) {
  verify(wire);
  return JSON.parse(wire)[1].map(([params,result,body])=>{
    const events=[], values=[];
    function value(op,type,k) {
      return values.push({op,type,k,definition:-1,uses:[]})-1;
    }
    params.forEach((t,i)=>value('argument',t,i));
    function emit(kind,owner,uses=[],def=null) {
      const i=events.length;
      if (def!==null) values[def].definition=i;
      for (const id of uses) values[id].uses.push(i);
      events.push({kind,owner,uses,def,next:[i+1]});
      return i;
    }
    function walk([op,type,k,args]) {
      const id=value(op,type,k);
      emit('visit',id); // one ordered fuel obligation before children
      if (op==='if') {
        const condition=walk(args[0]);
        const branch=emit('branch',id,[condition]);
        const yes=emit('yield',id,[walk(args[1])]);
        events[branch].next.push(events.length);
        emit('yield',id,[walk(args[2])]);
        events[yes].next=[events.length];
        // The two yields supply the result on different incoming edges.
        emit('merge',id,[],id);
      } else {
        const inputs=op==='param' ? [k] : args.map(walk);
        emit('apply',id,inputs,id);
      }
      return id;
    }
    const root=walk(body);
    const exit=emit('return',root,[root]);
    events[exit].next=[];

    // No loop expansion. Reverse data flow over the local acyclic graph.
    // Retain counts and call-boundary sets, not a dense node/value matrix.
    let peakScalars=0;
    const incoming=new Map();
    const remaining=new Uint32Array(events.length);
    for (const e of events) for (const j of e.next) remaining[j]++;
    for (let i=exit;i>=0;i--) {
      const e=events[i], live=new Set();
      for (const j of e.next) {
        for (const v of incoming.get(j)) live.add(v);
        if (--remaining[j]===0) incoming.delete(j);
      }
      live.delete(e.def);
      if (e.kind==='apply' && ['call','repeat'].includes(values[e.owner].op))
        e.liveAcross=[...live].sort((a,b)=>a-b);
      for (const v of e.uses) live.add(v);
      let scalars=0;
      for (const v of live) if (values[v].type!=='Bytes') scalars++;
      e.liveScalars=scalars;
      peakScalars=Math.max(peakScalars,scalars);
      incoming.set(i,live);
    }
    return {params,result,values,events,peakScalars};
  });
}

module.exports={analyze};
