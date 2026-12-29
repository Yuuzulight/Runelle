'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { run, parseScalar } = require('../../runelle/pure');
const { lower, verify, model, runModel } = require('./bytes-ir-v1');
const { lower: oldLower } = require('../scalar');
const { compile: oldCompile } = require('./linux-x64');
const pcm = "program input Bytes\nfn decode(lo:Int,hi:Int)->Int {\n  return if lt(hi,128) {add(lo,mul(hi,256))}\n    else {sub(add(lo,mul(hi,256)),65536)}\n}\nfn nearZero(x:Int)->Bool {\n  return if lt(x,-1) {false} else {lt(x,2)}\n}\nfn step(ok:Bool,i:Int)->Bool {\n  return if ok {\n    nearZero(decode(byte(input(),mul(i,2)),byte(input(),add(mul(i,2),1))))\n  } else {false}\n}\nfn silent_pcm16_chunk(n:Int)->Bool {\n  return if eq(n,0) {false} else {\n    if eq(mul(div(n,2),2),n) {repeat(div(n,2),true,step)} else {false}\n  }\n}\nreturn silent_pcm16_chunk(length(input()))\n";
const pack = (...s) => {
  const b=Buffer.alloc(s.length*2);
  s.forEach((x,i)=>b.writeInt16LE(x,i*2));
  return b;
};
const fault=(f,c)=>assert.throws(f,e=>e.detail?.code===c);
const source=s=>'program input Bytes '+s;
const compare=(s,b)=>{
  const w=lower(s);
  assert.equal(lower(s),w);
  verify(w);
  assert.equal(model(w,b).value,run(s,b));
};
test('bounded typed versioned PCM IR model agrees with the exact pinned source and independent signed oracle',()=>{
  const w=lower(pcm);
  for(let n=0;n<=256;n++){
    const b=Buffer.alloc(n);
    const actual=model(w,b);
    assert.equal(actual.value,n>0 && n%2===0);
    assert.equal(actual.value,run(pcm,b));
  }
  const samples=[-32768,-32767,-256,-129,-128,-2,-1,0,1,2,127,128,255,256,32767];
  for(const n of [1,2,3,16,31,64,127,128])
    for(const at of new Set([0,Math.floor(n/2),n-1]))
      for(const x of samples){
        const a=Array.from({length:n},(_,i)=>i%3-1);a[at]=x;
        const b=pack(...a);
        const expected=a.every(v=>Math.abs(v)<=1);
        assert.equal(model(w,b).value,expected);
        assert.equal(run(pcm,b),expected);
      }
  for(const [b,value,fuel,byteReads] of [
    [Buffer.alloc(0),false,8,0],[Buffer.alloc(255),false,16,0],
    [pack(0),true,52,2],[pack(-1),true,54,2],[Buffer.alloc(256),true,4116,256],
    [Buffer.alloc(256,255),true,4372,256],
    [pack(2,...Array(127).fill(0)),false,433,2],
    [pack(...Array(127).fill(0),2),false,4116,256]
  ])assert.deepEqual(model(w,b),{value,fuel,byteReads});
});
test('typed inputs, source-first faults, lazy reads and result types',()=>{
  const b=Buffer.from([255,128,0]);
  for(const s of ['return length(input())','return byte(input(),1)',
    'return eq(byte(input(),0),255)','return if true {9} else {byte(input(),99)}',
    'fn f(a:Int,b:Int)->Int{return add(a,b)} return f(byte(input(),0),byte(input(),2))'])
    compare(source(s),b);
  const length=lower(source('return length(input())'));
  const view=Buffer.from([1,2,3,4]).subarray(1,3);
  assert.equal(model(length,view).value,2);
  const first=lower(source('return byte(input(),0)'));
  Object.defineProperty(view,'length',{get(){throw Error('untrusted length getter')}});
  assert.equal(model(first,view).value,2);
  view[0]=77;
  assert.equal(model(first,view).value,77);
  assert.equal(model(length,view).value,2);
  assert.equal(model(length,Buffer.alloc(256)).value,256);
  fault(()=>model(length),'MissingInput');
  for(const bad of ['bytes',null,[],new Uint16Array(1),new Uint8Array(new SharedArrayBuffer(2))])
    fault(()=>model(length,bad),'InputType');
  const detached=new Uint8Array(2);structuredClone(detached.buffer,{transfer:[detached.buffer]});
  fault(()=>model(length,detached),'InputType');
  fault(()=>model(length,Buffer.alloc(257)),'InputLimit');
  fault(()=>runModel(source('return byte(input(),0)'),Buffer.alloc(0)),'Bounds');
  for(const [s,c] of [
    ['return byte(input(),-1)','Bounds'],
    ['return byte(input(),2147483647)','Bounds'],
    ['return byte(input(),div(1,0))','Division'],
    ['return add(byte(input(),99),div(1,0))','Bounds'],
    ['return add(div(1,0),byte(input(),99))','Division'],
    ['fn f(a:Int,b:Int)->Int{return 0} return f(byte(input(),99),div(1,0))','Bounds'],
    ['fn f(a:Int,b:Int)->Int{return 0} return f(div(1,0),byte(input(),99))','Division'],
    ['fn f(a:Int,b:Int)->Int{return 0} return repeat(0,byte(input(),99),f)','Bounds'],
    ['fn f(a:Int,b:Int)->Int{return 0} return repeat(-1,div(1,0),f)','Division'],
    ['fn f(a:Int,b:Int)->Int{return 0} return repeat(10000,0,f)','Limit'],
    ['return add(byte(input(),0),2147483647)','Overflow']
  ]){ fault(()=>runModel(source(s),b),c);fault(()=>run(source(s),b),c); }
  fault(()=>runModel('program return 0',Buffer.alloc(257)),'UnsupportedBytes');
  for(const reject of [parseScalar,oldLower,s=>oldCompile(s,'linux-x64')])
    fault(()=>reject(pcm),'UnsupportedBytes');
});
test('independent decoder rejects malformed wire and unreachable unsupported instructions',()=>{
  const good=lower(source('return byte(input(),0)'));
  const frame=edit=>{const x=JSON.parse(good);edit(x);return JSON.stringify(x);};
  for(const bad of [null,{},'','[]',' '+good,good+' ',good+'null',
    frame(x=>x[0]=2),frame(x=>x[1][0][0]=['Bytes']),
    frame(x=>x[1][0][1]='Bytes'),frame(x=>x[1][0][2][0]='host'),
    frame(x=>x[1][0][2][3][0][0]='const'),
    frame(x=>x[1][0][2][3][0][2]=0),
    frame(x=>x[1][0][2][3][1][2]=2147483648),
    frame(x=>x[1][0][2][3][1][1]='Bool'),
    frame(x=>x[1][0][2][3].push(null)),
    frame(x=>x[1][0][2]=['call','Int',0,[]]),
    frame(x=>x[1][0][2]=['input','Bytes',null,[]])
  ])fault(()=>verify(bad),'InvalidBytesIR');
  fault(()=>model('[]',Buffer.alloc(257)),'InvalidBytesIR');
  fault(()=>lower(source('fn f(a:Bytes)->Int{return length(a)} return 0')),'InvalidBytesIR');
});