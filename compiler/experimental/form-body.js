'use strict';

// Closed nominal abstraction over ordinary checked functions. Only the
// first family member supplies code. Other members are independent witnesses.
const {mono}=require('./form-ir');
const variable='$';
const scalar=t=>t==='Bool'||t==='Int';
const tuple=(a,n)=>Array.isArray(a)&&a.length===n;
const bounded=(a,n)=>Array.isArray(a)&&a.length<=n;
function check(ok) { if (!ok) throw Error('Invalid body IR'); }
function parse(wire) {
  check(typeof wire==='string' && wire.length<=65536);
  let depth=0;
  for (const c of wire) {
    check(!'{}\\'.includes(c));
    if (c==='[') check(++depth<=136);
    if (c===']') check(--depth>=0);
  }
  let ir;
  try { ir=JSON.parse(wire); } catch { check(false); }
  check(tuple(ir,6) && ir[0]==='Body1' && JSON.stringify(ir)===wire);
  return ir;
}

// Build the closed substitution environment. Every target must be an
// existing checked specialization. The complete Mono1 verifier runs again
// after expansion and checks the concrete bodies, signatures and grant table.
function dependencies(tables,start,count) {
  check(tuple(tables,4) && tables.every(t=>bounded(t,16)));
  const targets=new Map();
  for (const rows of tables.slice(0,3)) for (const row of rows) {
    check(Array.isArray(row) && Number.isInteger(row[0]) && row[0]>=0 &&
      row[0]<start && typeof row[1]==='string' && !targets.has(row[0]));
    targets.set(row[0],row[1]);
  }
  check(targets.size+count<=16);
  return targets;
}

function abstract(fn,nominal,targets) {
  function type(t) {
    check(t===nominal || scalar(t));
    return scalar(t)?t:variable;
  }
  function lift([op,t,k,args]) {
    if (op==='field') k=[type(k[0]),k[1]];
    if (op==='call' && targets.has(k)) {
      check(t===nominal);
      k=['apply',targets.get(k)];
    }
    return [op,type(t),k,args.map(lift)];
  }
  return [fn[0].map(type),type(fn[1]),lift(fn[2])];
}

// No source text or concrete witness bodies are available to this pass.
function expand(wire) {
  const [,layouts,functions,tables,template,types]=parse(wire);
  check(bounded(layouts,16) && layouts.every(row=>tuple(row,2)));
  check(bounded(functions,33) && bounded(types,16) && types.length>=2);
  const start=functions.length-1-types.length;
  check(start>=0 && new Set(types).size===types.length);
  const targets=dependencies(tables,start,types.length);
  check(tuple(template,3) && bounded(template[0],16) && template[0][0]===variable);
  const fields=new Map(layouts);
  let remaining=1024;
  for (const [i,t] of types.entries()) {
    check(typeof t==='string' && fields.has(t) && functions[start+i]===null);
    check(JSON.stringify(fields.get(t))===JSON.stringify(fields.get(types[0])));
    const type=x=>{
      check(x===variable || scalar(x));
      return x===variable?t:x;
    };
    function instantiate(node,depth) {
      check(--remaining>=0 && depth<=64 && tuple(node,4));
      const [op,result,key,args]=node;
      check(bounded(args,16));
      let k=key;
      if (op==='field') {
        check(tuple(key,2) && key[0]===variable);
        k=[t,key[1]];
      }
      if (op==='call') {
        if (Array.isArray(key)) {
          check(tuple(key,2) && key[0]==='apply' && result===variable);
          const matches=[...targets].filter(([id,name])=>
            name===key[1] && functions[id]?.[1]===t);
          check(matches.length===1);
          k=matches[0][0];
        } else {
          // A fixed helper must be earlier and scalar-only. Family members
          // cannot call themselves, each other, or capture a nominal callee.
          check(Number.isInteger(k) && k>=0 && k<start && !targets.has(k));
          const f=functions[k];
          check(tuple(f,3) && bounded(f[0],16) && f[0].every(scalar) && scalar(f[1]));
        }
      }
      return [op,type(result),k,args.map(child=>instantiate(child,depth+1))];
    }
    functions[start+i]=[template[0].map(type),type(template[1]),instantiate(template[2],1)];
  }
  const concrete=JSON.stringify(['Mono1',layouts,functions,tables]);
  mono.verify(concrete);
  return concrete;
}

function lower(source,count=2) {
  check(Number.isInteger(count) && count>=2 && count<=16);
  const checked=mono.lower(source);
  const [,layouts,functions,tables]=JSON.parse(checked);
  const start=functions.length-1-count;
  check(start>=0);
  const targets=dependencies(tables,start,count);
  const types=functions.slice(start,-1).map(f=>f[0][0]);
  const body=abstract(functions[start],types[0],targets);
  functions.fill(null,start,functions.length-1);
  const wire=JSON.stringify(['Body1',layouts,functions,tables,body,types]);
  check(expand(wire)===checked);
  return wire;
}
function prepare(source,wire) {
  const concrete=expand(wire);
  return mono.prepare(source,concrete);
}
module.exports={lower,expand,prepare};
