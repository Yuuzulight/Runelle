'use strict';
const {types}=require('node:util');
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const get=k=>Object.getOwnPropertyDescriptor(typed,k).get;
const faults=['Overflow','Division','Limit','Bounds','Capacity','Storage'];
function check(ok) { if (!ok) throw Error('Invalid text result'); }

// 80-byte Text1 record. Faults replace the length and clear every lane.
function encode(answer) {
  const {spent,value,fault}=answer;
  check(Number.isInteger(spent) && spent>=0 && spent<=10000);
  const b=Buffer.alloc(80);
  b.writeBigUInt64LE(BigInt(spent),8);
  if (fault!==undefined) {
    check(value===undefined && faults.includes(fault) && (fault==='Limit'||spent>=3));
    b.writeUInt32LE(0x80000000+faults.indexOf(fault));
  } else {
    check(typeof value==='string' && value.length<=64 && Buffer.from(value).toString()===value);
    const n=Buffer.byteLength(value);
    check(n<=64 && spent>n);
    b.writeUInt32LE(n);
    b.write(value,16);
  }
  return b;
}

function decode(bytes,type,fuel) {
  check(type==='String' && Number.isInteger(fuel) && fuel>=0 && fuel<=10000);
  check(types.isUint8Array(bytes) && get('length').call(bytes)===80 &&
    !types.isSharedArrayBuffer(get('buffer').call(bytes)));
  const copy=new Uint8Array(80);
  copy.set(bytes);
  const view=new DataView(copy.buffer),word=view.getBigUint64(0,true),ticks=view.getBigUint64(8,true);
  check(ticks<=BigInt(fuel) && (ticks>0n||fuel===0));
  const spent=Number(ticks);
  if (word>64n) {
    check(word>=2147483648n && word<=2147483653n && copy.subarray(16).every(x=>x===0));
    const fault=faults[Number(word-2147483648n)];
    check(fault==='Limit'||spent>=3);
    return {fault,spent};
  }
  const end=16+Number(word);
  check(ticks>word && copy.subarray(end).every(x=>x===0));
  const value=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(copy.subarray(16,end));
  return {value,spent};
}
module.exports={encode,decode};
