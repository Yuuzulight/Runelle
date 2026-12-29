'use strict';
const fs=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {validate,linked}=require('../bytes-native-checks');
const {pack}=require('./model');
const {lower}=require('./ir');
const {prepare}=require('./result');
const stage=require('./scan-stage');

assert(process.platform==='linux' && process.arch==='x64' && process.argv.length===2);
const cwd=fs.mkdtempSync('/tmp/runelle-batch-time-');
try {
  const read=name=>fs.readFileSync(join(cwd,name));
  const write=(name,data)=>fs.writeFileSync(join(cwd,name),data);
  const tool=(file,args)=>execFileSync(file,args,{cwd,timeout:15000,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  const full=Array(4).fill('AB+/'.repeat(16));
  const cases=[
    [['AQID','YQ==','////','YWc='],256],
    [full,256],
    [['!AAA',null,'AB==','Z'.repeat(64)],256],
    [full,255],
  ];
  const data=Buffer.alloc(658*cases.length);
  cases.forEach(([slots,budget],i)=>{
    const f=pack(...slots);
    const owner=prepare(lower(24),f,budget),bytes=owner.write();
    owner.read(bytes);
    data.set(f,658*i);
    data.set(bytes,658*i+528);
    data.writeUInt16LE(budget,658*i+656);
  });
  write('vectors.bin',data);
  write('data.s','.section .rodata,"a"\n.balign 4\n.globl count,vectors\ncount: .long 4\nvectors: .incbin "vectors.bin"\n.section .note.GNU-stack,"",@progbits\n');
  tool('as',['--64','-o','data.o','data.s']);
  const codes=new Map();
  for (const name of ['extract','classic']) {
    const {obj,code}=stage(tool,read,24,name==='extract');
    const renamed=Buffer.from(obj);
    assert.equal(renamed.write(name,471,'ascii'),7);
    const restored=Buffer.from(renamed);
    restored.write('extract',471);
    validate(restored,code);
    write(name+'.o',renamed);
    codes.set(name,code);
  }
  tool('cc',['-std=c11','-O3','-Wall','-Werror',join(__dirname,'batch-diagnostic.c'),
    'data.o','extract.o','classic.o','-Wl,-z,noexecstack,--fatal-warnings','-o','probe']);
  const exe=read('probe'),symbols=String(tool('readelf',['-Ws','probe']));
  const sections=String(tool('readelf',['-WS','probe']));
  for (const [name,code] of codes) {
    const index=linked(exe,symbols,sections,code,name);
    const bad=Buffer.from(exe);
    bad[index]^=1;
    assert.throws(()=>linked(bad,symbols,sections,code,name),assert.AssertionError);
  }
  process.stdout.write(tool('./probe',[]));
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
