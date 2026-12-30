'use strict';
const assert=require('node:assert/strict');
const {parse,evaluate,run,runResult}=require('../../../runelle/pure');
const {detach}=require('../../../runelle/result');
const {defineFfiContract,invokeFfiContract}=require('../../../runelle/abi');
const {source,rows}=require('./pair-data');
const {symbol}=require('./pair-caller');
const {target}=require('./contract');
const result={kind:'struct',name:'DivParts',fields:[
  {name:'quotient',type:'Int32'},{name:'remainder',type:'Int16'},{name:'status',type:'UInt16'}]};
const ticket=JSON.stringify({version:1,target,name:symbol,variadic:false,maxCallBytes:14,
  params:[{name:'x',type:'Int32',direction:'in'},{name:'y',type:'Int16',direction:'in'}],
  returns:result});
const contract=defineFfiContract(JSON.parse(ticket));
function authorize(spec) {
  assert.equal(spec,ticket,'Signature');
  const p=contract.abiPlan,r=p.returns.layout;
  assert.deepEqual([p.abi,p.target,p.stackBytes,p.variadic],['SysV-AMD64',target,0,false]);
  assert.deepEqual(p.params.map(a=>[a.layout.name,a.location.mode,...a.location.registers]),
    [['Int32','register','rdi'],['Int16','register','rsi']]);
  assert.deepEqual([r.size,r.align,p.returns.passing.mode,...p.returns.passing.registers],[8,4,'register','rax']);
  assert.deepEqual(r.fields.map(f=>[f.name,f.type,f.offset]),
    [['quotient','Int32',0],['remainder','Int16',4],['status','UInt16',6]]);
}
function range(x,y) {
  assert(Number.isInteger(x) && (x|0)===x && Number.isInteger(y) && y>=-32768 && y<=32767,'Range');
}
function select(s,x,y) {
  range(x,y);
  assert(rows.some(([a,b])=>a===x && b===y) && s===source(x,y),'Source');
  const unit=parse(s);
  const split=unit.root.args[0];
  assert.equal(split.type,'Parts');
  assert.equal(split.fn,unit.functions.get('split'));
  assert.deepEqual(split.args.map(n=>[n.kind,n.type,n.value]),[['const','Int',x],['const','Int',y]]);
  assert.deepEqual([...unit.data.get('Parts').members],
    [['quotient',{index:0,type:'Int'}],['remainder',{index:1,type:'Int'}]]);
  return unit;
}
function expected(x,y) {
  range(x,y);
  if(!y) return 2n<<48n;
  if(x===-2147483648 && y===-1) return 1n<<48n;
  const a=BigInt(x),b=BigInt(y);
  return BigInt.asUintN(32,a/b)|(BigInt.asUintN(16,a%b)<<32n);
}
// Only an immutable 64-bit value can enter. Use the existing checked wire
// codec on both hosts. Windows register placement is checked separately.
function transfer(s,x,y,word) {
  const unit=select(s,x,y);
  authorize(ticket);
  assert(typeof word==='bigint' && word>=0n && word<1n<<64n,'Protocol');
  const decoded=invokeFfiContract(contract,[x,y],(a,b)=>{
    assert.deepEqual([a,b],[x,y]);
    const wire=Buffer.alloc(8);
    wire.writeBigUInt64LE(word);
    return wire;
  });
  assert(decoded.ok && decoded.bytesMarshaled===14,'ABI');
  const {quotient:q,remainder:r,status}=decoded.value;
  assert(word===expected(x,y),'Protocol');
  if(status) {
    assert((status===1 || status===2) && q===0 && r===0,'Protocol');
    return Object.freeze({fault:status===1?'Overflow':'Division'});
  }
  assert(BigInt(q)*BigInt(y)+BigInt(r)===BigInt(x) && Math.abs(r)<Math.abs(y) &&
    (!r || Math.sign(r)===Math.sign(x)),'Protocol');
  const record=Object.freeze({tag:undefined,fields:Object.freeze([q,r])});
  const parts=detach(unit.data,'Parts',()=>record);
  return Object.freeze({parts,value:evaluate(unit.root.fn.body,[record])});
}
function check(x,y,word) {
  const s=source(x,y),actual=transfer(s,x,y,word);
  const root=s.replace('total(split('+x+','+y+'))','split('+x+','+y+')');
  if(actual.fault) {
    for(const action of [()=>run(s),()=>runResult(root,undefined,'Parts')])
      assert.throws(action,e=>e.detail?.code===actual.fault);
  } else {
    assert.deepEqual(actual.parts,runResult(root,undefined,'Parts'));
    assert.equal(actual.value,run(s));
  }
  return actual;
}
module.exports={ticket,authorize,select,expected,transfer,check};
