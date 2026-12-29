'use strict';
const {elements}=require('./form-ir');
const {copy}=require('./form-layout');
const {parse}=require('../../runelle/pure');
function check(ok) { if (!ok) throw Error('Invalid element layout'); }

// Independently recover indices and call displacements from parser metadata.
function validate(source,plan) {
  check(typeof plan==='string' && plan.length<=65536);
  const p=parse(source),rows=[],calls=[];
  check(!p.hasGenerics && !p.hasTraits && p.data.size>=1 && p.data.size<=16);
  for (const [owner,d] of p.data) {
    check(d.kind==='enum' && d.members.size>=1 && d.members.size<=4);
    const tags=[];
    for (const [name,m] of d.members) {
      check(m.type===undefined || m.type==='Int' || m.type==='Bool');
      tags.push([name,m.index,m.type??null,m.type?4:null]);
    }
    rows.push([owner,tags]);
  }
  for (const f of p.functions.values()) {
    const slots=[];
    for (const t of f.types.slice().reverse()) slots.unshift([t,16*(slots.length+1)]);
    calls.push([slots,f.body.type]);
  }
  calls.push([[],p.root.type]);
  check(plan===JSON.stringify(['ElementSlots1',rows,calls]));
}

function layout(source,wire) {
  elements.prepare(source,wire);
  const [,defs,fns]=JSON.parse(wire);
  const rows=defs.map(([type,variants])=>[type,variants.map(([name,t],i)=>[name,i,t,t?4:null])]);
  const calls=fns.map(([params,t])=>[params.map((p,i)=>[p,16*(params.length-i)]),t]);
  const plan=JSON.stringify(['ElementSlots1',rows,calls]);
  validate(source,plan);
  const table=new Map(rows);
  // Test codec only. The native entry accepts fuel alone.
  function encode(owner,name,...args) {
    const variant=table.get(owner)?.find(row=>row[0]===name);
    check(variant);
    const [,tag,t,offset]=variant;
    check(args.length===(t?1:0));
    const bytes=new Uint8Array(16),view=new DataView(bytes.buffer);
    view.setUint32(0,tag,true);
    if (t) {
      const [v]=args;
      check(t==='Bool'?typeof v==='boolean':Number.isInteger(v) && (v|0)===v);
      view.setInt32(offset,Number(v),true);
    }
    return bytes;
  }
  return Object.freeze({plan,encode});
}

function decode(source,expected,actual,bytes) {
  const d=parse(source).data.get(expected);
  check(expected===actual && d?.kind==='enum' && d.members.size<=4);
  const b=Buffer.from(copy(bytes)),tag=b.readUInt32LE();
  check(tag<d.members.size);
  const [name,{type}]=Array.from(d.members)[tag];
  check(type===undefined || type==='Int' || type==='Bool');
  check(b.subarray(type?8:4).every(x=>x===0));
  if (!type) return Object.freeze([expected,name]);
  const v=b.readInt32LE(4);
  check(type==='Int'||v===0||v===1);
  return Object.freeze([expected,name,type==='Int'?v:Boolean(v)]);
}
module.exports={layout,validate,decode};
