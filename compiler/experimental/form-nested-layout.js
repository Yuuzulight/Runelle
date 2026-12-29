'use strict';
const {nested,nestedMono}=require('./form-ir');
const {copy,orderedRoutines}=require('./form-layout');
const {parse}=require('../../runelle/pure');
function check(ok) { if (!ok) throw Error('Invalid nested layout'); }

// Walk the source declarations independently. Enumerate scalar leaves in
// declaration order, including both occurrences of a repeated child type.
function checkPlan(source,plan,mixed) {
  check(typeof plan==='string' && plan.length<=65536);
  const p=parse(source),rows=[],calls=[];
  check((mixed || (!p.hasGenerics && !p.hasTraits && p.data.size>0)) && p.data.size<=16);
  for (const [name,d] of p.data) {
    check(d.kind==='struct' && d.members.size>0);
    const row=[];
    let cursor=0;
    for (const [key,m] of d.members) {
      const child=p.data.get(m.type);
      const leaves=child?Array.from(child.members.values(),x=>x.type):[m.type];
      check(leaves.length && leaves.every(t=>t==='Int'||t==='Bool'));
      row.push([key,m.type,cursor,4*leaves.length]);
      cursor+=4*leaves.length;
      check(cursor<=16);
    }
    rows.push([name,row]);
  }
  for (const f of orderedRoutines(p)) {
    const slots=[];
    for (const t of f.types.slice().reverse()) slots.unshift([t,16*(slots.length+1)]);
    calls.push([slots,f.body.type]);
  }
  calls.push([[],p.root.type]);
  check(plan===JSON.stringify(['NestedSlots1',rows,calls]));
}

function build(source,wire,mixed) {
  (mixed?nestedMono:nested).prepare(source,wire);
  const [,defs,fns]=JSON.parse(wire);
  const sizes=new Map([['Int',4],['Bool',4]]),rows=new Map();
  for (const [type,members] of defs) {
    let end=0;
    rows.set(type,members.map(([key,t])=>{
      const width=sizes.get(t);
      end+=width;
      return [key,t,end-width,width];
    }));
    sizes.set(type,end);
  }
  const calls=fns.map(([params,t])=>[params.map((p,i)=>[p,16*(params.length-i)]),t]);
  const plan=JSON.stringify(['NestedSlots1',[...rows],calls]);
  checkPlan(source,plan,mixed);

  // Test codec only. Nested values carry a static type at each boundary.
  function encode(type,value) {
    const b=new Uint8Array(16),view=new DataView(b.buffer);
    function put(t,v,at) {
      const row=rows.get(t);
      if (row) {
        check(Array.isArray(v) && v.length===2 && v[0]===t);
        const fields=v[1];
        check(Array.isArray(fields) && fields.length===row.length);
        row.forEach(([,child,start],i)=>put(child,fields[i],at+start));
      } else {
        check(t==='Bool'?typeof v==='boolean':t==='Int' && Number.isInteger(v) && (v|0)===v);
        view.setInt32(at,Number(v),true);
      }
    }
    put(type,value,0);
    return b;
  }
  return Object.freeze({plan,encode});
}

function decode(source,expected,actual,bytes) {
  check(expected===actual);
  const b=copy(bytes),p=parse(source);
  let i=0;
  function read(t,depth) {
    if (t==='Int'||t==='Bool') {
      check(i<=12);
      const v=b[i]|b[i+1]<<8|b[i+2]<<16|b[i+3]<<24;
      i+=4;
      if (t==='Int') return v;
      check(v===0||v===1);
      return Boolean(v);
    }
    const d=p.data.get(t);
    check(depth<2 && d?.kind==='struct' && d.members.size>0 && d.members.size<=4);
    return Object.freeze([t,Object.freeze(Array.from(d.members.values(),m=>read(m.type,depth+1)))]);
  }
  const value=read(expected,0);
  while (i<16) check(b[i++]===0);
  return value;
}
module.exports={
  layout:(s,w)=>build(s,w,false),validate:(s,p)=>checkPlan(s,p,false),decode,
  composedLayout:(s,w)=>build(s,w,true),validateComposed:(s,p)=>checkPlan(s,p,true)
};
