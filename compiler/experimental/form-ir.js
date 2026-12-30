'use strict';

// Closed, opt-in model. The wire is a primitive canonical JSON string so
// verification never walks caller-owned arrays, aliases, getters or proxies.
const grantProfile=require('./form-grants');
const {parse}=require('../../runelle/pure');
const {Fault}=require('../../runelle/check');
const scalar=t=>t==='Int'||t==='Bool';
function check(ok) { if (!ok) throw new Error('Invalid form IR'); }
const tuple=(x,n)=>Array.isArray(x)&&x.length===n;
const index=(k,n)=>Number.isInteger(k)&&k>=0&&k<n;
const name=s=>typeof s==='string' && /^[a-zA-Z_]\w{0,63}$/.test(s);

const textProfile=v=>v==='ModuleText1';
const moduleBytes=v=>textProfile(v)||v==='ModuleInput1';
const pairBytes=v=>v==='PairInput1'||v==='PairInput2'||v==='PairInput3';
const inputProfile=v=>moduleBytes(v)||pairBytes(v);
const repeating=v=>moduleBytes(v)||v==='RepeatState1'||v==='ModuleRepeatState1';
const batch=v=>repeating(v)||v==='Batch1'||v==='ModuleBatch1';
const sixteen=v=>v==='Sixteen1'||v==='ModuleSixteen1'||batch(v);
const maxCapacity=v=>v==='NestedMap1'?4:sixteen(v)?16:v==='Collection1'?3:8;
const records=v=>v==='RecordCollection1'||v==='ModuleRecordCollection1'||sixteen(v);
const recordMap=v=>pairBytes(v)||v==='PairMap1'||v==='NestedMap1';
const pairRecords=v=>recordMap(v)||v==='PairAny1'||v==='PairFilter1';
const existential=v=>v==='Any1'||v==='PairAny1';
const mapping=v=>v==='Map1'||v==='ModuleMap1'||records(v);
const canMap=v=>v!=='PairInput3' && (recordMap(v)||mapping(v));
const universal=v=>recordMap(v)||v==='All1';
const linked=v=>moduleBytes(v)||v==='ModuleFold1'||v==='ModuleFilter1'||v==='ModuleMap1'||v==='ModuleRecordCollection1'||v==='ModuleSixteen1'||v==='ModuleBatch1'||v==='ModuleRepeatState1';
const filtering=v=>v==='PairFilter1'||v==='Filter1'||v==='ModuleFilter1'||mapping(v);
const isFold=v=>v==='PairInput3'||v==='Fold1'||v==='ModuleFold1'||filtering(v);
function features(version) {
  const tagged=version==='TaggedMono1';
  const mixed=version==='Mono1'||version==='NestedMono1'||tagged;
  const nested=version==='NestedMap1'||version==='Nested1'||version==='NestedMono1';
  const payloads=version==='Payload1'||tagged;
  const elements=version==='Element1'||payloads;
  const collections=version==='Collection1'||version==='Collection2'||universal(version)||existential(version)||isFold(version);
  const selectors=tagged || !collections && version!=='Forms1' && version!=='Nested1' && !elements;
  return {mixed,nested,selectors,elements,payloads,collections};
}

// [version, [[nominal name, [[field name, field type], ...]], ...],
//  [[parameter types, return type, expression], ...]] with entry last.
// Payload1 appends the declaration kind to each layout row.
// Expressions are [opcode, type, immediate, ordered children].
function verifyProgram(wire,version) {
  const {mixed,nested,selectors,elements,payloads,collections}=features(version);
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
  check(tuple(ir,version==='Grant1'?5:(selectors||linked(version))?4:3) && ir[0]===version && JSON.stringify(ir)===wire);
  if (linked(version)) check(typeof ir[3]==='string' && /^[0-9a-f]{64}$/.test(ir[3]));
  const [,layouts,functions]=ir;
  check(Array.isArray(layouts) && (selectors||layouts.length>=1) && layouts.length<=16);
  if (version==='PairInput1') check(require('./form-pair-input').known(JSON.stringify(layouts)));
  const sequences=new Map(),capacities=new Map();
  const forms=new Map(),shapes=new Map(),sums=new Set();
  let carriesForm=false,carriesCollection=false;
  for (const layout of layouts) {
    if (textProfile(version)) check(layout?.[0]!=='String');
    if (inputProfile(version)) check(layout?.[0]!=='Bytes');
    if (collections && !((records(version)||pairRecords(version)) && tuple(layout,2))) {
      check(tuple(layout,3));
      const [id,element,capacity]=layout;
      check(name(id) && !scalar(id) && !sequences.has(id) && !forms.has(id));
      if (pairRecords(version)) check(forms.get(element)?.length===2 || recordMap(version) && scalar(element));
      else check(scalar(element) || (records(version) && forms.get(element)?.length===1));
      if (forms.has(element)) carriesForm=true;
      check(Number.isInteger(capacity) && capacity>=1 && capacity<=maxCapacity(version));
      sequences.set(id,element);
      capacities.set(id,capacity);
      continue;
    }
    check(tuple(layout,payloads?3:2));
    const [id,members,kind]=layout;
    if (payloads) check(kind==='enum'||kind==='struct');
    const sum=elements && (!payloads || kind==='enum');
    check(name(id) && !scalar(id) && !forms.has(id));
    check(Array.isArray(members) && members.length>=1 && members.length<=16);
    if (pairRecords(version)) check(!sequences.has(id) && members.length===2);
    if (records(version)) check(!sequences.has(id) && members.length<=(batch(version)?2:1));
    if (sum) check(members.length<=4);
    if (payloads && !sum) check(members.length<=3);
    let lanes=sum?1:0,depth=1;
    const seen=new Set();
    for (const field of members) {
      check(tuple(field,2) && name(field[0]) && !seen.has(field[0]));
      const child=shapes.get(field[1]);
      const formPayload=payloads && sum && child && !sums.has(field[1]);
      // State owns one scalar followed by one previously declared
      // collection. Only single-scalar forms may themselves be elements.
      if (batch(version) && seen.size===1 && sequences.has(field[1])) {
        carriesCollection=true;
        seen.add(field[0]);
        continue;
      }
      check(scalar(field[1]) || (nested && child) || (sum && field[1]===null) || formPayload);
      if (formPayload) {
        check(child.depth===1 && child.lanes<=3);
        carriesForm=true;
      }
      const width=child?child.lanes:field[1]===null?0:1;
      lanes=sum?Math.max(lanes,1+width):lanes+width;
      if (child) depth=Math.max(depth,1+child.depth);
      seen.add(field[0]);
    }
    if (nested || payloads) check(depth<=2 && lanes<=4);
    if (sum) sums.add(id);
    shapes.set(id,{depth,lanes});
    forms.set(id,members);
  }
  if (version==='PairInput2'||version==='PairInput3') {
    // A closed, ordered layout. Type and member uniqueness are checked above.
    check(layouts.length===3 && tuple(layouts[0],2) && tuple(layouts[1],3) && tuple(layouts[2],3));
    const [[record,fields],[,element,n],[,output,k]]=layouts;
    check(element===record && n===8 && output==='Int' && k===8);
    check([...layouts.map(row=>row[0]),...fields.map(row=>row[0])].every(id=>id.length<=24));
    check(JSON.stringify(layouts).length<=(version==='PairInput3'?188:236));
  }
  if (version==='Collection2'||universal(version)||existential(version)||isFold(version)) check(layouts.some(row=>row[2]>3));
  if (sixteen(version)) check(layouts.some(row=>row[2]>8));
  else if (records(version)) check(carriesForm);
  if (batch(version)) check(carriesCollection);
  if (payloads) check(mixed?sums.size>0:carriesForm);
  const type=t=>scalar(t)||forms.has(t)||sequences.has(t);
  check(Array.isArray(functions) && functions.length>=1 && functions.length<=33);
  let remaining=1024,iterations=0,repeats=0,reads=0,templates=0;
  const heights=[],called=new Set();
  for (const [id,fn] of functions.entries()) {
    check(tuple(fn,3));
    const [params,result,body]=fn;
    check(Array.isArray(params) && params.length<=16 && params.every(type) && (type(result)||textProfile(version) && result==='String'));
    if (id===functions.length-1) check(!params.length && (textProfile(version)?result==='String':scalar(result)));
    function visit(node,expected,depth,scope=params) {
      check(--remaining>=0 && depth<=64 && tuple(node,4));
      const [op,t,k,args]=node;
      check(t===expected && Array.isArray(args));
      // Text can only be produced at a routine return, then forwarded.
      if (t==='String' && textProfile(version)) check(depth===1 && (op==='string'||op==='call'));
      let types=[],height=0;
      switch (op) {
        case 'const':
          check(t==='Bool'?index(k,2):t==='Int' && Number.isInteger(k) && (k|0)===k);
          break;
        case 'param': check(index(k,scope.length) && scope[k]===t); break;
        case 'string': {
          check(textProfile(version) && t==='String' && args.length<=3 && tuple(k,args.length+1));
          let bound=11*args.length;
          for (const part of k) {
            check(typeof part==='string' && part.length<=128 && /^(?:[a-f0-9]{2})*$/.test(part));
            const bytes=Buffer.from(part,'hex');
            check(Buffer.from(bytes.toString()).equals(bytes));
            bound+=bytes.length;
          }
          check(bound<=64 && args.every(a=>a?.[0]==='param'));
          types=args.map(()=>'Int');
          templates++;
          break;
        }
        case 'input':
          check(inputProfile(version) && t==='Bytes' && k===null);
          reads++;
          break;
        case 'length': case 'byte':
          check(inputProfile(version) && t==='Int' && k===null && args[0]?.[0]==='input');
          types=op==='length'?['Bytes']:['Bytes','Int'];
          break;
        case 'repeat': {
          check(index(k,id));
          if (version==='PairInput3') {
            const step=functions[k][2];
            check(t===layouts[1][0] && args[0]?.[0]==='byte' && args[0][3]?.[1]?.[0]==='const' &&
              args[0][3][1][2]===3 && args[1]?.[0]==='empty' && step[0]==='push' &&
              step[3][0][0]==='param' && step[3][0][2]===0);
          } else check(repeating(version) && forms.get(t)?.length===2);
          const [signature,out]=functions[k];
          check(tuple(signature,2) && signature[0]===t && signature[1]==='Int' && out===t);
          types=['Int',t];
          height=heights[k];
          repeats++;
          break;
        }
        case 'fold': {
          check(isFold(version) && scalar(t) && tuple(k,2));
          const [owner,target]=k;
          check(sequences.has(owner) && index(target,id));
          if (version==='PairInput3') check(owner===layouts[1][0]);
          const [signature,output]=functions[target];
          check(tuple(signature,3) && signature[0]===t && signature[1]===sequences.get(owner) &&
            signature[2]==='Int' && output===t);
          height=heights[target];
          types=[owner,t];
          if (!filtering(version)) iterations++;
          break;
        }
        case 'map': case 'filter': case 'any': case 'all': {
          check(tuple(k,2));
          if (op==='map') {
            check(canMap(version) && sequences.has(t) && capacities.get(t)>=capacities.get(k[0]));
            if (recordMap(version)) check(forms.has(sequences.get(k[0])));
            if (version==='NestedMap1') check(shapes.get(sequences.get(k[0])).depth===2);
          }
          else if (op==='filter') check(filtering(version) && t===k[0]);
          else check((op==='any'?existential(version):universal(version)) && t==='Bool');
          const [owner,target]=k;
          check(sequences.has(owner) && index(target,id));
          if (version==='PairInput3') check(owner===layouts[1][0]);
          const [signature,output]=functions[target];
          check(tuple(signature,2) && signature[0]===sequences.get(owner) &&
            signature[1]==='Int' && output===(op==='map'?sequences.get(t):'Bool'));
          height=heights[target];
          types=[owner];
          if (!canMap(version) || op==='map') iterations++;
          break;
        }
        case 'empty': check(sequences.has(t) && k===null); break;
        case 'push': check(sequences.has(k) && t===k); types=[k,sequences.get(k)]; break;
        case 'at': check(sequences.has(k) && t===sequences.get(k)); types=[k,'Int']; break;
        case 'size': check(sequences.has(k) && t==='Int'); types=[k]; break;
        case 'variant': {
          check(sums.has(t) && index(k,forms.get(t).length));
          const payload=forms.get(t)[k][1];
          types=payload?[payload]:[];
          break;
        }
        case 'match': {
          check(sums.has(k));
          const variants=forms.get(k);
          check(args.length===variants.length+1);
          height=visit(args[0],k,depth+1,scope);
          for (const [tag,[,payload]] of variants.entries()) {
            const local=payload?scope.concat(payload):scope;
            height=Math.max(height,visit(args[tag+1],t,depth+1,local));
          }
          check(height<64);
          return height+1;
        }
        case 'construct':
          check(!sums.has(t) && forms.has(t) && k===null);
          types=forms.get(t).map(field=>field[1]);
          break;
        case 'field': {
          check(tuple(k,2) && forms.has(k[0]) && !sums.has(k[0]));
          const fields=forms.get(k[0]);
          check(index(k[1],fields.length) && fields[k[1]][1]===t);
          types=[k[0]];
          break;
        }
        case 'call':
          check(index(k,id) && functions[k][1]===t);
          called.add(k);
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
      for (let i=0;i<args.length;i++) height=Math.max(height,visit(args[i],types[i],depth+1,scope));
      check(height<64);
      return height+1;
    }
    heights.push(visit(body,result,1));
  }
  if (version==='PairInput3') check(repeats===1);
  if (repeating(version)) check(repeats>0);
  if (inputProfile(version)) check(reads>0);
  if (textProfile(version)) check(templates===1);
  if (!records(version) && (universal(version)||existential(version)||isFold(version))) check(iterations>0);
  if (mixed) verifyClosure(ir[3],functions,called);
  else if (version==='Grant1') grantProfile.verify(ir[3],ir[4],functions,called,name);
  else if (selectors) verifyInstances(ir[3],functions,called);
  return functions;
}

// After specialization the scalar IR type checker sees only Bool types.
// Even at T=Bool, the selector must use the flag and each arm exactly once.
function verifyInstances(entries,functions,called) {
  check(Array.isArray(entries) && entries.length>0 && entries.length<=16);
  let previous=-1,priorKey;
  const templates=new Map();
  for (const entry of entries) {
    check(tuple(entry,4));
    const [id,key,type,yes]=entry;
    check(name(key) && index(id,functions.length-1) && id>previous && called.has(id));
    check(yes===1 || yes===2);
    if (!templates.has(key)) templates.set(key,{yes,types:new Set()});
    const template=templates.get(key);
    if (template.types.size) check(previous===id-1 && priorKey===key);
    check(template.yes===yes && !template.types.has(type));
    template.types.add(type);
    const [params,result,body]=functions[id];
    check(result===type && tuple(params,3) && params[0]==='Bool' && params[1]===type && params[2]===type);
    check(body[0]==='if');
    const order=[0,yes,3-yes];
    check(body[3].every(([op,,k],i)=>op==='param' && k===order[i]));
    previous=id; priorKey=key;
  }
}

// All three source shapes share one instance budget. A declaration
// cannot own two kinds of instance, even if their concrete types coincide.
function verifyClosure(tables,functions,called) {
  check(tuple(tables,4) && tables.every(t=>Array.isArray(t) && t.length<=16));
  const [identities,choices,bound,grants]=tables;
  check(identities.length+choices.length+bound.length<=16);
  if (choices.length) verifyInstances(choices,functions,called);
  if (bound.length) grantProfile.verify(bound,grants,functions,called,name);
  else check(!grants.length);

  let last=-1,previous;
  const types=new Map();
  for (const row of identities) {
    check(tuple(row,3));
    const [id,key,type]=row;
    check(index(id,functions.length-1) && id>last && called.has(id) && name(key));
    if (types.has(key)) check(previous===key && last+1===id);
    else types.set(key,new Set());
    check(!types.get(key).has(type));
    types.get(key).add(type);
    const [params,result,body]=functions[id];
    check(tuple(params,1) && params[0]===type && result===type &&
      body[0]==='param' && body[2]===0);
    last=id; previous=key;
  }
  const owners=new Map(),seen=new Set();
  for (const table of [identities,choices,bound]) {
    for (const [id,key] of table) {
      check(!seen.has(id) && (!owners.has(key)||owners.get(key)===table));
      owners.set(key,table);
      seen.add(id);
    }
  }
}

function lowerProgram(source,version) {
  const {mixed,nested,selectors,elements,payloads,collections}=features(version);
  const p=linked(version)?require('./form-module-fold').link(source,inputProfile(version),textProfile(version)):parse(source);
  if (p.hasTraits && version!=='Grant1' && !mixed) throw new Fault('UnsupportedTraits');
  if (p.hasGenerics && !selectors) throw new Fault('UnsupportedGenerics');
  if ((!selectors && !p.data.size) || Boolean(p.hasInput)!==inputProfile(version) || Boolean(p.hasStrings)!==textProfile(version) || p.hasConstants || p.hasWards)
    throw new Fault('UnsupportedFormProfile');
  const forms=Array.from(p.data,([name,def])=>{
    if (pairRecords(version)) {
      if (def.kind==='collection') {
        const padded=recordMap(version) && scalar(def.element);
        if (def.capacity>maxCapacity(version) || (!padded && p.data.get(def.element)?.kind!=='struct'))
          throw new Fault('UnsupportedCollectionProfile');
        return [name,def.element,def.capacity];
      }
      if (def.kind!=='struct' || def.members.size!==2 ||
          Array.from(def.members.values()).some(m=>{
            if (scalar(m.type)) return false;
            const child=p.data.get(m.type);
            return !nested || child?.kind!=='struct' || child.members.size!==2 ||
              Array.from(child.members.values()).some(f=>!scalar(f.type));
          }))
        throw new Fault('UnsupportedCollectionProfile');
      return [name,Array.from(def.members,([key,m])=>[key,m.type])];
    }
    if (collections && !(records(version) && def.kind==='struct')) {
      const record=records(version) && p.data.get(def.element)?.kind==='struct';
      if (def.kind!=='collection' || (!scalar(def.element) && !record) || def.capacity>maxCapacity(version))
        throw new Fault('UnsupportedCollectionProfile');
      return [name,def.element,def.capacity];
    }
    if (payloads) {
      if (def.kind!=='struct' && def.kind!=='enum') throw new Fault('UnsupportedFormProfile');
      return [name,Array.from(def.members,([key,m])=>[key,m.type??null]),def.kind];
    }
    if (def.kind!==(elements?'enum':'struct')) throw new Fault('UnsupportedFormProfile');
    return [name,Array.from(def.members,([field,m])=>{
      if (!nested && !scalar(m.type) && !(batch(version) && p.data.get(m.type)?.kind==='collection') && !(elements && m.type===undefined)) throw new Fault('UnsupportedFormProfile');
      return [field,m.type??null];
    })];
  });
  if ((existential(version)||pairRecords(version)) && !forms.some(row=>row[2]>3))
    throw new Fault('UnsupportedCollectionProfile');
  if ((records(version)||existential(version)||pairRecords(version)) && Array.from(p.functions.values()).some(f=>f.requires.length || f.ensures.length))
    throw new Fault('UnsupportedFormProfile');
  const {ids,instances,grants}=grantProfile.schedule(p,mixed?'Mono1':version);
  if (selectors && !instances.length) throw new Fault('UnsupportedSelector');
  function tree(n) {
    if (n.kind==='string' && textProfile(version))
      return ['string','String',n.parts.map(part=>Buffer.from(part).toString('hex')),n.args.map(tree)];
    if (recordMap(version) && n.kind==='map') {
      const row=p.data.get(p.data.get(n.args[0].type).element);
      if (!row || nested && !Array.from(row.members.values()).some(m=>!scalar(m.type)))
        throw new Fault('UnsupportedCollectionProfile');
    }
    if ((canMap(version) && n.kind==='map') ||
        (filtering(version) && n.kind==='filter') || (universal(version) && n.kind==='all') ||
        (existential(version) && n.kind==='any') || (isFold(version) && n.kind==='fold'))
      return [n.kind,n.type,[n.args[0].type,ids.get(n.fn)],n.args.map(tree)];
    if (collections && ['push','at','size'].includes(n.kind))
      return [n.kind,n.type,n.args[0].type,n.args.map(tree)];
    if (collections && ['map','filter','fold','any','all'].includes(n.kind))
      throw new Fault('UnsupportedCollectionProfile');
    if (n.kind==='repeat' && version!=='PairInput3' && !repeating(version)) throw new Fault('UnsupportedFormProfile');
    if (elements && n.kind==='construct' && n.tag!==undefined) return ['variant',n.type,n.tag,n.args.map(tree)];
    if (elements && n.kind==='match') return ['match',n.type,n.args[0].type,n.args.map(tree)];
    const k=n.kind==='field'?[n.args[0].type,n.index]:n.fn?ids.get(n.fn):n.index??n.value??null;
    return [n.kind,n.type,k,(n.args||[]).map(tree)];
  }
  const functions=[...ids.keys(),{types:[],body:p.root}]
    .map(f=>[f.types,f.body.type,tree(f.body)]);
  const ir=[version,forms,functions];
  if (linked(version)) ir.push(p.identity);
  if (selectors) ir.push(instances);
  if (grants) ir.push(grants);
  const wire=JSON.stringify(ir);
  verifyProgram(wire,version);
  return wire;
}

// Shape verification cannot distinguish two well-typed, different programs.
// Bind to the checked source before interpreting any supplied wire.
function bind(source,wire,version) {
  const functions=verifyProgram(wire,version);
  check(wire===lowerProgram(source,version));
  return functions;
}

function prepareProgram(source,wire,version,frame) {
  const functions=bind(source,wire,version);
  const snapshot=version==='PairInput3'?require('./form-pair-input').variable(source).unpack(frame).bytes:
    version==='PairInput2'?require('./form-pair-input').derive(source).unpack(frame).bytes:
    version==='PairInput1'?require('./form-pair-input').forSource(source).unpack(frame).bytes:
    inputProfile(version)?require('./form-input').decode(frame):null;
  const capacities=features(version).collections?new Map(JSON.parse(wire)[1].map(([t,,n])=>[t,n])):null;
  const variants=features(version).elements?new Map(JSON.parse(wire)[1]):null;
  return function run(fuel=10000) {
    check(index(fuel,10001));
    let spent=0,storage=4096;
    const sequence=(type,items)=>Object.freeze({type,items:Object.freeze(items)});
    const stop=code=>{ throw new Fault(code); };
    function visit([op,t,k,args],env) {
      if (spent===fuel) stop('Limit');
      spent++;
      if (op==='const') return t==='Bool'?Boolean(k):BigInt(k);
      if (op==='param') return env[k];
      if (op==='if') return visit(args[visit(args[0],env)?1:2],env);
      if (op==='match') {
        const subject=visit(args[0],env);
        if (subject.type!==k || !index(subject.tag,args.length-1) ||
            subject.fields.length!==Number(variants.get(k)[subject.tag][1]!==null))
          stop('InvalidEnumTag');
        return visit(args[1+subject.tag],env.concat(subject.fields));
      }
      const values=args.map(arg=>visit(arg,env));
      const [a,b]=values;
      let v;
      switch (op) {
        case 'string': {
          // The sole template has a static maximum below MAX_TEXT.
          const text=k.map((hex,i)=>Buffer.from(hex,'hex').toString()+
            (i<values.length?values[i].toString(10):'')).join('');
          const cost=Buffer.byteLength(text);
          if (spent+cost>fuel) stop('Limit');
          spent+=cost;
          return text;
        }
        case 'input': return snapshot;
        case 'length': return BigInt(a.length);
        case 'byte':
          if (b<0n || b>=BigInt(a.length)) stop('Bounds');
          return BigInt(a[Number(b)]);
        case 'repeat': {
          // Both children have already run, even for an invalid count.
          if (a<0n || a>10000n) stop('Limit');
          let state=b;
          for (let i=0n;i<a;i++) {
            check(state.type===t);
            state=visit(functions[k][2],[state,i]);
          }
          return state;
        }
        case 'fold': {
          const [owner,target]=k;
          check(a.type===owner && a.items.length<=capacities.get(owner));
          let acc=b;
          for (const [i,item] of a.items.entries())
            acc=visit(functions[target][2],[acc,item,BigInt(i)]);
          return acc;
        }
        case 'map': case 'filter': {
          const [owner,target]=k;
          check(a.type===owner && a.items.length<=capacities.get(owner));
          const kept=[];
          for (const [i,item] of a.items.entries()) {
            const value=visit(functions[target][2],[item,BigInt(i)]);
            if (op==='filter' && !value) continue;
            if (!storage) stop('Storage');
            storage--;
            kept.push(op==='map'?value:item);
          }
          return sequence(t,kept);
        }
        case 'any': case 'all': {
          const [owner,target]=k;
          check(a.type===owner && a.items.length<=capacities.get(owner));
          // Enter the callback body directly, sharing both budgets.
          const match=op==='any';
          for (let i=0;i<a.items.length;i++)
            if (visit(functions[target][2],[a.items[i],BigInt(i)])===match) return match;
          return !match;
        }
        case 'empty': return sequence(t,[]);
        case 'size': check(a.type===k); return BigInt(a.items.length);
        case 'at':
          check(a.type===k);
          if (b<0n || b>=BigInt(a.items.length)) stop('Bounds');
          return a.items[Number(b)];
        case 'push': {
          check(a.type===k);
          const cost=a.items.length+1;
          if (cost>capacities.get(k)) stop('Capacity');
          if (cost>storage) stop('Storage');
          storage-=cost;
          return sequence(t,[...a.items,b]);
        }
        case 'variant': return Object.freeze({type:t,tag:k,fields:Object.freeze(values)});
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
function profile(version) {
  return Object.freeze({
    lower:source=>lowerProgram(source,version),
    verify:wire=>verifyProgram(wire,version),
    prepare:(source,wire)=>prepareProgram(source,wire,version)
  });
}
module.exports={
  ...profile('Forms1'),elements:profile('Element1'),payloads:profile('Payload1'),nested:profile('Nested1'),selectors:profile('Choose1'),
  grants:profile('Grant1'),mono:profile('Mono1'),nestedMono:profile('NestedMono1'),
  taggedMono:profile('TaggedMono1'),collections:profile('Collection1'),wide:profile('Collection2'),all:profile('All1'),any:profile('Any1'),pairAny:profile('PairAny1'),
  nestedMap:profile('NestedMap1'),pairMap:profile('PairMap1'),pairFilter:profile('PairFilter1'),fold:profile('Fold1'),moduleFold:profile('ModuleFold1'),
  filter:profile('Filter1'),moduleFilter:profile('ModuleFilter1'),
  map:profile('Map1'),moduleMap:profile('ModuleMap1'),
  records:profile('RecordCollection1'),moduleRecords:profile('ModuleRecordCollection1'),
  sixteen:profile('Sixteen1'),moduleSixteen:profile('ModuleSixteen1'),
  moduleText:Object.freeze({...profile('ModuleText1'),
    prepare:(source,wire,frame)=>prepareProgram(source,wire,'ModuleText1',frame),
    validate:(source,wire)=>{ bind(source,wire,'ModuleText1'); }}),
  pairInput3:Object.freeze({...profile('PairInput3'),
    prepare:(source,wire,frame)=>prepareProgram(source,wire,'PairInput3',frame),
    validate:(source,wire)=>{ bind(source,wire,'PairInput3'); }}),
  pairInput2:Object.freeze({...profile('PairInput2'),
    prepare:(source,wire,frame)=>prepareProgram(source,wire,'PairInput2',frame),
    validate:(source,wire)=>{ bind(source,wire,'PairInput2'); }}),
  pairInput:Object.freeze({...profile('PairInput1'),
    prepare:(source,wire,frame)=>prepareProgram(source,wire,'PairInput1',frame),
    validate:(source,wire)=>{ bind(source,wire,'PairInput1'); }}),
  moduleInput:Object.freeze({...profile('ModuleInput1'),
    prepare:(source,wire,frame)=>prepareProgram(source,wire,'ModuleInput1',frame),
    validate:(source,wire)=>{ bind(source,wire,'ModuleInput1'); }}),
  repeat:profile('RepeatState1'),moduleRepeat:profile('ModuleRepeatState1'),
  batch:profile('Batch1'),moduleBatch:profile('ModuleBatch1')
};
