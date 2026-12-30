'use strict';
const {defineFfiContract,invokeFfiContract,marshalStruct}=require('../../../runelle/abi');
const {lower,verify}=require('../../scalar');
const {target}=require('./contract');
const min=-2147483648,max=2147483647;
const assert=require('node:assert/strict');
const fields=names=>names.map(name=>({name,type:'Int32'}));
const input={kind:'struct',name:'OffsetInput',fields:fields(['base','count','stride'])};
const result={kind:'struct',name:'RunelleStatusResult',fields:fields(['status','value'])};
const symbol='runelle_demo_offset';
const ticket=JSON.stringify({version:1,target,name:symbol,
  params:[{name:'x',type:input,direction:'in'}],returns:result,variadic:false,maxCallBytes:20});
const binding=defineFfiContract(JSON.parse(ticket));
function authorizeOffset(spec,arch) {
  assert.equal(arch,target,'Target');
  assert.equal(spec,ticket,'Signature');
  const p=binding.abiPlan;
  assert.deepEqual([p.target,p.abi,p.name,p.variadic,p.stackBytes,p.params.length],
    [target,'SysV-AMD64',symbol,false,0,1]);
  for (const [layout,pass,type,regs] of [
    [p.params[0].layout,p.params[0].location,input,['rdi','rsi']],
    [p.returns.layout,p.returns.passing,result,['rax']]]) {
    assert.equal(pass.mode,'register');
    assert.deepEqual(pass.registers,regs);
    assert.deepEqual([layout.size,layout.align],[4*type.fields.length,4]);
    assert.deepEqual(layout.fields.map(f=>[f.name,f.type,f.offset]),
      type.fields.map((f,i)=>[f.name,f.type,4*i]));
  }
}
const int=n=>Number.isInteger(n) && n>=min && n<=max;
function selectOffset(source) {
  assert(typeof source==='string' && source.length<=128,'Source');
  const ir=lower(source);
  verify(ir);
  const [[params,type,[op,,,[a,b]]]]=ir;
  assert(ir.length===1 && !params.length && type==='Int' && op==='add' && b[0]==='mul','Shape');
  const args=[a,...b[3]];
  assert(args.length===3 && args.every(([k,t,v])=>k==='const' && t==='Int' && int(v)),'Shape');
  return Object.freeze(args.map(x=>x[2]));
}
function decode(status,value) {
  assert(int(value) && (status===0 || (status===1 && value===0)),'Protocol');
  return status?{fault:'Overflow'}:{value};
}
function reference(base,count,stride) {
  assert([base,count,stride].every(int),'Range');
  const r=invokeFfiContract(binding,[{base,count,stride}],({bytes})=>{
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const [x,y,z]=[0,4,8].map(i=>view.getInt32(i,true));
    assert.deepEqual([x,y,z],[base,count,stride]);
    const product=BigInt(y)*BigInt(z),sum=BigInt(x)+product;
    const fault=product<min || product>max || sum<min || sum>max;
    return marshalStruct(result,{status:Number(fault),value:fault?0:Number(sum)},target);
  });
  assert(r.ok && r.bytesMarshaled===20,'ABI');
  return decode(r.value.status,r.value.value);
}
const limits=Object.freeze([0,1,2,3,4,5,6,10000]);
function corpus(example) {
  const {oracle}=require('./corpus');
  const sources=[example,...[[0,0,min],[-9,-7,3],[5,-3,-7],[max,min,1],
    [min,max,1],[0,min,1],[0,1,max],[max,1,1],[min,-1,1],
    [-1,min,-1],[-1,65536,32768],[max,min,2],[0,max,max]]
    .map(([x,y,z])=>'program return add('+x+',mul('+y+','+z+'))')];
  const args=sources.map(selectOffset);
  const expected=args.flatMap((row,i)=>{
    const full=reference(...row);
    return limits.map(fuel=>{
      const result=fuel<5?{fault:'Limit'}:full;
      assert.deepEqual(oracle(sources[i],fuel,false),result);
      return {result,spent:Math.min(5,fuel),calls:Number(fuel>=5)};
    });
  });
  return {args,expected,payload:JSON.stringify({sources,limits})};
}
module.exports={authorizeOffset,ticket,symbol,selectOffset,reference,decode,limits,corpus};
