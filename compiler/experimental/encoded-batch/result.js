'use strict';
// ER01. The writer accepts only verified IR results by construction.
// The reader checks both the record shape and the independently modeled call.
const {types,isDeepStrictEqual}=require('node:util');
const ir=require('./ir');
const model=require('./model');
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const size=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
const storage=Object.getOwnPropertyDescriptor(typed,'buffer').get;
function check(ok) { if (!ok) throw new RangeError('InvalidBatchResult'); }

function encode(outcome,cap,budget) {
  const bytes=new Uint8Array(128);
  const v=new DataView(bytes.buffer);
  v.setUint32(0,0x31305245,true);
  bytes[6]=cap;
  v.setUint16(8,budget,true);
  v.setUint16(10,outcome.spent,true);
  if (outcome.kind==='ScanLimit') {
    bytes[4]=2;
    bytes[12]=outcome.slot;
    bytes[13]=outcome.offset;
  } else {
    bytes[4]=1;
    bytes[5]=outcome.results.length;
    for (const [i,item] of outcome.results.entries()) {
      const pos=16+28*i;
      if (item.kind==='Absent') bytes[pos]=1;
      else if (item.kind==='Invalid') bytes[pos]=2;
      else {
        bytes[pos]=3;
        bytes[pos+1]=item.length;
        bytes[pos+2]=item.prefix.length;
        bytes.set(item.prefix,pos+4);
      }
    }
  }
  return bytes;
}

function decode(record,cap,budget) {
  check(types.isUint8Array(record) && size.call(record)===128 &&
    !types.isSharedArrayBuffer(storage.call(record)));
  const b=new Uint8Array(128);
  b.set(record);
  const zero=(start,end)=>{
    for (let j=start;j<end;j++) check(b[j]===0);
  };
  check(b[0]===69 && b[1]===82 && b[2]===48 && b[3]===49);
  const count=b[5],spent=b[10]+256*b[11];
  check(count<=4 && b[6]===cap && !b[7] && b[8]+256*b[9]===budget && spent<=budget);
  if (b[4]===2) {
    check(!count && spent===budget && b[12]<4 && b[13]<128 && b[13]<=spent);
    zero(14,128);
    return Object.freeze({kind:'ScanLimit',spent,slot:b[12],offset:b[13]});
  }
  check(b[4]===1);
  zero(12,16);
  const results=[];
  let cursor=16;
  while (results.length<count) {
    const tag=b[cursor],length=b[cursor+1],n=b[cursor+2];
    if (tag===3) {
      check(length<=96 && n===Math.min(length,cap) && !b[cursor+3]);
      const prefix=Object.freeze(Array.from(b.subarray(cursor+4,cursor+4+n)));
      zero(cursor+4+n,cursor+28);
      results.push(Object.freeze({kind:'Valid',length,prefix}));
    } else {
      check(tag===1 || tag===2);
      zero(cursor+1,cursor+28);
      results.push(Object.freeze({kind:tag===1?'Absent':'Invalid'}));
    }
    cursor+=28;
  }
  zero(cursor,128);
  return Object.freeze({kind:'Complete',spent,results:Object.freeze(results)});
}

function prepare(wire,frame,budget) {
  const {cap}=ir.verify(wire);
  const exec=ir.prepare(wire,frame);
  const oracle=model.open(frame);
  if (!Number.isInteger(budget) || budget<0 || budget>256) throw new RangeError('BudgetLimit');
  return Object.freeze({
    write() { return encode(exec.run(budget),cap,budget); },
    read(record) {
      const result=decode(record,cap,budget);
      check(isDeepStrictEqual(result,oracle.scan(cap,budget)));
      return result;
    }
  });
}
// Structural decoder for trusted native output only. prepare().read still replays the model.
module.exports={prepare,decode};
