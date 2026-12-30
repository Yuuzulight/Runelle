'use strict';
// Trusted fixtures and numeric test records only, no external executable input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {compilePairLocal,compilePairBudget,compilePairRegisters,compilePairDense}=require('../linux-x64');
const {validate,validateLinked}=require('../validate');

const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const registers=process.argv[2]==='registers';
const prior=registers?compilePairBudget:compilePairLocal;
const fast=registers?compilePairRegisters:compilePairBudget;
const mode=process.argv[registers?3:2];
assert([undefined,'baseline','pilot','confirm'].includes(mode)&&process.argv.length<=(registers?4:3));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const lib=fs.readFileSync(join(__dirname,'../../../stdlib/math.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(lib),'e893468aa1e8ec0cfaf6ff572b66071dc4c0df8d886c59c44ab293d471e8067b');
function fixture(lcm) {
  const names=lcm?['abs','negAbs','rem','gcdStep','gcd','lcm']:['abs_checked','rem_int','gcdCheckedStep','gcd_int'];
  const decl=names.map(f=>{
    const start=lib.indexOf('fn '+f+'(');
    assert(start>0);
    const body=lib.slice(start).split(/\n(?=(?:export )?fn |$)/)[0];
    return body.trim();
  });
  return ['program',lib.split('\n')[1],...decl,'return '+names.at(-1)+'(0,0)',''].join('\n');
}
const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
const cwd=fs.mkdtempSync('/tmp/runelle-euclid-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:15000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
function native(s,api,plan) {
  const {object,ops,bound,regs}=api(s,'linux-x64');
  assert.deepEqual(api(s,'linux-x64').object,object);
  if(plan) {
    const old=prior(s,'linux-x64');
    if(registers) {
      assert.deepEqual(ops,old.ops);
      assert.equal(bound,old.bound);
      if(ops.some(([op])=>op==='finished')) assert(regs?.size);
      else assert.deepEqual(object,old.object);
    }
    assert.deepEqual(ops,old.ops.filter(([op])=>op!=='charge'));
    assert(bound<=10000);
    console.error('bound',bound);
  }
  console.error('text',object.length-480,sha(object),'charges',ops.filter(o=>o[0]==='charge').length);
  tool('as',['--64','-o','ref.o'],require('../scan-leaf/reference')(ops,regs,true));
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
  const program=body=>'program fn step(x:Int,i:Int)->Int { return x } fn entry(a:Int,b:Int)->Int { return '+body+' } return entry(0,0)\n';
  const runCase=(s,expected,rows)=>{
    const obj=fast(s,'linux-x64');
    assert.equal(obj.bound,expected);
    if(expected>10000) assert.deepEqual(obj.object,prior(s,'linux-x64').object);
    for(const api of [prior,fast]) {
      native(s,api,api===fast&&expected<=10000);
      check(pack(s,rows));
    }
  };
  for(const n of [9993,9994,9995]) {
    const s=program('repeat('+n+',a,step)');
    assert.equal(profilePure(s).fuel.used,Math.min(n+6,10000));
    runCase(s,n+6,[[max,0,n===9995?limit:max]]);
  }
  runCase(program('repeat(a,div(7,b),step)'),10001,
    [[-1,0,division],[-1,1,limit],[10001,0,division],[10001,1,limit],[9992,1,7],[9993,1,limit]]);
  runCase(program('div(a,b)'),6,[[min,-1,overflow],[min,0,division],[min,1,min],[-9,2,-4],[9,-2,-4]]);
  runCase(program('if lt(a,0) { div(1,b) } else { mul(a,a) }'),10,
    [[-1,0,division],[max,0,overflow],[7,0,49]]);
  runCase('program struct Duo(x:Int,y:Int) fn swap(s:Duo,i:Int)->Duo { return Duo(s.y,s.x) } fn entry(a:Int,b:Int)->Int { return repeat(3,Duo(a,b),swap).x } return entry(0,0)\n',
    24,[[min,max,max],[4,7,7]]);
  for(const api of [prior,fast]) {
    const s=program('a');
    assert.throws(()=>api(s,'darwin-arm64'));
    assert.throws(()=>api(s,'linux-x64',{}));
    for(const bad of [s.replace('entry(0,0)','entry(1,0)'),s.replace('program','program input Bytes'),
      s.replace('program','program struct Triple(x:Int,y:Int,z:Int)'),s.replace('program','program enum Choice(A,B)'),
      s.replace('program','program collection Set(Int,4)'),s.replace('entry(0,0)','div(0,0)')])
      assert.throws(()=>api(bad,'linux-x64'));
  }
}
function study(lcm) {
  const title=lcm?'lcm':'gcd_int',source=fixture(lcm);
  assert.throws(()=>compilePairDense(source,'linux-x64'));
  function row(a,b) {
    let x=BigInt(Math.abs(a)),y=BigInt(Math.abs(b));
    if(lcm&&(!x||!y)) return [a,b,0];
    if(x>max||y>max) return [a,b,overflow];
    while(y) [x,y]=[y,x%y];
    if(lcm) x=BigInt(Math.abs(a))*BigInt(Math.abs(b))/x;
    return [a,b,x>max?overflow:Number(x)];
  }
  const edges=[min,min+1,-46341,-1,0,1,2,46340,46341,1134903170,1836311903,max];
  const grid=edges.flatMap(a=>edges.map(b=>row(a,b)));
  for(const [a,b,want] of grid) {
    let value;
    try {value=run('program import math.'+title+' return '+title+'('+[a,b]+')',undefined,[lib]);}
    catch(e){value={Overflow:overflow}[e.detail?.code];}
    assert.equal(value,want);
  }
  const extra=[pack(source,grid)];
  if(mode!=='baseline') {
    if(registers) assert.equal(sha(prior(source,'linux-x64').object),lcm
      ?'ca8728df65703daed3218c4f647f6febfd28e6e518be1feaae46aefefcebed48'
      :'cbc6002ce3b9b52bc8352cede9fe64f3f1f0d6f212e331bb5fb87337a8d62ccb');
    const upper=fast(source,'linux-x64').bound;
    assert.equal(upper,lcm?58+48*24:25+47*20);
    for(const [a,b] of grid) assert(profilePure(call(source,a,b)).fuel.used<=upper);
  }
  const sets=['regular','mixed'].map(kind=>{
    let state=31337;
    const next=()=>state=(Math.imul(1664525,state)+1013904223)>>>0;
    const rows=Array.from({length:256},(_,i)=>{
      const a=next()|0,b=next()|0;
      if(kind==='mixed'&&i%3===0) return grid[(i*71)%grid.length];
      return lcm&&kind==='regular'?row(a%46000,b%46000):row(a,b);
    });
    console.error(kind,rows.filter(r=>r[2]===overflow).length,'overflow');
    return {key:title+'-'+kind,data:pack(source,rows),sum:BigInt.asUintN(64,64n*rows.reduce((v,r)=>v+BigInt(r[2]),0n))};
  });
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c','-x','c','-','-o','host.o'],fs.readFileSync(join(__dirname,'../pair-host.c'),'utf8').replace('passes=256;', 'passes=64;'));
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);

  if(!lcm&&mode!=='baseline') holdouts();
  if(!lcm&&registers) require('./registers/check')({native,fast,prior,pack,check});
  const names=mode==='baseline'?['Prior','C','Rust']:['Prior','Runelle','C','Rust'];
  for(const name of names) {
    if(name==='Prior') native(source,prior,false);
    else if(name==='Runelle') native(source,fast,true);
    else {
      if(name.startsWith('C')) tool('cc',['-O3','-DLCM='+Number(lcm),'-std=c11','-Wall','-Werror',
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib',...(lcm?['--cfg','lcm']:[]),'-O','-C','overflow-checks=yes','-C','panic=abort',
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
  if(!lcm) console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for(const {data,sum,key} of sets) {
    let order;
    function batch(name) {
      const [checksum,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(checksum),sum);assert(+ns>0);
      return +ns/16384;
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
try {study(false);study(true);} finally {fs.rmSync(cwd,{recursive:true,force:true});}
