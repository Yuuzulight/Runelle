'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {encodeFrame}=require('../bytes-frame-v1');
const {pcmOracle,malformed}=require('../bytes-native-checks');
const {replay}=require('../bytes-explicit-v3');
const {run}=require('../../../runelle/pure');
const max=8*1024*1024;
assert(process.argv.length===2 || (process.argv.length===3 && ['--range','--range-confirm','--result','--result-confirm','--diagnose','--measure','--batch','--confirm','--allocation','--allocation-confirm'].includes(process.argv[2])));

// Only the reviewed, pinned function is loaded. Keep Mana private and
// outside the checkout. Consume at most one byte beyond the expected size.
function guards(cwd,scan,...others) {
  const bytes=Buffer.alloc(2706);
  const n=fs.readSync(0,bytes,0,bytes.length,null);
  assert.equal(n,2705,'Supply the pinned Mana blob on stdin by file redirection');
  const original=bytes.subarray(0,n);
  assert.equal(createHash('sha256').update(original).digest('hex'),
    '21466e0e00c53d68270ecf5df467b9a4c7678c8b4995d637e97a364a6760efe5');
  const text=original.toString();
  const fn=text.slice(text.indexOf('function silentPcm16('),text.indexOf('async function silentUpload('));
  const start=fn.indexOf('      for (let i = pos;');
  const end=fn.indexOf('\n    }',start);
  assert(start>0 && end>start);
  const changed=fn.slice(0,start)+'      if (!scan(wav,pos,end)) return false;'+fn.slice(end);
  const path=join(cwd,'pinned.cjs');
  fs.writeFileSync(path,'module.exports = scan => ['+fn+','+changed+'];');
  const [mana,chunked]=require(path)(scan);
  return [mana,chunked,...others.map(f=>require(path)(f)[1])]
    .map(fn=>wav=>wav.length<=max && fn(wav));
}
function chunk(id,payload) {
  const out=Buffer.alloc(8+payload.length+(payload.length&1));
  out.write(id,0,'latin1');
  out.writeUInt32LE(payload.length,4);
  payload.copy(out,8);
  return out;
}
function fmt(channels=1) {
  const b=Buffer.alloc(16);
  b.writeUInt16LE(1);
  b.writeUInt16LE(channels,2);
  b.writeUInt32LE(16000,4);
  b.writeUInt32LE(32000*channels,8);
  b.writeUInt16LE(2*channels,12);
  b.writeUInt16LE(16,14);
  return chunk('fmt ',b);
}
function riff(...chunks) {
  const b=Buffer.concat([Buffer.from('RIFF....WAVE'),...chunks]);
  b.writeUInt32LE(b.length-8,4);
  return b;
}
const data=b=>chunk('data',b);
const wav=b=>riff(fmt(),data(b));
function samples(n,at=-1,x=2) {
  const b=Buffer.alloc(n);
  for (let i=0;i<n;i+=2) b.writeInt16LE(i===at?x:(i%4?1:-1),i);
  return b;
}

const cwd=fs.mkdtempSync('/tmp/runelle-wav-');
try {
  const {api,source,wire,plan}=require('./native')(cwd);
  let trace=null,calls=0,cases=0,positive=0;
  const checked=new Set();
  function scan(b,pos,end) {
    for (let i=pos;i<end;i+=256) {
      const block=b.subarray(i,Math.min(i+256,end));
      const frame=encodeFrame(block);
      const result=api.scan(frame);
      if (trace) {
        assert(block.length>0 && block.length<=256 && block.length%2===0);
        trace.push(block.length);
        const key=block.toString('hex');
        if (!checked.has(key)) {
          const expected=pcmOracle(block);
          assert.deepEqual(replay(wire,plan,block),expected);
          assert.equal(run(source,block),expected.value);
          checked.add(key);
        }
        const r=pcmOracle(block);
        assert.equal(result,Number(r.value)+2*r.fuel+32768*r.byteReads);
        calls++;
      }
      if (!(result&1)) return false;
    }
    return true;
  }
  const batching=require('./batch')(api);
  const dir=join(cwd,'allocated');
  fs.mkdirSync(dir);
  const trial=require('./native')(dir,true);
  assert.equal(trial.plan,plan);
  const assigned=require('./batch')(trial.api);
  const compact=require('./decision')(trial.api);
  const rangeDir=join(cwd,'ranged');
  fs.mkdirSync(rangeDir);
  const ranged=require('./native')(rangeDir,true,true);
  assert.equal(ranged.plan,plan);
  const checkedBatch=require('./batch')(ranged.api);
  const checkedDecision=require('./decision')(ranged.api);
  const [mana,candidate,batched,allocated,decisionOnly,rangeBatch,rangeDecision]=guards(
    cwd,scan,batching.scan,assigned.scan,compact.scan,checkedBatch.scan,checkedDecision.scan);
  function compare(b,decision,lengths) {
    trace=[];
    assert.equal(mana(b),decision);
    assert.equal(candidate(b),decision);
    assert.deepEqual(trace,lengths);
    trace=null;
    batching.begin();
    assert.equal(batched(b),decision);
    assert.deepEqual(batching.end(),lengths);
    assigned.begin();
    assert.equal(allocated(b),decision);
    assert.deepEqual(assigned.end(),lengths);
    assert.deepEqual(assigned.counts(),batching.counts());
    compact.begin();
    assert.equal(decisionOnly(b),decision);
    assert.deepEqual(compact.end(),lengths);
    checkedBatch.begin();
    assert.equal(rangeBatch(b),decision);
    assert.deepEqual(checkedBatch.end(),lengths);
    assert.deepEqual(checkedBatch.counts(),assigned.counts());
    checkedDecision.begin();
    assert.equal(rangeDecision(b),decision);
    assert.deepEqual(checkedDecision.end(),lengths);
    cases++;
    positive+=Number(decision);
  }
  for (const bad of [...malformed(),encodeFrame(),encodeFrame(Buffer.alloc(0)),
    encodeFrame(Buffer.alloc(1)),new Uint8Array(new SharedArrayBuffer(264))])
    assert.throws(()=>api.scan(bad),/Invalid witness/);
  for (const n of [2,254,256,258,512,8192]) {
    const lens=Array.from({length:Math.ceil(n/256)},(_,i)=>Math.min(256,n-i*256));
    compare(wav(samples(n)),true,lens);
    for (const at of new Set([0,254,256,n-2])) if (at<n)
      for (const x of [-2,2]) compare(wav(samples(n,at,x)),false,lens.slice(0,1+Math.floor(at/256)));
  }
  const a=data(samples(254)), b=data(samples(258)), meta=chunk('JUNK',Buffer.from([1,2,3]));
  compare(riff(meta,fmt(),a,meta,b),true,[254,256,2]);
  compare(riff(fmt(),a,data(samples(258,256)),b),false,[254,256,2]);
  compare(riff(fmt(),data(samples(258,0)),a,b),false,[256]);
  compare(riff(fmt(2),data(samples(256))),true,[256]);
  compare(riff(fmt(2),a),false,[]);
  compare(riff(fmt(),a,data(Buffer.alloc(0))),false,[254]);
  compare(riff(fmt(),a,fmt()),false,[254]);
  compare(riff(fmt(),a,meta.subarray(0,-1)),false,[254]);
  compare(riff(fmt(),a,Buffer.alloc(5)),false,[254]);
  for (const invalid of [Buffer.alloc(0),Buffer.alloc(43),riff(fmt(),meta),riff(a,fmt()),
    riff(fmt(),fmt(),a),riff(chunk('fmt ',Buffer.alloc(15)),a),wav(Buffer.alloc(0)),
    wav(Buffer.alloc(255)),wav(samples(256)).subarray(0,-1),riff(fmt(),a.subarray(0,-2))])
    compare(invalid,false,[]);
  for (const [at,width,x] of [[0,4,0],[8,4,0],[4,4,0],[4,4,0xffffffff],[16,4,0xffffffff],
    [20,2,3],[22,2,0],[24,4,0],[28,4,1],[32,2,0],[32,2,4],[34,2,8],[40,4,0xffffffff]]) {
    const bad=wav(samples(256));
    bad.writeUIntLE(x,at,width);
    compare(bad,false,[]);
  }
  const full=max-44;
  const sizes=Array(Math.floor(full/256)).fill(256).concat(full%256);
  compare(wav(Buffer.alloc(full)),true,sizes);
  compare(wav(samples(full,full-2,-2)),false,sizes);
  compare(wav(Buffer.alloc(full+2)),false,[]);

  const corpus=[];
  for (const [kind,at] of [['quiet',-1],['early',0],['late',8190]]) {
    const payload=samples(8192,at), input=wav(payload);
    const n=kind==='early'?1:32;
    compare(input,kind==='quiet',Array(n).fill(256));
    const frames=Buffer.concat(Array.from({length:n},(_,i)=>
      encodeFrame(payload.subarray(i*256,(i+1)*256))));
    corpus.push({kind,input,frames,n,regions:[input.subarray(44)]});
  }
  assert.equal(cases,76);
  assert.equal(batching.counts().executed,calls);
  console.error(JSON.stringify({cases,positive,calls,unique:checked.size,...batching.counts()}));
  const sizesCorpus=[254,256,258].map(n=>{
    const input=wav(samples(n));
    return {kind:'bytes'+n,input,regions:[input.subarray(44)]};
  });
  const multi=riff(meta,fmt(),a,meta,b);
  const start=12+meta.length+fmt().length+8;
  sizesCorpus.push({kind:'multi',input:multi,regions:[multi.subarray(start,start+254),multi.subarray(-258)]});
  for (const {input} of sizesCorpus)
    for (const fn of [mana,candidate,batched,allocated,decisionOnly,rangeBatch,rangeDecision]) assert.equal(fn(input),true);
  if (process.argv[2]==='--batch'||process.argv[2]==='--confirm')
    require('./batch').measure(api,corpus.concat(sizesCorpus),[mana,candidate,batched],process.argv[2]==='--confirm');
  if (process.argv[2]==='--measure') {
    function wrapper(fn,input,n) {
      const expected=mana(input);
      let sum=0;
      const start=process.hrtime.bigint();
      for (let i=0;i<n;i++) sum+=fn(input);
      const elapsed=Number(process.hrtime.bigint()-start);
      assert.equal(sum,n*Number(expected));
      return elapsed/n;
    }
    console.log('kind,pair,order,frames,wrapper_reps,mana_ns_per_wav,v3_ns_per_wav,reusable_ns_per_call,v3_ns_per_call');
    for (const {kind,input,frames,n} of corpus) {
      const reps=n===1?10000:500;
      const m=()=>wrapper(mana,input,reps), v=()=>wrapper(candidate,input,reps);
      const old=()=>api.prior(frames), current=()=>api.current(frames);
      m(); v(); old(); current();
      for (let i=0;i<6;i++) {
        const [a,b,c,d]=i%2?[v(),m(),current(),old()]:[m(),v(),old(),current()];
        console.log([kind,i+1,i%2?'BA':'AB',n,reps,...(i%2?[b,a,d,c]:[a,b,c,d])].join(','));
      }
    }
  }
  // Cross a dispatch boundary with a final two-byte frame. A false in
  // the first batch must prevent even submitting the next batch.
  for (const at of [0,8190,8192,-1]) {
    const before=batching.counts().dispatches;
    const lengths=Array(at===0?1:32).fill(256);
    if (at===8192 || at===-1) lengths.push(2);
    compare(wav(samples(8194,at)),at===-1,lengths);
    assert.equal(batching.counts().dispatches-before,lengths.length===33?2:1);
  }
  console.error('Four additional cross-batch prefix checks passed');
  if (process.argv[2]?.startsWith('--range'))
    require('./diagnose').range(corpus,[mana,decisionOnly,rangeDecision],[trial.api,ranged.api],
      process.argv[2]==='--range-confirm'?12:6);
  if (process.argv[2]?.startsWith('--result'))
    require('./diagnose').compare(corpus.concat(sizesCorpus),[mana,allocated,decisionOnly],
      process.argv[2]==='--result-confirm'?12:6);
  if (process.argv[2]==='--diagnose')
    require('./diagnose').profile(trial.api,corpus.concat(sizesCorpus),mana,allocated);
  if (process.argv[2]?.startsWith('--allocation')) {
    const rounds=process.argv[2]==='--allocation-confirm'?12:6;
    console.log('kind,round,order,calls,wrapper_reps,prior_ns_per_call,allocated_ns_per_call,prior_ns_per_wav,allocated_ns_per_wav');
    for (const {kind,input,frames,n} of corpus) {
      const reps=n===1?5000:750;
      const expected=Number(mana(input))*reps;
      function wrapper(fn) {
        let sum=0;
        const start=process.hrtime.bigint();
        for (let i=0;i<reps;i++) sum+=fn(input);
        const elapsed=Number(process.hrtime.bigint()-start);
        assert.equal(sum,expected);
        return elapsed/reps;
      }
      const methods=[()=>api.current(frames),()=>trial.api.current(frames),
        ()=>wrapper(batched),()=>wrapper(allocated)];
      methods.forEach(f=>f());
      for (let round=0;round<rounds;round++) {
        const results=[];
        for (const j of round%2?[1,0,3,2]:[0,1,2,3]) results[j]=methods[j]();
        console.log([kind,round+1,round%2?'BA':'AB',n,reps,...results].join(','));
      }
    }
  }
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
