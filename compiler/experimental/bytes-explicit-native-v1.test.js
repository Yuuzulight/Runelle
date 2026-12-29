'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {run}=require('../../runelle/pure');
const {lower,model}=require('./bytes-ir-v1');
const {expand,replay}=require('./bytes-explicit-v1');
const {compileExplicit,compileExpression}=require('./bytes-native-v1');
const {validate,linked,malformed}=require('./bytes-native-checks');
const {encodeFrame,executeWire}=require('./bytes-frame-v1');
const {prefix,pair,expressions,literals,divisions,repeats,reusablePCM}=require('./bytes-general-fixtures');

const shared=[...expressions,...literals,...divisions].filter(f=>!/\bif\b/.test(f.source))
  .map(f=>f.source).concat([
    'return eq(length(input()),256)',
    'return byte(input(),-2147483648)',
    'return byte(input(),-1)',
    'return byte(input(),255)',
    'return byte(input(),2147483647)',
    'fn f(x:Int)->Int{return add(x,x)} return f(f(byte(input(),0)))',
    pair+'return first(length(input()),byte(input(),0))',
    'fn f(b:Bool)->Bool{return b} return f(true)',
  ].map(s=>prefix+s));

// f0 costs 2. Each doubling adds two calls and a parameter visit. No
// arithmetic materialization is needed in these ignored-argument trees.
const defs=pair+Array.from({length:12},(_,i)=>'fn f'+i+'()->Int{return '+
  (i?'first(f'+(i-1)+'(),f'+(i-1)+'())':'0')+'} ').join('');
// f(i) costs 3+2*f(i-1), including the call to first.
function burn(n) {
  if (n===1) return '0';
  if (n===2) return 'f0()';
  if (n===3) return 'add(0,0)';
  const i=Math.floor(Math.log2((n+1)/5));
  return 'add(f'+i+'(),'+burn(n-1-(5*2**i-3))+')';
}
const limits=[9999,10000,10001].map(cost=>prefix+defs+'return '+burn(cost))
  .concat([10000,10001].map(cost=>prefix+defs+'return add('+burn(cost-4)+',div(1,0))'))
  .concat(prefix+defs+'return add(byte(input(),0),f11())');
const programs=[...shared,...limits];
function build(source) {
  const wire=lower(source), plan=expand(wire);
  return {wire,plan,object:compileExplicit(wire,plan)};
}
const fault=name=>e=>e.detail?.code===name;
test('native V1 rejects structured, forged, unavailable and excessive locations',()=>{
  assert.equal(shared.length,64);
  for (const source of [prefix+'return if true {1} else {0}',repeats[0].source,reusablePCM[0].source]) {
    const wire=lower(source);
    assert.throws(()=>compileExplicit(wire,require('./bytes-explicit-v3').expand(wire)),
      fault('UnsupportedExplicitOperation'));
  }
  const {wire,plan}=build(prefix+'return add(length(input()),2)');
  for (const change of [
    p=>p[0]=2,p=>p[2]=1,p=>p[1].pop(),p=>p[1].shift(),
    p=>p[1].at(-1)[4].reverse(),p=>p[1].at(-1)[4][0]=0,
    p=>p[1].at(-1)[4][0]=0x7fffffff,p=>p[1].at(-1).push(-8),
  ]) {
    const p=JSON.parse(plan);
    change(p);
    assert.throws(()=>compileExplicit(wire,JSON.stringify(p)),fault('InvalidExplicitValues'));
  }
  assert.throws(()=>compileExplicit(wire,Buffer.from(plan)),fault('InvalidExplicitValues'));
  const many=Array.from({length:8},(_,i)=>'fn g'+i+'()->Int{return '+
    (i?'add(g'+(i-1)+'(),g'+(i-1)+'())':'length(input())')+'} ').join('');
  // g6, g5, g4 materialize 127, 63, 31 homes respectively.
  const full='add(add(add(g6(),g5()),g4()),0)';
  const last=build(prefix+many+'return '+full);
  assert(last.object.includes(Buffer.from('898424fc030000','hex'))); // [rsp+1020]
  assert.throws(()=>build(prefix+many+'return add('+full+',0)'),/Explicit slot limit/);
  assert.throws(()=>build(prefix+many+'return g7()'),/Explicit slot limit/);
  for (let i=0;i<5;i++) {
    const {plan}=build(limits[i]);
    assert.equal(JSON.parse(plan)[1].filter(r=>r[0]==='visit').length,[9999,10000,10001,10000,10001][i]);
  }
});

const v2=require('./bytes-explicit-v2');
const {compileConditional}=require('./bytes-native-v1');
const pcmHead=reusablePCM[0].source.split('fn silent_pcm16_chunk')[0];
const branches=[...expressions,...divisions].filter(f=>/\bif\b/.test(f.source)).map(f=>f.source)
  .concat([
    'return if eq(length(input()),0) {17} else {byte(input(),0)}',
    'return if lt(length(input()),2) {byte(input(),-1)} else {length(input())}',
    'return if eq(byte(input(),0),1) {div(1,0)} else {add(2147483647,1)}',
    'return if eq(length(input()),0) {div(-2147483648,-1)} else {-2147483648}',
    'return if lt(0,length(input())) {sub(length(input()),1)} else {mul(2147483647,2)}',
    'return if eq(div(1,0),0) {byte(input(),-1)} else {add(2147483647,1)}',
    'return if if eq(length(input()),0) {false} else {lt(byte(input(),0),2)} {5} else {-6}',
    'fn pick(x:Int)->Int{return if eq(x,0) {7} else {byte(input(),1)}} '+
      'return add(pick(0),pick(length(input())))',
    'fn choose(a:Int,b:Int)->Int{return if lt(a,b) {sub(b,a)} else {sub(a,b)}} '+
      'return choose(length(input()),if eq(length(input()),0) {4} else {byte(input(),0)})',
    pair+'return first(if true {div(1,0)} else {0},byte(input(),-1))',
    pair+'return first(byte(input(),-1),if true {div(1,0)} else {0})',
  ].map(s=>prefix+s),[0,127].map(i=>pcmHead+'return step(lt(0,length(input())),'+i+')'));
// Before the selected arm, add, if, eq, length, input and zero cost six.
// The division after the join adds three. Empty input takes the long arm.
const tight=[9991,9992].map(n=>prefix+defs+'return add(if eq(length(input()),0) {'+
  burn(n)+'} else {1},div(1,0))').concat([
  prefix+defs+'return if eq(length(input()),0) {42} else {f11()}',
  prefix+defs+'return if eq(length(input()),0) {f11()} else {byte(input(),0)}',
]);
const conditionalPrograms=[...branches,...tight];
function buildConditional(source) {
  const wire=lower(source), plan=v2.expand(wire);
  return {wire,plan,object:compileConditional(wire,plan)};
}
test('native V2 rejects stale locations, false joins, reordered visits and loops',()=>{
  const {wire,plan}=buildConditional(prefix+'return add(if true {add(1,2)} else {sub(5,2)},7)');
  const edits=[
    (s,b,y,m,p)=>p[0]=1,(s,b,y,m,p)=>p[2]=y[0][3],
    (s,b,y)=>b[2]=y[0][3],(s,b)=>b.push(-8),
    (s,b,y)=>y[1][3]=y[0][3],(s,b,y)=>y[0][3]=y[1][3],
    (s,b,y)=>y[1][2]=0,(s,b,y,m)=>m[2]='Bool',
    (s,b,y,m)=>s.splice(s.indexOf(m),1),(s,b,y,m)=>s.splice(s.indexOf(m),0,m),
    (s,b,y)=>s.at(-1)[4][0]=y[0][3],(s,b,y)=>s.at(-1)[4][0]=y[1][3],
    (s,b,y)=>s.find(r=>r[0]==='sub')[4][0]=y[0][3],
    (s,b)=>s.splice(s.indexOf(b)+1,1),
    (s,b,y)=>s.splice(s.indexOf(y[0])+1,1),
    (s,b)=>{const i=s.indexOf(b);[s[i],s[i-1]]=[s[i-1],s[i]];},
  ];
  for (const edit of edits) {
    const p=JSON.parse(plan), s=p[1];
    edit(s,s.find(r=>r[0]==='branch'),s.filter(r=>r[0]==='yield'),s.find(r=>r[0]==='merge'),p);
    assert.throws(()=>compileConditional(wire,JSON.stringify(p)),fault('InvalidExplicitValues'));
  }
  const bad=JSON.parse(wire);
  bad[1][0][2][3][0][3][0][1]='Int';
  assert.throws(()=>compileConditional(JSON.stringify(bad),plan),fault('InvalidBytesIR'));
  for (const {source} of [...repeats,...reusablePCM]) {
    const loop=lower(source);
    assert.throws(()=>compileConditional(loop,require('./bytes-explicit-v3').expand(loop)),
      fault('UnsupportedExplicitOperation'));
  }
  for (const [i,source] of tight.entries()) {
    const {wire,plan}=buildConditional(source);
    const empty=v2.replay(wire,plan,Buffer.alloc(0)), one=v2.replay(wire,plan,Buffer.from([7]));
    if (i<2) {
      assert.deepEqual(empty,{fault:i?'Limit':'Division',fuel:10000,byteReads:0});
      assert.deepEqual(one,{fault:'Division',fuel:10,byteReads:0});
    } else {
      assert.deepEqual(i===2?one:empty,{fault:'Limit',fuel:10000,byteReads:0});
      assert.deepEqual(i===2?empty:one,i===2?{value:42,fuel:6,byteReads:0}:{value:7,fuel:8,byteReads:1});
    }
  }
});

// Ordered size-prefixed GNU as text for the closed corpus.
const digest='7577455644a6bb64df6a7a8db5152449a415d9f40df2ee3e1062e1bc0f4ba52b';
function record(hash,code) {
  const size=Buffer.alloc(4);
  size.writeUInt32LE(code.length);
  hash.update(size).update(code);
}
test('explicit static ELF identity for the closed Linux x64 corpus',()=>{
  const hash=createHash('sha256');
  for (const source of programs) {
    const {object}=build(source), code=build(source).object.subarray(480);
    validate(object,code);
    record(hash,code);
  }
  assert.equal(hash.digest('hex'),digest);
});

const conditionalDigest='9b18e1682113cd9e55c386df6aac8b521c4fb7d19c5b05376a767bcfaf3285d6';
test('explicit conditional static ELF identity',()=>{
  const hash=createHash('sha256');
  for (const source of conditionalPrograms) {
    const {object}=buildConditional(source), code=buildConditional(source).object.subarray(480);
    validate(object,code);
    record(hash,code);
  }
  assert.equal(hash.digest('hex'),conditionalDigest);
});

const v3=require('./bytes-explicit-v3');
const {compileRepeat,compile:fixed}=require('./bytes-native-v1');
const {pcmInputs,pcmOracle}=require('./bytes-native-checks');
const pcmSource=reusablePCM[0].source;
const loopPrograms=repeats.map(f=>f.source).concat([
  'fn step(a:Int,i:Int)->Int{return if eq(byte(input(),i),0) {add(a,i)} else {div(a,0)}} '+
    'return repeat(4,1,step)',
  'fn alt(a:Int,i:Int)->Int{return if eq(i,1) {mul(a,3)} else {add(a,i)}} '+
    'return add(repeat(4,1,alt),repeat(2,3,alt))',
  'fn inner(a:Int,i:Int)->Int{return add(a,i)} '+
    'fn outer(a:Int,i:Int)->Int{return if lt(i,2) {repeat(i,a,inner)} else {add(i,a)}} '+
    'return repeat(5,10,outer)',
  'fn step(a:Int,i:Int)->Int{return if eq(i,2) {div(-2147483648,-1)} else {byte(input(),i)}} '+
    'return repeat(length(input()),0,step)',
].map(s=>prefix+s),pcmSource);
function buildRepeat(source) {
  const wire=lower(source), plan=v3.expand(wire);
  return {wire,plan,object:compileRepeat(wire,plan)};
}

test('native V3 rejects stale loop values, wrong exits, forged counts and charge edits',()=>{
  const {wire,plan}=buildRepeat(loopPrograms[repeats.length+1]);
  const edits=[
    (l,n,e,s,p)=>p[0]=2, (l,n,e,s,p)=>p[2]=n[0][2],
    l=>l[0][4].reverse(), l=>l[0][5]=l[0][6], l=>l[1][6]=l[0][6],
    l=>l[0][2]='Bool', l=>l[0][3]=1, (l,n)=>l[0][4][1]=n[0][2],
    (l,n,e,s)=>s.find(r=>r[0]==='param')[4][0]=l[0][5],
    (l,n,e,s)=>s.filter(r=>r[0]==='param').at(-1)[4][0]=l[0][6],
    (l,n)=>n[0][2]=l[0][5], (l,n)=>n[1][2]=n[0][2],
    (l,n)=>n[0][3]=l[0][5], (l,n)=>n[1][1]=n[0][1],
    (l,n,e)=>e[0][3]=n[0][2], (l,n,e)=>e[1][2]='Bool',
    (l,n,e,s)=>s.at(-1)[4][0]=n[0][2], (l,n,e,s)=>s.at(-1)[4][1]=l[1][6],
    (l,n,e,s)=>s.splice(s.indexOf(l[1])+1,1),
    (l,n,e,s)=>s.splice(s.indexOf(n[0]),1),
    (l,n,e,s)=>s.splice(s.indexOf(e[0]),0,e[0]),
    (l,n,e,s)=>s.splice(s.indexOf(l[0]),0,['visit',l[0][1]]),
    (l,n,e,s)=>s.splice(s.indexOf(n[0]),2,e[0],n[0]),
    (l,n,e,s)=>n[0][2]=s.find(r=>r[0]==='yield')[3],
    l=>l[0].push(999),
  ];
  for (const edit of edits) {
    const p=JSON.parse(plan), s=p[1], rows=op=>s.filter(r=>r[0]===op);
    edit(rows('loop'),rows('next'),rows('exit'),s,p);
    const bad=JSON.stringify(p);
    assert.notEqual(bad,plan);
    assert.throws(()=>compileRepeat(wire,bad),fault('InvalidExplicitValues'));
  }
  const bad=JSON.parse(wire);
  bad[1][0][0][1]='Bool';
  assert.throws(()=>compileRepeat(JSON.stringify(bad),plan),fault('InvalidBytesIR'));
  const many=Array.from({length:8},(_,i)=>'fn g'+i+'()->Int{return '+
    (i?'add(g'+(i-1)+'(),g'+(i-1)+'())':'length(input())')+'} ').join('');
  assert.throws(()=>buildRepeat(prefix+many+'fn step(a:Int,i:Int)->Int{return g7()} '+
    'return repeat(0,0,step)'),/Explicit slot limit/);
});

const loopDigest='283c1f7ac61cda0ebca2758930df4fa0da48d3c4cad861334c0c1ef6c09e3a7d';
test('explicit repeat static ELF identity including full pinned PCM',()=>{
  const hash=createHash('sha256');
  const pinned=fixed('pcm16');
  assert.equal(pcmSource,pinned.source);
  for (const source of loopPrograms) {
    const {wire,object}=buildRepeat(source), code=buildRepeat(source).object.subarray(480);
    if (source===pcmSource) assert.equal(wire,pinned.wire);
    validate(object,code);
    record(hash,code);
  }
  assert.equal(hash.digest('hex'),loopDigest);
});

const allocatedPrograms=[...programs,...conditionalPrograms,...loopPrograms];
const allocatedDigest='a0153e139726c54c3ecb2a011d27be7b9cd434b8909e80d44e91743bcc6d61f2';
function buildAllocated(source) {
  const wire=lower(source), plan=v3.expand(wire);
  const allocation=require('./bytes-allocation').allocate(wire,plan);
  const object=require('./bytes-native-v1').compileAllocated(wire,plan,allocation);
  return {wire,plan,object,allocation};
}
test('allocated ELF identity for all three explicit corpora',()=>{
  const hash=createHash('sha256');
  for (const source of allocatedPrograms) {
    const {object}=buildAllocated(source), code=buildAllocated(source).object.subarray(480);
    validate(object,code);
    record(hash,code);
  }
  assert.equal(hash.digest('hex'),allocatedDigest);
});

const rangedPrograms=[...loopPrograms,...require('./bytes-range-fixtures')];
const rangedDigest='9f18b12064b3fe7110ca47f4da61423f7a7a87ab0eac70d898392d28316dbab0';
function buildRanged(source) {
  const {wire,plan,allocation}=buildAllocated(source);
  const certificate=require('./bytes-ranges').analyze(wire,plan);
  const object=require('./bytes-native-v1').compileRanged(wire,plan,allocation,certificate);
  return {wire,plan,allocation,certificate,object};
}
test('range-checked static ELF and exact non-loop fallback',()=>{
  const hash=createHash('sha256');
  for (const source of rangedPrograms) {
    const {object}=buildRanged(source), code=buildRanged(source).object.subarray(480);
    validate(object,code);
    record(hash,code);
  }
  for (const source of [...programs,...conditionalPrograms])
    assert.deepEqual(buildRanged(source).object,buildAllocated(source).object);
  assert.equal(hash.digest('hex'),rangedDigest);
});

function qualify(t,host=process,version=1,allocated=false,ranged=false) {
  const conditional=version>=2, repeat=version===3;
  for (const target of [host,process])
    if (target.platform!=='linux'||target.arch!=='x64') throw Error('Requires Linux x64');
  assert.equal(process.argv.length,2);
  const cwd=fs.mkdtempSync('/tmp/runelle-values-');
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  function tool(file,args,input,status=0) {
    const r=spawnSync(file,args,{cwd,input,timeout:5000,maxBuffer:262144,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
    if (r.error) throw r.error;
    assert.equal(r.status,status,file+' '+r.stderr);
    return r.stdout;
  }
  tool('cc',['-std=c11','-Wall','-Werror','-O2','-c',join(__dirname,'bytes-native-host.c'),'-o','host.o']);
  const hash=createHash('sha256');
  function verifyBinary(name,object,assembly) {
    tool('as',['--64','-o','ref.o'],assembly);
    assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code=fs.readFileSync(join(cwd,'ref.bin'));
    if (name==='explicit') record(hash,code);
    validate(object,code);
    for (const pos of [18,413,480,object.length-1]) {
      const bad=Buffer.from(object);
      bad[pos]^=1;
      assert.throws(()=>validate(bad,code),assert.AssertionError);
    }
    fs.writeFileSync(join(cwd,'main.o'),object);
    tool('cc',['host.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o',name]);
    const exe=fs.readFileSync(join(cwd,name));
    const symbols=String(tool('readelf',['-Ws',name]));
    const sections=String(tool('readelf',['-WS',name]));
    const offset=linked(exe,symbols,sections,code);
    exe[offset]^=1;
    assert.throws(()=>linked(exe,symbols,sections,code),assert.AssertionError);
  }
  const corpus=ranged?rangedPrograms:allocated?allocatedPrograms:repeat?loopPrograms:conditional?conditionalPrograms:programs;
  const compile=ranged?buildRanged:allocated?buildAllocated:repeat?buildRepeat:conditional?buildConditional:build;
  const replayPlan=repeat?v3.replay:conditional?v2.replay:replay;
  let special=0;
  let calls=0, paired=0, missing=0, rejected=0, faults=0;
  for (const source of corpus) {
    const {wire,plan,object,allocation,certificate}=compile(source);
    verifyBinary('explicit',object,require('./bytes-explicit-reference').reference(source,conditional,repeat,allocation,certificate));
    const pcm=repeat && source===pcmSource;
    if (pcm) {
      const pinned=fixed('pcm16');
      assert.equal(wire,pinned.wire);
      verifyBinary('special',pinned.object,require('./pcm16-reference-v1'));
    }
    const compare=repeat || (conditional?branches:shared).includes(source);
    if (ranged) verifyBinary('classic',require('./bytes-native-v1').compileAllocated(wire,plan,allocation),
      require('./bytes-explicit-reference').reference(source,true,true,allocation));
    else if (allocated) verifyBinary('classic',compileRepeat(wire,plan),
      require('./bytes-explicit-reference').reference(source,true,true));
    else if (compare) verifyBinary('classic',compileExpression(source).object,
      require('./bytes-expression-reference').reference(source));
    for (const frame of malformed()) {
      assert.throws(()=>executeWire(wire,frame),fault('InvalidBytesFrame'));
      assert.equal(tool('./explicit',[],frame,2).length,0);
      rejected++;
    }
    const inputs=pcm?pcmInputs():[undefined,Buffer.alloc(0),Buffer.from([0]),Buffer.from([1]),
      Buffer.from([1,127]),Buffer.from([1,128]),Buffer.from([2,0,255]),Buffer.from([128,1]),
      Buffer.alloc(255,255),Buffer.alloc(256,255),Buffer.from(Array.from({length:256},(_,i)=>255-i))];
    if (repeat && !pcm) inputs.push(Buffer.alloc(4),Buffer.from([0,0,0,1]));
    for (const b of inputs) {
      const frame=encodeFrame(b);
      let expected;
      if (b===undefined) {
        assert.throws(()=>replayPlan(wire,plan,b),fault('MissingInput'));
        expected={fault:'MissingInput',fuel:0,byteReads:0};
        missing++;
      } else {
        expected=replayPlan(wire,plan,b);
        calls++;
        if (expected.fault) faults++;
      }
      if (expected.fault) {
        assert.throws(()=>run(source,b),fault(expected.fault));
        assert.throws(()=>model(wire,b),fault(expected.fault));
      } else {
        assert.equal(run(source,b),expected.value);
        assert.deepEqual(model(wire,b),expected);
      }
      if (pcm) assert.deepEqual(b===undefined?expected.fault:expected,pcmOracle(b));
      const out=tool('./explicit',[],frame);
      if (pcm) {
        assert.deepEqual(tool('./special',[],frame),out);
        special++;
      }
      assert.equal(out.length,16);
      const tag=['Overflow','Division','Limit','Bounds','MissingInput'].indexOf(expected.fault);
      assert.equal(Number(out.readBigInt64LE()),tag<0?Number(expected.value):0x80000000+tag);
      assert.equal(out.readUInt32LE(8),expected.fuel);
      assert.equal(out.readUInt32LE(12),expected.byteReads);
      if (compare) {
        assert.deepEqual(tool('./classic',[],frame),out);
        paired++;
      }
    }
  }
  t.diagnostic(JSON.stringify({programs:corpus.length,calls,faults,paired,missing,rejected}));
  if (repeat) {
    assert.equal(special,577);
    t.diagnostic(special+' records also matched specialized PCM');
  }
  assert.equal(hash.digest('hex'),ranged?rangedDigest:allocated?allocatedDigest:repeat?loopDigest:conditional?conditionalDigest:digest);
}
test('explicit native host gate',()=>{
  for (const [platform,arch] of [['linux','arm64'],['darwin','x64'],['win32','x64']])
    assert.throws(()=>qualify(null,{platform,arch}),/Requires Linux x64/);
});
if (process.platform==='linux' && process.arch==='x64')
  test('verified native explicit and classic results',qualify);
else test('explicit host refuses execution locally',t=>assert.throws(()=>qualify(t),/Requires Linux x64/));

if (process.platform==='linux' && process.arch==='x64')
  test('verified native conditional and classic results',t=>qualify(t,process,2));
else test('conditional host refuses execution locally',t=>{
  assert.throws(()=>qualify(t,process,2),/Requires Linux x64/);
});

if (process.platform==='linux' && process.arch==='x64')
  test('verified native repeat and full PCM results',t=>qualify(t,process,3));
else test('repeat host refuses execution locally',t=>{
  assert.throws(()=>qualify(t,process,3),/Requires Linux x64/);
});

if (process.platform==='linux' && process.arch==='x64')
  test('checked allocation matches native V3 over all explicit corpora',t=>qualify(t,process,3,true));
else test('allocated host refuses execution locally',t=>{
  assert.throws(()=>qualify(t,process,3,true),/Requires Linux x64/);
});

if (process.platform==='linux' && process.arch==='x64')
  test('range-checked repeat matches allocated V3 records',t=>qualify(t,process,3,true,true));
else test('range-checked host refuses execution locally',t=>{
  assert.throws(()=>qualify(t,process,3,true,true),/Requires Linux x64/);
});
