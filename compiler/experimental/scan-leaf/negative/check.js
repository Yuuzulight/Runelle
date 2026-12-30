'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {execFileSync}=require('node:child_process');
const {run}=require('../../../../runelle/pure');
const {profilePure}=require('../../../../tools/profiler');
const {validate,validateLinked}=require('../validate');
const reference=require('../reference');
const {sha,entry,source,sources}=require('./source');
const immediate=process.argv[2]==='immediate';
const mapped=immediate||process.argv[2]==='map';
const mode=process.argv[mapped?3:2];
assert(process.argv.length<=(mapped?4:3)&&[undefined,'pilot','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const cwd=fs.mkdtempSync('/tmp/scan-compare-');
const names=mapped?['Prior','Runelle','C','Rust','CTable','RustTable']:['Runelle','C','Rust'];
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},timeout:30000});
}
function build() {
  const local=name=>resolve(__dirname,name);
  const flags=['-O3','-std=c11','-Wall','-Wextra','-Werror','-c'];
  tool('cc',[...flags,...(immediate?['-DLARGE_BATCH']:[]),local('../compare/bench.c'),'-o','host.o']);
  tool('cc',[...flags,local('../compare/snapshot.c'),'-o','snapshot.o']);
  tool('cc',[...flags,local('control.c'),'-o','C.o']);
  tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
    local('control.rs'),'-o','Rust.a']);
  if(mapped) {
    tool('cc',[...flags,'-DTABLE',local('control.c'),'-o','CTable.o']);
    tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
      '--cfg','table',local('control.rs'),'-o','RustTable.a']);
  }
  tool('as',['--64','-o','probe.o',local('../probe.s')]);
  tool('as',['--64','-o','staged.o',local('../compare/staged.s')]);
  const compile=require('./index').compileBaseline;
  const base=compile(source,'linux-x64');
  const {regs}=base;
  assert.deepEqual(base,compile(source,'linux-x64'));
  assert.throws(()=>require('../leaf').compile(source,'linux-x64'),/Unsupported byte leaf/);
  assert.throws(()=>compile(source,'win32-x64'),/Unsupported target/);
  assert.equal(base.ops.find(o=>o[0]==='reserve')[1],36);
  function assemble(name,plan,hash) {
    if(hash) assert.equal(sha(plan.object),hash);
    tool('as',['--64','-o','ref.o'],reference(plan.ops,plan.regs));
    assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code=fs.readFileSync(join(cwd,'ref.bin'));
    validate(plan.object,code);
    fs.writeFileSync(join(cwd,name+'.o'),plan.object);
    return code;
  }
  let prior=assemble(mapped?'Prior':'Runelle',base,'073b4a2c6d202a2932bc87b630615a616a50f4cfd82deb1a4018a9f4336b17d6');
  let candidate=prior;
  if(mapped) {
    const next=require('../bytemap').compileMap;
    const current=next(source,'linux-x64');
    const proof=require('../bytemap/proof');
    assert.deepEqual(next(source,'linux-x64'),current);
    assert.deepEqual(current.regs,regs);
    assert(proof(base.ops,current.ops,regs));
    const at=current.ops.findIndex(o=>o[0]==='mapByte');
    for(const bit of [1,256]) {
      const bad=structuredClone(current.ops);
      bad[at][1][55]^=bit;
      assert.equal(proof(base.ops,bad,regs),false);
    }
    const badGuard=structuredClone(current.ops);
    badGuard.find(o=>o[0]==='reserve')[1]--;
    assert.equal(proof(base.ops,badGuard,regs),false);
    const badStore=structuredClone(current.ops);
    badStore[at+1][1]=3068;
    assert.equal(proof(base.ops,badStore,regs),false);
    const overflow=structuredClone(base.ops);
    const sub=overflow.findIndex((o,i)=>i>at&&o[0]==='sub');
    // Replace the subtrahend with MIN. Only selected nonnegative
    // inputs overflow. Neither plan nor table is executed here.
    overflow[overflow.findLastIndex((o,i)=>i<sub&&o[0]==='imm')][1]=-2147483648;
    assert.equal(proof(overflow,current.ops,regs),false);
    assert.equal(proof(base.ops,current.ops,new Map(regs).set(0,11)),false);
    candidate=assemble(immediate?'Prior':'Runelle',current,'52265b57e6f2537acff2b4d8242f781d8b6d9ebd78d97b3abc03acc7b361a026');
    require('./holdouts')(tool,assemble,cwd);
    if(immediate) {
      prior=candidate;
      const compileImmediate=require('../immediate').compileImmediate;
      const result=compileImmediate(source,'linux-x64');
      assert.deepEqual(result,compileImmediate(source,'linux-x64'));
      assert.deepEqual(result.regs,regs);
      assert(require('../immediate/proof')(current.ops,result.ops,regs));
      require('../immediate/test').mutations(current.ops,result.ops,regs);
      candidate=assemble('Runelle',result,'7a144e3eb637ddfb7b8033c7da298cd9fe94e9aeb4d2fb50377cec40f567d483');
      require('./holdouts')(tool,assemble,cwd,compileImmediate);
    }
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
function sets(seed=3562) {
  const rng=random(seed);
  return ['numbers','mixed','padded'].map(key=>{
    const views=Array.from({length:256},(_,i)=>{
      const v=String(rng(2147483649));
      if(key==='numbers') return Buffer.from(v.slice(0,1+rng(v.length)));
      if(key==='padded') return Buffer.from(v.padStart(12+rng(21),'0'));
      if(i%4===0) return Buffer.from(v);
      if(i%4===1) return Buffer.from(String(2147483649+rng(7000000000)));
      const j=rng(v.length);
      return Buffer.from(v.slice(0,j)+(i%4===2?'x':'-')+v.slice(j));
    });
    return {key,views};
  });
}
function verify(views) {
  const rows=[],want=[];
  for(const input of views) {
    const row=Buffer.alloc(260);row.writeUInt32LE(input.length);row.set(input,4);
    const p=profilePure(entry,{sources,input,maxTraceEvents:0});
    const flat=profilePure(source,{input,maxTraceEvents:0});
    assert.deepEqual([flat.value,flat.fault?.code,flat.fuel.used],[p.value,p.fault?.code,p.fuel.used]);
    let value;
    try {value=run(entry,input,sources);assert.equal(value,p.value);}
    catch(e) {
      assert.equal(e.detail?.code,'Overflow');
      assert.equal(p.fault?.code,'Overflow');value=2147483648;
    }
    assert.deepEqual(input,row.subarray(4,4+input.length));
    if(immediate) assert.deepEqual(require('../immediate/test').oracle(input),[value,p.fuel.used]);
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
  const original=['','0','00042','-1','1x2','2147483647','2147483648','2147483649','9999999999',
    '2147483648x','2147483649x','x2147483649','0'.repeat(255)+'x'].map(x=>Buffer.from(x));
  for(let n=1;n<=256;n++) original.push(Buffer.alloc(n,48));
  for(let c=0;c<256;c++) original.push(Buffer.from([c]),Buffer.from([57,c,49,48]));
  verify(original);
  const larger=sets();
  if(immediate) for(const seed of [7091,8137,9281]) {
    sets(seed).forEach(({views},i)=>larger[i].views.push(...views));
  }
  const inputs=larger.map(({key,views})=>({key,...verify(views)}));
  if(!mode) return;
  const rng=random(mode==='pilot'?13337:572623);
  console.log('shape,round,name,changing_ns,staged_ns,abi_ns,snapshot_ns,startup_ns,checksum');
  for(const {key,data,sum,abi} of inputs) {
    function batch(name) {
      const [got,setup,...times]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(got),sum);assert.equal(BigInt(setup),abi);
      assert(times.length===4&&times.every(n=>+n>0));
      return times.map(n=>+n/(immediate?262144:65536));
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
