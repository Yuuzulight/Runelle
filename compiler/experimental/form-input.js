'use strict';
const {types}=require('node:util');
const {Fault}=require('../../runelle/check');
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const get=k=>Object.getOwnPropertyDescriptor(typed,k).get;
const size=get('length'),storage=get('buffer');
const valid=b=>types.isUint8Array(b) && !types.isSharedArrayBuffer(storage.call(b));

// Private transport. Missing input fails before the first visit.
function encode(input) {
  if (input===undefined) throw new Fault('MissingInput');
  if (!valid(input)) throw new Fault('InputType');
  const n=size.call(input);
  if (n>256) throw new Fault('InputLimit');
  const frame=new Uint8Array(264),view=new DataView(frame.buffer);
  view.setUint32(0,1,true);
  view.setUint32(4,n,true);
  try { frame.set(input,8); } catch { throw new Fault('InputType'); }
  return frame;
}

// Copy before inspecting. Only an immutable logical slice escapes.
function decode(frame) {
  function check(ok) { if (!ok) throw Error('Invalid input frame'); }
  check(valid(frame) && size.call(frame)===264);
  const b=Buffer.alloc(264);
  b.set(frame);
  const length=b.readUInt32LE(4);
  check(b.readUInt32LE()===1 && length<=256);
  for (let i=8+length;i<b.length;i++) check(b[i]===0);
  return Object.freeze(Array.from(b.subarray(8,8+length)));
}
module.exports={encode,decode};
