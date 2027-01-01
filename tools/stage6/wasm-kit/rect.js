'use strict';
const {types} = require('node:util');
const {createHash} = require('node:crypto');
const typed = Object.getPrototypeOf(BigInt64Array.prototype);
const get = key=>Object.getOwnPropertyDescriptor(typed,key).get;
const lengthOf = get('length'), bufferOf = get('buffer');
const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable').get;
const detached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'detached').get;

// A private snapshot supplies both GPU transport rows and Wasm page data.
function rectangle(samples) {
  if (!types.isBigInt64Array(samples) || lengthOf.call(samples)>10)
    throw new TypeError('Expected up to ten i64 samples');
  const buf = bufferOf.call(samples);
  if (types.isSharedArrayBuffer(buf) || resizable.call(buf) || detached.call(buf))
    throw new TypeError('Expected fixed private storage');
  const n = BigInt(lengthOf.call(samples));
  const words = new BigInt64Array(10);
  words.set(samples);
  function pack(start,rows,cols,pitch) {
    // Validate before JS can narrow out-of-range BigInts to i64.
    if ([start,rows,cols,pitch].some(x=>typeof x!=='bigint') ||
        start<0n || start>=n || rows<1n || rows>10n ||
        cols<1n || pitch<cols || pitch>10n || start+(rows-1n)*pitch+cols>n)
      throw new RangeError('Invalid rectangle');
    return BigInt64Array.of(...words,start,rows,cols,pitch);
  }
  function bind(bytes) {
    if (!types.isUint8Array(bytes) || lengthOf.call(bytes)!==981)
      throw new TypeError('Expected rect_sum module');
    const copy = new Uint8Array(bytes);
    if (createHash('sha256').update(copy).digest('hex')!=='249daa53809d92747fa756d50a73e7cda87c0ddbd75ccdc469fb5be8f1fe8661')
      throw new Error('Unexpected rect_sum hash');
    const {memory,rect_sum} = new WebAssembly.Instance(new WebAssembly.Module(copy)).exports;
    const page = new DataView(memory.buffer);
    words.forEach((x,i)=>page.setBigInt64(8*i,x,true));
    return (...shape)=>rect_sum(...pack(...shape));
  }
  return {pack,bind};
}
module.exports = {rectangle};
