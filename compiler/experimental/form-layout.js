'use strict';
const {prepare,selectors,grants,mono}=require('./form-ir');
const {parse}=require('../../runelle/pure');
const {types}=require('node:util');
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const get=k=>Object.getOwnPropertyDescriptor(typed,k).get;
const size=get('byteLength'),storage=get('buffer');
function requireLayout(ok) { if (!ok) throw Error('Invalid form layout'); }
function snapshot(bytes,width) {
  requireLayout(types.isUint8Array(bytes) && size.call(bytes)===width &&
    !types.isSharedArrayBuffer(storage.call(bytes)));
  const owned=new Uint8Array(width);
  owned.set(bytes);
  return owned;
}

const copy=bytes=>snapshot(bytes,16);
const copyWide=bytes=>snapshot(bytes,48);
const copyState=bytes=>snapshot(bytes,96);
const copySixteen=bytes=>snapshot(bytes,80);

// Type tags are static and local to a single verified program. No external
// byte sequence is accepted as an argument by generated code.
function build(source,wire,profile) {
  profile(source,wire);
  const [,defs,fns]=JSON.parse(wire);
  const rows=defs.map(([id,fields])=>[id,fields.map(([key,t],i)=>[key,t,4*i])]);
  const calls=fns.map(([params,t])=>[params.map((p,i)=>[p,16*(params.length-i)]),t]);
  const plan=JSON.stringify(['Slots1',rows,calls]);
  validate(source,plan);
  const signatures=new Map(rows);
  signatures.set('Int',[[null,'Int',0]]);
  signatures.set('Bool',[[null,'Bool',0]]);
  function encode(type,values) {
    const fields=signatures.get(type);
    requireLayout(fields && Array.isArray(values) && values.length===fields.length);
    const frame=new Uint8Array(16),view=new DataView(frame.buffer);
    fields.forEach(([,t,offset],i)=>{
      const v=values[i];
      requireLayout(t==='Bool'?typeof v==='boolean':Number.isInteger(v) && (v|0)===v);
      view.setInt32(offset,Number(v),true);
    });
    return frame;
  }
  return Object.freeze({plan,encode});
}

// Derive every field and argument displacement again from the checked AST.
function orderedRoutines(p) {
  const routines=[];
  for (const declaration of p.functions.values()) {
    if (declaration.generic) {
      if (!declaration.trait) routines.push(...declaration.instances.values());
      continue;
    }
    routines.push(declaration);
    if (p.hasTraits) {
      for (const template of p.functions.values()) {
        if (!template.trait) continue;
        for (const instance of template.instances.values()) {
          if (instance.body.args[0].fn===declaration) routines.push(instance);
        }
      }
    }
  }
  return routines;
}
function validate(source,plan) {
  requireLayout(typeof plan==='string' && plan.length<=65536);
  const p=parse(source),rows=[],calls=[];
  for (const [name,d] of p.data) {
    requireLayout(d.kind==='struct' && d.members.size<=4);
    const members=[];
    for (const [key,m] of d.members) {
      requireLayout(m.type==='Int'||m.type==='Bool');
      members.push([key,m.type,m.index<<2]);
    }
    rows.push([name,members]);
  }
  for (const f of orderedRoutines(p)) {
    const slots=[];
    let address=16;
    for (const t of f.types.slice().reverse()) {
      slots.unshift([t,address]);
      address+=16;
    }
    calls.push([slots,f.body.type]);
  }
  calls.push([[],p.root.type]);
  requireLayout(plan===JSON.stringify(['Slots1',rows,calls]));
}

// A decoder for checking owned copies, independent of the writer and its plan.
// The expected nominal type is supplied by the statically checked call site.
function decode(source,expected,actual,bytes) {
  requireLayout(expected===actual);
  const p=parse(source),d=p.data.get(expected);
  requireLayout(expected==='Int'||expected==='Bool'||(d?.kind==='struct' && d.members.size<=4));
  const fields=d?Array.from(d.members.values(),x=>x.type):[expected];
  const b=copy(bytes),out=[];
  for (let i=0;i<16;i+=4) {
    const v=b[i]|b[i+1]<<8|b[i+2]<<16|b[i+3]<<24;
    const t=fields[i/4];
    if (!t) requireLayout(v===0);
    else if (t==='Int') out.push(v);
    else {
      requireLayout(t==='Bool' && (v===0||v===1));
      out.push(Boolean(v));
    }
  }
  return Object.freeze(out);
}

function result(bytes,type,fuel) {
  const b=Buffer.from(copy(bytes)),n=b.readBigInt64LE(),ticks=b.readBigUInt64LE(8);
  requireLayout((type==='Int'||type==='Bool') && Number.isInteger(fuel) &&
    fuel>=0 && fuel<=10000 && ticks<=BigInt(fuel) && (ticks>0n||!fuel));
  const spent=Number(ticks);
  if (n>=2147483648n && n<=2147483650n) {
    const fault=['Overflow','Division','Limit'][Number(n-2147483648n)];
    requireLayout(fault==='Limit'?spent===fuel:spent>=3);
    return {fault,spent};
  }
  requireLayout(spent>0 && n>=-2147483648n && n<=2147483647n &&
    (type==='Int'||n===0n||n===1n));
  return {value:type==='Int'?Number(n):Boolean(n),spent};
}
module.exports={
  layout:(source,wire)=>build(source,wire,prepare),
  selectorLayout:(source,wire)=>build(source,wire,selectors.prepare),
  grantLayout:(source,wire)=>build(source,wire,grants.prepare),
  monoLayout:(source,wire)=>build(source,wire,mono.prepare),
  orderedRoutines,copy,copyWide,copySixteen,copyState,validate,decode,result
};
