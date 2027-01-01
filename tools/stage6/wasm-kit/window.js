'use strict';
const {createHash} = require('node:crypto');
const {types} = require('node:util');
const digest = '0dcb541c7b17f635d80f7dee689bfefddab0e68bab1bb8d78e3ee55edca05a15';
const typed = Object.getPrototypeOf(BigInt64Array.prototype);
const lengthOf = Object.getOwnPropertyDescriptor(typed,'length').get;
const bufferOf = Object.getOwnPropertyDescriptor(typed,'buffer').get;
const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable').get;
const detached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'detached').get;

// Capture one reviewed, import-free module and a private signal snapshot.
// Reuse the instance without exposing its mutable memory or raw exports.
function bindSignal(bytes,signal) {
  if (!types.isUint8Array(bytes) || lengthOf.call(bytes)!==777)
    throw new TypeError('Expected the window module');
  const snapshot = new Uint8Array(bytes);
  if (createHash('sha256').update(snapshot).digest('hex')!==digest)
    throw new Error('Unexpected window module hash');
  if (!types.isBigInt64Array(signal) || lengthOf.call(signal)>11)
    throw new TypeError('Expected up to eleven signed i64 samples');
  const buf = bufferOf.call(signal);
  if (types.isSharedArrayBuffer(buf) || resizable.call(buf) || detached.call(buf))
    throw new TypeError('Expected a fixed private signal');
  const width = BigInt(lengthOf.call(signal));
  const {memory,window_dot} = new WebAssembly.Instance(new WebAssembly.Module(snapshot)).exports;
  const data = new DataView(memory.buffer,0,11*8);
  const words = Array(11).fill(0n);
  for (let i=0;i<width;i++) {
    words[i]=signal[i];
    data.setBigInt64(8*i,words[i],true);
  }
  return function dot(left,right,n) {
    // Enforce the logical signal length before conversion to machine words.
    if (typeof left!=='bigint' || typeof right!=='bigint' || typeof n!=='bigint' ||
        n<0n || n>width || left<0n || right<0n || left>width-n || right>width-n)
      throw new RangeError('Invalid signal window');
    return window_dot(...words,left,right,n);
  };
}
module.exports = {bindSignal};
