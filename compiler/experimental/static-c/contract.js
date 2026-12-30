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
const binding=defineFfiContract(JSON.parse(permit));
function requireTrue(ok,code) { if (!ok) throw Error(code); }
function authorize(ticket,triple) {
  requireTrue(triple===target,'Target');
  // Primitive equality rejects extras, coercion, accessors and alternate serializations.
  requireTrue(ticket===permit,'Denied');
  const {abi,params,returns,stackBytes,variadic}=binding.abiPlan;
  const r=returns.layout;
  requireTrue(abi==='SysV-AMD64' && !variadic && stackBytes===0 &&
    params.length===2 && params.every(({layout:l,location:p},i)=>
      l.name==='Int32' && l.size===4 && l.align===4 && l.signed && p.mode==='register' &&
      p.registers.length===1 && p.registers[0]===['rdi','rsi'][i]) &&
    r.size===8 && r.align===4 && r.fields.length===2 &&
    r.fields.every((f,i)=>f.name===result.fields[i].name && f.type==='Int32' && f.offset===4*i) &&
    returns.passing.mode==='register' && returns.passing.registers.join()==='rax','ABI');
}
const int=n=>Number.isInteger(n) && (n|0)===n;
function plan(source,ticket,triple) {
  authorize(ticket,triple);
  requireTrue(typeof source==='string' && source.length<=128,'Source');
  const ir=lower(source);
  verify(ir);
  const [op,t,,args]=ir[0][2];
  requireTrue(ir.length===1 && op==='div' && t==='Int' &&
    args.every(([k,type,v])=>k==='const' && type==='Int' && int(v)),'Shape');
  return Object.freeze(args.map(a=>a[2]));
}
function decode(status,value) {
  requireTrue(int(value) && int(status) && status>=0 && status<=2 && (!status || !value),'Protocol');
  return status?{fault:status===1?'Overflow':'Division'}:{value};
}
function reference(x,y) {
  requireTrue(int(x) && int(y),'Range');
  // BigInt avoids both JS 32-bit coercion and C's overflowing signed division.
  const r=invokeFfiContract(binding,[x,y],(a,b)=>{
    const q=b===0?0n:BigInt(a)/BigInt(b);
    const status=b===0?2:q>2147483647n?1:0;
    return marshalStruct(result,{status,value:status?0:Number(q)},target);
  });
  requireTrue(r.ok && r.bytesMarshaled===16,'ABI');
  return decode(r.value.status,r.value.value);
}
module.exports=Object.freeze({target,permit,plan,authorize,reference,decode});
