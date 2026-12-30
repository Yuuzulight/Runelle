'use strict';
// Private data checks only. No implementation, symbol or compiler is supplied by the caller.
const {defineFfiContract,invokeFfiContract,marshalStruct}=require('../../../runelle/abi');
const {lower,verify}=require('../../scalar');
const target='x86_64-unknown-linux-gnu';
const result={kind:'struct',name:'RunelleStatusResult',fields:[
  {name:'status',type:'Int32'},{name:'value',type:'Int32'}]};
const permit=JSON.stringify({version:1,target,name:'runelle_demo_div',
  params:['x','y'].map(name=>({name,type:'Int32',direction:'in'})),
  returns:result,variadic:false,maxCallBytes:16});
const boolPermit=JSON.stringify({version:1,target,name:'runelle_demo_not',
  params:[{name:'flag',type:'Bool',direction:'in'}],
  returns:'Bool',variadic:false,maxCallBytes:2});
// Private closed table. Only exact primitive descriptors can select an entry.
// The descriptor is a type/identity check, never a grant supplied by source.
const table=[entry(permit,'div','Int',2),entry(boolPermit,'not','Bool',1)];
function entry(ticket,op,type,arity) {
  return Object.freeze({ticket,op,type,arity,binding:defineFfiContract(JSON.parse(ticket))});
}
Object.freeze(table);
const boolLayout=l=>l.kind==='bool' && l.name==='Bool' && l.size===1 && l.align===1 && !l.signed;
function requireTrue(ok,code) { if (!ok) throw Error(code); }
function lookup(ticket,triple) {
  requireTrue(triple===target,'Target');
  const row=table.find(e=>ticket===e.ticket);
  requireTrue(row,'Denied');
  const {abi,params,returns,stackBytes,variadic,name,target:arch}=row.binding.abiPlan;
  const r=returns.layout;
  requireTrue(arch===target && name===row.binding.name && abi==='SysV-AMD64' &&
    !variadic && stackBytes===0 && params.length===row.arity &&
    params.every(({layout:l,location:p},i)=>p.mode==='register' &&
      p.registers.length===1 && p.registers[0]===['rdi','rsi'][i] &&
      (row.type==='Bool'?boolLayout(l):l.name==='Int32' && l.size===4 && l.align===4 && l.signed)) &&
    returns.passing.mode==='register' && returns.passing.registers.join()==='rax','ABI');
  requireTrue(row.type==='Bool'?boolLayout(r):
    r.size===8 && r.align===4 && r.fields.length===2 &&
    r.fields.every((f,i)=>f.name===result.fields[i].name && f.type==='Int32' && f.offset===4*i),'ABI');
  return row;
}
function authorize(ticket,triple) { lookup(ticket,triple); }
const int=n=>Number.isInteger(n) && (n|0)===n;
function select(source,ticket,triple) {
  const row=lookup(ticket,triple);
  requireTrue(typeof source==='string' && source.length<=128,'Source');
  const ir=lower(source);
  verify(ir);
  const [op,t,,args]=ir[0][2];
  requireTrue(ir.length===1 && op===row.op && t===row.type && args.length===row.arity &&
    args.every(([k,type,v])=>k==='const' && type===t &&
      (t==='Bool'?v===0 || v===1:int(v))),'Shape');
  return Object.freeze({op,symbol:row.binding.name,visits:1+row.arity,
    args:Object.freeze(args.map(a=>t==='Bool'?Boolean(a[2]):a[2]))});
}
function plan(source,ticket,triple) {
  return select(source,ticket,triple).args;
}
function decodeBool(status,value) {
  requireTrue(status===0 && (value===0 || value===1),'Protocol');
  return {value:value===1};
}
function boolReference(flag) {
  requireTrue(typeof flag==='boolean','Range');
  const r=invokeFfiContract(table[1].binding,[flag],x=>!x);
  requireTrue(r.ok && r.bytesMarshaled===2 && typeof r.value==='boolean','ABI');
  return {value:r.value};
}
function decode(status,value) {
  requireTrue(int(value) && int(status) && status>=0 && status<=2 && (!status || !value),'Protocol');
  return status?{fault:status===1?'Overflow':'Division'}:{value};
}
function reference(x,y) {
  requireTrue(int(x) && int(y),'Range');
  // BigInt avoids both JS 32-bit coercion and C's overflowing signed division.
  const r=invokeFfiContract(table[0].binding,[x,y],(a,b)=>{
    const q=b===0?0n:BigInt(a)/BigInt(b);
    const status=b===0?2:q>2147483647n?1:0;
    return marshalStruct(result,{status,value:status?0:Number(q)},target);
  });
  requireTrue(r.ok && r.bytesMarshaled===16,'ABI');
  return decode(r.value.status,r.value.value);
}
// A closed profile is checked even for calls on unselected paths.
const profile=JSON.stringify([permit,boolPermit]);
function compose(source,grants,triple) {
  requireTrue(triple===target,'Target');
  requireTrue(grants===profile,'Denied');
  requireTrue(typeof source==='string' && source.length<=128,'Source');
  const ir=lower(source);
  verify(ir);
  requireTrue(ir.length===1 && !ir[0][0].length,'Shape');
  let slots=0,calls=0;
  function visit([op,type,value,children],expected) {
    const slot=slots++;
    requireTrue(slot<15 && type===expected && ['Int','Bool'].includes(type),'Shape');
    let symbol=null;
    if (op==='const') {
      requireTrue(!children.length && (type==='Int'?int(value):value===0 || value===1),'Shape');
    } else if (op==='if') {
      requireTrue(children.length===3,'Shape');
    } else {
      requireTrue(op==='not' || op==='div','Shape');
      const row=lookup(op==='not'?boolPermit:permit,triple);
      requireTrue(row.op===op && row.type===type && children.length===row.arity && ++calls<=8,'Shape');
      symbol=row.binding.name;
    }
    const args=children.map((child,i)=>visit(child,op==='if' && i===0?'Bool':type));
    return Object.freeze({slot,op,type,value,symbol,args:Object.freeze(args)});
  }
  const root=visit(ir[0][2],ir[0][1]);
  requireTrue(calls>0,'Shape');
  return root;
}
module.exports=Object.freeze({compose,profile,target,permit,boolPermit,select,plan,authorize,reference,decode,boolReference,decodeBool});
