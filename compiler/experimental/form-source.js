'use strict';
const {parse:checked}=require('../../runelle/pure');
const {Fault}=require('../../runelle/check');
const {mono,nestedMono,taggedMono}=require('./form-ir');
const {parse,abstract,substitute,variable:T,scalar,tuple,bounded,check}=require('./form-substitution');

// The parser retains declaration slots and explicit grants. Recover a
// symbolic tree once, before considering any concrete instance types.
function symbolic({slots,trait}) {
  const params=trait?[T,T]:slots.length===1?[T]:['Bool',T,T];
  const refs=slots.map(i=>['param',params[i],i,[]]);
  if (trait) refs.splice(0,2,['call','Bool',['grant',trait.name,trait.method],refs.slice(0,2)]);
  return [params,T,refs.length===1?refs[0]:['if',T,null,refs]];
}

// Only a concrete grant's directly declared children can occur as
// fixed nominal types in its lifted body. Never infer by layout equality.
function children(layouts,owner,{mixed,tagged}) {
  const result=new Set();
  if (!mixed) return result;
  check(bounded(layouts,16) && layouts.every(row=>tuple(row,tagged?3:2)));
  const fields=new Map(layouts).get(owner);
  check(bounded(fields,4));
  for (const field of fields) {
    check(tuple(field,2));
    if (tagged && field[1]===null) continue;
    check(typeof field[1]==='string');
    if (!scalar(field[1])) result.add(field[1]);
  }
  return result;
}

function lowerProgram(source,config) {
  const {mixed,tagged,version}=config;
  const p=checked(source);
  if (p.hasInput || p.hasStrings || p.hasConstants || p.hasWards)
    throw new Fault('UnsupportedFormProfile');
  const layouts=Array.from(p.data,([key,d])=>{
    if (tagged && (d.kind==='enum'||d.kind==='struct'))
      return [key,Array.from(d.members,([name,m])=>[name,m.type??null]),d.kind];
    if (d.kind!=='struct') throw new Fault('UnsupportedFormProfile');
    return [key,Array.from(d.members,([field,m])=>{
      if (!mixed && !scalar(m.type)) throw new Fault('UnsupportedFormProfile');
      return [field,m.type];
    })];
  });

  // Instances supply only concrete type and object identity. Never read
  // an instance body, cached signature or manually chosen helper range.
  const templates=[],groups=new Map();
  for (const [name,f] of p.functions) {
    if (!f.generic || !f.instances.size) continue;
    const at=templates.push([name,symbolic(f)])-1;
    for (const [type,instance] of f.instances) {
      const anchor=f.trait?f.trait.implementations.get(type):f;
      check(anchor && (!f.trait || !anchor.generic));
      if (!groups.has(anchor)) groups.set(anchor,[]);
      groups.get(anchor).push({type,instance,at,trait:f.trait});
    }
  }
  const indices=new Map(),routines=[],requests=[],grants=[];
  for (const f of p.functions.values()) {
    if (!f.generic) indices.set(f,routines.push(f)-1);
    for (const {type,instance,at,trait} of groups.get(f)||[]) {
      let grant=null;
      if (trait) {
        grant=grants.findIndex(([owner,,t])=>owner===trait.name && t===type);
        if (grant<0) grant=grants.push([trait.name,trait.method,type,indices.get(f)])-1;
      }
      requests.push([routines.length,at,type,grant]);
      indices.set(instance,routines.push(null)-1);
    }
  }
  function tree(n) {
    if (n.kind==='repeat') throw new Fault('UnsupportedFormProfile');
    if (tagged && n.kind==='match') return ['match',n.type,n.args[0].type,n.args.map(tree)];
    if (tagged && n.kind==='construct' && n.tag!==undefined)
      return ['variant',n.type,n.tag,n.args.map(tree)];
    const key=n.kind==='field'?[n.args[0].type,n.index]:
      n.fn?indices.get(n.fn):n.index??n.value??null;
    return [n.kind,n.type,key,(n.args||[]).map(tree)];
  }
  routines.push({types:[],body:p.root});
  const functions=routines.map(f=>f && [f.types,f.body.type,tree(f.body)]);
  // The grant signature itself identifies the nominal parameter. No
  // exemplar, suffix count or matching second implementation is required.
  const lifted=new Set();
  for (const [,,t,id] of grants) {
    if (scalar(t) || lifted.has(id)) continue;
    functions[id]=['method',abstract(functions[id],t,new Map(),children(layouts,t,config))];
    lifted.add(id);
  }
  const wire=JSON.stringify([version,layouts,functions,templates,requests,grants]);
  expandProgram(wire,config);
  return wire;
}

// Check symbolic types before substitution. In particular, a Bool
// instantiation must never make a data parameter into the flag.
function inspect(template) {
  check(tuple(template,3) && template[1]===T && bounded(template[0],3));
  const [params,,body]=template;
  const ref=(n,type)=>tuple(n,4) && n[0]==='param' && n[1]===type &&
    Number.isInteger(n[2]) && n[2]>=0 && n[2]<params.length &&
    params[n[2]]===type && tuple(n[3],0);
  if (params.length===1) {
    check(ref(body,T));
    return {kind:0};
  }
  check(tuple(body,4) && body[0]==='if' && body[1]===T && body[2]===null && tuple(body[3],3));
  const [test,left,right]=body[3];
  check(ref(left,T) && ref(right,T) && left[2]!==right[2]);
  if (params.length===3) {
    check(params[0]==='Bool' && ref(test,'Bool'));
    return {kind:1,yes:left[2]};
  }
  check(params.length===2 && tuple(test,4) && test[0]==='call' && test[1]==='Bool' &&
    tuple(test[2],3) && test[2][0]==='grant' && tuple(test[3],2));
  const [a,b]=test[3];
  check(ref(a,T) && ref(b,T) && a[2]!==b[2]);
  return {kind:2,first:a[2],yes:left[2]};
}

function expandProgram(wire,config) {
  const {version,concreteVersion,ir}=config;
  const [,layouts,functions,templates,requests,grants]=parse(wire,version);
  check(bounded(functions,33) && bounded(templates,16) && bounded(requests,16) && bounded(grants,16));
  const names=new Set(),used=new Set(),budget={nodes:1024};
  const info=templates.map(row=>{
    check(tuple(row,2) && typeof row[0]==='string' && !names.has(row[0]));
    names.add(row[0]);
    return inspect(row[1]);
  });
  const methods=new Map();
  for (const row of grants) {
    check(tuple(row,4));
    const [,,t,id]=row;
    check(typeof t==='string' && t.length<=64 && Number.isInteger(id) && id>=0 && id<functions.length-1);
    if (scalar(t)) continue;
    if (methods.has(id)) { check(methods.get(id)===t); continue; }
    methods.set(id,t);
    const entry=functions[id];
    check(tuple(entry,2) && entry[0]==='method');
    const template=entry[1];
    check(tuple(template,3) && tuple(template[0],2) && template[0].every(x=>x===T) && template[1]==='Bool');
    functions[id]=substitute(template,t,budget,k=>{
      check(Number.isInteger(k) && k>=0 && k<id);
      const fn=functions[k];
      check(tuple(fn,3) && bounded(fn[0],16) && fn[0].every(scalar) && scalar(fn[1]));
      return k;
    },children(layouts,t,config));
  }
  const tables=[[],[],[],grants];
  let previous=-1;
  for (const row of requests) {
    check(tuple(row,4));
    const [id,at,t,g]=row;
    check(Number.isInteger(id) && id>previous && id<functions.length-1 && functions[id]===null);
    check(Number.isInteger(at) && at>=0 && at<templates.length && typeof t==='string' && t.length<=64);
    previous=id;
    used.add(at);
    const [name,template]=templates[at],{kind,first,yes}=info[at];
    if (kind!==2) check(g===null);
    functions[id]=substitute(template,t,budget,key=>{
      check(Number.isInteger(g) && g>=0 && g<grants.length && tuple(grants[g],4));
      const [trait,method,type,target]=grants[g];
      check(key[1]===trait && key[2]===method && t===type &&
        Number.isInteger(target) && target>=0 && target<id);
      return target;
    });
    tables[kind].push(kind===0?[id,name,t]:kind===1?[id,name,t,yes]:[id,name,g,first,yes]);
  }
  check(used.size===templates.length);
  const concrete=JSON.stringify([concreteVersion,layouts,functions,tables]);
  ir.verify(concrete);
  return concrete;
}

function profile(config) {
  const lower=source=>lowerProgram(source,config);
  const expand=wire=>expandProgram(wire,config);
  function bind(source,wire) {
    const concrete=expand(wire);
    check(lower(source)===wire);
    return concrete;
  }
  function prepare(source,wire) {
    return config.ir.prepare(source,bind(source,wire));
  }
  return Object.freeze({lower,expand,bind,prepare});
}
module.exports={
  ...profile({version:'SourceBody1',concreteVersion:'Mono1',ir:mono}),
  composed:profile({version:'SourceNested1',concreteVersion:'NestedMono1',ir:nestedMono,mixed:true}),
  tagged:profile({version:'SourceTagged1',concreteVersion:'TaggedMono1',ir:taggedMono,mixed:true,tagged:true})
};
