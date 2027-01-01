'use strict';
// This host grants read access only to a private, bounded snapshot. A
// different program requires separate review before admission here.
const {types}=require('node:util');
const {createHash}=require('node:crypto');
const digest='f19cf01522a9cdca2b18f8ecbee9dca6bbe4563ad8628c3499313e0d924354cc';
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
function weightedSum(bytes,token) {
  const data=grants.get(token);
  if (!data) throw new Error('Missing input grant');
  if (!types.isUint8Array(bytes) || len.call(bytes)!==480)
    throw new TypeError('Expected weighted_sum module');
  const copy=new Uint8Array(bytes);
  if (createHash('sha256').update(copy).digest('hex')!==digest)
    throw new Error('Unexpected module digest');
  const mod=new WebAssembly.Module(copy);
  let calls=0;
  const input_at=i=>{
    if (typeof i!=='bigint' || i<0n || i>=BigInt(data.length) || calls>=data.length)
      throw new RangeError('Input grant exceeded');
    calls++;
    return data[Number(i)];
  };
  const instance=new WebAssembly.Instance(mod,{runelle:{input_at}});
  const result=instance.exports.weighted_sum(BigInt(data.length));
  if (calls!==data.length) throw new Error('Incomplete reads');
  return result;
}
module.exports={grantInput,weightedSum};
