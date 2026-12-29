'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {validate,linked}=require('../bytes-native-checks');
const {pack,open}=require('./model');
const {lower}=require('./ir');
const {prepare}=require('./result');
const {compile}=require('./single');
const bounds=require('./single-bounds');

function fixtures(cap) {
  const list=[];
  function add(text,budget) { list.push([pack(text),budget,cap,0]); }
  for (const text of [null,'','A','AAA','AAAA','AQID','/+/+','YQ==','YWc=',
    'AA=A','AB==','AAB=','AA==AAAA','AA\ud800A','AA\u0141A','AA\uffffA','!!!!',
    'Z'.repeat(124)+'YQ==','Z'.repeat(124)+'AB==','Z'.repeat(127)+'!'])
    for (const b of [0,1,2,3,4,126,127,128,256]) add(text,b);
  for (let n=0;n<=96;n++) {
    const s=Buffer.from(Array.from({length:n},(_,i)=>(i*109+n*23)&255)).toString('base64');
    add(s,256);
  }
  if (cap===24) {
    let entries=0;
    require('./corpus')((...slots)=>{ for (const s of slots) { add(s,256); entries++; } });
    assert.equal(entries,5684);
    for (const text of ['A'.repeat(128),'Z'.repeat(124)+'AA==','A'.repeat(124)+'AAB=',
      'A'.repeat(124)+'AA=A','A'.repeat(127)+'\udfff'])
      for (let b=0;b<=256;b++) add(text,b);
    for (let n=0;n<=128;n++) add('A'.repeat(n),256);
    for (let i=0;i<128;i++) {
      const s='A'.repeat(i)+'!'+'A'.repeat(127-i);
      add(s,i); add(s,i+1);
    }
  }
  for (const [frame,b,k] of [[pack(),1,cap],[pack(null,'A'),0,cap],
    [pack('A'.repeat(128),'B'.repeat(128),null,null),256,cap],
    [pack('AA=='),257,cap],[pack('AA=='),0xffffffff,cap],
    [pack('AA=='),4,(cap+1)%25],[pack('AA=='),4,0xffffffff]])
    list.push([frame,b,k,1]);
  for (const [offset,v] of [[0,0],[4,5],[5,1],[8,129],[10,0],[527,1]]) {
    const f=pack('!AAA'); f[offset]=v; list.push([f,0,cap,2]);
  }
  return list;
}

test('closed single scan, all caps and deterministic foreign objects',()=>{
  const hash=createHash('sha256');
  for (let k=0;k<=24;k++) {
    const obj=compile(lower(k));
    validate(obj,obj.subarray(480));
    hash.update(obj);
  }
  assert.equal(hash.digest('hex'),'9b2dc8e132630656add4a41ff647e89d5fd6119d620ae4ba8f9ff4b86848aeef');
  const bad=JSON.parse(lower(0));
  bad[2][1][4]=1;
  assert.throws(()=>compile(JSON.stringify(bad)),/InvalidBatchIR/);
  assert.throws(()=>compile(''),/InvalidBatchIR/);
  assert.throws(()=>qualify(null,{arch:'arm64',platform:'linux'}),/Requires Linux x64/);
});

function qualify(t,host=process) {
  for (const h of [host,process]) if (h.platform!=='linux'||h.arch!=='x64') throw Error('Requires Linux x64');
  const cwd=fs.mkdtempSync('/tmp/runelle-single-');
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const read=name=>fs.readFileSync(join(cwd,name));
  const write=(name,data)=>fs.writeFileSync(join(cwd,name),data);
  const tool=(file,args)=>execFileSync(file,args,{cwd,timeout:15000,maxBuffer:2**22,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  tool('cc',['-std=c11','-Wall','-Werror','-O2','-c',join(__dirname,'single-host.c'),'-o','host.o']);
  let valid=0,invalid=0,absent=0,limits=0,refused=0,malformed=0;
  for (let cap=0;cap<=24;cap++) {
    const wire=lower(cap),obj=compile(wire);
    tool('as',['--64','--defsym','CAP='+cap,'-o','ref.o',join(__dirname,'single.s')]);
    assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code=read('ref.bin');
    validate(obj,code);
    const listing=String(tool('objdump',['--no-show-raw-insn','-d','-M','intel','ref.o']));
    bounds(listing);
    if (!cap) {
      assert.throws(()=>bounds(listing.replace('r9d,edx','r9d,ecx')));
      assert.throws(()=>bounds(listing.replace('r11*1+0x14','r11*1+0x24')));
    }
    for (const offset of [18,160,413,424,480,obj.length-1]) {
      const bad=Buffer.from(obj); bad[offset]^=1;
      assert.throws(()=>validate(bad,code),assert.AssertionError);
    }
    const list=fixtures(cap);
    assert(list.length<=12000);
    const data=Buffer.alloc(list.length*536);
    list.forEach(([frame,b,k],i)=>{
      assert.equal(frame.length,528);
      data.set(frame,536*i);
      data.writeUInt32LE(b,536*i+528);
      data.writeUInt32LE(k,536*i+532);
    });
    write('vectors.bin',data);
    write('data.s','.section .rodata,"a"\n.balign 4\n.globl count,vectors\ncount: .long '+list.length+
      '\nvectors: .incbin "vectors.bin"\n.section .note.GNU-stack,"",@progbits\n');
    tool('as',['--64','-o','data.o','data.s']);
    write('single.o',obj);
    tool('cc',['host.o','data.o','single.o','-Wl,-z,noexecstack,--fatal-warnings','-o','probe']);
    const exe=read('probe'),symbols=String(tool('readelf',['-Ws','probe']));
    const sections=String(tool('readelf',['-WS','probe']));
    const start=linked(exe,symbols,sections,code);
    exe[start+code.length-1]^=1;
    assert.throws(()=>linked(exe,symbols,sections,code),assert.AssertionError);
    const out=tool('./probe',[]);
    assert.equal(out.length,129*list.length);
    list.forEach(([f,b,,status],i)=>{
      const record=out.subarray(i*129+1,(i+1)*129);
      assert.equal(out[i*129],status);
      if (status) {
        assert.deepEqual(record,Buffer.alloc(128));
        if (status===2) { assert.throws(()=>open(f),/InvalidBatchFrame/); malformed++; }
        else refused++;
        return;
      }
      const call=prepare(wire,f,b);
      assert.deepEqual(record,Buffer.from(call.write()));
      const result=call.read(record);
      if (result.kind==='ScanLimit') limits++;
      else if (result.results[0].kind==='Valid') valid++;
      else if (result.results[0].kind==='Invalid') invalid++;
      else absent++;
    });
  }
  t.diagnostic(JSON.stringify({valid,invalid,absent,limits,refused,malformed}));
}
if (process.platform==='linux' && process.arch==='x64')
  test('qualified single-entry native scans',t=>qualify(t));
else test('refuse single-entry execution locally',t=>assert.throws(()=>qualify(t),/Requires Linux x64/));
