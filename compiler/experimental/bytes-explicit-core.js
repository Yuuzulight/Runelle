'use strict';

// Private diagnostic schedules for V1 expressions, V2 branches and V3 loops. Nothing here is consumed by an emitter.
const {analyze}=require('./bytes-values-v1');
const {verify}=require('./bytes-ir-v1');
const {snapshotInput}=require('../../runelle/pure');
const {Fault}=require('../../runelle/check');

const maxVisits=32768, maxBytes=4*1024*1024;
const allowed=new Set(['const','param','input','length','byte','add','sub',
  'mul','div','eq','lt','call']);
const reject=()=>{ throw new Fault('InvalidExplicitValues'); };
function supported(op,version) {
  if (version>=2 && op==='if') return;
  if (version===3 && op==='repeat') return;
  if (!allowed.has(op)) throw new Fault('UnsupportedExplicitOperation');
}

// Translate local analysis events into one ordered schedule. A visit
// reserves a fresh ID. Only the later definition makes its value usable.
function expand(wire,version) {
  const functions=analyze(wire);
  for (const f of functions)
    for (const v of f.values.slice(f.params.length)) supported(v.op,version);
  const steps=[];
  let next=0;
  function inline(index,actuals) {
    const {events,values}=functions[index];
    const ids=actuals.slice(), branches=[];
    for (const {kind,owner,uses} of events) {
      if (kind==='return') return ids[owner];
      if (kind==='visit') {
        if (next===maxVisits) throw new Fault('ExplicitExpansionLimit');
        ids[owner]=next++;
        steps.push(['visit',ids[owner]]);
        continue;
      }
      if (kind==='branch') {
        branches.push({owner,edge:0});
        steps.push(['branch',ids[owner],ids[uses[0]]]);
        continue;
      }
      if (kind==='yield') {
        const arm=branches.at(-1);
        if (!arm || arm.owner!==owner) reject();
        steps.push(['yield',ids[owner],arm.edge++,ids[uses[0]]]);
        continue;
      }
      if (kind==='merge') {
        const arm=branches.pop();
        if (!arm || arm.owner!==owner || arm.edge!==2) reject();
        steps.push(['merge',ids[owner],values[owner].type]);
        continue;
      }
      if (kind!=='apply') reject();
      const {op,type,k}=values[owner];
      let operands=uses.map(v=>ids[v]);
      if (op==='repeat') {
        const id=ids[owner], acc=-2*id-1, indexId=acc-1;
        steps.push(['loop',id,type,k,operands,acc,indexId]);
        const body=inline(k,[acc,indexId]);
        steps.push(['next',id,body,indexId],['exit',id,type,acc]);
        continue;
      }
      if (op==='call') {
        steps.push(['bind',ids[owner],k,operands]);
        operands=[inline(k,operands)];
      }
      steps.push([op,ids[owner],type,k,operands]);
    }
    reject();
  }
  const root=inline(functions.length-1,[]);
  const plan=JSON.stringify([version,steps,root]);
  if (plan.length>maxBytes) throw new Fault('ExplicitExpansionLimit');
  return plan;
}

// Independently consume the schedule against the original verified tree.
// No analysis events, producer tables or re-expansion used in this check.
function decode(wire,plan,version) {
  verify(wire);
  const functions=JSON.parse(wire)[1];
  function checkSubset([op,,,children]) {
    supported(op,version);
    children.forEach(checkSubset);
  }
  for (const [,,body] of functions) checkSubset(body);
  if (typeof plan!=='string' || plan.length>maxBytes) reject();
  let decoded;
  try { decoded=JSON.parse(plan); } catch { reject(); }
  if (!Array.isArray(decoded) || decoded.length!==3 || decoded[0]!==version ||
      !Array.isArray(decoded[1]) || decoded[1].length>(version===1?3:5)*maxVisits) reject();
  const [,steps,root]=decoded;
  const defined=new Set(), trail=[], targets=new Map();
  function define(id) {
    if (defined.has(id)) reject();
    defined.add(id);
    trail.push(id);
  }
  let cursor=0, next=0;
  function take(n) {
    const row=steps[cursor++];
    if (!Array.isArray(row) || row.length!==n) reject();
    return row;
  }
  function requireUses(actual,expected) {
    if (!Array.isArray(actual) || actual.length!==expected.length ||
        actual.some((v,i)=>v!==expected[i] || !defined.has(v))) reject();
  }
  function read([op,type,k,args],env) {
    const id=next++;
    const visit=take(2);
    if (id>=maxVisits || visit[0]!=='visit' || visit[1]!==id) reject();
    if (op==='if') {
      const condition=read(args[0],env);
      const branch=cursor;
      const gate=take(3);
      if (gate[0]!=='branch' || gate[1]!==id || gate[2]!==condition ||
          !defined.has(condition)) reject();
      const exits=[];
      for (let edge=0;edge<2;edge++) {
        if (edge===1) targets.set(branch,cursor);
        const mark=trail.length;
        const result=read(args[edge+1],env);
        exits.push(cursor);
        const out=take(4);
        if (out[0]!=='yield' || out[1]!==id || out[2]!==edge ||
            out[3]!==result || !defined.has(result)) reject();
        // Both edges start with the same dominating values. Never recycle
        // an arm's reserved IDs, even after removing its definitions.
        while (trail.length>mark) defined.delete(trail.pop());
      }
      for (const exit of exits) targets.set(exit,cursor);
      const join=take(3);
      if (join[0]!=='merge' || join[1]!==id || join[2]!==type) reject();
      define(id);
      return id;
    }
    let refs=op==='param' ? [env[k]] : args.map(arg=>read(arg,env));
    if (op==='repeat') {
      const start=cursor;
      const loop=take(7);
      const acc=-(2*id+1), index=-(2*id+2);
      if (loop[0]!=='loop' || loop[1]!==id || loop[2]!==type || loop[3]!==k ||
          loop[5]!==acc || loop[6]!==index) reject();
      requireUses(loop[4],refs);
      const mark=trail.length;
      define(acc);
      define(index);
      const body=read(functions[k][2],[acc,index]);
      const back=cursor;
      const latch=take(4);
      if (latch[0]!=='next' || latch[1]!==id || latch[2]!==body ||
          !defined.has(body) || latch[3]!==index) reject();
      targets.set(back,start+1);
      targets.set(start,cursor);
      const exit=take(4);
      if (exit[0]!=='exit' || exit[1]!==id || exit[2]!==type || exit[3]!==acc) reject();
      while (trail.length>mark) defined.delete(trail.pop());
      define(id);
      return id;
    }
    if (op==='call') {
      const bind=take(4);
      if (bind[0]!=='bind' || bind[1]!==id || bind[2]!==k) reject();
      requireUses(bind[3],refs);
      refs=[read(functions[k][2],refs)];
    }
    const row=take(5);
    if (row[0]!==op || row[1]!==id || row[2]!==type || row[3]!==k ||
        defined.has(id)) reject();
    requireUses(row[4],refs);
    define(id);
    return id;
  }
  if (read(functions.at(-1)[2],[])!==root || cursor!==steps.length ||
      JSON.stringify(decoded)!==plan) reject();
  return {steps,root,targets};
}

function check(wire,plan,version) { decode(wire,plan,version); }

function replay(wire,plan,input,version) {
  const {steps,root,targets}=decode(wire,plan,version);
  const snapshot=snapshotInput(true,input);
  let values=Object.create(null);
  const loops=[];
  let fuel=0, byteReads=0;
  const fail=fault=>({fault,fuel,byteReads});
  // The decoder derives every destination from structured nesting.
  // No offset from the schedule is used as a jump target.
  let pc=0, selected;
  function iteration(loop) {
    // A fresh activation can only see the two carried scalars.
    values=Object.create(null);
    values[loop.acc]=loop.value;
    values[loop.index]=loop.i;
  }
  while (pc<steps.length) {
    const at=pc++;
    const [op,id,type,k,uses]=steps[at];
    if (op==='branch') {
      if (!values[steps[at][2]]) pc=targets.get(at);
      continue;
    }
    if (op==='yield') {
      selected=values[steps[at][3]];
      pc=targets.get(at);
      continue;
    }
    if (op==='merge') {
      values[id]=selected;
      selected=undefined;
      continue;
    }
    if (op==='visit') {
      if (fuel===10000) return fail('Limit');
      fuel++;
      continue;
    }
    if (op==='loop') {
      const count=values[uses[0]], seed=values[uses[1]];
      if (count<0 || count>10000) return fail('Limit');
      const loop={outer:values,count,value:seed,i:0,acc:steps[at][5],index:steps[at][6]};
      loops.push(loop);
      if (count===0) pc=targets.get(at);
      else iteration(loop);
      continue;
    }
    if (op==='next') {
      const loop=loops.at(-1);
      loop.value=values[steps[at][2]];
      if (++loop.i<loop.count) {
        iteration(loop);
        pc=targets.get(at);
      }
      continue;
    }
    if (op==='exit') {
      const loop=loops.pop();
      values=loop.outer;
      values[id]=loop.value;
      continue;
    }
    if (op==='bind') continue;
    const a=values[uses[0]], b=values[uses[1]];
    let value;
    switch (op) {
      case 'const': value=k; break;
      case 'param': case 'call': value=a; break;
      case 'input': value=snapshot; break;
      case 'length': value=a.length; break;
      case 'byte':
        if (b<0 || b>=a.length) return fail('Bounds');
        value=a[b]; byteReads++; break;
      case 'lt': value=Number(a<b); break;
      case 'eq': value=Number(a===b); break;
      case 'add': value=a+b; break;
      case 'sub': value=a-b; break;
      case 'mul': value=a*b; break;
      case 'div':
        if (b===0) return fail('Division');
        value=Math.trunc(a/b); break;
      default: reject();
    }
    if (type==='Int') {
      if (value < -2147483648 || value > 2147483647) return fail('Overflow');
      value|=0;
    }
    values[id]=value;
  }
  return {value:steps.at(-1)[2]==='Bool' ? Boolean(values[root]) : values[root],
    fuel,byteReads};
}

module.exports=function profile(version) {
  if (version!==1 && version!==2 && version!==3) reject();
  return Object.freeze({
    expand:wire=>expand(wire,version),
    check:(wire,plan)=>check(wire,plan,version),
    replay:(wire,plan,input)=>replay(wire,plan,input,version),
  });
};
