'use strict';

// Trusted checkout only. Neither source nor executable bytes come from a caller.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { compilePair,compilePairRotation } = require('./linux-x64');
const { verify,lower } = require('../scalar');
const { run } = require('../../runelle/pure');
const { assembly } = require('./reference');
const { validate,validateLinked } = require('./validate');

assert.equal(process.cwd(),join(__dirname,'../..'));
const { qualifyHost } = require('./qualification');
const mode = process.argv[2];
const leaf = mode==='--leaf-triage' || mode==='--leaf-confirm';
const division=['--division','--division-triage','--division-confirm'].includes(mode);
const selection=['--selection','--selection-triage','--selection-confirm'].includes(mode);
const bounded=['--bounded','--bounded-triage','--bounded-confirm'].includes(mode);
const proof=['--proof','--proof-triage','--proof-confirm'].includes(mode);
const guard=['--guard','--guard-triage','--guard-confirm'].includes(mode);
const range=guard || ['--range','--range-triage','--range-confirm'].includes(mode);
const rank=range || ['--rank','--rank-triage','--rank-confirm'].includes(mode);
const partition=rank || proof || ['--partition','--partition-profile','--partition-triage','--partition-confirm'].includes(mode);
const cursor=['--cursor','--cursor-triage','--cursor-confirm'].includes(mode);
const audit=mode==='--rotation-audit';
const rotation=audit || ['--rotation','--rotation-profile','--rotation-triage','--rotation-confirm'].includes(mode);
const workloads = rotation || bounded || selection || division || ['--workloads','--workloads-triage','--workloads-confirm'].includes(mode);
assert(process.argv.length<=3 && (partition || cursor || workloads || leaf || [undefined,'--triage','--confirm'].includes(mode)));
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
  [closed('repeat(b,a,s)',step),edges.map(([n,x,r])=>[x,n,r])],
  [closed('repeat(b,a,s)','fn s(x:Int,i:Int)->Int{return add(i,x)} '),
    [[min,3331,min+5546115],[max,0,max],[max,3,Overflow],[-50,11,5]]],
  // Near-misses must continue through the ordinary wrapper.
  [closed('repeat(a,a,s)',step),[[5,90,15],[0,max,0],[-1,42,Limit]]],
  [closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return add(x,x)} '),
    [[4,-3,-48],[1,max,Overflow],[3332,0,Limit]]],
  [closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return add(i,i)} '),
    [[4,100,6],[0,min,min],[3332,max,Limit]]],
  [closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return add(x,add(i,1))} '),
    [[3,1,7],[1,max,Overflow],[2000,0,Limit]]],
  [closed('repeat(add(a,1),div(1,b),s)',step),[[max,0,Overflow],[10001,0,Division],[2,1,4]]],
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
let cwd;
function tool(file,args,input) {
  // Allow slow hosted nm inspections. Native execution still has a 5s limit.
  const timeout = file === 'nm' ? 15000 : 5000;
  return execFileSync(file,args,{cwd,input,timeout,maxBuffer:262144,
    env:{PATH:process.env.PATH,LC_ALL:'C'}});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
function qualify(source,prior) {
  const compile = prior ? prior.build : build;
  const listing = prior ? prior.assembly : assembly;
  const ir=lower(source);
  verify(ir);
  tool('as',['--64','-o','ref.o'],listing(ir,true));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  const {object,type}=compile(source);
  assert.equal(type,'Int');
  assert.deepEqual(compile(source),{object,type});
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
// Test the SAME trusted sum object with numeric data only. Advance a
// stepwise oracle by one iteration per legal count. At the largest safe
// seed and one beyond, test whether Overflow can precede a later Limit.
function checkPrefixes() {
  let fuel=10000-6, delta=0, used=0, total=0;
  const data=Buffer.alloc(256*16);
  function append(n,x,want) {
    inputs([n,x]);
    data.writeInt32LE(n,used);
    data.writeInt32LE(x,used+4);
    data.writeBigInt64LE(BigInt(want),used+8);
    used+=16;
    total++;
    if (used===data.length) { check(data); used=0; }
  }
  for (let n=0;n<=10000;n++) {
    if (n>0) {
      fuel-=3;
      if (fuel>=0) delta+=n-1;
    }
    append(n,min,fuel<0 ? Limit : min+delta);
    append(n,max-delta,fuel<0 ? Limit : max);
    if (delta>0) append(n,max-delta+1,Overflow);
  }
  if (used) check(data.subarray(0,used));
  assert.equal(total,30001);
}

function check(data) {
  assert.equal(tool('./main',['verify'],data).toString(),data.length/16+'\n');
}
// The last affordable add can fault before a later fuel failure.
// The following add must lose to fuel, even with the same seed.
const extra=[
  ['if lt(i,1426) {add(x,0)} else {add(x,1)}',false,
    [[1426,max,max],[1427,max,Overflow],[1428,max,Overflow],[1428,0,Limit]]],
  ['if lt(i,1427) {add(x,0)} else {add(x,1)}',true,
    [[max,1427,max],[max,1428,Limit],[max,-1,Limit]]],
  ['add(mul(x,2),i)',true,[[3,3,28],[min,0,min],[max,1,Overflow],[max,10000,Overflow]]],
  ['div(sub(x,i),3)',false,[[1,-10,-3],[2,16,1],[1,min,-715827882]]],
  ['add(if lt(x,0) {sub(x,1)} else {add(x,1)},x)',false,
    [[2,1,7],[1,-1,-3],[1,min,Overflow]]],
  // Ineligible shapes retain generic fault and path-dependent charges.
  ['if lt(x,i) {x} else {add(x,1)}',false,[[1500,-1,-1],[1500,1,Limit]]],
  ['div(add(x,i),i)',false,[[1,0,Division],[0,max,max]]],
  ['div(add(x,i),-1)',false,[[1,min,Overflow],[1,1,-1]]],
];
const additional=extra.map(([body,swapped,rows])=>[
  closed(swapped?'repeat(b,a,s)':'repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return '+body+'} '),rows,
]);
const extraSources=additional.map(([source])=>source);
// Exercise the #122 division and #126 guard paths in the default
// qualification too, without requiring historical benchmark checkouts.
const feedback=[
  [closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return if lt(x,i) {add(x,17)} else {sub(x,13)}} '),
    [[0,min,min],[1,min,min+17],[1,max,max-13],[2,0,4],[1428,0,Limit]]],
  [closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return div(add(mul(x,3),i),4)} '),
    [[1,-7,-5],[2,8,4],[1,max,Overflow],[1428,0,Limit],[10001,max,Limit]]],
];
const corpus=[...fixtures,...additional,...feedback];
const records=corpus.map(([source,rows])=>pack(source,rows));
const rotated={
  build:s=>compilePairRotation(s,'linux-x64'),
  assembly:ir=>assembly(ir,true,true),
};

// Even foreign hosts exercise the opt-in encoder without staging.
for (const target of ['win32-x64','darwin-arm64','darwin-x64','linux-arm64',undefined])
  assert.throws(()=>compilePairRotation(sum,target),/Unsupported target/);
for (const [source] of corpus) {
  const result=rotated.build(source);
  if (source!==feedback[0][0]) assert.deepEqual(result,build(source));
  else {
    const ir=lower(source);
    validate(result.object,require('../x64').sysvRotationText(ir),true);
    assert.deepEqual(result,rotated.build(source));
    assert.notDeepEqual(result,build(source));
    assert.equal(rotated.assembly(ir),rotated.assembly(lower(source)));
  }
}
const cursorSource=closed('repeat(a,b,s)',
  'fn s(x:Int,i:Int)->Int{return if lt(x,511) {add(x,1)} else {sub(x,511)}} ');
const cursorObject=rotated.build(cursorSource);
assert.notDeepEqual(cursorObject,build(cursorSource));
validate(cursorObject.object,require('../x64').sysvRotationText(lower(cursorSource)),true);
assert.deepEqual(rotated.build(cursorSource),cursorObject);
assert.equal(rotated.assembly(lower(cursorSource)),rotated.assembly(lower(cursorSource)));
const optimized={
  build:s=>require('./linux-x64').compilePairDecision(s,'linux-x64'),
  assembly:ir=>assembly(ir,true,false,true),
};
const ranked={
  build:s=>require('./linux-x64').compilePairRank(s,'linux-x64'),
  assembly:ir=>assembly(ir,true,false,true,false,false,true),
};
const ranged={
  build:s=>require('./linux-x64').compilePairRankRange(s,'linux-x64'),
  assembly:ir=>assembly(ir,true,false,true,false,false,'range'),
};
const guarded={
  build:s=>require('./linux-x64').compilePairGuard(s,'linux-x64'),
  assembly:ir=>assembly(ir,true,false,true,false,false,'guard'),
};
function checkDecision(source) {
  for (const [s] of corpus) assert.deepEqual(optimized.build(s),build(s));
  assert.notDeepEqual(optimized.build(source),build(source));
  const helper='fn g(t:Int)->Int{return if lt(t,-128) {-5} else {if eq(t,128) {7} else {t}}} ';
  const cases=[
    ['if eq(b,0) {a} else {g(div(a,b))}',true,[[min,0,min],[min,-1,Overflow],[-257,2,-128],[256,2,7],[max,1,max],[min,1,-5]]],
    ['if lt(b,a) {g(div(a,b))} else {b}',true,[[1,0,Division],[0,0,0],[1,-1,-1]]],
    ['if lt(a,b) {g(add(a,b))} else {a}',true,[[1,max,Overflow],[max,max,max],[127,128,255]]],
    ['g(sub(a,b))',true,[[min,1,Overflow],[max,-1,Overflow],[0,129,-5],[128,0,7]]],
    ['g(mul(a,b))',true,[[min,-1,Overflow],[16,8,7],[max,0,0]]],
    ['g(div(b,a))',false,[[0,0,Division],[-1,min,Overflow],[2,256,7]]],
    ['g(div(add(a,1),b))',false,[[max,0,Overflow],[0,0,Division]]],
    ['if lt(add(a,1),b) {g(add(a,b))} else {a}',false,[[max,0,Overflow],[2,7,9]]],
  ];
  for (const [body,changed,rows] of cases) {
    const s=closed(body,helper);
    assert.equal(optimized.build(s).object.equals(build(s).object),!changed);
    const data=pack(s,rows);
    qualify(s,optimized);
    check(data);
  }
  const fuel=closed('g(add(a,b))','fn h(x:Int,i:Int)->Int{return add(x,i)} '+
    'fn g(t:Int)->Int{return repeat(t,0,h)} ');
  assert.deepEqual(optimized.build(fuel),build(fuel));
  if(rank) assert.deepEqual((guard?guarded:range?ranged:ranked).build(fuel),optimized.build(fuel));
  qualify(fuel,guard?guarded:range?ranged:rank?ranked:optimized);
  check(pack(fuel,[[max,1,Overflow],[10000,0,Limit],[3,1,6]]));
  const lazy=closed('if eq(a,0) {b} else {g(div(a,b))}',helper);
  assert.throws(()=>require('./linux-x64').compilePairDecision(lazy,'darwin-arm64'),/Unsupported target/);
  assert.throws(()=>optimized.build('program return 1'),/Invalid pair entry/);
  const bad=lower(lazy);
  bad[0][2][1]='Bool';
  assert.throws(()=>require('../x64').sysvDecisionText(bad),/Invalid scalar IR/);
  const first=closed('g(div(a,b))','fn h(x:Int,i:Int)->Int{return add(x,1)} '+
    'fn g(t:Int)->Int{return repeat(10000,t,h)} ');
  assert.deepEqual(optimized.build(first),build(first));
  if(rank) assert.deepEqual((guard?guarded:range?ranged:ranked).build(first),optimized.build(first));
  qualify(first,guard?guarded:range?ranged:rank?ranked:optimized);
  check(pack(first,[[max,1,Overflow],[0,0,Division],[min,-1,Overflow],[1,1,Limit]]));
  console.error('Decision cases and fallback verified');
}

qualifyHost(corpus.map(([source])=>source),true,nativeQualification,mode);

function nativeQualification() {
  cwd=fs.mkdtempSync('/tmp/runelle-i32-');
  try {
    tool('cc',[...(partition?['-DPARTITION_BATCH']:cursor?['-DCURSOR_BATCH']:leaf?['-DLEAF_BATCH']:[]),'-std=c11','-Wall','-Wextra','-Werror','-O2','-c',join(__dirname,'pair-host.c'),'-o','host.o']);
    tool('as',['--64','-o','probe.o',join(__dirname,'pair-probe.s')]);
    for (const [i,[source]] of corpus.entries()) {
      qualify(source);
      check(records[i]);
      if (source===sum) checkPrefixes();
    }
    qualify(cursorSource,rotated);
    check(pack(cursorSource,[[0,511,511],[1,511,0],[512,13,13],[1427,0,403],
      [1428,0,Limit],[1,min,min+1],[1,max,max-511]]));
    qualify(feedback[0][0],rotated);
    check(pack(...feedback[0]));
    console.error(feedback.length,'feedback objects,',feedback.flatMap(f=>f[1]).length,'cases');
    console.error(extra.length,'additional objects,',extra.flatMap(f=>f[2]).length,'step cases');
    for (const length of [0,15,17,4097]) {
      assert.throws(()=>tool('./main',['verify'],Buffer.alloc(length)),e=>e.status===2);
    }
    console.error(fixtures.length,'objects,',fixtures.flatMap(f=>f[1]).length,'pairs verified directly and via ABI probe');
    if (partition) comparePartition();
    else if (cursor) compareCursor();
    else if (workloads) compareWorkloads(extraSources);
    else if (mode) benchmark();
  } finally {
    fs.rmSync(cwd,{recursive:true,force:true});
  }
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
  const passes=leaf ? 16384 : 256;
  const checksum=BigInt.asUintN(64,BigInt(passes)*rows.reduce((s,r)=>s+BigInt(r[2]),0n));
  const names=leaf ? ['Prior','Runelle','C-formula','Rust-formula'] : ['Runelle','C-loop','Rust-loop','C-formula','Rust-formula'];
  for (const name of names) {
    const formula=name.endsWith('formula');
    if (name==='Prior') {
      const base=join(__dirname,'../../../Runelle-pair');
      assert.equal(tool('git',['-C',base,'rev-parse','HEAD']).toString().trim(),
        'c941cf5c754d1afb8c8a0b2d32bb6739e252e423');
      assert.equal(tool('git',['-C',base,'status','--porcelain']).length,0);
      const path=join(base,'compiler/experimental');
      const prior=require(join(path,'linux-x64'));
      // The four simple permutations should change. All other fixtures
      // must keep the complete prior object, including every fixup.
      const eligible = new Set([sum,closed('repeat(b,a,s)',step),
        ...['a,b','b,a'].map(params=>closed('repeat('+params+',s)',
          'fn s(x:Int,i:Int)->Int{return add(i,x)} '))]);
      for (const [source] of fixtures) {
        const before=prior.compilePair(source,'linux-x64').object;
        assert.equal(build(source).object.equals(before),!eligible.has(source),source);
      }
      qualify(sum,{build:s=>prior.compilePair(s,'linux-x64'),
        assembly:require(join(path,'reference')).assembly});
    } else if (name==='Runelle') qualify(sum);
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
  const rounds=mode.endsWith('triage') ? 6 : leaf ? 12 : 10;
  console.log('round,name,startup_ms,ns_per_call,checksum');
  for (let round=0;round<rounds;round++) {
    const offset=Math.floor(round/2)%names.length;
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
      console.log([round,name,startup,Number(ns)/(passes*256),total].join(','));
    }
  }
}

// A fixed set of trusted syntax trees. Only the signed numeric pairs
// change at runtime. BigInt division supplies independent truncation.
function divisionChecks(prior) {
  const divisions=[1,2,4,8,16,32,64,128,256,512,1024,2048,4096,8192,16384,
    32768,65536,131072,262144,524288,1048576,2097152,4194304,8388608,
    16777216,33554432,67108864,134217728,268435456,536870912,1073741824];
  const unchanged=[0,-1,-2,min,3,127,129,255,257,1073741823,1073741825,max];
  function quotient(n,x,d) {
    let v=BigInt(x);
    for (let i=0;i<n;i++) {
      v+=BigInt(i);
      if (v>BigInt(max) || v<BigInt(min)) return Overflow;
      if (!d) return Division;
      v/=BigInt(d);
      if (v>BigInt(max)) return Overflow;
    }
    return Number(v);
  }
  function exercise(body,rows,changed) {
    const source=closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return '+body+'} ');
    assert.equal(build(source).object.equals(prior.build(source).object),bounded || selection || !changed,body);
    const data=pack(source,rows);
    for (const version of [prior,undefined]) {
      qualify(source,version);
      check(data);
    }
  }
  for (const d of [...divisions,...unchanged]) {
    const near=[min,min+1,max,max-1,-1,0,1,-d-1,-d,1-d,d-1,d,d+1]
      .filter(x=>x>=min && x<=max);
    const rows=Array.from({length:256},(_,j)=>{
      const x=j<near.length ? near[j] : Math.imul(j+13,0x9e3779b1);
      const n=j<near.length ? 1 : j%9;
      return [n,x,quotient(n,x,d)];
    });
    exercise('div(add(x,i),'+d+')',rows,divisions.includes(d));
  }
  // The last partial step can overflow at add before the divisor's
  // literal fuel charge. Division by one must still charge that node.
  exercise('div(add(x,i),1)',[[1998,2145488644,max],[1999,2145488644,Overflow],
    [1999,0,Limit],[10001,max,Limit],[-1,min,Limit]],true);
  exercise('div(mul(x,2),0)',[[1,max,Overflow],[1,0,Division],[0,min,min]],false);
  exercise('div(div(add(x,i),4),2)',[[1,-15,-1],[1,min,-268435456],[1,max,268435455]],true);
  exercise('if lt(i,1) {div(x,4)} else {mul(x,2)}',
    [[1,max,536870911],[1,min,-536870912],[2,-7,-2],[4,max,Overflow]],true);
  console.error('47 division programs, 11023 pairs per revision, checked directly and via probe');
}

// Fixed trusted step sources, evaluated for both revisions. All expected
// rows are checked against the interpreter before any native call.
function checkSelection(prior) {
  const stepSource=(body,swapped=false)=>closed(swapped?'repeat(b,a,s)':'repeat(a,b,s)',
    'fn s(x:Int,i:Int)->Int{return '+body+'} ');
  let count=0, programs=0;
  function exercise(source,rows,changed,boundedChange=false) {
    const data=pack(source,rows);
    assert.equal(build(source).object.equals(prior.build(source).object),!(bounded?boundedChange:changed),source);
    for (const version of [prior,undefined]) {
      qualify(source,version);
      check(data);
    }
    programs++;
    count+=rows.length;
  }
  // The selected arm is safe even when the other arm would overflow.
  const safe='if lt(x,i) {add(x,17)} else {sub(x,13)}';
  const risky='if lt(i,x) {add(x,1)} else {sub(x,1)}';
  const special=[min,min+1,min+12,min+13,-17,-1,0,1,13,17,max-17,max-16,max-1,max];
  const pairs=Array.from({length:256},(_,j)=>[j<special.length?1:(j*227)%1429,
    j<special.length?special[j]:Math.imul(j,0x9e3779b1)]);
  function rows(update) {
    return pairs.map(([n,seed])=>{
      let x=BigInt(seed);
      for (let i=0;i<n;i++) {
        if (i===1427) return [n,seed,Limit];
        x=update(x,BigInt(i));
        if (BigInt.asIntN(32,x)!==x) return [n,seed,Overflow];
      }
      return [n,seed,Number(x)];
    });
  }
  exercise(stepSource(safe),rows((x,i)=>x<i?x+17n:x-13n),true,true);
  exercise(stepSource(risky),rows((x,i)=>i<x?x+1n:x-1n),true,true);
  exercise(stepSource('if lt(x,i) {sub(i,-7)} else {add(i,-3)}',true),
    rows((x,i)=>x<i?i+7n:i-3n).map(([n,x,r])=>[x,n,r]),true);
  exercise(stepSource('if lt(i,x) {add(x,-2147483648)} else {sub(x,-2147483647)}'),
    rows((x,i)=>i<x?x-2147483648n:x+2147483647n),true);
  exercise(stepSource(risky),[[0,max,max],[1,max,Overflow],[1,min,Overflow],
    [1426,max-1426,max],[1427,max-1426,Overflow],[1428,max-1426,Overflow],
    [1427,max-1427,max],[1428,max-1427,Limit],[10000,min,Overflow],
    [10001,max,Limit],[-1,max,Limit]],true,true);
  exercise(stepSource('add(if lt(x,i) {sub(x,1)} else {add(x,2)},x)'),
    [[1,0,2],[1,-1,-3],[1,max-2,Overflow],[1,min,Overflow]],true);
  // Each near miss must preserve #122 bytes, including the checked
  // division path, unequal fuel costs and subtraction of INT_MIN.
  exercise(stepSource('if lt(x,i) {sub(x,-2147483648)} else {add(x,1)}'),
    [[1,min,0],[1,-1,max],[1,0,1],[1,max,Overflow]],false);
  exercise(stepSource('if lt(x,i) {add(i,1)} else {sub(x,1)}'),
    [[1,min,1],[1,0,-1],[1,max,max-1]],false);
  exercise(stepSource('if lt(x,i) {div(x,0)} else {sub(x,1)}'),
    [[1,-1,Division],[1,0,-1],[2,0,Division]],false);
  exercise(stepSource('if lt(x,i) {add(x,1)} else {x}'),
    [[1500,max,max],[1500,min,Limit]],false);
  exercise(stepSource('if lt(x,i) {add(x,i)} else {sub(x,1)}'),
    [[1,min,min],[1,max,max-1]],false);
  console.error(programs,'selection batches,',count,'cases per revision');
}

// Probe both sides of each seed interval and the affordable count.
function checkBounds(prior) {
  const tests=[
    ['if lt(x,i) {add(x,17)} else {sub(x,13)}',17,-13,false,false],
    ['if lt(i,x) {add(x,1)} else {sub(x,1)}',1,-1,true,true],
    ['if lt(x,i) {sub(x,-5)} else {add(x,11)}',5,11,false,true],
    ['if lt(i,x) {sub(x,8)} else {add(x,-3)}',-8,-3,true,false],
    ['if lt(i,x) {add(x,0)} else {sub(x,0)}',0,0,true,true],
    ['if lt(x,i) {add(x,1504894)} else {sub(x,0)}',1504894,0,false,false],
    ['if lt(x,i) {sub(x,1504894)} else {add(x,0)}',-1504894,0,false,true],
    ['if lt(i,x) {add(x,2000000)} else {sub(x,2000000)}',2000000,-2000000,true,false],
  ];
  let total=0;
  for (const [body,a,b,reverse,swap] of tests) {
    const source=closed(swap?'repeat(b,a,s)':'repeat(a,b,s)',
      'fn s(x:Int,i:Int)->Int{return '+body+'} ');
    const low=min-1427*Math.min(0,a,b), high=max-1427*Math.max(0,a,b);
    assert.equal(build(source).object.equals(prior.build(source).object),low>high,body);
    const seeds=new Set([min,min+1,-1,0,1,2,max-1,max,low-1,low,low+1,high-1,high,high+1]);
    const rows=[];
    for (const seed of seeds) {
      if (seed<min || seed>max) continue;
      for (const n of [-1,0,1,2,31,1426,1427,1428,10000,10001]) {
        let x=BigInt(seed), fault=0;
        if (n<0 || n>10000) fault=Limit;
        for (let i=0;!fault && i<n;i++) {
          if (i>=1427) { fault=Limit; break; }
          const yes=reverse ? BigInt(i)<x : x<BigInt(i);
          x+=BigInt(yes?a:b);
          if (BigInt.asIntN(32,x)!==x) fault=Overflow;
        }
        rows.push([...(swap?[seed,n]:[n,seed]),fault||Number(x)]);
      }
    }
    const data=pack(source,rows);
    for (const version of [prior,undefined]) {
      qualify(source,version);
      check(data);
    }
    total+=rows.length;
  }
  console.error(tests.length,'guard programs,',total,'cases per revision');
}

function checkRotation(original) {
  for (const [source] of corpus) assert.deepEqual(build(source),original.build(source));
  const patterns=[
    [17,-13,false,true], [2,0,true,true], [129,-128,true,true],
    [5,-129,false,true], [1504893,0,false,true], [2,-1504891,true,true],
    [1504894,0,false,false], [1,-3,true,false], [3,1,false,false],
    [-1,1,false,false], [17,-13,true,false,true],
  ];
  let count=0;
  for (const [a,b,swap,changed,reverse=false] of patterns) {
    const body='if lt('+(reverse?'i,x':'x,i')+') {add(x,'+a+')} else {sub(x,'+(-b)+')}';
    const source=closed(swap?'repeat(b,a,s)':'repeat(a,b,s)',
      'fn s(x:Int,i:Int)->Int{return '+body+'} ');
    assert.equal(rotated.build(source).object.equals(original.build(source).object),!changed,body);
    const rows=[];
    for (const n of [-1,0,1,2,3,29,30,31,1426,1427,1428,10000,10001]) {
      const seeds=new Set([min,min+1,max,max-1,-1,0,1,Math.imul(n,0x9e3779b1)]);
      for (const t of [min-1427*Math.min(0,a,b),max-1427*Math.max(0,a,b),
        n*(1-a),n*(1-b),n*(1-a)+a-1,n*(1-b)+b-1]) {
        for (const v of [t-1,t,t+1]) if (v>=min && v<=max) seeds.add(v);
      }
      for (const seed of seeds) {
        let x=BigInt(seed),fault=n<0 || n>10000 ? Limit : 0;
        for (let i=0;i<n && !fault;i++) {
          if (i===1427) { fault=Limit; break; }
          const selected=reverse ? BigInt(i)<x : x<BigInt(i);
          x+=BigInt(selected?a:b);
          if (BigInt.asIntN(32,x)!==x) fault=Overflow;
        }
        rows.push([...(swap?[seed,n]:[n,seed]),fault||Number(x)]);
      }
    }
    if (reverse) rows.push([max-17*1426,1428,Overflow],[max-17*1427,1428,Limit]);
    const data=pack(source,rows);
    for (const version of [original,rotated]) {
      qualify(source,version);
      for (let p=0;p<data.length;p+=4096) check(data.subarray(p,p+4096));
    }
    count+=rows.length;
  }
  console.error(patterns.length,'rotation patterns,',count,'pairs per revision');
}

// Independent derivation: count positive updates, without using the
// encoder's endpoint branches or the modular rotation construction.
function auditRotation(original) {
  function eligible(a,b,swap) {
    const rows=[];
    function add(n,seed) {
      if (seed<min || seed>max) return;
      let want=Limit;
      if (n>=0 && n<=10000) {
        let fuel=10000-6, x=BigInt(seed);
        for (let i=0;i<n;i++) {
          fuel-=7;
          if (fuel<0) break;
          x+=BigInt(x<BigInt(i)?a:b);
          assert.equal(BigInt.asIntN(32,x),x);
        }
        if (fuel>=0) {
          const q=BigInt(n-1)*BigInt(1-b)-BigInt(seed), w=BigInt(a-b);
          const k=q<=0n ? 0n : (q+w-1n)/w;
          const count=k>BigInt(n) ? BigInt(n) : k;
          assert.equal(x,BigInt(seed)+BigInt(n)*BigInt(b)+count*w);
          want=Number(x);
        }
      }
      rows.push([...(swap?[seed,n]:[n,seed]),want]);
    }
    // Exercise every affordable length with a changing seed near
    // the last selected-arm threshold, including exact equality.
    for (let n=0;n<=1427;n++) {
      const k=(n*79+31)%(n+1);
      add(n,(n-1)*(1-b)-k*(a-b)+(n%3)-1);
    }
    for (const n of [min,-1,0,1,2,7,8,9,127,128,129,1426,1427,1428,9999,10000,10001,max]) {
      for (const t of [min,max,0,min-1427*b,max-1427*a,n*(1-a),n*(1-b)]) {
        for (let offset=-2;offset<=2;offset++) add(n,t+offset);
      }
    }
    return rows;
  }
  function checkBoth(source,rows,changed) {
    assert.equal(rotated.build(source).object.equals(original.build(source).object),!changed,source);
    const data=pack(source,rows);
    for (const version of [original,rotated]) {
      qualify(source,version);
      verifyBatch(data);
    }
    return data;
  }
  const step=(body,entry='repeat(a,b,s)')=>closed(entry,'fn s(x:Int,i:Int)->Int{return '+body+'} ');
  const refill='if lt(x,i) {sub(x,-8)} else {add(x,0)}';
  // Eight-unit replenishment below a moving demand threshold.
  const replenished=checkBoth(step(refill,'repeat(b,a,s)'),eligible(8,0,true),true);
  // This interior result needs an unsigned dividend above INT_MAX.
  const wide=eligible(2,-1504891,false);
  const seed=max-1427*2;
  assert(seed<1427*1504892 && seed+1427+1504892>max);
  checkBoth(step('if lt(x,i) {add(x,2)} else {add(x,-1504891)}'),wide,true);
  const misses=[
    [step('if lt(x,i) {add(x,8)} else {x}'),
      [[1998,max,max],[1999,max,Limit],[1427,min,min+1427*8],[1428,min,Limit]]],
    [step('if lt(x,i) {div(x,0)} else {sub(x,13)}'),
      [[1,min,Division],[1,0,-13],[2,0,Division],[1428,-1,Division],[10001,-1,Limit]]],
    [step('if lt(x,i) {sub(x,-2147483648)} else {add(x,0)}'),
      [[1,min,0],[1,-1,max],[1,max,max]]],
    [step('if lt(x,i) {add(i,8)} else {add(x,0)}'),
      [[1,min,8],[1,0,0],[2,0,9]]],
    [step(refill,'add(repeat(a,b,s),1)'),
      [[0,max,Overflow],[1427,max,Overflow],[1428,max,Limit]]],
    [step(refill,'repeat(a,add(b,1),s)'),
      [[-1,max,Overflow],[10001,max,Overflow],[10001,0,Limit]]],
    [step('if lt(i,x) {add(x,8)} else {sub(x,3)}'),
      [[1428,max-1426*8,Overflow],[1428,max-1427*8,Limit],[10001,max,Limit]]],
  ];
  for (const [source,rows] of misses) checkBoth(source,rows,false);
  console.error('Audit: refill',replenished.length/16,'wide',wide.length,'fallback',misses.length,
    'programs',misses.reduce((s,[,r])=>s+r.length,0),'pairs each revision');
  return pack(feedback[0][0],eligible(17,-13,false));
}
function verifyBatch(data) {
  for (let p=0;p<data.length;p+=4096) check(data.subarray(p,p+4096));
}

function compareWorkloads(extraSources) {
  const base=join(__dirname,rotation ? '../../../Runelle-port' : bounded ? '../../../Runelle-123' :
    selection ? '../../../Runelle-122' : division ? '../../../Runelle-119' : '../../../Runelle-leaf');
  assert.equal(tool('git',['-C',base,'rev-parse','HEAD']).toString().trim(),
    rotation ? '95acd83d2a45d04283cafa77c4332f56e5ff898c' :
    bounded ? '87aeda00b585bc778b1f36522deb90525f9abd82' :
    selection ? '8f69fc5984bf93ec3b80ec5652dfecefc668f037' :
    division ? 'e60b4a3ee0951dcbc1960d07afdff7fd952d16c8' : 'ff690aff86a80baf9c745ad69602c1b38babaaae');
  assert.equal(tool('git',['-C',base,'status','--porcelain']).length,0);
  const path=join(base,'compiler/experimental');
  const prior=require(join(path,'linux-x64'));
  const original={build:s=>prior.compilePair(s,'linux-x64'),
    assembly:require(join(path,'reference')).assembly};
  for (const [source] of fixtures) assert.deepEqual(build(source),original.build(source));
  if (division || selection || bounded) {
    for (const source of extraSources) assert.deepEqual(build(source),original.build(source));
    divisionChecks(original);
    if (selection || bounded) checkSelection(original);
    if (bounded) checkBounds(original);
    if (mode==='--division' || mode==='--selection' || mode==='--bounded') return;
  }
  if (rotation && mode!=='--rotation-profile') checkRotation(original);
  if (mode==='--rotation') return;
  const adversarial=audit && auditRotation(original);
  const sequence=Array.from({length:256},(_,k)=>[1+(k*811+211)%1427,(k*157+73)%257-128]);
  for (const col of [0,1]) assert.equal(new Set(sequence.map(r=>r[col])).size,256);
  const bounds=[[0,min],[0,max],[1,min],[1,max],[1,715827882],[1,715827883],
    [1,-715827882],[1,-715827883],[2,-1],[2,0],[2,1],[2,-17],[2,13],
    [1427,0],[1428,0],[10000,max],[10000,0],[10001,max],[-1,min],[min,0],[max,0]];
  const rounds=mode.endsWith('-confirm')?12:6;
  if (!audit) console.log('workload,round,name,ns_per_call,checksum');
  const confirmation=division ? 'weighted' : 'branch';
  for (const kind of rounds===12 || rotation ? [confirmation] : ['branch','weighted']) {
    const branch=kind==='branch';
    const body=branch?'if lt(x,i) {add(x,17)} else {sub(x,13)}':'div(add(mul(x,3),i),4)';
    const source=closed('repeat(a,b,s)','fn s(x:Int,i:Int)->Int{return '+body+'} ');
    if (selection || bounded) assert.equal(build(source).object.equals(original.build(source).object),!branch);
    // Both workloads have now changed relative to the #119 baseline.
    if (division) assert.notDeepEqual(build(source),original.build(source));
    // Independent mathematical oracle. After a successful weighted step
    // |x| <= 536870912, so later iterations cannot overflow for i < 10000.
    function record([n,seed]) {
      let x=seed;
      const fault=code=>[n,seed,code];
      if (n<0 || n>10000) return fault(Limit);
      for (let i=0;i<n;i++) {
        if (i>=1427) return fault(Limit);
        if (branch) x+=x<i ? 17 : -13;
        else {
          const p=3*x;
          if (p<min || p>max || p+i>max) return fault(Overflow);
          x=Math.trunc((p+i)/4);
        }
      }
      return [n,seed,x || 0];
    }
    const rows=sequence.map(record);
    assert(rows.every(r=>r[2]>=min && r[2]<=max));
    const data=pack(source,rows), faults=pack(source,bounds.map(record));
    const checksum=BigInt.asUintN(64,256n*rows.reduce((s,r)=>s+BigInt(r[2]),0n));
    const names=mode==='--workloads'||mode==='--rotation-profile'?['Prior','C','Rust']:['Prior','Runelle','C','Rust'];
    if (rotation && mode!=='--rotation-profile') names.push('CFormula','RustFormula');
    for (const name of names) {
      if (name==='Prior') qualify(source,original);
      else if (name==='Runelle') qualify(source,rotation ? rotated : undefined);
      else {
        const control=name.endsWith('Formula')?'rotation':'workload';
        if (name.startsWith('C')) tool('cc',['-std=c11','-O3',...(branch?['-DBRANCH']:[]),
          '-c',join(__dirname,control+'.c'),'-o','main.o']);
        else tool('rustc',['--crate-type=lib','--emit=obj','-O','-C','overflow-checks=yes',
          '-C','panic=abort',...(branch?['--cfg','branch']:[]),
          join(__dirname,control+'.rs'),'-o','main.o']);
        link();
      }
      check(faults);
      check(data);
      if (audit) {
        verifyBatch(adversarial);
        console.error(name,adversarial.length/16,'adversarial pairs + 21 edges + 256 timed-input pairs');
        continue;
      }
      console.error(kind,name,tool('objdump',['-d','--disassemble=pairi32','main']).toString());
      fs.renameSync(join(cwd,'main'),join(cwd,name));
    }
    if (audit) return;
    for (let round=0;round<rounds;round++) {
      const offset=Math.floor(round/2)%names.length;
      const order=names.slice(offset).concat(names.slice(0,offset));
      if (round%2) order.reverse();
      for (const name of order) {
        const [total,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
        assert.equal(BigInt(total),checksum);
        assert(Number(ns)>0);
        console.log([kind,round,name,Number(ns)/65536,total].join(','));
      }
    }
  }
}

// Fixed public cursor projection only. No application data or callbacks.
function compareCursor() {
  const base=join(__dirname,'../../../Runelle-188');
  assert.equal(tool('git',['-C',base,'rev-parse','HEAD']).toString().trim(),
    '641bfe2b95457dce6e7b91ebdc14a4a407793459');
  assert.equal(tool('git',['-C',base,'status','--porcelain']).length,0);
  const path=join(base,'compiler/experimental');
  const prior={build:s=>require(join(path,'linux-x64')).compilePairRotation(s,'linux-x64'),
    assembly:ir=>require(join(path,'reference')).assembly(ir,true,true)};
  for (const [source] of corpus) assert.deepEqual(rotated.build(source),prior.build(source));
  const make=(body,swap=false)=>closed(swap?'repeat(b,a,s)':'repeat(a,b,s)',
    'fn s(x:Int,i:Int)->Int{return '+body+'} ');
  const source=cursorSource;
  // Step oracle with an independent modular identity on canonical positions.
  function record(n,p,k,swap=false) {
    let x=BigInt(p), fuel=9994, fault=n<0 || n>10000 ? Limit : 0;
    for (let i=0;i<n && !fault;i++) {
      if ((fuel-=7)<0) { fault=Limit; break; }
      x=x<BigInt(k) ? x+1n : x-BigInt(k);
      assert.equal(BigInt.asIntN(32,x),x);
    }
    if (!fault && p>=0 && p<=k) assert.equal(x,
      (BigInt(p)+BigInt(n))%(BigInt(k)+1n));
    return [...(swap?[p,n]:[n,p]),fault||Number(x)];
  }
  function checkVersions(program,rows,changed) {
    assert.equal(rotated.build(program).object.equals(prior.build(program).object),!changed);
    const data=pack(program,rows);
    for (const version of [prior,rotated]) {
      qualify(program,version);
      verifyBatch(data);
    }
  }
  let general=0;
  for (const k of [1,2,126,127,128,255,256,510,512,65535,max-1,max]) {
    const swap=k%2===0;
    const program=make('if lt(x,'+k+') {sub(x,-1)} else {add(x,'+(-k)+')}',swap);
    const rows=[];
    for (const n of [min,-1,0,1,2,127,512,1427,1428,10000,10001,max]) {
      for (const p of new Set([min,-1,0,1,k-1,k,Math.min(k+1,max),max]))
        rows.push(record(n,p,k,swap));
    }
    checkVersions(program,rows,true);
    general+=rows.length;
  }
  const misses=[
    ['if lt(x,511) {add(x,2)} else {sub(x,511)}',[[1,510,512],[2,510,1]]],
    ['if lt(x,511) {add(x,1)} else {sub(x,510)}',[[1,511,1],[2,511,2]]],
    ['if lt(x,511) {add(x,1)} else {sub(i,511)}',[[1,511,-511],[2,511,-510]]],
    ['if lt(x,511) {add(x,1)} else {x}',[[1998,511,511],[1999,511,Limit]]],
    ['if lt(x,511) {add(x,1)} else {div(x,0)}',[[1,510,511],[2,510,Division],[1428,511,Division]]],
    ['if lt(x,511) {add(x,1)} else {add(x,1)}',
      [[1428,max-1426,Overflow],[1428,max-1427,Limit],[10001,max,Limit]]],
  ];
  for (const [body,rows] of misses) checkVersions(make(body),rows,false);
  console.error(general,'general cases and',misses.length,'byte-identical fallback programs per revision');
  assert.notDeepEqual(rotated.build(source),prior.build(source));
  const rows=[];
  for (let n=0;n<=1427;n++) rows.push(record(n,(n*101+23)%512,511));
  for (let p=0;p<512;p++) rows.push(record(512-p,p,511));
  for (const n of [min,-1,0,1,2,510,511,512,513,1024,1427,1428,10000,10001,max])
    for (const p of [min,-1,0,1,510,511,512,max]) rows.push(record(n,p,511));
  const cases=pack(source,rows);
  const timed=Array.from({length:256},(_,i)=>record(1+(i*811+211)%1427,(i*157+73)%512,511));
  for (const col of [0,1]) assert.equal(new Set(timed.map(r=>r[col])).size,256);
  const data=pack(source,timed);
  const names=['Prior','Runelle','C','Rust','CFormula','RustFormula'];
  for (const name of names) {
    const formula=name.endsWith('Formula');
    if (name==='Prior' || name==='Runelle') qualify(source,name==='Prior'?prior:rotated);
    else {
      if (name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',...(formula?['-DFORMULA']:[]),
        '-c',join(__dirname,'cursor.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=lib','--emit=obj','-O','-C','overflow-checks=yes','-C','panic=abort',
        ...(formula?['--cfg','formula']:[]),join(__dirname,'cursor.rs'),'-o','main.o']);
      link();
    }
    verifyBatch(cases);
    check(data);
    console.error(name,rows.length,'edge +',timed.length,'runtime cases',
      tool('objdump',['-d','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if (mode==='--cursor') return;
  const rounds=mode.endsWith('confirm')?12:6;
  const checksum=2048n*timed.reduce((sum,row)=>sum+BigInt(row[2]),0n);
  console.log('round,name,ns_per_call,checksum');
  for (let r=0;r<rounds;r++) {
    const offset=Math.floor(r/2);
    const order=names.slice(offset).concat(names.slice(0,offset));
    if (r%2) order.reverse();
    for (const name of order) {
      const [total,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(total),checksum);
      assert(Number(ns)>0);
      console.log([r,name,Number(ns)/524288,total].join(','));
    }
  }
}

function checkDivisorProof(source) {
  const base=join(__dirname,'../../../Runelle-cost');
  assert.equal(tool('git',['-C',base,'rev-parse','HEAD']).toString().trim(),
    '28700c20d4d14a5de13a3b497008607bf8927087');
  assert.equal(tool('git',['-C',base,'status','--porcelain']).length,0);
  const path=join(base,'compiler/experimental');
  const prior={
    build:s=>require(join(path,'linux-x64')).compilePairDecision(s,'linux-x64'),
    assembly:ir=>require(join(path,'reference')).assembly(ir,true,false,true),
  };
  for (const [s] of corpus) assert.deepEqual(optimized.build(s),prior.build(s));
  const quotient=(a,b)=>b===0 ? Division : a===min && b===-1 ? Overflow : Number(BigInt(a)/BigInt(b));
  const cases=[
    ['if lt(b,1) {a} else {g(div(a,b))}',1,(a,b)=>b<1?a:quotient(a,b)],
    ['if lt(b,-1) {g(div(a,b))} else {b}',1,(a,b)=>b< -1?quotient(a,b):b],
    ['if eq(b,-2) {g(div(a,b))} else {a}',1,(a,b)=>b===-2?quotient(a,b):a],
    ['if eq(b,0) {a} else {if eq(b,-1) {b} else {g(div(a,b))}}',1,
      (a,b)=>b===0?a:b===-1?b:quotient(a,b)],
    ['if lt(b,0) {if eq(b,-1) {a} else {g(div(a,b))}} else {g(div(a,b))}',1,
      (a,b)=>b===-1?a:quotient(a,b)],
    ['if lt(b,1) {g(div(a,b))} else {g(div(a,b))}',1,quotient],
    ['if eq(b,-2147483648) {g(div(a,b))} else {b}',1,(a,b)=>b===min?quotient(a,b):b],
    ['if eq(b,2147483647) {g(div(a,b))} else {b}',1,(a,b)=>b===max?quotient(a,b):b],
    ['if lt(b,0) {g(div(a,b))} else {a}',0,(a,b)=>b<0?quotient(a,b):a],
    ['if lt(b,-1) {a} else {g(div(a,b))}',0,(a,b)=>b< -1?a:quotient(a,b)],
    ['if eq(b,-1) {a} else {g(div(a,b))}',0,(a,b)=>b===-1?a:quotient(a,b)],
    ['if eq(b,0) {a} else {g(div(a,b))}',0,(a,b)=>b===0?a:quotient(a,b)],
    ['if lt(a,1) {g(div(a,b))} else {a}',0,(a,b)=>a<1?quotient(a,b):a],
    ['if lt(b,a) {g(div(a,b))} else {b}',0,(a,b)=>b<a?quotient(a,b):b],
    ['g(div(a,b))',0,quotient],
  ];
  const values=[min,min+1,-129,-128,-3,-2,-1,0,1,2,3,127,128,max-1,max];
  function checkBytes(s,removed) {
    const before=prior.build(s), after=optimized.build(s);
    if (!removed) assert.deepEqual(after,before);
    assert.equal(before.object.length-after.object.length,removed*29);
  }
  if (mode==='--proof') {
    const held=require('./decision-holdout')();
    let total=0;
    for (const {source:s,removed,rows} of held) {
      const generic=build(s), current=optimized.build(s);
      if (removed<0) assert.deepEqual(current,generic);
      else assert.notDeepEqual(current,generic);
      checkBytes(s,Math.max(removed,0));
      const data=pack(s,rows);
      for (const version of [undefined,prior,optimized]) {
        qualify(s,version);
        verifyBatch(data);
      }
      total+=rows.length;
    }
    console.error(held.length,'held-out trees,',total,'pairs per emitter');
  }
  checkBytes(source,1);
  for (const [body,removed,expected] of cases) {
    const s=closed(body,'fn g(t:Int)->Int{return t} ');
    const data=pack(s,values.flatMap(a=>values.map(b=>[a,b,expected(a,b)])));
    checkBytes(s,removed);
    for (const version of [prior,optimized]) {
      qualify(s,version);
      check(data);
    }
  }
  console.error(cases.length,'decision trees,',cases.length*values.length**2,'pairs per revision');
  return prior;
}

function comparePartition() {
  const fixture=fs.readFileSync(join(__dirname,'partition.runelle'),'utf8').replaceAll('\r\n','\n');
  assert.equal(require('node:crypto').createHash('sha256').update(fixture).digest('hex'),
    'f7e998b2a16211f3ae5853e00f9d4894fd2b456225cb5576f39f06deaadb104a');
  const source=fixture.trim();
  function record(a,b) {
    if (b<1 || b>255 || a<b || a>8192) return [a,b,-1];
    let q=BigInt(a)/BigInt(b), rank=0;
    while (q>=4n) { q/=2n; rank++; }
    return [a,b,rank];
  }
  const edges=[];
  for (const a of [min,-1,0,1,2,255,256,8191,8192,8193,max])
    for (const b of [min,-1,0,1,2,254,255,256,max]) edges.push(record(a,b));
  for (const b of [1,2,3,17,113,255])
    for (let a=b;a<=8192;a*=2) for (const d of [-1,0,1]) edges.push(record(a+d,b));
  const rows=Array.from({length:256},(_,i)=>{
    const b=1+(i*73)%255;
    return record(b+(i*2801+905)%(8193-b),b);
  });
  assert(rows.every(r=>r[2]>=0));
  assert.equal(new Set(rows.map(r=>r.slice(0,2).join())).size,256);
  const data=pack(source,rows), boundaries=pack(source,edges);
  const profile=mode==='--partition-profile';
  if (!profile) checkDecision(source);
  if(rank) require('./rank-cases')({closed,source,qualify,check,pack,optimized,ranked,corpus,lower});
  if(range) require('./range-cases')({closed,source,qualify,verifyBatch,pack,ranked,ranged,corpus,lower,guarded:guard?guarded:null});
  if(guard) require('./guard-cases')({closed,source,qualify,verifyBatch,pack,ranged,guarded,corpus,lower});
  const baseline=guard?ranged:range?ranked:rank?optimized:proof ? checkDivisorProof(source) : undefined;
  const names=[...(profile?[]:['Prior']),'Runelle','C','Rust','CFormula','RustFormula'];
  for (const name of names) {
    const formula=name.endsWith('Formula');
    if (name==='Prior' || name==='Runelle') qualify(source,profile || name==='Prior'?baseline:guard?guarded:range?ranged:rank?ranked:optimized);
    else {
      if (name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',...(formula?['-DFORMULA']:[]),
        '-c',join(__dirname,'partition.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        ...(formula?['--cfg','formula']:[]),join(__dirname,'partition.rs'),'-o','main.o']);
      link();
    }
    verifyBatch(boundaries);
    check(data);
    const count=Number(tool('./main',['grid']).toString());
    assert.equal(count,8192*255-254*255/2);
    console.error(name,count,'grid',edges.length,'edges',rows.length,'dynamic',
      tool('objdump',['-d','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if (mode==='--guard' || mode==='--range' || mode==='--rank' || mode==='--partition' || mode==='--proof') return;
  const rounds=mode.endsWith('confirm')?12:6;
  const checksum=2048n*rows.reduce((s,r)=>s+BigInt(r[2]),0n);
  console.log('round,name,ns_per_call,checksum'+(rank?',spawn_ready_exit_ns':''));
  let order,seed=rounds===6?0x271eed:0x894219;

  for (let r=0;r<rounds;r++) {
    const offset=Math.floor(r/2)%names.length;
    if(!rank) order=names.slice(offset).concat(names.slice(0,offset));
    else if(!(r%2)) {
      order=names.slice();
      for(let i=order.length-1;i>0;i--) {
        seed=(Math.imul(1664525,seed)+1013904223)>>>0;
        const j=Math.floor(seed/2**32*(i+1));
        [order[i],order[j]]=[order[j],order[i]];
      }
    }
    if (r%2) order.reverse();
    for (const name of order) {
      const startup=[];
      if(rank) {
        const begin=process.hrtime.bigint();
        const ready=tool('./'+name,[]);
        startup.push(process.hrtime.bigint()-begin);
        assert.equal(ready.toString(),'ready\n');
      }
      const [total,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(total),checksum);
      assert(Number(ns)>0);
      console.log([r,name,Number(ns)/524288,total,...startup].join(','));
    }
  }
}
