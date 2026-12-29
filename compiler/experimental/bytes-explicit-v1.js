'use strict';

// Diagnostic straight-line IR. Nothing here is consumed by an emitter.
const {analyze}=require('./bytes-values-v1');
const {verify}=require('./bytes-ir-v1');
const {snapshotInput}=require('../../runelle/pure');
const {Fault}=require('../../runelle/check');

const maxVisits=32768, maxBytes=4*1024*1024;
const allowed=new Set(['const','param','input','length','byte','add','sub',
  'mul','div','eq','lt','call']);
const reject=()=>{ throw new Fault('InvalidExplicitValues'); };
function supported(op) {
  if (!allowed.has(op)) throw new Fault('UnsupportedExplicitOperation');
}

// Translate local analysis events into one ordered schedule. A visit
// reserves a fresh ID. Only the later definition makes its value usable.
function expand(wire) {
  const functions=analyze(wire);
  for (const f of functions)
    for (const v of f.values.slice(f.params.length)) supported(v.op);
  const steps=[];
  let next=0;
  function inline(index,actuals) {
    const {events,values}=functions[index];
    const ids=actuals.slice();
    for (const {kind,owner,uses} of events) {
      if (kind==='return') return ids[owner];
      if (kind==='visit') {
        if (next===maxVisits) throw new Fault('ExplicitExpansionLimit');
        ids[owner]=next++;
        steps.push(['visit',ids[owner]]);
        continue;
      }
      if (kind!=='apply') reject();
      const {op,type,k}=values[owner];
      let operands=uses.map(v=>ids[v]);
      if (op==='call') {
        steps.push(['bind',ids[owner],k,operands]);
        operands=[inline(k,operands)];
      }
      steps.push([op,ids[owner],type,k,operands]);
    }
    reject();
  }
  const root=inline(functions.length-1,[]);
  const plan=JSON.stringify([1,steps,root]);
  if (plan.length>maxBytes) throw new Fault('ExplicitExpansionLimit');
  return plan;
}

// Independently consume the schedule against the original verified tree.
// No analysis events, producer tables or re-expansion used in this check.
function decode(wire,plan) {
  verify(wire);
  const functions=JSON.parse(wire)[1];
  function checkSubset([op,,,children]) {
    supported(op);
    children.forEach(checkSubset);
  }
  for (const [,,body] of functions) checkSubset(body);
  if (typeof plan!=='string' || plan.length>maxBytes) reject();
  let decoded;
  try { decoded=JSON.parse(plan); } catch { reject(); }
  if (!Array.isArray(decoded) || decoded.length!==3 || decoded[0]!==1 ||
      !Array.isArray(decoded[1]) || decoded[1].length>3*maxVisits) reject();
  const [,steps,root]=decoded;
  const defined=new Set();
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
    let refs=op==='param' ? [env[k]] : args.map(arg=>read(arg,env));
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
    defined.add(id);
    return id;
  }
  if (read(functions.at(-1)[2],[])!==root || cursor!==steps.length ||
      JSON.stringify(decoded)!==plan) reject();
  return decoded;
}

function check(wire,plan) { decode(wire,plan); }

function replay(wire,plan,input) {
  const [,steps,root]=decode(wire,plan);
  const snapshot=snapshotInput(true,input);
  const values=[];
  let fuel=0, byteReads=0;
  const fail=fault=>({fault,fuel,byteReads});
  for (const [op,id,type,k,uses] of steps) {
    if (op==='visit') {
      if (fuel===10000) return fail('Limit');
      fuel++;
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

module.exports={expand,check,replay};
