'use strict';
const {collections}=require('./form-ir');
const {copy,result}=require('./form-layout');
const {parse}=require('../../runelle/pure');
function check(ok) { if (!ok) throw Error('Invalid collection layout'); }

// Reconstruct all accessible element displacements from the original AST.
function validate(source,plan) {
  check(typeof plan==='string' && plan.length<=65536);
  const p=parse(source),rows=[],calls=[];
  check(!p.hasGenerics && !p.hasTraits && p.data.size>=1 && p.data.size<=16);
  for (const [owner,d] of p.data) {
    check(d.kind==='collection' && (d.element==='Int'||d.element==='Bool'));
    check(d.capacity>=1 && d.capacity<=3);
    const offsets=[];
    for (let end=4;end<=4*d.capacity;end+=4) offsets.push(end);
    rows.push([owner,[d.element,d.capacity,0,offsets]]);
  }
  for (const f of p.functions.values()) {
    const slots=[];
    for (const t of f.types.slice().reverse()) slots.unshift([t,16*(slots.length+1)]);
    calls.push([slots,f.body.type]);
  }
  calls.push([[],p.root.type]);
  check(plan===JSON.stringify(['CollectionSlots1',rows,calls]));
}

function layout(source,wire) {
  collections.prepare(source,wire);
  const [,defs,fns]=JSON.parse(wire);
  const rows=defs.map(([owner,t,n])=>[owner,[t,n,0,[4,8,12].slice(0,n)]]);
  const calls=fns.map(([params,t])=>[params.map((p,i)=>[p,16*(params.length-i)]),t]);
  const plan=JSON.stringify(['CollectionSlots1',rows,calls]);
  validate(source,plan);
  const table=new Map(rows);
  // Test-only codec. Never pass bytes or a collection address to native code.
  function encode(owner,...items) {
    check(table.has(owner));
    const [type,capacity,start,offsets]=table.get(owner);
    check(items.length<=capacity);
    const bytes=new Uint8Array(16),view=new DataView(bytes.buffer);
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
  check(expected===actual && d?.kind==='collection' && d.capacity<=3 &&
    (d.element==='Int'||d.element==='Bool'));
  const b=Buffer.from(copy(bytes)),length=b.readUInt32LE();
  check(length<=d.capacity);
  const items=[];
  for (let i=1;i<=3;i++) {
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

// Keep the extra private fault words out of all earlier profiles.
function collectionResult(bytes,type,fuel) {
  const b=Buffer.from(copy(bytes)),n=b.readBigInt64LE();
  if (n<2147483651n || n>2147483653n) return result(b,type,fuel);
  const spent=b.readBigUInt64LE(8);
  check((type==='Bool'||type==='Int') && Number.isInteger(fuel) && fuel>=0 && fuel<=10000 &&
    spent>=3n && spent<=BigInt(fuel));
  return {fault:['Bounds','Capacity','Storage'][Number(n-2147483651n)],spent:Number(spent)};
}

// Only this profile may signal Limit with fuel left. An invalid count
// still visits the seed. A closed scalar root needs at least a projection,
// repeat, count, constructor and two fields (a parameter needs a caller).
function repeatResult(bytes,type,fuel) {
  const b=Buffer.from(copy(bytes)),spent=b.readBigUInt64LE(8);
  if (b.readBigInt64LE()===2147483650n && spent<fuel) {
    check((type==='Int'||type==='Bool') && Number.isInteger(fuel) && fuel<=10000 && spent>=6n);
    return {fault:'Limit',spent:Number(spent)};
  }
  return collectionResult(b,type,fuel);
}
module.exports={layout,validate,decode,collectionResult,repeatResult};
