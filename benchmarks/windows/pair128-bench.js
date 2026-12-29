'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const SHA='2f8e0252929ba1f2734b7401eec9a1ddf160f699';
const [checkout,out]=process.argv.slice(2).map(x=>path.resolve(x));assert.equal(process.argv.length,4);
assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
const candidate=path.join(checkout,'compiler','experimental');
const {compilePair}=require(path.join(candidate,'windows-pair.js'));
const {validateObject,referenceText,decode,verifyLinked}=require(path.join(candidate,'windows-pair-validate.js'));
const {fixtures,expected,interpreted,reference,caller}=require(path.join(candidate,'windows-pair-fixtures.js'));
const hash=b=>createHash('sha256').update(b).digest('hex');
const link=process.env.RUNELLE_LINK,sdk=process.env.RUNELLE_KERNEL32;assert.ok(path.isAbsolute(link)&&path.isAbsolute(sdk));
const ml=path.join(path.dirname(link),'ml64.exe'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'runelle-win-leaf-'));
const read=n=>fs.readFileSync(path.join(dir,n)),write=(n,b)=>fs.writeFileSync(path.join(dir,n),b);
const commands=[];
function tool(exe,args,input){
  commands.push([exe,...args]);
  const r=spawnSync(exe,args,{cwd:dir,input,windowsHide:true,timeout:30000,maxBuffer:4*1024*1024});
  if(r.error)throw r.error;assert.equal(r.status,0,exe+' '+r.stderr.toString()+' '+r.stdout.toString());
  return r.stdout;
}
function metadata(cmd,args){const r=spawnSync(cmd,args,{cwd:dir,encoding:'utf8',timeout:10000});return (r.stdout||'')+(r.stderr||'');}
// Extract fixed trusted compiler control's entire relocation-free RX
// function subsection from COFF, independently find its public symbol
// and compare all those bytes against the linked symbol. Do not decode
// arbitrary objects or permit external files supplied by a caller.
function controlText(obj){
  assert.ok(obj.length<=1024*1024);assert.equal(obj.readUInt16LE(0),0x8664);assert.equal(obj.readUInt16LE(16),0);
  const sections=obj.readUInt16LE(2),sym=obj.readUInt32LE(8),count=obj.readUInt32LE(12),str=sym+18*count;
  assert.ok(sections>0&&sections<=128&&count>0&&count<=8192&&str+4<=obj.length);
  const strEnd=str+obj.readUInt32LE(str);assert.ok(strEnd<=obj.length);
  const found=[];
  for(let i=0;i<count;){
    const at=sym+18*i,aux=obj[at+17];assert.ok(i+1+aux<=count);
    let name;
    if(obj.readUInt32LE(at)===0){const start=str+obj.readUInt32LE(at+4),end=obj.indexOf(0,start);assert.ok(start>=str+4&&end>=start&&end<strEnd);name=obj.toString('ascii',start,end);}
    else name=obj.toString('ascii',at,at+8).replace(/\0.*$/,'');
    if(name==='pairi32'){assert.equal(obj[at+16],2);found.push({value:obj.readUInt32LE(at+8),section:obj.readUInt16LE(at+12)});}
    i+=1+aux;
  }
  assert.equal(found.length,1);const f=found[0];assert.ok(f.section>=1&&f.section<=sections);
  const at=20+40*(f.section-1),size=obj.readUInt32LE(at+16),pos=obj.readUInt32LE(at+20),flags=obj.readUInt32LE(at+36);
  assert.equal(f.value,0,'standalone leaf subsection start');assert.equal(obj.readUInt16LE(at+32),0,'control needs relocation');
  assert.ok((flags&0x20000000)!==0&&(flags&0x80000000)===0&&(flags&0x20)!==0);
  assert.ok(size>0&&size<=65536&&pos>=20+40*sections&&pos+size<=obj.length);
  return obj.subarray(pos,pos+size);
}
const f=fixtures.find(f=>f.name==='sum');
assert.equal(f.source,'program fn s(x:Int,i:Int)->Int{return add(x,i)} fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)');
function pack(rows){
  const b=Buffer.alloc(rows.length*16);
  for(const [i,[n,x,want]]of rows.entries()){b.writeInt32LE(n,i*16);b.writeInt32LE(x,i*16+4);b.writeBigInt64LE(want,i*16+8);}
  return b;
}
try{
  assert.equal(tool('git',['-C',checkout,'rev-parse','HEAD']).toString().trim(),SHA);
  const candidateObj=compilePair(f.source,'windows-x64').object;
  assert.deepEqual(compilePair(f.source,'windows-x64').object,candidateObj);
  const code=validateObject(candidateObj);assert.equal(code.length,81);
  assert.equal(hash(code),'ed8c38f935df115a02011986679d20cd71951bf0fb467837c39b895766a79812');
  assert.equal(hash(candidateObj),'5c8ce77e4b484266de4ca2a08f55f5a72ed9687ed90831233a9b4e8a54c2b2e1');
  write('Runelle.obj',candidateObj);write('reference.asm',reference(f));
  tool(ml,['/nologo','/c','/Foreference.obj','reference.asm']);
  const ref=referenceText(read('reference.obj'));assert.deepEqual(decode(code),decode(ref));assert.deepEqual(code,ref);
  const host=caller(f.pairs);write('probe-strict.asm',host.source);
  // Microsoft x64 allows callees to use the 32-byte home area. The exact
  // Runelle leaf is stricter and its original probe checks it untouched.
  // For control callees only, omit those four home-area comparisons; keep
  // the same GPR/XMM, call alignment, exact RSP and dirty-half assertions.
  let removed=0;
  const legalHost=host.source.replace(/^cmp QWORD PTR \[rsp\+(?:0|8|16|24)\],r10\r?\njne failed\r?\n/gm,()=>{removed++;return '';});
  assert.equal(removed,4);write('probe-controls.asm',legalHost);
  tool(ml,['/nologo','/c','/Foprobe-strict.obj','probe-strict.asm']);
  tool(ml,['/nologo','/c','/Foprobe-controls.obj','probe-controls.asm']);
  const C=path.join(__dirname,'pair128-control.c'),R=path.join(__dirname,'pair128-control.rs'),H=path.join(__dirname,'pair128-host.c');
  tool('cl.exe',['/nologo','/O2','/W4','/WX','/TC','/c','/GS-','/Zl','/Gy','/FoC-formula.obj',C]);
  tool('rustc',['--edition=2021','--crate-type=lib','--emit=obj','-Copt-level=3','-Coverflow-checks=yes','-Cpanic=abort',R,'-o','Rust-formula.obj']);
  tool('cl.exe',['/nologo','/O2','/W4','/WX','/std:c11','/TC','/c','/Fohost.obj',H]);
  const arms=['Runelle','C-formula','Rust-formula'],build={},edges=f.pairs.map(([a,b])=>[a,b,expected(f,[a,b])]);
  for(const [a,b,e]of edges)assert.equal(interpreted(f,a,b),e);
  const rows=Array.from({length:256},(_,i)=>{
    const n=1+(i*1171+521)%3331,x=(i*67391+113)%2000001-1000000;
    let want=BigInt(x);for(let j=0;j<n;j++)want+=BigInt(j);
    assert.equal(expected(f,[n,x]),want);assert.equal(interpreted(f,n,x),want);
    return [n,x,want];
  });
  for(const col of [0,1])assert.equal(new Set(rows.map(r=>r[col])).size,256);
  const data=pack(rows),faults=pack(edges),checksum=BigInt.asUintN(64,16384n*rows.reduce((s,r)=>s+r[2],0n));
  let probes=0,verified=0;
  for(const arm of arms){
    const obj=read(arm+'.obj'),leaf=arm==='Runelle'?validateObject(obj):controlText(obj);
    const probe=arm==='Runelle'?'probe-strict.obj':'probe-controls.obj',probeExe=arm+'-probe.exe',probeMap=arm+'-probe.map';
    tool(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64','/incremental:no','/Brepro','/WX',
      '/map:'+probeMap,'/out:'+probeExe,arm+'.obj','reference.obj',probe,sdk]);
    verifyLinked(read(probeExe),read(probeMap).toString('utf8'),'pairi32',leaf);
    verifyLinked(read(probeExe),read(probeMap).toString('utf8'),'pairref',ref);
    const bytes=tool(path.join(dir,probeExe),[]);
    assert.equal(bytes.length,host.inputs.length*8);
    for(const [i,[a,b]]of host.inputs.entries())assert.equal(bytes.readBigInt64LE(i*8),expected(f,[a,b]));
    probes+=host.inputs.length*2;
    tool('cl.exe',['/nologo','host.obj',arm+'.obj','/Fe'+arm+'.exe','/link','/incremental:no','/Brepro','/WX','/map:'+arm+'.map']);
    const pe=read(arm+'.exe');verifyLinked(pe,read(arm+'.map').toString('utf8'),'pairi32',leaf);
    for(const [payload,n]of [[faults,edges.length],[data,rows.length]]){
      assert.equal(tool(path.join(dir,arm+'.exe'),['verify'],payload).toString().trim(),String(n));verified+=n;
    }
    build[arm]={object_sha256:hash(obj),code_sha256:hash(leaf),code_bytes:leaf.length,pe_sha256:hash(pe),pe_bytes:pe.length,
      probe_pe_sha256:hash(read(probeExe)),strict_shadow:arm==='Runelle'};
  }
  const schedule=[];
  for(let round=0;round<7;round++){
    const k=Math.floor(round/2)%arms.length,order=arms.slice(k).concat(arms.slice(0,k));if(round%2)order.reverse();
    const row={round,order,ns_per_call:{}};
    for(const arm of order){
      const [total,ticks,freq]=tool(path.join(dir,arm+'.exe'),['batch'],data).toString().trim().split(/\s+/).map(BigInt);
      assert.equal(total,checksum);assert.ok(ticks>0n&&freq>0n);
      row.ns_per_call[arm]={ns:Number(ticks)/Number(freq)*1e9/(16384*256),ticks:ticks.toString(),freq:freq.toString(),checksum:total.toString()};
    }
    schedule.push(row);
  }
  const median=xs=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)],results={};
  for(const arm of arms){
    const samples=schedule.map(r=>r.ns_per_call[arm].ns);
    const delta=schedule.map(r=>r.ns_per_call[arm].ns-r.ns_per_call.Runelle.ns);
    results[arm]={median_ns:median(samples),min_ns:Math.min(...samples),max_ns:Math.max(...samples),samples_ns:samples,
      paired_peer_over_runelle:median(schedule.map(r=>r.ns_per_call[arm].ns/r.ns_per_call.Runelle.ns)),
      runelle_wins:delta.filter(x=>x>0).length,delta_ns_min:Math.min(...delta),delta_ns_max:Math.max(...delta)};
  }
  const ret={protocol:'windows-pair128-private-leaf-v1',exact_head:SHA,source:f.source,source_sha256:hash(f.source),
    harness_head:tool('git',['-C',__dirname,'rev-parse','HEAD']).toString().trim(),input_sha256:hash(data),
    fixtures:rows.map(([n,x,y])=>[n,x,y.toString()]),fault_inputs:edges.map(([n,x,y])=>[n,x,y.toString()]),
    reference_code_sha256:hash(ref),reference_code_bytes:ref.length,abi_probes:probes,preflight_checks:verified,
    timed_checks:7*3*16384*256,passes:16384,checksum:checksum.toString(),build,schedule,results,
    host:{image:process.env.ImageOS,image_version:process.env.ImageVersion,cpu:metadata('powershell.exe',['-NoProfile','-Command','(Get-CimInstance Win32_Processor).Name']).trim(),logical_cpus:os.cpus().length},
    toolchains:{node:process.version,msvc:metadata('cl.exe',['/Bv']),rust:metadata('rustc',['--version','--verbose'])},
    source_hashes:{host:hash(fs.readFileSync(H)),c:hash(fs.readFileSync(C)),rust:hash(fs.readFileSync(R))},
    limitations:['Trusted separate private leaf ABI, not Runelle general throughput.','QPC in-process batch includes identical external call/checksum/check overhead; startup excluded.','Checks all runtime values; all timed inputs succeed; faults separately tested.','Seven interleaved rounds on hosted VM, not dedicated hardware.']};
  fs.writeFileSync(out,JSON.stringify(ret,null,2)+'\n');
  console.log('PAIR128_JSON_BEGIN');console.log(JSON.stringify(ret));console.log('PAIR128_JSON_END');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
