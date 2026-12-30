'use strict';
const {encode,decode}=require('./form-input');

// Version 1, private nominal tag 0x52 = Reading(value:Int,enabled:Bool),
// capacity 2, live count. Fixed slots are i32le, canonical byte, three zeros.
function pack(...fields) {
  if (fields.length>4 || fields.length%2) throw Error('Invalid Reading arity');
  const payload=Buffer.alloc(20);
  payload.set([1,0x52,2,fields.length/2]);
  for (let j=0;j<fields.length;j+=2) {
    const x=fields[j],enabled=fields[j+1];
    if (!Number.isInteger(x) || (x|0)!==x || typeof enabled!=='boolean')
      throw Error('Invalid Reading fields');
    payload.writeInt32LE(x,4+4*j);
    payload[8+4*j]=Number(enabled);
  }
  return encode(payload);
}

// Decode the owned outer frame once. No storage-backed view escapes.
function unpack(frame) {
  const bytes=decode(frame);
  function check(ok) { if (!ok) throw Error('Invalid Reading frame'); }
  check(bytes.length===20 && bytes[0]===1 && bytes[1]===0x52 && bytes[2]===2 && bytes[3]<=2);
  const rows=[];
  for (let i=0;i<2;i++) {
    const p=4+8*i;
    if (i>=bytes[3]) {
      check(bytes.slice(p,p+8).every(x=>x===0));
      continue;
    }
    check(bytes[p+4]<=1 && !bytes[p+5] && !bytes[p+6] && !bytes[p+7]);
    const value=bytes[p]|bytes[p+1]<<8|bytes[p+2]<<16|bytes[p+3]<<24;
    rows.push(Object.freeze({value,enabled:bytes[p+4]===1}));
  }
  return Object.freeze({bytes,rows:Object.freeze(rows)});
}
module.exports={pack,unpack};
