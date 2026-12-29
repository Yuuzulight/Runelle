'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {SOURCE_BLOB}=require('./proof-trace');
const {createAnchor}=require('./proof-native-anchor');
const {solve}=require('./proof-flow');
const {verify}=require('./proof-flow-checker');
const {compact}=require('./proof-compact');
const {verifyCompact}=require('./proof-compact-checker');
const clone=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(x).digest('hex');
function qualifyCompaction(active,{dir,baseline2,compile,buildRaw,run}){
  let compacted=0,removed=0,bytes=0,fallback=0,edges=0,readError=0;
  const byName=new Map(),records=[];
  for(const [i,f]of active.entries()){
    // Actual native pinned stage2 and stage3 raw equality, independent
    // of trace/certificate input. Anchor retains private copies of source,
    // original bytes and diagnostic records. Not an untrusted binary API.
    const stage2=compile(baseline2,f.source);
    const stage3=f.raw;
    assert.deepEqual(stage2,stage3,'actual stage2/3 source raw equality');
    const anchor=createAnchor(SOURCE_BLOB,f.source,stage2,stage3,f.events);
    const cert2=solve(f.source,stage2,f.events),cert3=solve(f.source,stage3,f.events);
    verify(f.source,stage2,f.events,cert2);verify(f.source,stage3,f.events,cert3);
    assert.deepEqual(cert2,cert3,'offline proof determinism on both exact native stage outputs');
    const a=compact(f.source,stage2,f.events,cert2,anchor),b=compact(f.source,stage3,f.events,cert3,anchor);
    assert.equal(a.status,b.status);assert.deepEqual(a.raw,b.raw,'candidate artifact raw determinism');
    const record={...f,anchor,cert:cert3,result:b};records.push(record);
    if(f.proofCase)byName.set(f.proofCase,record);
    if(!cert3.candidates.length){
      assert.equal(a.status,'fallback');assert.deepEqual(a.raw,stage2,'ineligible program fallback bytes');
      assert.equal(a.removed,0);fallback++;continue;
    }
    assert.equal(a.status,'compacted',a.reason);assert.equal(b.status,'compacted',b.reason);
    const proof2=verifyCompact(f.source,stage2,f.events,cert2,a.raw,anchor);
    const proof3=verifyCompact(f.source,stage3,f.events,cert3,b.raw,anchor);
    assert.deepEqual(proof2,proof3,'independent mapping verification determinism');
    assert.equal(proof3.removed,cert3.candidates.length);
    const pe2=buildRaw('compact-stage2-'+i,a.raw),pe3=buildRaw('compact-stage3-'+i,b.raw);
    assert.deepEqual(fs.readFileSync(pe2.exe),fs.readFileSync(pe3.exe),'separate candidate PE byte equality');
    // Only candidate artifacts that passed both checkers are packaged and
    // run, with the same controlled input/status/output as the original.
    const result=run(pe3.exe,[],Buffer.from(f.fixture.input||'','hex'),f.fixture.status);
    assert.deepEqual(result,f.baselineOutput,'native differential output');
    record.candidateExe=pe3.exe;
    compacted++;removed+=proof3.removed;bytes+=6*proof3.removed;edges+=proof3.edges;
    if(f.proofCase==='compact-read-error'){
      const fd=fs.openSync(path.join(dir,'compact-write-only-stdin'),'w');
      try{
        for(const exe of [f.baselineExe,pe3.exe]){
          const processResult=spawnSync(exe,[],{cwd:dir,stdio:[fd,'pipe','pipe'],windowsHide:true,timeout:120000,maxBuffer:16*1024*1024});
          if(processResult.error)throw processResult.error;
          assert.equal(processResult.status|0,3,'non-EOF input error must preserve status');
          assert.equal(processResult.stdout.toString('hex'),'41','prior output on read fault');
          assert.equal(processResult.stderr.length,0);
        }
        readError++;
      }finally{fs.closeSync(fd);}
    }
  }
  const need=name=>{const r=byName.get(name);assert.ok(r,name);return r;};
  const checksum=need('checksum');
  assert.equal(checksum.result.removed,3);assert.equal(checksum.raw.length-checksum.result.raw.length,18);
  for(const name of ['later-max','later-min']){
    const r=need(name);assert.equal(r.result.removed,1,'only bounded decrement candidate');
    assert.ok(r.cert.candidates.every(x=>r.source.slice(x.start,x.end).trim()==='sub(n,1)'),name);
    const witness=name==='later-max'?'05010000000f80':'2d010000000f80';
    assert.ok(r.result.raw.includes(Buffer.from(witness,'hex')),'potential later overflow JO retained');
    assert.equal(r.fixture.status,3);assert.equal(r.fixture.output,'4141');
  }
  for(const name of ['unknown-call','abort-loop','zero-unreachable']){
    const r=need(name);assert.equal(r.result.status,'fallback',name);assert.deepEqual(r.result.raw,r.raw);
  }
  const call=need('compact-call');
  assert.ok(call.result.removed>0,'helper loop candidate');
  assert.notEqual(call.raw.readInt32LE(13),call.result.raw.readInt32LE(13),'entry relocates across compacted helper');
  assert.equal(readError,1,'native differential read-fault exercised');
  // Inert malformed inputs/certificates never become executable. Keep
  // original stage2/3 anchor and captured trace, even if a forged digest
  // is recomputed on altered raw or events.
  const rejects=[];
  function bad(label,raw=checksum.raw,events=checksum.events,cert=checksum.cert,anchor=checksum.anchor,maxBytes=262144){
    const r=compact(checksum.source,raw,events,cert,anchor,{maxBytes});
    assert.equal(r.status,'fallback',label);assert.equal(r.removed,0,label);assert.deepEqual(r.raw,raw,label);
    rejects.push(label);
  }
  for(const [label,mut]of [['claim PC',c=>c.candidates[0].pc++],['claim op',c=>c.candidates[0].op='sub'],['duplicate claim',c=>c.candidates.push(clone(c.candidates[0]))],['missing claim',c=>c.candidates.pop()]]){
    const cert=clone(checksum.cert);mut(cert);bad(label,checksum.raw,checksum.events,cert);
  }
  bad('cap',checksum.raw,checksum.events,checksum.cert,checksum.anchor,checksum.raw.length-1);
  bad('missing anchor',checksum.raw,checksum.events,checksum.cert,null);
  // A foreign object must not authorize a candidate through the private anchor check.
  bad('foreign anchor',checksum.raw,checksum.events,checksum.cert,Object.freeze({version:1}));
  for(const [label,mut]of [
    ['raw overflow target',r=>r.writeInt32LE(0,checksum.cert.candidates[0].pc+2)],
    ['raw unsupported opcode',r=>{r[26]=0x52;}],
    ['raw literal value',r=>{const p=r.indexOf(Buffer.from('25ff000000','hex'));assert.ok(p>=26);r[p+1]=0xfe;}],
    ['raw control targets removed JO',r=>r.writeInt32LE(checksum.cert.candidates[0].pc-17,13)],
  ]){
    const bytes=Buffer.from(checksum.raw);mut(bytes);
    const cert=clone(checksum.cert);cert.identity.raw=hash(bytes);
    bad(label,bytes,checksum.events,cert);
  }
  const ev=checksum.events.map(e=>[...e]);ev.find(e=>e[0]===5)[5]++;
  const forged=clone(checksum.cert);forged.identity.trace=hash(JSON.stringify(ev));
  bad('forged trace',checksum.raw,ev,forged);
  const badCandidate=(label,mut,rec=checksum)=>{
    const bytes=mut(Buffer.from(rec.result.raw));
    assert.throws(()=>verifyCompact(rec.source,rec.raw,rec.events,rec.cert,bytes,rec.anchor),label);
    rejects.push(label);
  };
  badCandidate('candidate data immediate',r=>{const p=r.indexOf(Buffer.from('25ff000000','hex'));assert.ok(p>=26);r[p+1]=0xfe;return r;});
  badCandidate('candidate valid but wrong mapped target',r=>{
    assert.equal(r.subarray(26,44).toString('hex'),'5356574156415541ff5700415d415e5f5e5b');
    r.writeInt32LE(44-17,13);return r;
  });
  badCandidate('candidate interior target',r=>{r.writeInt32LE(27-17,13);return r;});
  badCandidate('candidate malformed cache wrapper',r=>{r[26]=0x52;return r;});
  badCandidate('candidate rel8 tick skip',r=>{const p=r.indexOf(Buffer.from('41ffcd7909b90600000041ff5720','hex'));assert.ok(p>=26);r[p+4]=8;return r;});
  badCandidate('candidate extra instruction',r=>Buffer.concat([r,Buffer.from([0xc3])]));
  badCandidate('candidate retained overflow target',r=>{const p=r.indexOf(Buffer.from('05010000000f80','hex'));assert.ok(p>=26);r.writeInt32LE(0,p+7);return r;},need('later-max'));
  console.log('Stage C native candidate differential:',compacted+'/'+compacted,
    'fallback programs='+fallback,'removed guards='+removed,'raw bytes removed='+bytes,
    'verified control edges='+edges,'separate candidate raw+PE deterministic');
  console.log('Generic checksum:',checksum.raw.length+'→'+checksum.result.raw.length,
    'bytes, three checked sites safely compacted; later MAX/MIN retained actual overflow checks; non-EOF read fault preserved.');
  console.log('Stage C inert malformed/anchor/candidate controls:',rejects.length+'/'+rejects.length,'rejected or byte-identical fallback');
  console.log('Stage C diagnostic only: production compiler/emitted path unchanged; no performance timing.');
}
module.exports={qualifyCompaction};
