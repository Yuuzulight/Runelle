'use strict';
const assert=require('node:assert/strict');
const {createSession}=require('./session');
const {compilePairInline}=require('../linux-x64');
const corpus=require('./corpus');
const target='linux-x64';
const standalone=s=>compilePairInline(s,target);
const a=corpus.map(c=>c.a),b=corpus.map(c=>c.b);
const left=a.map(standalone),right=b.map(standalone);
assert.equal(new Set([...a,...b]).size,32);
for(let i=0;i<16;i++) assert.notDeepEqual(left[i],right[i]);
for(const bad of [undefined,'darwin-arm64','linux-arm64','win32-x64'])
  assert.throws(()=>createSession(bad),/Unsupported target/);
const compile=createSession(target);
let rows=0;
function parity(input,expected,run=compile) {
  const out=run(input);
  assert.deepEqual(out,expected);
  rows+=out.length;
  for(const item of out) {
    new Uint8Array(item.object.buffer).fill(0);
    item.type='poison';
  }
}
for(let n=1;n<=16;n++) parity(a.slice(0,n),left.slice(0,n));
for(const bad of [null,[],a.concat(a[0]),{},'x']) assert.throws(()=>compile(bad),/Invalid batch/);
for(const bad of [[false],Array(1),['é'.repeat(32769)],['x'.repeat(65537)]])
  assert.throws(()=>compile(bad),/Invalid source/);
// No user getter runs. The module gate separately tests Busy session
// during a real miss using a test-only instrumented compiler.
const accessor=[a[1]];
let reads=0;
Object.defineProperty(accessor,0,{get:()=>{reads++;return compile(a);}});
assert.throws(()=>compile(accessor),/Invalid source/);
assert.equal(reads,0);
parity(a,left);
const errors=['program','program fn key(x:Int,y:Int)->Int{return eq(x,y)} return key(0,0)',
  a[0].replace('key(0,0)','key(0,1)'),a[1].padEnd(8193),'program input Bytes return 1',
  'program fn key(x:Int,y:Int)->Int{return other(x,y)} return key(0,0)'];
function error(op) {
  try { op(); } catch(e) { return [e.name,e.message,e.detail]; }
  assert.fail('expected refusal');
}
for(let i=0;i<16;i++) {
  const edited=a.slice(),expected=left.slice();
  edited[i]=b[i];expected[i]=right[i];
  parity(edited,expected);
  for(const source of errors) {
    const invalid=b.slice();
    invalid[i]=source;
    assert.deepEqual(error(()=>compile(invalid)),error(()=>standalone(source)));
  }
  parity(edited,expected);
  parity(a,left);
}
const repeated=compile([a[0],a[0],b[0],a[0]]);
assert.notEqual(repeated[0].object.buffer,repeated[1].object.buffer);
repeated[0].object.fill(0);
assert.deepEqual(repeated.slice(1),[left[0],right[0],left[0]]);
parity(a,left);
parity(b,right,createSession(target));
parity(a.slice().reverse(),left.slice().reverse());
parity(b,right);
parity(a,left);
const boundary=a[4].padEnd(8192);
parity([boundary,a[4]],[left[4],left[4]]);
const isolated=createSession(target);
parity(b,right,isolated);
parity(a,left,isolated);
console.log('parity rows',rows,'malformed cases',16*errors.length,'distinct sources',32);
