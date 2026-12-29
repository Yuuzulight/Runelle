'use strict';
// Trusted fixed #113 experiment: no arbitrary source, blob, or certificate inputs.
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {spawnSync}=require('node:child_process'), {createHash}=require('node:crypto');
const SHA='36a7d4fed7633402916555fd50313f3a0aa08ef8', MANIFEST_HEAD='6f0c83a7d1e46c561f4d38c6814fbeaa41936495';
const [checkout,harness,work,link,sdk]=process.argv.slice(2).map(s=>path.resolve(s));
assert.equal(process.argv.length,7);
assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
const root=path.join(checkout,'bootstrap');
const compiler=path.join(root,'compiler.runelle'),compilerSource=fs.readFileSync(compiler);
const hash=data=>createHash('sha256').update(data).digest('hex');
const gitBlob=data=>createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');
function run(command,args,input){
  const r=spawnSync(command,args,{cwd:work,input,windowsHide:true,timeout:60000,maxBuffer:16*1024*1024});
  if(r.error) throw r.error;
  assert.equal(r.status,0,String(r.stderr));return r.stdout;
}
assert.equal(run('git',['-C',checkout,'rev-parse','HEAD']).toString().trim(),SHA);
const read=name=>fs.readFileSync(path.join(work,name));
function packageRaw(name,raw){
  const bin=path.join(work,name+'.bin'),exe=path.join(work,name+'.exe');
  fs.writeFileSync(bin,raw);
  run('pwsh',['-NoProfile','-File',path.join(root,'runtime','package.ps1'),'-Blob',bin,'-Out',exe,'-ToolDir',path.dirname(link),'-Kernel32',sdk]);
  const pe=fs.readFileSync(exe);
  // Require that the exact compiler-verified raw function appears once in
  // the linked executable's .text bytes, not merely in an overlay.
  assert.equal(pe.toString('ascii',0,2),'MZ');
  const header=pe.readUInt32LE(60);assert.equal(pe.readUInt32LE(header),0x4550);
  assert.equal(pe.readUInt16LE(header+4),0x8664);
  const section=header+24+pe.readUInt16LE(header+20),count=pe.readUInt16LE(header+6);
  const matches=[];
  for(let i=0;i<count;i++){
    const at=section+40*i;
    if(pe.toString('ascii',at,at+8).replace(/\0.*$/,'')!=='.text')continue;
    const length=pe.readUInt32LE(at+16),offset=pe.readUInt32LE(at+20);
    assert.ok(offset+length<=pe.length);
    const text=pe.subarray(offset,offset+length),pos=text.indexOf(raw);
    assert.ok(pos>=0&&text.indexOf(raw,pos+1)===-1,'exact linked raw body');
    matches.push(offset+pos);
  }
  assert.equal(matches.length,1);
  return {exe,raw_bytes:raw.length,raw_sha256:hash(raw),pe_bytes:pe.length,pe_sha256:hash(pe),linked_offset:matches[0]};
}
function compile(exe,source){const raw=run(exe,[],Buffer.from(source));assert.ok(raw.length);return raw;}
const seed=path.join(work,'seed.bin');
run(process.execPath,[path.join(root,'seed.js'),compiler,seed]);
const stage1=packageRaw('stage1',fs.readFileSync(seed));
const raw2=compile(stage1.exe,compilerSource),stage2=packageRaw('stage2',raw2);
const raw3=compile(stage2.exe,compilerSource),stage3=packageRaw('stage3',raw3);
assert.deepEqual(raw2,raw3);assert.deepEqual(read('stage2.exe'),read('stage3.exe'));
assert.equal(hash(raw3),'256a43aee4081e9bc93c0bf763bbd82d8d4be6d8fcb4d18d8ab6a8f6e2593309');
// Raw compiler identity is exact. PE is byte-identical across fresh stages;
// historical PE digest recorded separately as runner toolchain may vary.
const historicalPE='7b6cd33a52d6c1d48ee488bc55fb41c428a2e1294771922cdfb87f1e18a2f4dc';
const {SOURCE_BLOB,instrument}=require(path.join(root,'proof-trace.js'));
const {parseTrace}=require(path.join(root,'proof-trace-validator.js'));
const {createAnchor}=require(path.join(root,'proof-native-anchor.js'));
const {solveSummaries}=require(path.join(root,'proof-flow.js'));
const {verifySummaries}=require(path.join(root,'proof-flow-checker.js'));
const {compactSummaries}=require(path.join(root,'proof-compact.js'));
const {verifyCompactSummaries}=require(path.join(root,'proof-compact-checker.js'));
assert.equal(gitBlob(compilerSource),SOURCE_BLOB);
const original=compilerSource.toString('latin1'),normalSrc=instrument(original,{}),diagnosticSrc=instrument(original,{diagnostic:true});
const normalRaw=compile(stage3.exe,normalSrc),normal=packageRaw('normal2',normalRaw);
const normalSelf=compile(normal.exe,normalSrc);assert.deepEqual(normalSelf,normalRaw);
const normal3=packageRaw('normal3',normalSelf);assert.deepEqual(read('normal2.exe'),read('normal3.exe'));
const diagnostic=packageRaw('diagnostic',compile(stage3.exe,diagnosticSrc));
const pinned=require(path.join(root,'fixtures/proof-v2-workloads.json'));assert.equal(pinned.sourceCommit,MANIFEST_HEAD);
const result={head:SHA,source_commit:MANIFEST_HEAD,compiler_source_blob:SOURCE_BLOB,stage2,stage3,
  stage2_stage3_raw_equal:true,stage2_stage3_pe_equal:true,historical_stage_pe_sha256:historicalPE,
  historical_stage_pe_equal:stage3.pe_sha256===historicalPE,normal3,diagnostic,workloads:{}};
for(const name of ['recurrence','branch']){
  const f=pinned.fixtures.find(x=>x.kind===name);assert.ok(f);
  assert.equal(f.blob,name==='recurrence'?'049e2b3813061c75afea33461a83a2d7fdd81891':'b13b070fa23b7368fa46159c505659e30bb0d90a');
  const data=fs.readFileSync(path.join(harness,f.name));assert.equal(gitBlob(data),f.blob);
  assert.equal(data.toString('utf8'),f.source);
  const a=compile(stage2.exe,data),b=compile(stage3.exe,data);
  assert.deepEqual(a,b);assert.equal(b.length,f.expectedRaw);
  assert.deepEqual(compile(normal3.exe,data),b);
  const trace=compile(diagnostic.exe,data),events=parseTrace(trace,f.source,b);
  const anchor=createAnchor(SOURCE_BLOB,f.source,a,b,events);
  const c2=solveSummaries(f.source,a,events),c3=solveSummaries(f.source,b,events);
  assert.equal(c3.status,'solved');assert.deepEqual(c2,c3);
  verifySummaries(f.source,a,events,c2,anchor);verifySummaries(f.source,b,events,c3,anchor);
  assert.deepEqual(c3.candidates.map(c=>f.source.slice(c.start,c.end).trim()),f.expectedExpressions);
  const hot=c3.candidates.filter(c=>c.start>f.source.indexOf('while')).length;assert.equal(hot,2);
  const x=compactSummaries(f.source,a,events,c2,anchor),y=compactSummaries(f.source,b,events,c3,anchor);
  assert.deepEqual(x,y);assert.equal(y.status,'compacted');assert.equal(y.removed,4);assert.equal(y.raw.length,b.length-24);
  const p2=verifyCompactSummaries(f.source,a,events,c2,x.raw,anchor),p3=verifyCompactSummaries(f.source,b,events,c3,y.raw,anchor);
  assert.deepEqual(p2,p3);assert.equal(p3.removed,4);
  const old2=packageRaw(name+'-base2',a),old3=packageRaw(name+'-base3',b);
  const new2=packageRaw(name+'-next2',x.raw),new3=packageRaw(name+'-next3',y.raw);
  for(const [l,r]of [[old2,old3],[new2,new3]])assert.deepEqual(fs.readFileSync(l.exe),fs.readFileSync(r.exe));
  result.workloads[name]={source_blob:f.blob,source_sha256:hash(data),trace_sha256:hash(trace),
    events_sha256:hash(JSON.stringify(events)),certificate_sha256:hash(JSON.stringify(c3)),
    expressions:f.expectedExpressions,hot_removed:hot,cold_removed:y.removed-hot,mapped_edges:p3.edges,
    baseline:old3,candidate:new3,stage_parity:{baseline:true,candidate:true}};
}
fs.writeFileSync(path.join(work,'proof-build.json'),JSON.stringify(result,null,2)+'\n');
console.log('Exact #113 independently validated anchored workload raw/PE parity complete.');
