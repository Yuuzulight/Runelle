'use strict';
// Shared bounded typed substitution. Each profile resolves only its own
// closed call targets and re-verifies the complete concrete program.
const variable='$';
const scalar=t=>t==='Bool'||t==='Int';
const tuple=(a,n)=>Array.isArray(a)&&a.length===n;
const bounded=(a,n)=>Array.isArray(a)&&a.length<=n;
function check(ok) { if (!ok) throw Error('Invalid body IR'); }
function parse(wire,version) {
  check(typeof wire==='string' && wire.length<=65536);
  let depth=0;
  for (const c of wire) {
    check(!'{}\\'.includes(c));
    if (c==='[') check(++depth<=136);
    if (c===']') check(--depth>=0);
  }
  let ir;
  try { ir=JSON.parse(wire); } catch { check(false); }
  check(tuple(ir,6) && ir[0]===version && JSON.stringify(ir)===wire);
  return ir;
}

function abstract(fn,nominal,targets,children=new Set()) {
  function type(t) {
    check(t===nominal || scalar(t) || children.has(t));
    return t===nominal?variable:t;
  }
  function lift([op,t,k,args]) {
    if (op==='match') k=type(k);
    if (op==='field') k=[type(k[0]),k[1]];
    if (op==='call' && targets.has(k)) {
      check(t===nominal);
      k=['apply',targets.get(k)];
    }
    return [op,type(t),k,args.map(lift)];
  }
  return [fn[0].map(type),type(fn[1]),lift(fn[2])];
}

function substitute(template,t,budget,resolve,children=new Set()) {
  check(tuple(template,3) && bounded(template[0],16));
  const type=x=>{
    check(x===variable || scalar(x) || children.has(x));
    return x===variable?t:x;
  };
  function instantiate(node,depth) {
    check(--budget.nodes>=0 && depth<=64 && tuple(node,4));
    const [op,result,key,args]=node;
    check(bounded(args,16));
    let k=key;
    if (op==='match') {
      // A grant method matches its own substituted sum. A concrete
      // spelling here could otherwise bypass the symbolic owner check.
      check(key===variable);
      k=t;
    }
    if (op==='field') {
      check(tuple(key,2) && (key[0]===variable || children.has(key[0])));
      k=[type(key[0]),key[1]];
    }
    if (op==='call') {
      k=resolve(key,result);
    }
    return [op,type(result),k,args.map(child=>instantiate(child,depth+1))];
  }
  return [template[0].map(type),type(template[1]),instantiate(template[2],1)];
}
module.exports={parse,abstract,substitute,variable,scalar,tuple,bounded,check};
