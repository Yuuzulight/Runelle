'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {run}=require('../../../runelle/pure');
const {profilePure}=require('../../../tools/profiler');
const {compilePairRemainder}=require('../linux-x64');
const {compile}=require('./leaf');
const {validate,validateLinked}=require('./validate');
const reference=require('./reference');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const source=fs.readFileSync(join(__dirname,'../../../scan.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(source),'aa356f52d1186c221d343b444d410c3d9496eea3bbbed9893625977c7feb91bc');
assert.equal(process.argv.length,2);
const target='linux-x64';
assert.equal(process.platform+'-'+process.arch,target);
const cwd=fs.mkdtempSync('/tmp/runelle-scan-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},timeout:10000});
}
function build(s) {
  const {object,ops}=compile(s,target);
  assert.deepEqual(compile(s,target),{object,ops});
  if(s===source) assert.equal(sha(object),'3d80710b2599fb85bd27ef4696debe252fe2c8cda773b2b571a96148bf0d1ad9');
  tool('as',['--64','-o','ref.o'],reference(ops));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code);
  for(const i of [18,196,414,471,480,object.length-1]) {
    const bad=Buffer.from(object);bad[i]^=1;
    assert.throws(()=>validate(bad,code),assert.AssertionError);
  }
  fs.writeFileSync(join(cwd,'leaf.o'),object);
  tool('cc',['host.o','probe.o','leaf.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
  validateLinked(cwd,tool,code);
  const bad=Buffer.from(code);bad[0]^=1;
  assert.throws(()=>validateLinked(cwd,tool,bad),assert.AssertionError);
}
const faults={Overflow:2147483648,Limit:2147483649,Bounds:2147483650,InputLimit:2147483651};
function snapshot(view) {
  const proto=Object.getPrototypeOf(Uint8Array.prototype);
  const get=k=>Object.getOwnPropertyDescriptor(proto,k).get.call(view);
  const types=require('node:util').types;
  if(view===undefined) throw Error('MissingInput');
  if(!types.isUint8Array(view)||types.isSharedArrayBuffer(get('buffer'))) throw Error('InputType');
  const n=get('length');
  if(n>256) throw Error('InputLimit');
  const out=Buffer.alloc(260);
  out.writeUInt32LE(n);
  try {out.subarray(4).set(view);} catch {throw Error('InputType');}
  return out;
}
function scanner(v) {
  let n=0;
  while(n<v.length&&v[n]>=48&&v[n]<=57) n++;
  // Root + initialization, growing steps, first failed digit test,
  // remaining no-read steps, then classification and selected arm.
  const tail=v.length-n;
  const used=8+24*n+(tail?(v[n]<48?16:18)+6*(tail-1):0)+(!v.length?7:n?14:18);
  return [v.length===0?0:n||-1,used];
}
let total=0;
function qualify(s,views) {
  build(s);
  if(s===source) assert.throws(()=>tool('./main',[],Buffer.alloc(259)),e=>e.status===4);
  const rows=[],want=[];
  for(const input of views) {
    const data=snapshot(input);
    let value;
    try {value=run(s,input);} catch(e) {value=faults[e.detail?.code];assert.notEqual(value,undefined);}
    const p=profilePure(s,{input,maxTraceEvents:0});
    assert.equal(p.fault?faults[p.fault.code]:p.value,value);
    const expected=[value,p.fuel.used];
    if(s===source) assert.deepEqual(expected,scanner(input));
    assert.deepEqual(snapshot(input),data);
    rows.push(data);want.push(expected);
  }
  for(const size of [257,4294967295]) {
    const bad=Buffer.alloc(260,255);bad.writeUInt32LE(size);
    rows.push(bad);want.push([faults.InputLimit,0]);
  }
  const result=tool('./main',[],Buffer.concat(rows));
  assert.equal(result.length,16*rows.length);
  want.forEach((w,i)=>assert.deepEqual([Number(result.readBigInt64LE(i*16)),Number(result.readBigUInt64LE(i*16+8))],w,s+' row '+i));
  total+=views.length;
}
function study() {
  for(const target of ['win32-x64','linux-arm64','darwin-arm64',undefined])
    assert.throws(()=>compile(source,target),/Unsupported target/);
  assert.throws(()=>compilePairRemainder(source,target),e=>e.detail.code==='UnsupportedBytes');
  for(const s of ['program return 42','program input Bytes return div(1,1)',
      'program input Bytes fn f()->Int{return div(1,1)} return 0',
      'program input Bytes return if true { 1 } else { div(1,1) }',
      'program input Bytes struct A(x:Int) return 1',
      'program input Bytes enum E(A:Int) return 1',
      'program input Bytes fn f(a:Int,b:Int,c:Int)->Int{return a} return 1'])
    assert.throws(()=>compile(s,target),/Unsupported byte leaf/);
  for(const [v,code] of [[undefined,'MissingInput'],['1','InputType'],[new Uint8Array(new SharedArrayBuffer(1)),'InputType'],[Buffer.alloc(257),'InputLimit']]) {
    assert.throws(()=>run(source,v),e=>e.detail?.code===code);
    assert.throws(()=>snapshot(v),new RegExp(code));
  }
  const original=Buffer.from('9');
  const saved=snapshot(original);
  original[0]=0;
  assert.equal(saved[4],57);
  const detached=new Uint8Array(1);
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  assert.throws(()=>snapshot(detached),/InputType/);
  assert.throws(()=>run(source,detached),e=>e.detail.code==='InputType');
  tool('as',['--64','-o','probe.o',join(__dirname,'probe.s')]);
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'host.c'),'-o','host.o']);
  const views=[];
  for(let n=0;n<=256;n++) views.push(Buffer.alloc(n,48+n%10));
  for(let i=0;i<256;i++) {
    const bytes=Buffer.alloc(258,57);bytes[1+i]=i%2?255:47;
    views.push(bytes.subarray(1,257),Buffer.from([i,48,57]));
  }
  qualify(source,views);
  console.log(total,'unchanged scanner rows verified');
  const cases=[Buffer.alloc(0),Buffer.from([0]),Buffer.from([255]),Buffer.from('12345+6'),Buffer.alloc(256,255)];
  const fixtures=[
    'return length(input())','return byte(input(),0)','return byte(input(),-1)',
    'return byte(input(),sub(length(input()),1))','return byte(input(),length(input()))',
    'return byte(input(),add(2147483647,1))','return add(byte(input(),256),mul(2147483647,2))',
    'return if eq(length(input()),0) { 42 } else { byte(input(),0) }',
    'fn f(x:Int,i:Int)->Int{return x} return repeat(9996,length(input()),f)',
    'fn f(x:Int,i:Int)->Int{return x} return repeat(9997,length(input()),f)',
    'fn f(x:Int,i:Int)->Int{return x} return byte(input(),repeat(9995,0,f))',
    'fn f(x:Int,i:Int)->Int{return x} return byte(input(),repeat(9996,0,f))',
    'fn f(x:Int,i:Int)->Int{return x} return repeat(-1,byte(input(),0),f)',
    'fn f(x:Int,i:Int)->Int{return add(x,byte(input(),i))} return repeat(length(input()),0,f)',
    'struct P(a:Int,b:Int) fn swap(x:P,i:Int)->P{return P(x.b,x.a)} return repeat(length(input()),P(1,2),swap).a',
    'struct P(a:Int,b:Int) enum E(X:P,Y) return match(E.X(P(6,7))) { Y() -> byte(input(),256), X(t) -> mul(t.a,t.b) }'
  ];
  for(const f of fixtures) qualify('program input Bytes '+f,cases);
  console.log(total,'total rows,',2*(1+fixtures.length),'malformed native lengths verified');
}
try {study();} finally {fs.rmSync(cwd,{recursive:true,force:true});}
