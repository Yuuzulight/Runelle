'use strict';
// Trusted fixtures and numeric test records only, no external executable input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {compilePairRegisters,compilePairPath,compilePairCopies}=require('../linux-x64');
const {validate,validateLinked}=require('../validate');

const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const copies=process.argv[2]==='copies';
const prior=copies?compilePairPath:compilePairRegisters;
const fast=copies?compilePairCopies:compilePairPath;
const mode=process.argv[copies?3:2];
assert([undefined,'baseline','pilot','confirm'].includes(mode)&&process.argv.length<=(copies?4:3));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const lib=fs.readFileSync(join(__dirname,'../../../stdlib/math.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(lib),'e893468aa1e8ec0cfaf6ff572b66071dc4c0df8d886c59c44ab293d471e8067b');
function fixture() {
  const names=['trapStep','trapLimit','trapOverflow','rem_int','powCheckedStep','pow_checked'];
  const decl=names.map(f=>{
    const start=lib.indexOf('fn '+f+'(');
    assert(start>0);
    const body=lib.slice(start).split(/\n(?=(?:export )?fn |$)/)[0];
    return body.trim();
  });
  return ['program',lib.split('\n')[2],...decl,'return '+names.at(-1)+'(0,0)',''].join('\n');
}
const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
const cwd=fs.mkdtempSync('/tmp/runelle-power-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:15000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
function native(s,api,plan) {
  const {object,ops,bound,regs,skip}=api(s,'linux-x64');
  assert.deepEqual(api(s,'linux-x64').object,object);
  if(plan) {
    const old=prior(s,'linux-x64');
    if(copies) {
      assert.deepEqual(ops,old.ops);
      assert.deepEqual(regs,old.regs);
      assert.equal(bound,old.bound);
    }
    assert.deepEqual(ops,old.ops.filter(([op])=>op!=='charge'));
    assert(bound<=10000);
    console.error('bound',bound);
  }
  console.error('text',object.length-480,sha(object),'charges',ops.filter(o=>o[0]==='charge').length);
  tool('as',['--64','-o','ref.o'],require('../scan-leaf/reference')(ops.filter((_,i)=>!skip?.has(i)),regs,true));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code,true);
  for(const i of [18,196,414,480,object.length-1]) {
    const bad=Buffer.from(object);bad[i]^=1;
    assert.throws(()=>validate(bad,code,true),assert.AssertionError);
  }
  fs.writeFileSync(join(cwd,'main.o'),object);
  link();
  validateLinked(cwd,tool,code,true);
  const bad=Buffer.from(code);bad[0]^=1;
  assert.throws(()=>validateLinked(cwd,tool,bad,true),assert.AssertionError);
}
function check(data) {
  for(let i=0;i<data.length;i+=4096) {
    const chunk=data.subarray(i,i+4096);
    assert.equal(Number(tool('./main',['verify'],chunk)),chunk.length/16);
  }
}
const call=(s,a,b)=>s.replace(/\(0,0\)\n$/, '('+a+','+b+')\n');
function pack(s,rows,interpret=true) {
  const data=Buffer.alloc(16*rows.length);
  for(const [i,[a,b,want]] of rows.entries()) {
    if(interpret) {
      let got;
      try {got=run(call(s,a,b));}
      catch(e){got={Overflow:overflow,Division:division,Limit:limit}[e.detail?.code];}
      assert.equal(got,want,s+' '+a+','+b);
    }
    data.writeInt32LE(a,i*16);data.writeInt32LE(b,i*16+4);data.writeBigInt64LE(BigInt(want),i*16+8);
  }
  return data;
}
function holdouts() {
  const src=expr=>'program fn step(v:Int,i:Int)->Int { return v } fn entry(a:Int,b:Int)->Int { return '+expr+' } return entry(0,0)\n';
  function test(s,bound,rows) {
    const result=fast(s,'linux-x64');
    assert.equal(result.bound,bound);
    if(bound>10000) assert.deepEqual(result.object,prior(s,'linux-x64').object);
    for(const api of [prior,fast]) {
      native(s,api,api===fast&&bound<=10000);
      check(pack(s,rows));
    }
  }
  for(const cap of [9989,9990,9991]) {
    const s=src('if lt('+cap+',b) { 7 } else { repeat(b,a,step) }');
    assert.equal(profilePure(call(s,1,cap)).fuel.used,Math.min(cap+10,10000));
    test(s,cap+10,[[1,cap,cap===9991?limit:1],[1,cap+1,7],[1,-1,limit]]);
  }
  test(src('if lt(a,6) { repeat(a,div(1,b),step) } else { 8 }'),17,
    [[-1,0,division],[-1,1,limit],[5,1,1],[6,0,8],[min,0,division]]);
  test(src('if lt(a,0) { repeat(a,div(1,b),step) } else { 9 }'),12,
    [[-1,0,division],[-1,1,limit],[0,0,9]]);
  test(src('if lt(4,b) { 0 } else { repeat(a,b,step) }'),10001,[[9991,1,limit]]);
  test(src('if lt(4,b) { repeat(b,a,step) } else { 0 }'),10001,[[1,9991,limit]]);
  const scope=src('if lt(4,b) { 0 } else { work(b,a) }').replace('fn entry',
    'fn work(x:Int,y:Int)->Int { return repeat(y,x,step) } fn entry');
  test(scope,10001,[[9991,1,limit]]);
  const nested=src('if lt(4,b) { 0 } else { repeat(b,a,inner) }').replace('fn entry',
    'fn inner(x:Int,i:Int)->Int { return repeat(x,i,step) } fn entry');
  test(nested,10001,[[10000,1,limit]]);
  assert.throws(()=>fast(fixture(),'darwin-arm64'));
  assert.throws(()=>fast(call(fixture(),1,1),'linux-x64'));
  assert.throws(()=>fast(fixture(),'linux-x64',{}));
}
function study() {
  const title='pow_checked',source=fixture();
  function row(a,b) {
    if(b<0) return [a,b,limit];
    if(b>31&&Math.abs(a)>1) return [a,b,overflow];
    const v=BigInt(a)**BigInt(b);
    return [a,b,v<min||v>max?overflow:Number(v)];
  }
  const edges=[min,min+1,-46341,-46340,-3,-2,-1,0,1,2,3,46340,46341,max];
  const grid=edges.flatMap(a=>[min,-1,...Array.from({length:34},(_,i)=>i),max].map(b=>row(a,b)));
  for(const [a,b,want] of grid) {
    let value;
    try {value=run('program import math.'+title+' return '+title+'('+[a,b]+')',undefined,[lib]);}
    catch(e){value={Overflow:overflow,Limit:limit}[e.detail?.code];}
    assert.equal(value,want);
  }
  const extra=[pack(source,grid)];
  const sets=['regular','mixed'].map(kind=>{
    let state=31337;
    const next=()=>state=(Math.imul(1664525,state)+1013904223)>>>0;
    const rows=Array.from({length:256},(_,i)=>{
      const a=next()>>>8,b=next()>>>8;
      if(kind==='mixed'&&i%2===0) return grid[a%grid.length];
      const base=[2,-2,3,-3,4,-4,5,-5][a%8];
      const maxExp=[30,31,19,19,15,15,13,13][a%8];
      return row(base,1+b%maxExp);
    });
    console.error(kind,rows.filter(r=>r[2]===overflow).length,'overflow',rows.filter(r=>r[2]===limit).length,'limit');
    return {key:title+'-'+kind,data:pack(source,rows),sum:BigInt.asUintN(64,2048n*rows.reduce((v,r)=>v+BigInt(r[2]),0n))};
  });
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c','-DCURSOR_BATCH',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);

  if(mode!=='baseline') {
    holdouts();
    assert.equal(sha(prior(source,'linux-x64').object),copies?'52658e62f092f22c57cc0bfe6d3ccec889947e0e4b6f8a7d41d8c51f79608d36':'a508920c22ffc90c4d76efcd7306ab9d689bd2e1c83453dc64b382604ee2f452');
    const result=fast(source,'linux-x64');
    assert(result.regs?.size);
    if(copies) {
      assert(result.skip?.size);
      console.error('removed',result.skip.size);
      require('./copies/check')({native,check,pack,fast,prior});
    }
    assert.equal(result.bound,3+6*4+6+31*8);
    for(const [a,b] of grid) assert(profilePure(call(source,a,b)).fuel.used<=281);
    assert.equal(profilePure(call(source,-2,31)).fuel.used,281);
  }
  const names=mode==='baseline'?['Prior','C','Rust']:['Prior','Runelle','C','Rust'];
  for(const name of names) {
    if(name==='Prior') native(source,prior,false);
    else if(name==='Runelle') native(source,fast,true);
    else {
      if(name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        join(__dirname,'control.rs'),'-o','main.o']);
      link();
    }
    for(const data of extra) check(data);
    for(const {data} of sets) check(data);
    console.error(name,grid.length+512,'verified',tool('objdump',['-dw','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if(!mode) return;
  let seed=mode!=='confirm'?0x25179:0x51991;
  console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for(const {data,sum,key} of sets) {
    let order;
    function batch(name) {
      const [checksum,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(checksum),sum);assert(+ns>0);
      return +ns/524288;
    }
    for(const name of names) batch(name);
    for(let i=0;i<(mode!=='confirm'?6:12);i++) {
      if(i%2) order.reverse();
      else {
        order=names.slice();
        for(let j=order.length-1;j>0;j--) {
          seed=(Math.imul(seed,1664525)+1013904223)>>>0;
          const k=Math.floor(seed/2**32*(j+1));
          [order[k],order[j]]=[order[j],order[k]];
        }
      }
      for(const name of order) {
        const start=process.hrtime.bigint();
        const ready=tool('./'+name,[]);
        const elapsed=process.hrtime.bigint()-start;
        assert.equal(ready.toString(),'ready\n');
        console.log([key,i,name,batch(name),sum,elapsed].join(','));
      }
    }
  }
}
try {study();} finally {fs.rmSync(cwd,{recursive:true,force:true});}
