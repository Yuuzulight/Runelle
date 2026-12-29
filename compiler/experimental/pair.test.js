'use strict';

// Trusted checkout only. Neither source nor executable bytes come from a caller.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { compilePair } = require('./linux-x64');
const { verify,lower } = require('../scalar');
const { run } = require('../../runelle/pure');
const { assembly } = require('./reference');
const { validate,validateLinked } = require('./validate');

assert.equal(process.cwd(),join(__dirname,'../..'));
assert.equal(process.platform,'linux');
assert.equal(process.arch,'x64');
const mode = process.argv[2];
assert(process.argv.length<=3 && [undefined,'--triage','--confirm'].includes(mode));
const build = source => compilePair(source,'linux-x64');
const min=-2147483648, max=2147483647;
const Overflow=max+1, Division=max+2, Limit=max+3;
const step='fn s(x:Int,i:Int)->Int{return add(x,i)} ';
const entry='fn f(a:Int,b:Int)->Int{return ';
const closed=(body,prefix='')=>'program '+prefix+entry+body+'} return f(0,0)';
const sum=closed('repeat(a,b,s)',step);
const edges=[
  [0,min,min],[1,max,max],[2,max,Overflow],[4,max-6,max],[4,max-5,Overflow],
  [3331,2141937532,max],[3332,2141937532,Limit],[3332,2141937533,Overflow],
  [10000,max,Overflow],[10000,min,Limit],[10001,max,Limit],[-1,0,Limit],
  [min,max,Limit],[max,min,Limit],[3000,17,4498517],
];
const fixtures=[
  [sum,edges],
  [closed('sub(a,b)'),[[max,0,max],[min,0,min],[min,1,Overflow],[7,19,-12],[-9,-12,3]]],
  [closed('div(a,b)'),[[min,-1,Overflow],[min,1,min],[7,-2,-3],[0,0,Division]]],
  [closed('add(mul(a,2),div(1,b))'),[[max,0,Overflow],[1,0,Division],[4,-1,7]]],
  [closed('repeat(a,div(1,b),s)',step),[[-1,0,Division],[10001,1,Limit],[2,1,2]]],
  // One extra charge for g() reaches exactly zero fuel on the last add.
  [closed('repeat(a,g(),s)',step+'fn g()->Int{return 0} '),[[3331,0,5546115],[3332,0,Limit]]],
  [closed('add(1,repeat(a,b,s))',step),[[3331,0,Limit],[3330,0,5542786]]],
  [closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return add(i,x)} '),[[8,-7,21],[2,max,Overflow]]],
  [closed('if lt(a,0) { div(1,b) } else { add(a,b) }'),[[-1,0,Division],[0,0,0],[max,1,Overflow]]],
];
for (const source of ['return 0','fn f(a:Int)->Int{return a} return f(0)',
  'fn f(a:Int,b:Bool)->Int{return a} return f(0,false)',
  'fn f(a:Int,b:Int)->Bool{return lt(a,b)} return f(0,0)',
  entry+'b} return f(0,1)',entry+'b} return f(div(1,0),0)',
  entry+'b} fn g()->Int{return 3} return f(0,0)'])
  assert.throws(()=>build('program '+source),/Invalid pair entry/);
assert.throws(()=>build('program input Bytes return length(input())'),
  e=>e.detail?.code==='UnsupportedBytes');
assert.throws(()=>compilePair(sum,'linux-arm64'),/Unsupported target/);
assert.throws(()=>build(' '.repeat(65537)),/Invalid source/);

function inputs(pair) {
  if (!Array.isArray(pair) || pair.length!==2 || ![pair[0],pair[1]].every(
    n=>Number.isInteger(n) && n>=min && n<=max)) throw Error('Invalid Int32 pair');
  return pair;
}
for (const bad of [[],[0],[0,0,0],[,1],[min-1,1],[0,max+1],[NaN,0],[Infinity,1],
  [1.1,0],[1,'2'],[0,1n],[false,1],null,Buffer.alloc(8)])
  assert.throws(()=>inputs(bad),/Invalid Int32 pair/);
function oracle(source,a,b) {
  // Only the interpreter sees the substituted literals.
  try { return run(source.replace(/return f\(0,0\)$/,'return f('+a+','+b+')')); }
  catch (e) {
    const code=e.detail?.code;
    if (!['Overflow','Division','Limit'].includes(code)) throw e;
    return {Overflow,Division,Limit}[code];
  }
}
function pack(source,rows) {
  const data=Buffer.alloc(16*rows.length);
  rows.forEach(([a,b,want],i)=>{
    inputs([a,b]);
    assert.equal(oracle(source,a,b),want,source+' '+a+','+b);
    data.writeInt32LE(a,16*i);
    data.writeInt32LE(b,16*i+4);
    data.writeBigInt64LE(BigInt(want),16*i+8);
  });
  return data;
}
const cwd=fs.mkdtempSync('/tmp/runelle-i32-');
function tool(file,args,input) {
  return execFileSync(file,args,{cwd,input,timeout:5000,maxBuffer:262144,
    env:{PATH:process.env.PATH,LC_ALL:'C'}});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
function qualify(source) {
  const ir=lower(source);
  verify(ir);
  tool('as',['--64','-o','ref.o'],assembly(ir,true));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  const {object,type}=build(source);
  assert.equal(type,'Int');
  assert.deepEqual(build(source),{object,type});
  validate(object,code,true);
  assert.throws(()=>validate(object,code),assert.AssertionError);
  for (const offset of [18,414,471,480,500,501,502,object.length-1]) {
    const bad=Buffer.from(object);
    bad[offset]^=1;
    assert.throws(()=>validate(bad,code,true),assert.AssertionError);
  }
  fs.writeFileSync(join(cwd,'main.o'),object);
  link();
  validateLinked(cwd,tool,code,true);
  const bad=Buffer.from(code);
  bad[0]^=1;
  assert.throws(()=>validateLinked(cwd,tool,bad,true),assert.AssertionError);
}
function check(data) {
  assert.equal(tool('./main',['verify'],data).toString(),data.length/16+'\n');
}
try {
  tool('cc',['-std=c11','-Wall','-Wextra','-Werror','-O2','-c',join(__dirname,'pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'pair-probe.s')]);
  for (const [source,rows] of fixtures) {
    const data=pack(source,rows);
    qualify(source);
    check(data);
  }
  for (const length of [0,15,17,4097]) {
    assert.throws(()=>tool('./main',['verify'],Buffer.alloc(length)),e=>e.status===2);
  }
  console.error(fixtures.length,'objects,',fixtures.flatMap(f=>f[1]).length,'pairs verified directly and via ABI probe');
  if (mode) benchmark();
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}

function benchmark() {
  // Distinct runtime pairs delivered over stdin to a separately compiled
  // host. All timed results are successes. Faults are checked separately.
  const rows=Array.from({length:256},(_,i)=>{
    const n=1+(i*1171+521)%3331;
    const x=(i*67391+113)%2000001-1000000;
    let expected=x;
    for (let j=0;j<n;j++) expected+=j;
    return [n,x,expected];
  });
  for (const col of [0,1]) assert.equal(new Set(rows.map(r=>r[col])).size,256);
  const data=pack(sum,rows), faults=pack(sum,edges);
  const checksum=BigInt.asUintN(64,256n*rows.reduce((s,r)=>s+BigInt(r[2]),0n));
  const names=['Runelle','C-loop','Rust-loop','C-formula','Rust-formula'];
  for (const name of names) {
    const formula=name.endsWith('formula');
    if (name==='Runelle') qualify(sum);
    else {
      if (name.startsWith('C')) {
        tool('cc',['-O3','-std=c11',...(formula?['-DFORMULA']:[]),
          '-c',join(__dirname,'pair-control.c'),'-o','main.o']);
      } else {
        tool('rustc',['--crate-type=lib','--emit=obj','-O','-C','overflow-checks=yes',
          '-C','panic=abort',...(formula?['--cfg','formula']:[]),
          join(__dirname,'pair-control.rs'),'-o','main.o']);
      }
      link();
    }
    check(faults);
    check(data);
    console.error(name,tool('objdump',['-d','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  const rounds=mode==='--triage'?6:10;
  console.log('round,name,startup_ms,ns_per_call,checksum');
  for (let round=0;round<rounds;round++) {
    const offset=Math.floor(round/2);
    const order=names.slice(offset).concat(names.slice(0,offset));
    if (round%2) order.reverse();
    for (const name of order) {
      const start=process.hrtime.bigint();
      const ready=tool('./'+name,[]);
      const startup=Number(process.hrtime.bigint()-start)/1e6;
      assert.equal(ready.toString(),'ready\n');
      const [total,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(total),checksum);
      assert(Number(ns)>0);
      console.log([round,name,startup,Number(ns)/65536,total].join(','));
    }
  }
}
