'use strict';
const assert=require('node:assert/strict');
const {types}=require('node:util');
const {parse,run,runResult,evaluate}=require('../../../runelle/pure');
const {detach}=require('../../../runelle/result');
const {unmarshalStruct}=require('../../../runelle/abi');
const {ticket,expected}=require('./pair');
const {source}=require('./pair-data');
const spec=JSON.parse(ticket);

function input(x,y) {
  assert(Number.isInteger(x) && (x|0)===x && !Object.is(x,-0) &&
    Number.isInteger(y) && y>=-32768 && y<=32767 && !Object.is(y,-0),'Range');
  const bytes=Buffer.alloc(6);
  bytes.writeInt32LE(x);
  bytes.writeInt16LE(y,4);
  return bytes;
}
function snapshot(bytes) {
  assert(types.isUint8Array(bytes),'Frame');
  const proto=Object.getPrototypeOf(Uint8Array.prototype);
  const get=k=>Object.getOwnPropertyDescriptor(proto,k).get.call(bytes);
  assert(get('length')===8 && !types.isSharedArrayBuffer(get('buffer')),'Frame');
  const owned=Buffer.alloc(8);
  owned.set(bytes);
  return owned;
}
function decode(x,y,bytes) {
  input(x,y);
  const owned=snapshot(bytes);
  const {quotient:q,remainder:r,status}=unmarshalStruct(spec.returns,owned,spec.target);
  assert(status<=2 && (status===0 || (q===0 && r===0)),'Protocol');
  assert.equal(owned.readBigUInt64LE(),expected(x,y),'Mismatch');
  if(status) return Object.freeze({fault:status===1?'Overflow':'Division'});
  assert(y && BigInt(q)*BigInt(y)+BigInt(r)===BigInt(x) &&
    Math.abs(r)<Math.abs(y) && (!r || Math.sign(r)===Math.sign(x)),'Invariant');
  const unit=parse(source(x,y));
  const record=Object.freeze({tag:undefined,fields:Object.freeze([q,r])});
  return Object.freeze({parts:detach(unit.data,'Parts',()=>record),
    value:evaluate(unit.root.fn.body,[record])});
}
function check(x,y,bytes) {
  const result=decode(x,y,bytes),s=source(x,y);
  const split=s.replace('total(split('+x+','+y+'))','split('+x+','+y+')');
  if(result.fault) {
    for(const action of [()=>run(s),()=>runResult(split,undefined,'Parts')])
      assert.throws(action,e=>e.detail?.code===result.fault);
  } else {
    assert.deepEqual(result.parts,runResult(split,undefined,'Parts'));
    assert.equal(result.value,run(s));
  }
  return result;
}
module.exports={input,decode,check};
