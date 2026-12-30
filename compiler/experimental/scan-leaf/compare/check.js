'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {execFileSync}=require('node:child_process');
const {run}=require('../../../../runelle/pure');
const {profilePure}=require('../../../../tools/profiler');
const {compile}=require('../leaf');
const {validate,validateLinked}=require('../validate');
const reference=require('../reference');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const source=fs.readFileSync(join(__dirname,'../../../../scan.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(source),'aa356f52d1186c221d343b444d410c3d9496eea3bbbed9893625977c7feb91bc');
const registers=process.argv[2]==='registers';
const copy=registers||process.argv[2]==='copy';
const fuel=copy||process.argv[2]==='fuel';
const mode=process.argv[fuel?3:2];
assert(process.argv.length<=(fuel?4:3)&&[undefined,'pilot','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const cwd=fs.mkdtempSync('/tmp/scan-compare-');
const names=fuel?['Prior','Runelle','C','Rust']:['Runelle','C','Rust'];
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},timeout:30000});
}
function build() {
  const local=name=>resolve(__dirname,name);
  const flags=['-O3','-std=c11','-Wall','-Wextra','-Werror','-c'];
  tool('cc',[...flags,local('bench.c'),'-o','host.o']);
  tool('cc',[...flags,local('snapshot.c'),'-o','snapshot.o']);
  tool('cc',[...flags,local('control.c'),'-o','C.o']);
  tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
    local('control.rs'),'-o','Rust.a']);
  tool('as',['--64','-o','probe.o',local('../probe.s')]);
  tool('as',['--64','-o','staged.o',local('staged.s')]);
  const {object,ops}=compile(source,'linux-x64');
  assert.equal(sha(object),'3d80710b2599fb85bd27ef4696debe252fe2c8cda773b2b571a96148bf0d1ad9');
  tool('as',['--64','-o','ref.o'],reference(ops));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code);
  fs.writeFileSync(join(cwd,fuel?'Prior.o':'Runelle.o'),object);
  let candidate,prior=code;
  if(fuel) {
    const fast=require('../fuel').compileFuel(source,'linux-x64');
    assert.equal(require('../fuel/proof')(ops,fast.ops),24);
    assert.equal(sha(fast.object),'f49403cd682eaf7267a38886af94764bc9b591fb6dd4f16ec6c19b8ccdba5e10');
    tool('as',['--64','-o','fuel.o'],reference(fast.ops));
    assert.match(tool('readelf',['-r','fuel.o']).toString(),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','fuel.o','fuel.bin']);
    candidate=fs.readFileSync(join(cwd,'fuel.bin'));
    validate(fast.object,candidate);
    fs.writeFileSync(join(cwd,copy?'Prior.o':'Runelle.o'),fast.object);
    if(copy) {
      prior=candidate;
      const next=require('../copy').compileCopy(source,'linux-x64');
      assert(require('../copy/proof')(fast.ops,next.ops));
      assert.equal(sha(next.object),'6e0475fa6e2002f2a63649da1a2c0a66888c1cc36414495603cf22c29814d4cd');
      tool('as',['--64','-o','copy.o'],reference(next.ops));
      assert.match(tool('readelf',['-r','copy.o']).toString(),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','copy.o','copy.bin']);
      candidate=fs.readFileSync(join(cwd,'copy.bin'));
      validate(next.object,candidate);
      fs.writeFileSync(join(cwd,registers?'Prior.o':'Runelle.o'),next.object);
      if(registers) {
        prior=candidate;
        const reg=require('../registers').compileRegisters(source,'linux-x64');
        assert.deepEqual(reg.ops,next.ops);
        assert(require('../registers/proof')(reg.ops,reg.regs));
        assert.equal(sha(reg.object),'2b41fb049dd8ff39d0b4db825b1ede546f075e40c957d8e528721a1e8583d9f3');
        tool('as',['--64','-o','reg.o'],reference(reg.ops,reg.regs));
        assert.match(tool('readelf',['-r','reg.o']).toString(),/There are no relocations/);
        tool('objcopy',['-O','binary','-j','.text','reg.o','reg.bin']);
        candidate=fs.readFileSync(join(cwd,'reg.bin'));
        validate(reg.object,candidate);
        fs.writeFileSync(join(cwd,'Runelle.o'),reg.object);
      }
    }
  }
  for(const name of names) {
    tool('cc',['host.o','snapshot.o','probe.o','staged.o',name+(name==='Rust'?'.a':'.o'),
      '-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    if(name==='Runelle') validateLinked(cwd,tool,candidate??code);
    if(name==='Prior') validateLinked(cwd,tool,prior);
    const asm=tool('objdump',['-dw','--disassemble=read256','main']).toString();
    assert(asm.includes('<read256>:'));
    console.error(name,asm);
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
}
function random(seed) {
  return n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);};
}
function sets() {
  const rng=random(398435);
  return ['mixed','digits','early'].map(key=>{
    const views=Array.from({length:256},(_,i)=>{
      const n=key==='mixed'?(i*137+51)%257:192+rng(65);
      const width=key==='mixed'?rng(n+1):key==='digits'?n:rng(5);
      const buf=Buffer.alloc(n);
      for(let j=0;j<n;j++) buf[j]=j<width?48+rng(10):j===width?[0,47,58,255][rng(4)]:rng(256);
      return buf;
    });
    return {key,views};
  });
}
function verify(views) {
  const rows=[],want=[];
  for(const input of views) {
    const row=Buffer.alloc(260);row.writeUInt32LE(input.length);row.set(input,4);
    const value=run(source,input);
    const p=profilePure(source,{input,maxTraceEvents:0});
    assert.equal(p.value,value);assert.deepEqual(input,row.subarray(4,4+input.length));
    rows.push(row);want.push([value,p.fuel.used]);
  }
  const data=Buffer.concat(rows);
  const digest=(a,b)=>BigInt(a)*4294967291n+BigInt(b);
  const checksum=f=>BigInt.asUintN(64,256n*views.reduce((acc,v,i)=>acc+f(v,i),0n));
  const sum=checksum((_,i)=>digest(...want[i]));
  const abi=checksum(v=>digest(v.length,v[0]??0));
  for(const length of [257,258,65535,2147483648,4294967295]) {
    const bad=Buffer.alloc(260,255);bad.writeUInt32LE(length);
    rows.push(bad);want.push([2147483651,0]);
  }
  for(const name of names) {
    const exe='./'+name;
    assert.throws(()=>tool(exe,['verify'],Buffer.alloc(259)),e=>e.status===4);
    const out=tool(exe,['verify'],Buffer.concat(rows));
    assert.equal(out.length,16*rows.length);
    want.forEach(([v,f],i)=>{
      assert.equal(out.readBigInt64LE(i*16),BigInt(v));
      assert.equal(out.readBigUInt64LE(i*16+8),BigInt(f));
    });
  }
  console.error(views.length,'valid + 5 malformed per implementation',sha(data));
  return {data,sum,abi};
}
function study() {
  // Run all original mutation, refusal, source and holdout checks first.
  console.error(tool(process.execPath,[join(__dirname,'../qualify.js')]).toString());
  if(fuel) console.error(tool(process.execPath,[join(__dirname,'../qualify.js'),'fuel']).toString());
  if(copy) console.error(tool(process.execPath,[join(__dirname,'../qualify.js'),'copy']).toString());
  if(registers) console.error(tool(process.execPath,[join(__dirname,'../qualify.js'),'registers']).toString());
  build();
  const original=[];
  for(let n=0;n<=256;n++) original.push(Buffer.alloc(n,48+n%10));
  for(let i=0;i<256;i++) {
    const b=Buffer.alloc(258,57);b[1+i]=i%2?255:47;
    original.push(b.subarray(1,257),Buffer.from([i,48,57]));
  }
  verify(original);
  const inputs=sets().map(({key,views})=>({key,...verify(views)}));
  if(!mode) return;
  const rng=random(mode==='pilot'?13337:572623);
  console.log('shape,round,name,changing_ns,staged_ns,abi_ns,snapshot_ns,startup_ns,checksum');
  for(const {key,data,sum,abi} of inputs) {
    function batch(name) {
      const [got,setup,...times]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(got),sum);assert.equal(BigInt(setup),abi);
      assert(times.length===4&&times.every(n=>+n>0));
      return times.map(n=>+n/65536);
    }
    for(const name of names) batch(name);
    const orders=[];
    for(let i=0;i<(mode==='pilot'?1:2);i++) {
      if(fuel) {
        for(let pair=0;pair<3;pair++) {
          const order=names.slice();
          for(let j=3;j>0;j--) {
            const k=rng(j+1);
            [order[k],order[j]]=[order[j],order[k]];
          }
          orders.push(order,order.slice().reverse());
        }
        continue;
      }
      const block=names.flatMap(a=>names.filter(b=>b!==a).map(b=>[a,b,names.find(c=>c!==a&&c!==b)]));
      while(block.length) orders.push(block.splice(rng(block.length),1)[0]);
    }
    for(const [round,order] of orders.entries()) for(const name of order) {
      const start=process.hrtime.bigint();
      const ready=tool('./'+name,[]);
      const time=process.hrtime.bigint()-start;
      assert.equal(ready.toString(),'ready\n');
      const times=batch(name);
      console.log([key,round,name,...times,time,sum].join(','));
    }
  }
}
try {study();} finally {fs.rmSync(cwd,{recursive:true,force:true});}
