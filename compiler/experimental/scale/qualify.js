'use strict';
// Trusted fixtures and numeric test records only, no external executable input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {lower,verify}=require('../../scalar');
const dense=process.argv[2]==='dense';
const {compilePairLiteral,compilePairTerminal,compilePairDense}=require('../linux-x64');
const {validate,validateLinked}=require('../validate');
const {assembly}=require('../reference');
const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const prior=dense?compilePairTerminal:compilePairLiteral;
const fast=dense?compilePairDense:compilePairTerminal;
const mode=process.argv[dense?3:2];
assert([undefined,'baseline','pilot','confirm'].includes(mode)&&process.argv.length<=(dense?4:3));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const lib=fs.readFileSync(join(__dirname,'../../../stdlib/math.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(lib),'e893468aa1e8ec0cfaf6ff572b66071dc4c0df8d886c59c44ab293d471e8067b');
function fixture(name,scale) {
  const decl=['trapStep','trapLimit','scaleFactor',name].map(f=>{
    const start=lib.indexOf('fn '+f+'(');
    assert(start>0);
    return lib.slice(start,lib.indexOf(f.startsWith('trap')?'}\n':'\n}\n',start)+Number(!f.startsWith('trap'))+1);
  });
  return ['program',...decl,'fn entry(a:Int,b:Int)->Int { return '+name+'(a,b,'+scale+') }','return entry(0,0)',''].join('\n');
}
const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
const cwd=fs.mkdtempSync('/tmp/runelle-fixed-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:15000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
function native(s,api,plan) {
  const ir=lower(s);verify(ir);
  const {object}=api(s,'linux-x64');
  assert.deepEqual(api(s,'linux-x64').object,object);
  console.error('text',object.length-480,sha(object));
  tool('as',['--64','-o','ref.o'],plan?require("../calendar/leaf-reference")(ir,true,true,typeof plan==='function'?plan(ir):undefined):assembly(ir,true,false,true,false,false,'guard'));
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
const call=(s,a,b)=>s.replace('entry(0,0)','entry('+a+','+b+')');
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
function oracle(a,b,divide,scale) {
  const valid=scale>=0&&scale<=9;
  if(divide&&!valid) return limit;
  const factor=valid?10n**BigInt(scale):0n;
  const p=BigInt(a)*(divide?factor:BigInt(b));
  if(p<min||p>max) return overflow;
  if(!valid) return limit;
  const d=divide?BigInt(b):factor;
  if(!d) return division;
  const q=p/d;
  return q>max?overflow:Number(q);
}
function holdouts() {
  const unchanged=s=>assert.deepEqual(fast(s,'linux-x64').object,prior(s,'linux-x64').object);
  for(const name of ['fixedMul','fixedDiv']) for(let k=0;k<=9;k++) unchanged(fixture(name,k));
  const sample=`program
fn step(v:Int,i:Int)->Int { return div(v,0) }
fn choose(a:Int,b:Int)->Int {
  return if lt(a,0) { repeat(-1,div(a,b),step) } else { add(a,b) }
}
fn entry(a:Int,b:Int)->Int { return choose(a,b) }
return entry(0,0)`;
  assert.throws(()=>fast(sample,'linux-arm64'),/Unsupported target/);
  assert.throws(()=>fast(call(sample,1,1),'linux-x64'),/Invalid pair entry/);
  assert.throws(()=>fast(sample,'linux-x64',{}),/Invalid compiler arguments/);
  for(const count of [-1,min,10001,max]) {
    const s=sample.replace('repeat(-1','repeat('+count);
    native(s,fast,true);
    check(pack(s,[[min,-1,overflow],[-1,0,division],[-2,1,limit],[0,0,0],[max,1,overflow],[1,-2,-1]]));
  }
  for(const count of [0,1,10000,'b','add(a,b)']) unchanged(sample.replace('repeat(-1','repeat('+count));
  const chain=['program','fn step(x:Int,i:Int)->Int { return x }',
    'fn f0(x:Int)->Int { return if lt(x,0) { repeat(10001,x,step) } else { x } }'];
  for(let i=1;i<=12;i++) chain.push('fn f'+i+'(x:Int)->Int { return add(f'+(i-1)+'(x),f'+(i-1)+'(x)) }');
  const huge=chain.concat('fn entry(a:Int,b:Int)->Int { return f12(a) }','return entry(0,0)').join('\n');
  unchanged(huge);
  assert.equal(profilePure(huge).fuel.used,10000);
  native(huge,fast,null);
  check(pack(huge,[[0,0,limit],[-1,0,limit],[max,0,overflow]]));
}
function study(divide) {
  const title=divide?'fixedDiv':'fixedMul',operand=divide?1250:2400;
  const source=fixture(title,3).replace('(a,b,3)','(a,'+operand+',b)');
  const base=require('../linux-x64').compilePairBranch;
  if(!dense) assert.deepEqual(prior(source,'linux-x64').object,base(source,'linux-x64').object);
  else assert.equal(sha(prior(source,'linux-x64').object),divide
    ?'5e736304999d78c02b43c82e6e645251dfaac0189613391eb960df5a2bc1e1a5'
    :'56fb35c29aa18439ec7cf3c52ea2c96f064e70af7ba7a7cd1dbcd2679f54a774');
  const triple=source.replace('entry(a:Int,b:Int)','entry(a:Int,b:Int,c:Int)')
    .replace('(a,'+operand+',b)','(a,b,c)').replace('entry(0,0)','entry(0,0,0)');
  assert.throws(()=>prior(triple,'linux-x64'),/Invalid pair entry/);
  const edges=[min,min+1,-894785,-894784,-2147484,-2147483,-3,-2,-1,0,1,2,3,894784,894785,2147483,2147484,max];
  const row=(a,k)=>[a,k,oracle(a,operand,divide,k)];
  const grid=edges.flatMap(a=>[min,-1,0,1,2,3,4,5,6,7,8,9,10,max].map(k=>row(a,k)));
  assert.throws(()=>fast(triple,'linux-x64'),/Invalid pair entry/);
  for(const [a,k,want] of grid) {
    let value;
    try {value=run('program import math.'+title+' return '+title+'('+[a,operand,k]+')',undefined,[lib]);}
    catch(e) {value={Overflow:overflow,Limit:limit}[e.detail?.code];}
    assert.equal(value,want);
    const p=profilePure(call(source,a,k));
    const expected=!divide&&want===overflow?11:k<0?20+Number(!divide):k>9?24+Number(!divide):
      26+4*Math.min(8,k)-Number(divide&&want===overflow);
    assert.equal(p.fuel.used,expected,[title,a,k,want,p.fuel.used,expected].join(','));
  }
  const extra=[pack(source,grid)];
  const sets=['valid','mixed'].map(kind=>{
    let state=31337;
    const next=()=>state=(Math.imul(1664525,state)+1013904223)>>>0;
    const rows=Array.from({length:256},(_,i)=>{
      const k=next()>>>8,a=next()>>>8;
      if(kind==='mixed'&&i%2===0) return grid[k%grid.length];
      const scale=k%10, bound=divide?Math.floor(max/10**scale):Math.floor(max/operand);
      return row(Math.floor(a/2**24*(bound*2+1))-bound,scale);
    });
    console.error(kind,rows.filter(r=>r[2]===limit).length,'limit',rows.filter(r=>r[2]===overflow).length,'overflow');
    return {key:title+'-'+kind,data:pack(source,rows),sum:BigInt.asUintN(64,16384n*rows.reduce((v,r)=>v+BigInt(r[2]),0n))};
  });
  tool('cc',['-O2','-DLEAF_BATCH','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);

  if(!divide&&mode!=='baseline') holdouts();
  if(dense&&!divide) require('../dense/check').test({native,fast,prior,check,pack});
  const names=mode==='baseline'?['Prior','C','Rust']:['Prior','Runelle','C','Rust'];
  for(const name of names) {
    if(name==='Prior') native(source,prior,dense);
    else if(name==='Runelle') native(source,fast,dense?require('../dense/check').expected:true);
    else {
      if(name.startsWith('C')) tool('cc',['-O3','-DDIVIDE='+Number(divide),'-std=c11','-Wall','-Werror',
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib',...(divide?['--cfg','divide']:[]),'-O','-C','overflow-checks=yes','-C','panic=abort',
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
  if(!divide) console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for(const {data,sum,key} of sets) {
    let order;
    function batch(name) {
      const [checksum,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(checksum),sum);assert(+ns>0);
      return +ns/4194304;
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
