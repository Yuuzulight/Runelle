'use strict';
const assert=require('node:assert/strict');
const { test }=require('node:test');
const { run }=require('../../runelle/pure');
const { lower }=require('./bytes-ir-v1');
const { encodeFrame,openFrame,executeFrame,executeWire,prepare,FRAME_BYTES }=require('./bytes-frame-v1');
const source = s => 'program input Bytes '+s;
const length = source('return length(input())');
const read = index => source('return byte(input(),'+index+')');
const fault = (f,c) => assert.throws(f,e=>e.detail?.code===c);
function header(version,size) {
  const b = Buffer.alloc(264);
  b.writeUInt32LE(version,0); b.writeInt32LE(size,4);
  return b;
}
test('canonical headers, length/byte bounds and interpreter parity for all snapshot lengths',()=>{
  assert.equal(FRAME_BYTES,264);
  assert.deepEqual(Buffer.from(encodeFrame()),header(1,-1));
  fault(()=>executeFrame(length,encodeFrame()),'MissingInput');
  for(let n=0;n<=256;n++){
    const data=Uint8Array.from({length:n},(_,i)=>(255-i)&255);
    const expected=header(1,n);
    expected.set(data,8);
    const frame=encodeFrame(data);
    assert.deepEqual(Buffer.from(frame),expected);
    assert.equal(executeFrame(length,frame).value,run(length,data));
    for(const i of new Set([0,Math.max(n-1,0),n,255,256,-1,2147483647,-2147483648])){
      const s=read(i);
      if(i<0 || i>=n){fault(()=>executeFrame(s,frame),'Bounds');fault(()=>run(s,data),'Bounds');}
      else assert.equal(executeFrame(s,frame).value,run(s,data));
    }
  }
  fault(()=>encodeFrame(Buffer.alloc(257)),'InputLimit');
  for(const bad of ['x',null,[],new Uint16Array(1),new Uint8Array(new SharedArrayBuffer(2))])
    fault(()=>encodeFrame(bad),'InputType');
});
test('version, length, canonical padding, wrong storage and mutation rejection',()=>{
  const good=header(1,1);good[8]=255;
  const clone=(at,val)=>{const b=Buffer.from(good);b[at]=val;return b;};
  for(const b of [header(0,1),header(2,0),header(1,-2),header(1,257),
    header(1,2147483647),header(1,-2147483648),
    clone(9,1),clone(263,1),clone(3,255),
    Buffer.alloc(263),Buffer.alloc(265),good.subarray(1),null,[],new Uint16Array(132),
    new Uint8Array(new SharedArrayBuffer(264))])
    fault(()=>openFrame(b),'InvalidBytesFrame');
  for(const len of [-1,0]){
    const b=header(1,len);b[8]=1;fault(()=>openFrame(b),'InvalidBytesFrame');
  }
  const d=new Uint8Array(264);structuredClone(d.buffer,{transfer:[d.buffer]});
  fault(()=>openFrame(d),'InvalidBytesFrame');
  const guarded=new Uint8Array(good);
  Object.defineProperty(guarded,'length',{get(){throw Error('getter')}});
  guarded[Symbol.iterator]=()=>{throw Error('iterator')};
  const owner=openFrame(guarded);
  guarded[8]=2;guarded[9]=99;
  const w=lower(read(0));
  assert.deepEqual(owner.execute(w),{value:255,fuel:3,byteReads:1});
  fault(()=>owner.execute(lower(read(1))),'Bounds');
  assert.deepEqual(owner.execute(w),{value:255,fuel:3,byteReads:1});
  fault(()=>openFrame(guarded),'InvalidBytesFrame');
  const backing=Uint8Array.from([99,0,128,88]);
  const p=prepare(read(1),backing.subarray(1,3));
  backing[2]=17;
  assert.equal(p.execute().value,128);
  assert.equal(prepare(read(1),backing.subarray(1,3)).execute().value,17);
});
test('source/IR-first validation and language fault/fuel ordering through the frame contract',()=>{
  const missing=header(1,-1),empty=header(1,0);
  fault(()=>executeFrame('program return 0',Buffer.alloc(1)),'UnsupportedBytes');
  fault(()=>executeWire('[]',Buffer.alloc(1)),'InvalidBytesIR');
  fault(()=>prepare('program return 0',Buffer.alloc(257)),'UnsupportedBytes');
  fault(()=>executeFrame(source('return div(1,0)'),missing),'MissingInput');
  fault(()=>executeFrame(source('return div(1,0)'),Buffer.alloc(1)),'InvalidBytesFrame');
  for(const [s,c] of [
    ['return byte(input(),div(1,0))','Division'],
    ['return add(byte(input(),0),div(1,0))','Bounds'],
    ['return add(div(1,0),byte(input(),0))','Division'],
    ['fn f(a:Int,b:Int)->Int{return 0} return repeat(0,byte(input(),0),f)','Bounds'],
    ['fn f(a:Int,b:Int)->Int{return 0} return repeat(10000,0,f)','Limit']
  ]){fault(()=>executeFrame(source(s),empty),c);fault(()=>run(source(s),Buffer.alloc(0)),c);}
  assert.deepEqual(executeFrame(length,empty),{value:0,fuel:2,byteReads:0});
  assert.deepEqual(executeFrame(source('return if true {9} else {byte(input(),0)}'),empty),
    {value:9,fuel:3,byteReads:0});
  const s=source('fn f(a:Int,b:Int)->Int{return a} return repeat(9997,0,f)');
  assert.deepEqual(executeFrame(s,empty),{value:0,fuel:10000,byteReads:0});
  fault(()=>executeFrame(s.replace('9997','9998'),empty),'Limit');
});
