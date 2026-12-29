'use strict';
const {payloads,taggedMono}=require('./form-ir');
const {copy,orderedRoutines}=require('./form-layout');
const {parse}=require('../../runelle/pure');
const scalar=t=>t==='Bool'||t==='Int';
function check(ok) { if (!ok) throw Error('Invalid payload layout'); }

// Independently derive the byte spans from the parser's declaration indices.
function checkPlan(source,plan,tagged) {
  check(typeof plan==='string' && plan.length<=65536);
  const p=parse(source),rows=[],calls=[],forms=new Map();
  check((tagged || (!p.hasGenerics && !p.hasTraits)) && p.data.size<=16);
  let used=false;
  for (const [owner,d] of p.data) {
    const fields=[];
    check(d.members.size>=1 && d.members.size<=4);
    if (d.kind==='struct') {
      check(d.members.size<=3);
      for (const [key,m] of d.members) {
        check(scalar(m.type));
        fields.push([key,m.type,4*m.index,4]);
      }
      forms.set(owner,4*d.members.size);
    } else {
      check(d.kind==='enum');
      for (const [key,{type,index}] of d.members) {
        const width=type===undefined?0:scalar(type)?4:forms.get(type);
        check(width>=0 && 4+width<=16);
        if (forms.has(type)) used=true;
        fields.push([key,index,type??null,width?4:null,width]);
      }
    }
    rows.push([owner,fields]);
  }
  check(tagged?forms.size<p.data.size:used);
  for (const f of orderedRoutines(p)) {
    const slots=[];
    for (const t of f.types.slice().reverse()) slots.unshift([t,16*(slots.length+1)]);
    calls.push([slots,f.body.type]);
  }
  calls.push([[],p.root.type]);
  check(plan===JSON.stringify(['PayloadSlots1',rows,calls]));
}

function build(source,wire,tagged) {
  (tagged?taggedMono:payloads).prepare(source,wire);
  const [,defs,fns]=JSON.parse(wire),forms=new Map(),sums=new Map();
  const rows=defs.map(([owner,members,kind])=>{
    if (kind==='struct') {
      const fields=members.map(([name,t],i)=>[name,t,4*i,4]);
      forms.set(owner,fields);
      return [owner,fields];
    }
    const tags=members.map(([name,t],i)=>[name,i,t,t?4:null,t?4*(forms.get(t)?.length??1):0]);
    sums.set(owner,tags);
    return [owner,tags];
  });
  const calls=fns.map(([params,t])=>[params.map((p,i)=>[p,16*(params.length-i)]),t]);
  const plan=JSON.stringify(['PayloadSlots1',rows,calls]);
  checkPlan(source,plan,tagged);

  // Test codec only. A form argument is [nominal name, ordered values].
  function encode(owner,key,...args) {
    const row=sums.get(owner)?.find(r=>r[0]===key);
    check(row && args.length===Number(row[2]!==null));
    const [,tag,t,start]=row;
    const bytes=new Uint8Array(16),view=new DataView(bytes.buffer);
    view.setUint32(0,tag,true);
    function write(type,value,offset) {
      check(type==='Bool'?typeof value==='boolean':type==='Int' && Number.isInteger(value) && (value|0)===value);
      view.setInt32(offset,Number(value),true);
    }
    const v=args[0];
    if (forms.has(t)) {
      const fields=forms.get(t);
      check(Array.isArray(v) && v.length===2 && v[0]===t);
      const values=v[1];
      check(Array.isArray(values) && values.length===fields.length);
      fields.forEach(([,type,at],i)=>write(type,values[i],start+at));
    } else if (t) write(t,v,start);
    return bytes;
  }
  return Object.freeze({plan,encode});
}

function decode(source,expected,actual,bytes) {
  const p=parse(source),d=p.data.get(expected);
  check(expected===actual && d?.kind==='enum' && d.members.size<=4);
  const b=Buffer.from(copy(bytes)),tag=b.readUInt32LE();
  check(tag<d.members.size);
  const [key,{type}]=Array.from(d.members)[tag],out=[expected,key];
  let cursor=4;
  function read(t) {
    check(scalar(t) && cursor<=12);
    const v=b.readInt32LE(cursor);
    cursor+=4;
    check(t==='Int'||v===0||v===1);
    return t==='Int'?v:Boolean(v);
  }
  if (type!==undefined) {
    if (scalar(type)) out.push(read(type));
    else {
      const child=p.data.get(type);
      check(child?.kind==='struct' && child.members.size>=1 && child.members.size<=3);
      const fields=Array.from(child.members.values(),m=>read(m.type));
      out.push(Object.freeze([type,Object.freeze(fields)]));
    }
  }
  check(b.subarray(cursor).every(x=>x===0));
  return Object.freeze(out);
}
module.exports={
  layout:(s,w)=>build(s,w,false),validate:(s,p)=>checkPlan(s,p,false),decode,
  taggedLayout:(s,w)=>build(s,w,true),validateTagged:(s,p)=>checkPlan(s,p,true)
};
