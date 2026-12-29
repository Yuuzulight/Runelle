'use strict';
const assert=require('node:assert/strict');
const {pcmOracle,malformed}=require('../bytes-native-checks');
const {encodeFrame}=require('../bytes-frame-v1');

function record(r) {
  const b=Buffer.alloc(16);
  b.writeUInt32LE(Number(r.value));
  b.writeUInt32LE(r.fuel,8);
  b.writeUInt32LE(r.byteReads,12);
  return b;
}
function split(bytes) {
  const blocks=[];
  for (let i=0;i<bytes.length;i+=256) blocks.push(bytes.subarray(i,i+256));
  return blocks;
}
const pack=blocks=>Buffer.concat(blocks.map(encodeFrame));
function check(api) {
  const loud=Buffer.from([2,0]),quiet=Buffer.alloc(256,255);
  const first=encodeFrame(loud);
  // Transport validation is atomic, even for a bad suffix after false.
  for (const bad of [...malformed(),encodeFrame(),encodeFrame(Buffer.alloc(0)),
    encodeFrame(Buffer.alloc(1)),Buffer.alloc(33*264),new Uint8Array(new SharedArrayBuffer(264))])
    assert.throws(()=>api.packed(bad),/Invalid witness/);
  const bad=Buffer.from(encodeFrame(Buffer.alloc(2)));
  bad[263]=1;
  assert.throws(()=>api.packed(Buffer.concat([first,bad])),/Invalid witness/);
  const detached=new Uint8Array(8);
  structuredClone(detached,{transfer:[detached.buffer]});
  for (const input of [Buffer.alloc(0),Buffer.alloc(1),Buffer.alloc(8194),new Uint16Array(2),
    new Uint8Array(new SharedArrayBuffer(256)),detached])
    assert.throws(()=>api.batch(input),/Invalid witness/);
  assert.throws(()=>api.batch(quiet,quiet),/Invalid witness/);
  assert.throws(()=>api.packed(pack(Array(33).fill(quiet))),/Invalid witness/);
  for (let at=0;at<=32;at++) {
    const blocks=Array.from({length:32},(_,i)=>i===at?loud:quiet);
    const owned=pack(blocks);
    const result=api.packed(owned);
    owned.fill(0);
    assert.deepEqual(result,Buffer.concat(blocks.slice(0,at+1).map(b=>record(pcmOracle(b)))));
  }
  const raw=Buffer.alloc(8192,255);
  const out=api.batch(raw);
  raw.fill(2);
  assert.deepEqual(out,Buffer.concat(Array(32).fill(record(pcmOracle(quiet)))));
  assert.deepEqual(api.batch(raw),record(pcmOracle(raw.subarray(0,256))));
}

module.exports=function batching(api) {
  check(api);
  let trace=null,dispatches=0,executed=0;
  function scan(wav,start,end) {
    for (let pos=start;pos<end;pos+=8192) {
      const bytes=wav.subarray(pos,Math.min(pos+8192,end));
      const out=api.batch(bytes);
      if (trace) {
        const blocks=split(bytes);
        assert.deepEqual(out,api.packed(pack(blocks)));
        const expected=[];
        for (const block of blocks) {
          const result=pcmOracle(block);
          expected.push(record(result));
          trace.push(block.length);
          if (!result.value) break;
        }
        assert.deepEqual(out,Buffer.concat(expected));
        dispatches++;
        executed+=expected.length;
      }
      const last=out.readBigInt64LE(out.length-16);
      if (last===0n) return false;
      if (last!==1n) throw Error('Unexpected kernel fault '+last);
    }
    return true;
  }
  return {scan,begin(){trace=[];},end(){const result=trace; trace=null; return result;},
    counts(){return {dispatches,executed};}};
};

// The control measures one dispatch per data region over the same payloads.
// It validates all submitted frames, even for an early first false. Raw
// kernel time uses only the actually executed prefix and no frame building.
module.exports.measure=function measure(api,corpus,wrappers,confirm) {
  function timed(fn,reps,expect) {
    let sum=0;
    const start=process.hrtime.bigint();
    for (let i=0;i<reps;i++) sum+=fn();
    const ns=Number(process.hrtime.bigint()-start)/reps;
    assert.equal(sum,reps*Number(expect));
    return ns;
  }
  console.log('kind,round,order,reps,dispatches,executed,mana_ns,prior_ns,batch_ns,transport_ns,raw_prefix_ns');
  for (const {kind,input,regions} of corpus) {
    const decision=wrappers[0](input);
    const blocks=[];
    outer:for (const region of regions) for (const b of split(region)) {
      blocks.push(b);
      if (!pcmOracle(b).value) break outer;
    }
    const batch=pack(blocks), reps=blocks.length>4?300:1800;
    const count=regions.reduce((n,r)=>n+Math.ceil(r.length/256),0);
    const host=()=>{
      let n=0;
      for (const r of regions) n+=api.transport(r);
      return n;
    };
    const methods=wrappers.map(fn=>()=>timed(()=>fn(input),reps,decision));
    methods.forEach(f=>f());
    timed(host,5000,count);
    for (let i=0;i<(confirm?12:6);i++) {
      const order=['012','120','201','210','021','102'][i%6];
      const times=[];
      for (const j of order) times[j]=methods[j]();
      const control=timed(host,5000,count);
      const kernel=api.current(batch)*blocks.length;
      console.log([kind,i+1,order, reps,regions.length,blocks.length,...times,control,kernel].join(','));
    }
  }
};
