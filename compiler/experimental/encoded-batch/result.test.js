'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pack,open}=require('./model');
const {lower}=require('./ir');
const {prepare}=require('./result');
const call=(slots,cap=24,b=256)=>prepare(lower(cap),pack(...slots),b);

test('ER01 fixed vectors, maximum spans, all output bytes and first unavailable unit',()=>{
  const x=call([null,'!AAA','','AQID'],2,5);
  const hex=Buffer.from(x.write()).toString('hex');
  assert.equal(hex,'45523031010402000500050000000000'+
    '01'+'00'.repeat(27)+'02'+'00'.repeat(27)+'03'+'00'.repeat(27)+
    '030302000102'+'00'.repeat(22));
  const y=call([null,'!AAA','','AQID'],2,4);
  assert.equal(Buffer.from(y.write()).toString('hex'),'45523031020002000400040003030000'+'00'.repeat(112));
  assert.deepEqual(y.read(y.write()),{kind:'ScanLimit',slot:3,offset:3,spent:4});
  for (const slots of [[],[null,null,null,null],Array(4).fill('/'.repeat(64)),
    ['A'.repeat(128),'B'.repeat(128)],['AAAA','AAB=','!AAA','AAAA']]) {
    const f=pack(...slots);
    for (const cap of [0,1,23,24]) for (let b=0;b<=256;b++) {
      const leaf=prepare(lower(cap),f,b);
      const bytes=leaf.write();
      assert.equal(bytes.length,128);
      assert.deepEqual(leaf.read(bytes),open(f).scan(cap,b));
    }
  }
  assert.equal(call(Array(4).fill('/'.repeat(32))).write()[127],255);
});

test('reject every single-bit result change including plausible payloads and fault offsets',t=>{
  let n=0;
  for (const leaf of [call([]),call([null,'','AB==','AQID']),
    call(Array(4).fill('A'.repeat(64))),call(['A'.repeat(128),'B'.repeat(128)],24,255),
    call(['AAAA'],0,0)]) {
    const bytes=leaf.write();
    for (let bit=0;bit<1024;bit++) {
      const bad=bytes.slice();
      bad[bit>>3]^=1<<(bit%8);
      assert.throws(()=>leaf.read(bad),/InvalidBatchResult/);
      n++;
    }
  }
  t.diagnostic(n+' result mutations rejected');
});

test('independent owned snapshots, reset, input precedence and narrow views',()=>{
  const f=pack('AQID'),leaf=prepare(lower(24),f,4);
  f.fill(0);
  const source=Buffer.alloc(130,255),record=source.subarray(1,129);
  record.set(leaf.write());
  const result=leaf.read(record);
  source.fill(0);
  assert.deepEqual(result.results[0].prefix,[1,2,3]);
  assert(Object.isFrozen(result.results[0].prefix));
  const first=leaf.write(),second=leaf.write();
  first.fill(255);
  assert.deepEqual(leaf.read(second),result);
  assert.throws(()=>call(['AAID'],24,4).read(second),/InvalidBatchResult/);
  assert.throws(()=>call(['AQID'],24,5).read(second),/InvalidBatchResult/);
  const detached=second.slice();
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  for (const bad of [null,{},first,record,new Uint16Array(64),new Uint8Array(127),
    new Uint8Array(129),new Uint8Array(new SharedArrayBuffer(128)),detached,new Proxy(second,{})])
    assert.throws(()=>leaf.read(bad),/InvalidBatchResult/);
  assert.throws(()=>prepare('[]',f,-1),/InvalidBatchIR/);
  assert.throws(()=>prepare(lower(1),f,-1),/InvalidBatchFrame/);
  assert.throws(()=>call([],0,257),/BudgetLimit/);
});
