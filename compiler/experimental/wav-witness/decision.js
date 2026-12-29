'use strict';
const assert=require('node:assert/strict');

module.exports=function decision(api) {
  const detached=new Uint8Array(2);
  structuredClone(detached,{transfer:[detached.buffer]});
  for (const bad of [Buffer.alloc(0),Buffer.alloc(1),Buffer.alloc(8194),new Uint16Array(2),
    new Uint8Array(new SharedArrayBuffer(256)),detached])
    assert.throws(()=>api.decision(bad),/Invalid witness/);
  assert.throws(()=>api.decision(Buffer.alloc(2),Buffer.alloc(2)),/Invalid witness/);
  for (let at=0;at<=32;at++) {
    const bytes=Buffer.alloc(8192,255);
    if (at<32) bytes.writeInt16LE(-2,256*at);
    const out=api.decision(bytes);
    bytes.fill(2);
    assert.equal(out,at===32?65:2*(at+1));
  }
  let trace=null;
  function scan(wav,start,end) {
    for (let pos=start;pos<end;pos+=8192) {
      const bytes=wav.subarray(pos,Math.min(pos+8192,end));
      const result=api.decision(bytes);
      if (typeof result!=='number') {
        const last=result.readBigInt64LE(result.length-16);
        throw Error('Unexpected kernel fault '+last,{cause:result});
      }
      if (trace) {
        const records=api.batch(bytes);
        const last=records.readBigInt64LE(records.length-16);
        assert.equal(result,2*(records.length/16)+Number(last));
        for (let i=0;i<(result>>1);i++) trace.push(Math.min(256,bytes.length-i*256));
      }
      if (!(result&1)) return false;
    }
    return true;
  }
  return {scan,begin(){trace=[];},end(){const out=trace; trace=null; return out;}};
};
