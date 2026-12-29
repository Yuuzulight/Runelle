'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const BASE='78343140c43cd5a33df013b165dd7cc74688de08',SHA='9b1319e44c0f7390734372828ec5422526706dc9';
const [baselineCheckout,checkout,out]=process.argv.slice(2).map(x=>path.resolve(x));assert.equal(process.argv.length,5);
assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
const prior=path.join(baselineCheckout,'compiler','experimental'),candidate=path.join(checkout,'compiler','experimental');
const prevCompile=require(path.join(prior,'windows-pair.js')).compilePair;
const prevValidate=require(path.join(prior,'windows-pair-validate.js'));
const prevFixtures=require(path.join(prior,'windows-pair-fixtures.js'));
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
const f=fixtures.find(f=>f.name==='repeat-mixed-threshold'),prevFixture=prevFixtures.fixtures.find(f=>f.name==='repeat-mixed-threshold');
assert.deepEqual(f,prevFixture,'identical qualified fixture');
assert.equal(f.source,'program fn s(x:Int,i:Int)->Int{return if lt(-1,x) { add(x,i) } else { sub(x,1) }} fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)');
function pack(rows){
  const b=Buffer.alloc(rows.length*16);
  for(const [i,[n,x,want]]of rows.entries()){b.writeInt32LE(n,i*16);b.writeInt32LE(x,i*16+4);b.writeBigInt64LE(want,i*16+8);}
  return b;
}
try{
  assert.equal(tool('git',['-C',checkout,'rev-parse','HEAD']).toString().trim(),SHA);
  assert.equal(tool('git',['-C',baselineCheckout,'rev-parse','HEAD']).toString().trim(),BASE);
  const oldObj=prevCompile(f.source,'windows-x64').object,oldCode=prevValidate.validateObject(oldObj);
  assert.equal(oldCode.length,92);assert.equal(hash(oldCode),'54d7d4be3624b392fbc90dc27ccd3b97da854bb187e379c8c7fb9ea967be6642');
  assert.equal(hash(oldObj),'481510a3161d93dad844c609e89d5f1975d44380f8fb8d420ac97cea88e4b12b');
  assert.deepEqual(prevCompile(f.source,'windows-x64').object,oldObj);
  write('Baseline.obj',oldObj);write('prior-ref.asm',prevFixtures.reference(prevFixture));
  tool(ml,['/nologo','/c','/Foprior-ref.obj','prior-ref.asm']);
  const oldRef=prevValidate.referenceText(read('prior-ref.obj'));assert.deepEqual(prevValidate.decode(oldCode),prevValidate.decode(oldRef));assert.deepEqual(oldCode,oldRef);
  const candidateObj=compilePair(f.source,'windows-x64').object;
  assert.deepEqual(compilePair(f.source,'windows-x64').object,candidateObj);
  const code=validateObject(candidateObj);assert.equal(code.length,80);
  assert.equal(hash(code),'22cc5be58bbc614cfc6158695e94d52d1a17f5f8885e246477f0089ae3a14d1f');
  assert.equal(hash(candidateObj),'a52480686d6f5fc59e48a6f5306169e00da1bc89ce68b10585e43786a633354b');
  write('Candidate.obj',candidateObj);write('reference.asm',reference(f));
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
  const C=path.join(__dirname,'pair132-control.c'),R=path.join(__dirname,'pair132-control.rs'),H=path.join(__dirname,'pair132-host.c');
  assert.deepEqual({host:hash(fs.readFileSync(H)),c:hash(fs.readFileSync(C)),rust:hash(fs.readFileSync(R))},
    {host:'a54c19c134094cab079e076d1307d63700269c3237ca5b34dabb90f995d8e2f0',c:'14ac3265fd4c66c7ed8cbc4ea0252fb08b1bc35b30fdf4ecfafff15c902e622c',rust:'c2ec72fe6f5ad560ccbd068aa98738be6a6ad5fcae1d5d6d7d36817f0e2a9001'});
  tool('cl.exe',['/nologo','/O2','/W4','/WX','/TC','/c','/GS-','/Zl','/Gy','/FoC-checked.obj',C]);
  tool('rustc',['--edition=2021','--crate-type=lib','--emit=obj','-Copt-level=3','-Coverflow-checks=yes','-Cpanic=abort',R,'-o','Rust-checked.obj']);
  tool('cl.exe',['/nologo','/O2','/W4','/WX','/std:c11','/TC','/c','/Fohost.obj',H]);
  const arms=['Baseline','Candidate','C-checked','Rust-checked'],build={},edges=f.pairs.map(([a,b])=>[a,b,expected(f,[a,b])]);
  for(const [a,b,e]of edges)assert.equal(interpreted(f,a,b),e);
  let positive=0,negative=0;
  const rows=Array.from({length:256},(_,i)=>{
    const n=1+(i*811+211)%1427,x=(i*157+73)%257-128;
    let want=BigInt(x);for(let j=0;j<n;j++){if(want>=0n){want+=BigInt(j);positive++;}else{want-=1n;negative++;}}
    assert.equal(expected(f,[n,x]),want);assert.equal(interpreted(f,n,x),want);
    return [n,x,want];
  });
  for(const col of [0,1])assert.equal(new Set(rows.map(r=>r[col])).size,256);
  assert.ok(positive>0&&negative>0);assert.equal(positive+negative,184319);
  const data=pack(rows),faults=pack(edges),checksum=BigInt.asUintN(64,256n*rows.reduce((s,r)=>s+r[2],0n));
  let probes=0,verified=0;
  for(const arm of arms){
    const obj=read(arm+'.obj'),leaf=arm==='Baseline'?prevValidate.validateObject(obj):arm==='Candidate'?validateObject(obj):controlText(obj);
    const strict=arm==='Baseline'||arm==='Candidate';
    const refObject=arm==='Baseline'?'prior-ref.obj':'reference.obj',testedRef=arm==='Baseline'?oldRef:ref;
    const probe=strict?'probe-strict.obj':'probe-controls.obj',probeExe=arm+'-probe.exe',probeMap=arm+'-probe.map';
    tool(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64','/incremental:no','/Brepro','/WX',
      '/map:'+probeMap,'/out:'+probeExe,arm+'.obj',refObject,probe,sdk]);
    verifyLinked(read(probeExe),read(probeMap).toString('utf8'),'pairi32',leaf);
    verifyLinked(read(probeExe),read(probeMap).toString('utf8'),'pairref',testedRef);
    const bytes=tool(path.join(dir,probeExe),[]);
    assert.equal(bytes.length,host.inputs.length*8);
    for(const [i,[a,b]]of host.inputs.entries())assert.equal(bytes.readBigInt64LE(i*8),expected(f,[a,b]));
    probes+=host.inputs.length*2;
    tool('cl.exe',['/nologo','host.obj',arm+'.obj','/Fe'+arm+'.exe','/link','/incremental:no','/Brepro','/WX','/map:'+arm+'.map']);
    const pe=read(arm+'.exe'),map=read(arm+'.map').toString('utf8');verifyLinked(pe,map,'pairi32',leaf);
    const sym=[...map.matchAll(/^\s*[0-9a-fA-F]{4}:[0-9a-fA-F]{8}\s+pairi32\s+([0-9a-fA-F]+)\s+.*$/gm)];assert.equal(sym.length,1);
    const va=BigInt('0x'+sym[0][1]),end=va+BigInt(leaf.length)-1n;
    const listing=tool(path.join(path.dirname(link),'dumpbin.exe'),['/DISASM:BYTES','/RANGE:0x'+va.toString(16)+',0x'+end.toString(16),arm+'.exe']).toString('utf8');
    assert.ok(listing.length<16000);
    const instructions=[],rawRows=[];let position=va;
    try {
      for(const row of listing.split(/\r?\n/)){
        const address=row.match(/^\s*([0-9a-fA-F]{8,16}):\s*(.*?)\s*$/);
        if(!address)continue;
        const addr=BigInt('0x'+address[1]);
        // /RANGE can include adjacent complete instructions; retain only
        // rows starting inside the independently mapped, verified symbol.
        if(addr<va||addr>end)continue;
        // DUMPBIN separates its byte column and mnemonic with padding.
        // Single-space byte tokens, then >=2 spaces (or a tab), are exact;
        // this avoids consuming a mnemonic such as "db" as another byte.
        const m=address[2].match(/^([0-9a-fA-F]{2}(?: [0-9a-fA-F]{2})*)(?: {2,}|\t+)(.+)$/);
        assert.ok(m,'unrecognized in-range byte column at 0x'+addr.toString(16)+': '+row);
        const bytes=Buffer.from(m[1].replace(/ /g,''),'hex');
        assert.equal(addr,position,'noncontiguous linked row: '+row+' expected 0x'+position.toString(16));
        assert.ok(bytes.length>0&&addr+BigInt(bytes.length)<=end+1n,'row extends linked symbol: '+row);
        assert.deepEqual(bytes,leaf.subarray(Number(addr-va),Number(addr-va)+bytes.length),'linked row byte mismatch: '+row);
        position+=BigInt(bytes.length);
        rawRows.push(row);instructions.push({offset:Number(addr-va),bytes:bytes.toString('hex'),instruction:m[2].trim()});
      }
      assert.equal(position,end+1n,'complete linked symbol disassembly: '+arm+' start='+va.toString(16)+' end='+end.toString(16));
    }catch(err){
      console.error('Bounded DUMPBIN listing '+arm+' verified symbol 0x'+va.toString(16)+'..0x'+end.toString(16)+'\n'+listing);
      throw err;
    }
    const disassembly={virtual_address:va.toString(16),bytes:leaf.length,instructions,raw_rows:rawRows};
    for(const [payload,n]of [[faults,edges.length],[data,rows.length]]){
      assert.equal(tool(path.join(dir,arm+'.exe'),['verify'],payload).toString().trim(),String(n));verified+=n;
    }
    build[arm]={object_sha256:hash(obj),code_sha256:hash(leaf),code_bytes:leaf.length,pe_sha256:hash(pe),pe_bytes:pe.length,
      probe_pe_sha256:hash(read(probeExe)),strict_shadow:strict,linked_disassembly:disassembly};
  }
  const schedule=[];
  for(let round=0;round<7;round++){
    const k=Math.floor(round/2)%arms.length,order=arms.slice(k).concat(arms.slice(0,k));if(round%2)order.reverse();
    const row={round,order,ns_per_call:{}};
    for(const arm of order){
      const [total,ticks,freq]=tool(path.join(dir,arm+'.exe'),['batch'],data).toString().trim().split(/\s+/).map(BigInt);
      assert.equal(total,checksum);assert.ok(ticks>0n&&freq>0n);
      row.ns_per_call[arm]={ns:Number(ticks)/Number(freq)*1e9/(256*256),ticks:ticks.toString(),freq:freq.toString(),checksum:total.toString()};
    }
    schedule.push(row);
  }
  const median=xs=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)],results={};
  for(const arm of arms){
    const samples=schedule.map(r=>r.ns_per_call[arm].ns);
    const delta=schedule.map(r=>r.ns_per_call[arm].ns-r.ns_per_call.Candidate.ns);
    results[arm]={median_ns:median(samples),min_ns:Math.min(...samples),max_ns:Math.max(...samples),samples_ns:samples,
      paired_peer_over_candidate:median(schedule.map(r=>r.ns_per_call[arm].ns/r.ns_per_call.Candidate.ns)),
      candidate_wins:delta.filter(x=>x>0).length,delta_ns_min:Math.min(...delta),delta_ns_max:Math.max(...delta)};
  }
  const ret={protocol:'windows-pair134-matched-mixed-threshold-v1',baseline_head:BASE,exact_head:SHA,source:f.source,source_sha256:hash(f.source),
    harness_head:tool('git',['-C',__dirname,'rev-parse','HEAD']).toString().trim(),input_sha256:hash(data),
    fixtures:rows.map(([n,x,y])=>[n,x,y.toString()]),fault_inputs:edges.map(([n,x,y])=>[n,x,y.toString()]),
    reference_code_sha256:hash(ref),reference_code_bytes:ref.length,baseline_reference_code_sha256:hash(oldRef),baseline_reference_code_bytes:oldRef.length,abi_probes:probes,preflight_checks:verified,
    timed_checks:7*4*256*256,passes:256,branch_visits_per_pass:{positive,negative},checksum:checksum.toString(),build,schedule,results,
    host:{image:process.env.ImageOS,image_version:process.env.ImageVersion,cpu:metadata('powershell.exe',['-NoProfile','-Command','(Get-CimInstance Win32_Processor).Name']).trim(),logical_cpus:os.cpus().length},
    toolchains:{node:process.version,msvc:metadata('cl.exe',['/Bv']),rust:metadata('rustc',['--version','--verbose'])},
    source_hashes:{host:hash(fs.readFileSync(H)),c:hash(fs.readFileSync(C)),rust:hash(fs.readFileSync(R))},
    limitations:['Exact #132 and #134 matched repeat-mixed-threshold private leaves; not #119 Linux threshold algorithm, not general throughput.','QPC in-process batch includes identical external call/checksum/check overhead; startup excluded.','Checks all runtime values; all timed inputs succeed; faults separately tested.','Seven interleaved rounds on hosted VM, not dedicated hardware; 256 passes per batch, same tool-specific controls.']};
  fs.writeFileSync(out,JSON.stringify(ret,null,2)+'\n');
  console.log('PAIR134_JSON_BEGIN');console.log(JSON.stringify(ret));console.log('PAIR134_JSON_END');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
