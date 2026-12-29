'use strict';

// Closed, opt-in model. The wire is a primitive canonical JSON string so
// verification never walks caller-owned arrays, aliases, getters or proxies.
const {parse}=require('../../runelle/pure');
const {Fault}=require('../../runelle/check');
const scalar=t=>t==='Int'||t==='Bool';
function check(ok) { if (!ok) throw new Error('Invalid form IR'); }
const tuple=(x,n)=>Array.isArray(x)&&x.length===n;
const index=(k,n)=>Number.isInteger(k)&&k>=0&&k<n;
const name=s=>typeof s==='string' && /^[a-zA-Z_]\w{0,63}$/.test(s);

// [version, [[nominal name, [[field name, scalar type], ...]], ...],
//  [[parameter types, return type, expression], ...]] with entry last.
// Expressions are [opcode, type, immediate, ordered children].
function verify(wire) {
  check(typeof wire==='string' && wire.length<=65536);
  let nesting=0;
  for (const c of wire) {
    // Identifiers and opcodes contain no brackets, braces or escapes.
    check(!'{}\\'.includes(c));
    if (c==='[') check(++nesting<=136);
    if (c===']') check(--nesting>=0);
  }
  let ir;
  try { ir=JSON.parse(wire); } catch { check(false); }
  check(tuple(ir,3) && ir[0]==='Forms1' && JSON.stringify(ir)===wire);
  const [,layouts,functions]=ir;
  check(Array.isArray(layouts) && layouts.length>=1 && layouts.length<=16);
  const forms=new Map();
  for (const layout of layouts) {
    check(tuple(layout,2));
    const [id,members]=layout;
    check(name(id) && !scalar(id) && !forms.has(id));
    check(Array.isArray(members) && members.length>=1 && members.length<=16);
    const seen=new Set();
    for (const field of members) {
      check(tuple(field,2) && name(field[0]) && !seen.has(field[0]) && scalar(field[1]));
      seen.add(field[0]);
    }
    forms.set(id,members);
  }
  const type=t=>scalar(t)||forms.has(t);
  check(Array.isArray(functions) && functions.length>=1 && functions.length<=33);
  let remaining=1024;
  const heights=[];
  for (const [id,fn] of functions.entries()) {
    check(tuple(fn,3));
    const [params,result,body]=fn;
    check(Array.isArray(params) && params.length<=16 && params.every(type) && type(result));
    if (id===functions.length-1) check(!params.length && scalar(result));
    function visit(node,expected,depth) {
      check(--remaining>=0 && depth<=64 && tuple(node,4));
      const [op,t,k,args]=node;
      check(t===expected && Array.isArray(args));
      let types=[],height=0;
      switch (op) {
        case 'const':
          check(t==='Bool'?index(k,2):t==='Int' && Number.isInteger(k) && (k|0)===k);
          break;
        case 'param': check(index(k,params.length) && params[k]===t); break;
        case 'construct':
          check(forms.has(t) && k===null);
          types=forms.get(t).map(field=>field[1]);
          break;
        case 'field': {
          check(tuple(k,2) && forms.has(k[0]));
          const fields=forms.get(k[0]);
          check(index(k[1],fields.length) && fields[k[1]][1]===t);
          types=[k[0]];
          break;
        }
        case 'call':
          check(index(k,id) && functions[k][1]===t);
          types=functions[k][0];
          height=heights[k];
          break;
        case 'if': check(k===null); types=['Bool',t,t]; break;
        case 'not': check(k===null && t==='Bool'); types=['Bool']; break;
        case 'add': case 'sub': case 'mul': case 'div': case 'eq': case 'lt':
          check(k===null && t===(op==='lt'||op==='eq'?'Bool':'Int'));
          types=['Int','Int'];
          break;
        default: check(false);
      }
      check(args.length===types.length);
      for (let i=0;i<args.length;i++) height=Math.max(height,visit(args[i],types[i],depth+1));
      check(height<64);
      return height+1;
    }
    heights.push(visit(body,result,1));
  }
  return functions;
}

function lower(source) {
  const p=parse(source);
  if (p.hasTraits) throw new Fault('UnsupportedTraits');
  if (p.hasGenerics) throw new Fault('UnsupportedGenerics');
  if (!p.data.size || p.hasInput || p.hasStrings || p.hasConstants || p.hasWards)
    throw new Fault('UnsupportedFormProfile');
  const forms=Array.from(p.data,([name,def])=>{
    if (def.kind!=='struct') throw new Fault('UnsupportedFormProfile');
    return [name,Array.from(def.members,([field,m])=>{
      if (!scalar(m.type)) throw new Fault('UnsupportedFormProfile');
      return [field,m.type];
    })];
  });
  function tree(n) {
    if (n.kind==='repeat') throw new Fault('UnsupportedFormProfile');
    const k=n.kind==='field'?[n.args[0].type,n.index]:n.fn?.index??n.index??n.value??null;
    return [n.kind,n.type,k,(n.args||[]).map(tree)];
  }
  const functions=[...p.functions.values(),{types:[],body:p.root}]
    .map(f=>[f.types,f.body.type,tree(f.body)]);
  const wire=JSON.stringify(['Forms1',forms,functions]);
  verify(wire);
  return wire;
}

// Shape verification cannot distinguish two well-typed, different programs.
// Bind to the checked source before interpreting any supplied wire.
function prepare(source,wire) {
  const functions=verify(wire);
  check(wire===lower(source));
  return function run(fuel=10000) {
    check(index(fuel,10001));
    let spent=0;
    const stop=code=>{ throw new Fault(code); };
    function visit([op,t,k,args],env) {
      if (spent===fuel) stop('Limit');
      spent++;
      if (op==='const') return t==='Bool'?Boolean(k):BigInt(k);
      if (op==='param') return env[k];
      if (op==='if') return visit(args[visit(args[0],env)?1:2],env);
      const values=args.map(arg=>visit(arg,env));
      const [a,b]=values;
      let v;
      switch (op) {
        case 'construct': return Object.freeze({type:t,fields:Object.freeze(values)});
        case 'field': check(a.type===k[0]); return a.fields[k[1]];
        case 'call': return visit(functions[k][2],values);
        case 'lt': return a<b;
        case 'eq': return a===b;
        case 'not': return !a;
        case 'add': v=a+b; break;
        case 'sub': v=a-b; break;
        case 'mul': v=a*b; break;
        case 'div': if (!b) stop('Division'); v=a/b; break;
        default: check(false);
      }
      if (v< -2147483648n || v>2147483647n) stop('Overflow');
      return v;
    }
    try {
      const v=visit(functions.at(-1)[2],[]);
      return {value:typeof v==='bigint'?Number(v):v,spent};
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return {fault:error.detail.code,spent};
    }
  };
}
module.exports={lower,verify,prepare};
