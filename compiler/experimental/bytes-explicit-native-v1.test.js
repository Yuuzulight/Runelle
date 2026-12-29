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

function qualify(t,host=process) {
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
  let calls=0, paired=0, missing=0, rejected=0, faults=0;
  for (const source of programs) {
    const {wire,plan,object}=build(source);
    verifyBinary('explicit',object,require('./bytes-explicit-reference').reference(source));
    const compare=shared.includes(source);
    if (compare) verifyBinary('classic',compileExpression(source).object,
      require('./bytes-expression-reference').reference(source));
    for (const frame of malformed()) {
      assert.throws(()=>executeWire(wire,frame),fault('InvalidBytesFrame'));
      assert.equal(tool('./explicit',[],frame,2).length,0);
      rejected++;
    }
    for (const b of [undefined,Buffer.alloc(0),Buffer.from([0]),Buffer.from([1]),
      Buffer.from([1,127]),Buffer.from([1,128]),Buffer.from([2,0,255]),Buffer.from([128,1]),
      Buffer.alloc(255,255),Buffer.alloc(256,255),Buffer.from(Array.from({length:256},(_,i)=>255-i))]) {
      const frame=encodeFrame(b);
      let expected;
      if (b===undefined) {
        assert.throws(()=>replay(wire,plan,b),fault('MissingInput'));
        expected={fault:'MissingInput',fuel:0,byteReads:0};
        missing++;
      } else {
        expected=replay(wire,plan,b);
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
      const out=tool('./explicit',[],frame);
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
  t.diagnostic(JSON.stringify({programs:programs.length,calls,faults,paired,missing,rejected}));
  assert.equal(hash.digest('hex'),digest);
}
test('explicit native host gate',()=>{
  for (const [platform,arch] of [['linux','arm64'],['darwin','x64'],['win32','x64']])
    assert.throws(()=>qualify(null,{platform,arch}),/Requires Linux x64/);
});
if (process.platform==='linux' && process.arch==='x64')
  test('verified native explicit and classic results',qualify);
else test('explicit host refuses execution locally',t=>assert.throws(()=>qualify(t),/Requires Linux x64/));
