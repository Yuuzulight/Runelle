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
const bounds=process.argv[2]==='bounds';
const mode=process.argv[bounds?3:2];
assert(process.argv.length<=(bounds?4:3)&&[undefined,'pilot','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const cwd=fs.mkdtempSync('/tmp/scan-compare-');
const names=['Prior','Runelle','C','Rust','CTable','RustTable'];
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
  tool('cc',[...flags,'-DTABLE',local('control.c'),'-o','CTable.o']);
  tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
    '--cfg','table',local('control.rs'),'-o','RustTable.a']);
  tool('as',['--64','-o','probe.o',local('../probe.s')]);
  tool('as',['--64','-o','staged.o',local('../compare/staged.s')]);
  const {ops,regs}=compile(source,'linux-x64');
  const leaf=require('../leaf').compile(source,'linux-x64');
  const fuel=require('../fuel').compileFuel(source,'linux-x64');
  assert.equal(require('../fuel/proof')(leaf.ops,fuel.ops),29);
  assert(require('../copy/proof')(fuel.ops,ops));
  assert(require('../registers/proof')(ops,regs));
  const previous=require('../byteclass').compileClass(source,'linux-x64');
  const current=require('../carry').compileCarry(source,'linux-x64');
  assert.deepEqual(current,require('../carry').compileCarry(source,'linux-x64'));
  assert.deepEqual(previous.regs,regs);
  assert.deepEqual(current.regs,regs);
  assert(require('../byteclass/proof')(ops,previous.ops,regs));
  assert(require('../carry/proof')(previous.ops,current.ops,regs));
  function assemble(name,plan,hash) {
    assert.equal(sha(plan.object),hash);
    tool('as',['--64','-o','ref.o'],reference(plan.ops,regs));
    assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code=fs.readFileSync(join(cwd,'ref.bin'));
    validate(plan.object,code);
    fs.writeFileSync(join(cwd,name+'.o'),plan.object);
    return code;
  }
  let prior=assemble('Prior',previous,'3b8100e92771e7b63d74273e917e01ad2d3d2c90fd836de80666e4ba70ac69f4');
  let candidate=assemble(bounds?'Prior':'Runelle',current,'75181df6aebac2a37457a9599e9445ac3376badd571950f28e8b5358871ab0f5');
  if(bounds) {
    prior=candidate;
    const next=require('../bounds').compileBounds;
    const result=next(source,'linux-x64');
    assert.deepEqual(result,next(source,'linux-x64'));
    assert.deepEqual(result.regs,regs);
    assert(require('../bounds/proof')(current.ops,result.ops,regs));
    require('../bounds/negative')(current.ops,result.ops,regs);
    candidate=assemble('Runelle',result,'2f3f90ff8078a797e84601f2046e6332cae268eeea837b788de1762df33c7737');
  }
  for(const name of names) {
    tool('cc',['host.o','snapshot.o','probe.o','staged.o',name+(name.startsWith('Rust')?'.a':'.o'),
      '-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    if(name==='Runelle') validateLinked(cwd,tool,candidate);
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
  const rng=random(3562);
  const letters='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_';
  const chars=letters+'0123456789';
  return ['mixed','names','early'].map(key=>{
    const views=Array.from({length:256},()=>{
      const n=101+rng(156);
      const end=key==='names'?n:key==='early'?1+rng(8):1+rng(n);
      return Buffer.from(Array.from({length:n},(_,j)=>j===0?letters.charCodeAt(rng(letters.length)):
        j<end?chars.charCodeAt(rng(chars.length)):j===end?46:rng(256)));
    });
    return {key,views};
  });
}
function verify(views) {
  const rows=[],want=[];
  for(const input of views) {
    const row=Buffer.alloc(260);row.writeUInt32LE(input.length);row.set(input,4);
    const value=run(source,input);
    const token=input.toString('latin1').match(/^[a-zA-Z_0-9]*/)[0];
    assert.equal(value,token.length);
    // For n > 100 the original lexer admits one token on the page.
    if(input.length>100&&/^[a-zA-Z_]/.test(token)) assert.equal(run(lexer,input),value===input.length?0:value);
    const p=profilePure(source,{input,maxTraceEvents:0});
    let cost=7+5*(input.length-value);
    for(const c of token) cost+=/[0-9]/.test(c)?29:/[A-Z]/.test(c)?21:23;
    if(value<input.length) {
      const c=input[value];
      cost+=(c<48?25:c<65?27:21)-5;
    }
    assert.equal(p.fuel.used,cost);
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
  const original=[Buffer.alloc(0)];
  for(let n=1;n<=256;n++) original.push(Buffer.alloc(n,65+n%26));
  for(let c=0;c<256;c++) original.push(Buffer.from([c]),Buffer.from([95,c,122,48]));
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
      for(let pair=0;pair<3;pair++) {
        const order=names.slice();
        for(let j=names.length-1;j>0;j--) {
          const k=rng(j+1);
          [order[k],order[j]]=[order[j],order[k]];
        }
        orders.push(order,order.slice().reverse());
      }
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
