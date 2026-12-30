'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {execFileSync}=require('node:child_process');
const {run}=require('../../../../runelle/pure');
const {profilePure}=require('../../../../tools/profiler');
const {compileRegisters:compile}=require('../registers');
const {validate,validateLinked}=require('../validate');
const reference=require('../reference');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const {source,lexer}=require('./source');
const mode=process.argv[2];
assert(process.argv.length<=3&&[undefined,'pilot','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const cwd=fs.mkdtempSync('/tmp/scan-compare-');
const names=['Runelle','C','Rust'];
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},timeout:30000});
}
function build() {
  const local=name=>resolve(__dirname,name);
  const flags=['-O3','-std=c11','-Wall','-Wextra','-Werror','-c'];
  tool('cc',[...flags,local('../compare/bench.c'),'-o','host.o']);
  tool('cc',[...flags,local('../compare/snapshot.c'),'-o','snapshot.o']);
  tool('cc',[...flags,local('control.c'),'-o','C.o']);
  tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
    local('control.rs'),'-o','Rust.a']);
  tool('as',['--64','-o','probe.o',local('../probe.s')]);
  tool('as',['--64','-o','staged.o',local('../compare/staged.s')]);
  const {object,ops,regs}=compile(source,'linux-x64');
  assert.equal(sha(object),'5cd77d7b9b0092ba94d93c7d06f8a7b93b9b0f10612009508ca22010295f5d65');
  tool('as',['--64','-o','ref.o'],reference(ops,regs));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code);
  const prev=require('../copy').compileCopy(source,'linux-x64');
  assert.deepEqual(ops,prev.ops);
  assert(require('../registers/proof')(ops,regs));
  fs.writeFileSync(join(cwd,'Runelle.o'),object);
  for(const name of names) {
    tool('cc',['host.o','snapshot.o','probe.o','staged.o',name+(name==='Rust'?'.a':'.o'),
      '-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    if(name==='Runelle') validateLinked(cwd,tool,code);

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
  const rng=random(3562);
  return ['mixed','digits','suffix'].map(key=>{
    const views=Array.from({length:256},()=>{
      const n=101+rng(156);
      const digits=key==='digits'?n:key==='suffix'?1+rng(4):1+rng(n);
      const end=key==='mixed'?digits+rng(n-digits+1):n;
      return Buffer.from(Array.from({length:n},(_,j)=>j<digits?48+rng(10):
        j<end?(rng(2)?65:97)+rng(26):j===end?46:rng(256)));
    });
    return {key,views};
  });
}
function verify(views) {
  const rows=[],want=[];
  for(const input of views) {
    const row=Buffer.alloc(260);row.writeUInt32LE(input.length);row.set(input,4);
    const value=run(source,input);
    assert(input[0]>=48&&input[0]<=57);
    const token=input.toString('latin1').match(/^[0-9]+[A-Za-z]*/)[0];
    assert.equal(value,token.length);
    // For n > 100 the original lexer admits one token on the page.
    if(input.length>100) assert.equal(run(lexer,input),value===input.length?0:value);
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
  build();
  const original=[];
  for(let n=1;n<=256;n++) original.push(Buffer.alloc(n,48+n%10));
  for(let c=0;c<256;c++) original.push(Buffer.from([48,c,65,57]),Buffer.from([49,97,c,122]));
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
