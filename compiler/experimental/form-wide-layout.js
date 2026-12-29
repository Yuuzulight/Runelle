'use strict';
const {wide,all,fold,moduleFold,filter,moduleFilter,map,moduleMap}=require('./form-ir');
const {copyWide}=require('./form-layout');
const {parse}=require('../../runelle/pure');
function check(ok) { if (!ok) throw Error('Invalid wide collection layout'); }
const width=t=>t==='Int'||t==='Bool'?16:48;

// Count the simultaneous live bytes below each routine's frame pointer.
// A call keeps all arguments plus the return address and saved RBP live.
function peaks(functions) {
  const sizes=[];
  function peak([op,,k,args]) {
    // Builders retain a separate 48-byte result across each callback.
    if (op==='filter'||op==='map') return Math.max(peak(args[0]),96+32+16+sizes[k[1]]);
    if (op==='all') return Math.max(peak(args[0]),48+32+16+sizes[k[1]]);
    if (op==='fold') return Math.max(peak(args[0]),48+peak(args[1]),48+48+16+sizes[k[1]]);
    if (op==='call') {
      let live=0,high=0;
      for (const child of args) {
        high=Math.max(high,live+peak(child));
        live+=width(child[1]);
      }
      return Math.max(high,live+16+sizes[k]);
    }
    if (args.length===2) return Math.max(peak(args[0]),width(args[0][1])+peak(args[1]));
    return Math.max(0,...args.map(peak));
  }
  for (const [,,body] of functions) sizes.push(peak(body));
  return sizes;
}

// Count in 16-byte blocks by replaying the checked source evaluation
// schedule. Include each callee's own frame even for a zero-argument call.
function checkPlan(source,plan,iteration,linked=false) {
  const sites=[];
  let required=false;
  check(typeof plan==='string' && plan.length<=65536);
  const p=linked?require('./form-module-reference')(source):parse(source),rows=[],calls=[],highs=[],limits=new Map();
  check(!p.hasGenerics && !p.hasTraits && p.data.size<=16);
  for (const [name,d] of p.data) {
    check(d.kind==='collection' && (d.element==='Int'||d.element==='Bool') &&
      d.capacity>=1 && d.capacity<=8);
    const offsets=[];
    for (let i=1;i<=d.capacity;i++) offsets.push(4*i);
    rows.push([name,[d.element,d.capacity,0,offsets]]);
  }
  check(rows.some(([,d])=>d[1]>3));
  const blocks=t=>p.data.has(t)?3:1;
  const routines=[...p.functions.values(),{types:[],body:p.root}];
  for (const [id,f] of routines.entries()) {
    const slots=[];
    let address=1,high=0;
    for (const t of f.types.slice().reverse()) {
      slots.unshift([t,address*16,16*blocks(t)]);
      address+=blocks(t);
    }
    calls.push([slots,f.body.type,16*blocks(f.body.type)]);
    function walk(n,live) {
      high=Math.max(high,live);
      for (const child of n.args||[]) {
        walk(child,live);
        if (n.kind==='call' || (n.args.length===2 && child===n.args[0])) live+=blocks(child.type);
      }
      if (['all','fold','filter','map'].includes(n.kind)) {
        const owner=n.args[0].type,d=p.data.get(owner);
        check(limits.has(n.fn) && (iteration===n.kind ||
          iteration==='filter' && n.kind==='fold' ||
          iteration==='map' && ['filter','fold'].includes(n.kind)));
        if (iteration===n.kind) required=true;
        if (n.kind==='filter') check(n.type===owner);
        const types=n.fn.types;
        if (n.kind==='fold') {
          check((n.type==='Int'||n.type==='Bool') && n.args[1].type===n.type &&
            types.length===3 && types[0]===n.type && types[1]===d.element &&
            types[2]==='Int' && n.fn.body.type===n.type);
        } else if (n.kind==='map') {
          const dest=p.data.get(n.type);
          check(dest && dest.capacity>=d.capacity && types.length===2 &&
            types[0]===d.element && types[1]==='Int' && n.fn.body.type===dest.element);
        } else check(types.length===2 && types[0]===d.element &&
          types[1]==='Int' && n.fn.body.type==='Bool');
        const steps=[];
        for (let slot=1;slot<=d.capacity;slot++) steps.push([slot-1,4*slot]);
        const site=[id,owner,routines.indexOf(n.fn),steps];
        if (n.kind==='map') site.push(n.type);
        sites.push(site);
        // Fold's receiver is already live during seed evaluation.
        const extra=n.kind==='fold'?4:n.kind==='all'?6:9;
        high=Math.max(high,live+extra+limits.get(n.fn));
      }
      if (n.kind==='call') {
        check(limits.has(n.fn));
        high=Math.max(high,live+1+limits.get(n.fn));
      }
    }
    walk(f.body,0);
    limits.set(f,high);
    highs.push(16*high);
    check(24+16+16*high<=65536);
  }
  if (iteration) check(required);
  const version={map:'MapSlots1',filter:'FilterSlots1',fold:'FoldSlots1',all:'AllSlots1'}[iteration];
  check(plan===JSON.stringify(iteration?[version,rows,calls,highs,sites]:
    ['CollectionSlots2',rows,calls,highs]));
}

function build(source,wire,iteration,linked=false) {
  const profiles=linked?{map:moduleMap,filter:moduleFilter,fold:moduleFold}:{map,filter,fold,all};
  (iteration?profiles[iteration]:wide).prepare(source,wire);
  const [,defs,fns]=JSON.parse(wire);
  const rows=defs.map(([owner,t,n])=>[owner,[t,n,0,Array.from({length:n},(_,i)=>4+4*i)]]);
  const calls=fns.map(([params,t])=>{
    let end=16+params.reduce((n,p)=>n+width(p),0);
    return [params.map(p=>[p,end-=width(p),width(p)]),t,width(t)];
  });
  const table=new Map(rows);
  const version=iteration?{all:'AllSlots1',fold:'FoldSlots1',filter:'FilterSlots1',map:'MapSlots1'}[iteration]:
    'CollectionSlots2';
  const record=[version,rows,calls,peaks(fns)];
  if (iteration) {
    const sites=[];
    function collect(id,[op,t,k,args]) {
      for (const child of args) collect(id,child);
      if (['all','fold','filter','map'].includes(op)) {
        const row=[id,k[0],k[1],table.get(k[0])[3].map((at,i)=>[i,at])];
        if (op==='map') row.push(t);
        sites.push(row);
      }
    }
    fns.forEach((fn,id)=>collect(id,fn[2]));
    record.push(sites);
  }
  const plan=JSON.stringify(record);
  checkPlan(source,plan,iteration,linked);
  function encode(owner,...items) {
    check(table.has(owner));
    const [type,capacity,start,offsets]=table.get(owner);
    check(items.length<=capacity);
    const bytes=new Uint8Array(48),view=new DataView(bytes.buffer);
    view.setUint32(start,items.length,true);
    items.forEach((v,i)=>{
      check(type==='Bool'?typeof v==='boolean':Number.isInteger(v) && (v|0)===v);
      view.setInt32(offsets[i],Number(v),true);
    });
    return bytes;
  }
  return Object.freeze({plan,encode});
}

function decode(source,expected,actual,bytes) {
  const d=parse(source).data.get(expected);
  check(expected===actual && d?.kind==='collection' && d.capacity<=8 &&
    (d.element==='Int'||d.element==='Bool'));
  const b=Buffer.from(copyWide(bytes)),length=b.readUInt32LE();
  check(length<=d.capacity);
  const items=[];
  for (let i=1;i<12;i++) {
    const v=b.readInt32LE(4*i);
    if (i>length) check(v===0);
    else if (d.element==='Int') items.push(v);
    else {
      check(v===0||v===1);
      items.push(Boolean(v));
    }
  }
  return Object.freeze({type:expected,items:Object.freeze(items)});
}
module.exports={
  layout:(s,w)=>build(s,w,false),validate:(s,p)=>checkPlan(s,p,false),decode,
  allLayout:(s,w)=>build(s,w,'all'),validateAll:(s,p)=>checkPlan(s,p,'all'),
  mapLayout:(s,w)=>build(s,w,'map'),validateMap:(s,p)=>checkPlan(s,p,'map'),
  moduleMapLayout:(s,w)=>build(s,w,'map',true),
  filterLayout:(s,w)=>build(s,w,'filter'),validateFilter:(s,p)=>checkPlan(s,p,'filter'),
  moduleFilterLayout:(s,w)=>build(s,w,'filter',true),
  moduleFoldLayout:(s,w)=>build(s,w,'fold',true),
  foldLayout:(s,w)=>build(s,w,'fold'),validateFold:(s,p)=>checkPlan(s,p,'fold')
};
