'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {SOURCE_BLOB}=require('./proof-trace');
const {parseTrace}=require('./proof-trace-validator');
const {createAnchor}=require('./proof-native-anchor');
const {solve,solveSummaries}=require('./proof-flow');
const {verifySummaries}=require('./proof-flow-checker');
const {compact,compactSummaries}=require('./proof-compact');
const {verifyCompact,verifyCompactSummaries}=require('./proof-compact-checker');
const pinned=require('./fixtures/proof-v2-workloads.json');
const clone=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(x).digest('hex');
function workloadInputs(kind){
  const cases=[];
  const make=(n,x,y)=>{
    const input=Buffer.alloc(7);input.writeUIntLE(n,0,3);input.writeUInt16LE(x,3);input.writeUInt16LE(y,5);
    return input;
  };
  const mod=x=>((x%65536)+65536)%65536;
  const oracle=(n,x,y)=>{
    for(let i=0;i<n;i++){
      if(kind==='recurrence'){x=mod(31*x+y);y=mod(17*y+x);}
      else{
        x=mod(25173*x+13849);
        if(kind==='branch')y=mod(x<32768?y+x:y-x);
        else{
          const r=Math.floor(x/2048)%32,g=Math.floor(x/32)%64,b=x%32;
          y=mod(y+Math.floor((616*r+600*g+232*b)/256));
        }
      }
    }
    const output=Buffer.alloc(4);output.writeUInt16LE(x,0);output.writeUInt16LE(y,2);return output;
  };
  for(const n of [0,1,37])for(const [x,y]of [[123,456],[65535,1],[49321,55555]])
    cases.push({input:make(n,x,y),output:oracle(n,x,y),status:0});
  for(const n of [356800,3568000,10000000])cases.push({input:make(n,65535,1),output:oracle(n,65535,1),status:0});
  for(const input of [Buffer.alloc(0),Buffer.from('01','hex'),Buffer.from('010000020003','hex'),
    Buffer.concat([make(1,2,3),Buffer.from([120])]),make(10000001,2,3)])
    cases.push({input,output:Buffer.alloc(0),status:4});
  return cases;
}
function qualifySummaryCompaction(active,summaryCases,{dir,baseline,baseline2,diagnostic,normal3,compile,buildRaw,run}){
  let compacted=0,fallback=0,removed=0,edges=0,differentials=0;
  const records=new Map();
  function qualify(name,f,inputs){
    const {source,raw,events}=f;
    const raw2=f.raw2||compile(baseline2,source);
    assert.deepEqual(raw2,raw,'actual source stage2/3 raw parity');
    const anchor=createAnchor(SOURCE_BLOB,source,raw2,raw,events);
    const cert=solveSummaries(source,raw,events),cert2=solveSummaries(source,raw2,events);
    assert.equal(cert.status,'solved',cert.reason);assert.deepEqual(cert2,cert,'summary proof stage parity');
    verifySummaries(source,raw,events,cert,anchor);
    const a=compactSummaries(source,raw2,events,cert2,anchor),b=compactSummaries(source,raw,events,cert,anchor);
    assert.deepEqual(a,b,'candidate deterministic across checked raw stages');
    const r={...f,source,raw,raw2,events,anchor,cert,result:b};records.set(name,r);
    if(!cert.candidates.length){
      assert.equal(b.status,'fallback',name);assert.equal(b.removed,0);assert.deepEqual(b.raw,raw);fallback++;return r;
    }
    assert.equal(b.status,'compacted',name+' '+b.reason);
    const proof=verifyCompactSummaries(source,raw,events,cert,b.raw,anchor);
    assert.deepEqual(proof,verifyCompactSummaries(source,raw2,events,cert2,a.raw,anchor));
    const pe2=buildRaw('v2-stage2-'+name,a.raw),pe3=buildRaw('v2-stage3-'+name,b.raw);
    assert.deepEqual(fs.readFileSync(pe2.exe),fs.readFileSync(pe3.exe),'separate candidate PE byte parity');
    const original=f.baselineExe||buildRaw('v2-original-'+name,raw).exe;
    r.baselineExe=original;r.candidateExe=pe3.exe;
    for(const t of inputs){
      const base=run(original,[],t.input,t.status),candidate=run(pe3.exe,[],t.input,t.status);
      assert.deepEqual(base,t.output,'unchanged native oracle '+name);assert.deepEqual(candidate,base,'candidate native differential '+name);
      differentials++;
    }
    compacted++;removed+=proof.removed;edges+=proof.edges;
    return r;
  }
  const one=f=>[{input:Buffer.from(f.input||'','hex'),output:Buffer.from(f.output,'hex'),status:f.status}];
  // A bounded selection from the existing Stage A fixture set exercises
  // actual overflow, fuel, zero/EOF, first fault, calls and stream effects.
  const named=['checksum','later-max','later-min','unknown-call','abort-loop','zero-unreachable',
    'compact-max','compact-eof','compact-read-error','compact-effect-branch','compact-call'];
  for(const name of named){
    const f=active.find(x=>x.proofCase===name);assert.ok(f,name);
    qualify(name,f,one(f.fixture));
  }
  const fuel=active.find(f=>f.fixture.status===6&&f.fixture.input==='0201');assert.ok(fuel);
  qualify('fuel',fuel,one(fuel.fixture));
  for(const [name,f]of summaryCases){
    const tests=one(f);
    if(name==='loop-returns'){
      for(const [input,output,status]of [['000100','01',0],['010100','30',0],['030100','',6],['','',4],['02','',4],['0201','',4]])
        tests.push({input:Buffer.from(input,'hex'),output:Buffer.from(output,'hex'),status});
    }
    qualify(name,f,tests);
  }
  const need=n=>{assert.ok(records.has(n),n);return records.get(n)};
  const generic=need('loop-returns');
  assert.equal(generic.result.removed,3,'actual art-summary loop candidates');
  assert.equal(generic.raw.length-generic.result.raw.length,18);
  assert.notEqual(generic.result.status,'fallback');
  assert.equal(need('fuel').fixture.status,6);assert.equal(need('fuel').result.status,'compacted');
  for(const name of ['later-max','later-min']){
    const r=need(name),witness=name==='later-max'?'05010000000f80':'2d010000000f80';
    assert.equal(r.result.removed,1);assert.ok(r.result.raw.includes(Buffer.from(witness,'hex')),'later overflow check retained');
    assert.equal(r.fixture.status,3);assert.equal(r.fixture.output,'4141');
  }
  for(const name of ['terminal-art','fault-in-return','call-invalidation','unknown-call','abort-loop','zero-unreachable'])
    assert.equal(need(name).result.status,'fallback',name);
  const readFault=need('compact-read-error');
  const fd=fs.openSync(path.join(dir,'v2-write-only-stdin'),'w');
  try{
    for(const exe of [readFault.baselineExe,readFault.candidateExe]){
      const x=spawnSync(exe,[],{cwd:dir,stdio:[fd,'pipe','pipe'],windowsHide:true,timeout:120000,maxBuffer:16*1024*1024});
      if(x.error)throw x.error;assert.equal(x.status|0,3);assert.equal(x.stdout.toString('hex'),'41');assert.equal(x.stderr.length,0);
    }
  }finally{fs.closeSync(fd);}
  // Exact unchanged benchmark source snapshots pinned by Git blob object
  // (not modified copies) and compiled through both actual native stages.
  assert.equal(pinned.sourceCommit,'6f0c83a7d1e46c561f4d38c6814fbeaa41936495');
  for(const f of pinned.fixtures){
    const data=Buffer.from(f.source,'utf8');
    const blob=createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');
    assert.equal(blob,f.blob,'exact pinned source blob '+f.name);
    const raw=compile(baseline,f.source),raw2=compile(baseline2,f.source);
    assert.equal(raw.length,f.expectedRaw,'pinned source raw byte identity');
    assert.deepEqual(compile(normal3,f.source),raw,'pinned source unmodified sibling raw');
    const events=parseTrace(compile(diagnostic,f.source),f.source,raw);
    const tests=workloadInputs(f.kind),r=qualify(f.kind,{source:f.source,raw,raw2,events},tests);
    assert.deepEqual(r.cert.candidates.map(c=>f.source.slice(c.start,c.end).trim()),f.expectedExpressions);
    const hot=r.cert.candidates.filter(c=>c.start>f.source.indexOf('while')).length;
    assert.equal(hot,f.expectedHot);
    console.log('V2 pinned native proof workload:',f.kind,'blob='+blob,'raw='+raw.length+'→'+r.result.raw.length,
      'hot='+hot,'cold='+(r.result.removed-hot),'differentials='+tests.length,'no timings');
  }
  // Inert malformed certificates/anchors/layout candidates. V1/v2
  // authorization entry points are distinct; never package a bad candidate.
  const r=generic,rejects=[];
  const bad=(name,cert=r.cert,raw=r.raw,events=r.events,anchor=r.anchor,options={})=>{
    const t=compactSummaries(r.source,raw,events,cert,anchor,options);
    assert.equal(t.status,'fallback',name);assert.equal(t.removed,0);assert.deepEqual(t.raw,raw);rejects.push(name);
  };
  for(const [name,mut]of [
    ['narrow summary',c=>{c.arts[0].result=['0','254']}],
    ['future art',c=>{c.arts[0].art=c.arts[1].art}],
    ['wrong art PC',c=>{c.arts[0].pc++}],
    ['missing art',c=>{c.arts.shift()}],
    ['duplicate art',c=>{c.arts.push(clone(c.arts[0]))}],
    ['normal return omitted',c=>{const k=c.arts[0].graph.nodes.find(x=>x.startsWith('r'));c.arts[0].states[k]=null}],
    ['backedge omitted',c=>{c.arts[2].graph.edges=c.arts[2].graph.edges.filter(e=>e.kind!=='backward')}],
    ['claim PC',c=>{c.candidates[0].pc++}],
    ['missing claim',c=>{c.candidates.pop()}],
    ['duplicate claim',c=>{c.candidates.push(clone(c.candidates[0]))}]
  ]){const c=clone(r.cert);mut(c);bad(name,c);}
  bad('missing native anchor',r.cert,r.raw,r.events,null);
  bad('foreign anchor',r.cert,r.raw,r.events,Object.freeze({version:1}));
  bad('cap',r.cert,r.raw,r.events,r.anchor,{maxBytes:r.raw.length-1});
  const changed=Buffer.from(r.raw);changed.writeInt32LE(0,r.cert.candidates[0].pc+2);
  const changedCert=clone(r.cert);changedCert.identity.raw=hash(changed);bad('forged raw digest',changedCert,changed);
  const altered=r.events.map(e=>[...e]);altered.find(e=>e[0]===24)[6]++;
  const alteredCert=clone(r.cert);alteredCert.identity.trace=hash(JSON.stringify(altered));bad('forged call trace digest',alteredCert,r.raw,altered);
  const old=solve(r.source,r.raw,r.events);bad('v1 certificate denied at v2',old);
  const denied=compact(r.source,r.raw,r.events,r.cert,r.anchor);
  assert.equal(denied.status,'fallback');assert.deepEqual(denied.raw,r.raw);rejects.push('v2 certificate denied at v1');
  assert.throws(()=>verifyCompact(r.source,r.raw,r.events,r.cert,r.result.raw,r.anchor));rejects.push('v1 layout checker rejects v2');
  function badCandidate(name,mut){
    const data=mut(Buffer.from(r.result.raw));
    assert.throws(()=>verifyCompactSummaries(r.source,r.raw,r.events,r.cert,data,r.anchor),name);rejects.push(name);
  }
  badCandidate('interior entry',b=>{b.writeInt32LE(27-17,13);return b});
  badCandidate('entry valid but wrong art',b=>{b.writeInt32LE(26-17,13);return b});
  badCandidate('malformed service byte',b=>{const p=b.indexOf(Buffer.from('5356574156415541ff5700','hex'));assert.ok(p>=26);b[p]=0x52;return b});
  badCandidate('altered fuel skip',b=>{const p=b.indexOf(Buffer.from('41ffcd7909b90600000041ff5720','hex'));assert.ok(p>=26);b[p+4]=8;return b});
  badCandidate('extra instruction',b=>Buffer.concat([b,Buffer.from([0xc3])]));
  console.log('V2 native summary compaction:',compacted+'/'+compacted,'fallback programs='+fallback,
    'retained guards removed='+removed,'raw bytes removed='+removed*6,'verified mapped edges='+edges,
    'native differentials='+differentials,'separate candidate stage2/3 raw+PE parity');
  console.log('V2 inert controls:',rejects.length+'/'+rejects.length,'rejected or unchanged fallback; real non-EOF fault, fuel and later MAX/MIN preserved');
  console.log('V2 test-only diagnostic complete. No production compiler changes and no performance timing.');
}
module.exports={qualifySummaryCompaction};
