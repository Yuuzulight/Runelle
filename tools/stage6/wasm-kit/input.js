'use strict';
// This host grants read access only to a private, bounded snapshot. A
// different program requires separate review before admission here.
const {types}=require('node:util');
const {createHash}=require('node:crypto');
const weightedDigest='f19cf01522a9cdca2b18f8ecbee9dca6bbe4563ad8628c3499313e0d924354cc';
const prefixDigest='a2820a93b00ed36e6fa54d6ba0369bb2fcfed608999e9f77769849b162b61f50';
const grants=new WeakMap();
const typed=Object.getPrototypeOf(BigInt64Array.prototype);
const len=Object.getOwnPropertyDescriptor(typed,'length').get;
const buffer=Object.getOwnPropertyDescriptor(typed,'buffer').get;
function grantInput(view) {
  if (!types.isBigInt64Array(view) || len.call(view)>4096 ||
      types.isSharedArrayBuffer(buffer.call(view)))
    throw new TypeError('Expected up to 4096 private signed i64 inputs');
  const token=Object.freeze(Object.create(null));
  grants.set(token,new BigInt64Array(view));
  return token;
}
function snapshot(token) {
  const data=grants.get(token);
  if (!data) throw new Error('Missing input grant');
  return data;
}
// Private to these two entry points. Callers cannot select a digest,
// provide an import implementation or obtain the instance.
function openInput(bytes,data,size,digest) {
  if (!types.isUint8Array(bytes) || len.call(bytes)!==size)
    throw new TypeError('Unexpected module size');
  const copy=new Uint8Array(bytes);
  if (createHash('sha256').update(copy).digest('hex')!==digest)
    throw new Error('Unexpected module digest');
  const mod=new WebAssembly.Module(copy);
  let calls=0;
  const input_at=i=>{
    if (i!==BigInt(calls) || calls>=data.length)
      throw new RangeError('Input grant exceeded');
    return data[calls++];
  };
  const instance=new WebAssembly.Instance(mod,{runelle:{input_at}});
  function finish() {
    if (calls!==data.length) throw new Error('Incomplete reads');
  }
  return {api:instance.exports,finish};
}
function weightedSum(bytes,token) {
  const data=snapshot(token);
  const {api,finish}=openInput(bytes,data,480,weightedDigest);
  const result=api.weighted_sum(BigInt(data.length));
  finish();
  return result;
}

const resizable=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable').get;
const detached=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'detached').get;
function prefixSums(bytes,token,out) {
  const data=snapshot(token);
  if (!types.isBigInt64Array(out) || len.call(out)!==data.length ||
      types.isSharedArrayBuffer(buffer.call(out)) || resizable.call(buffer.call(out)) ||
      detached.call(buffer.call(out)))
    throw new TypeError('Expected exact fixed private BigInt64Array output');
  const {api,finish}=openInput(bytes,data,2381,prefixDigest);
  const staged=new BigInt64Array(data.length);
  let total=0n;
  for (let start=0; start<data.length; start+=126) {
    const n=Math.min(126,data.length-start);
    const h=api.arena_alloc(BigInt(n));
    if (!h) throw new Error('Arena exhausted');
    try {
      const carry=api.prefix_block(h,BigInt(start),total);
      for (let i=0; i<n; i++) {
        // Compare before narrowing. BigInt supplies an exact, nonwrapping oracle.
        total+=data[start+i];
        const value=api.arena_load(h,BigInt(i));
        if (value!==total) throw new Error('Prefix mismatch');
        staged[start+i]=value;
      }
      if (carry!==total) throw new Error('Carry mismatch');
    } finally {
      api.arena_release(h);
    }
  }
  finish();
  typed.set.call(out,staged);
}
module.exports={grantInput,weightedSum,prefixSums};
