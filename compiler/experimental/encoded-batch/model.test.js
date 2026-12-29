'use strict';
const resultFrame=require('./result');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pack,open}=require('./model');
const ir=require('./ir');
const scan=(slots,k=24,b=256)=>open(pack(...slots)).scan(k,b);

test('canonical little-endian record, absent vs empty and owned view',()=>{
  const bytes=pack(null,'','A\ud800','\uffff');
  assert.equal(Buffer.from(bytes).subarray(0,22).toString('hex'),
    '4542303104000000ffff000002000100410000d8ffff');
  assert.equal(bytes.length,528);
  assert(bytes.subarray(22).every(b=>b===0));
  assert.deepEqual(scan([],0,0),{kind:'Complete',spent:0,results:[]});
  assert.deepEqual(scan([null,'','A'],0,0).results,[
    {kind:'Absent'},{kind:'Valid',length:0,prefix:[]},{kind:'Invalid'}]);
  const source=Buffer.alloc(530,255), sub=source.subarray(1,529);
  sub.set(pack('AQID'));
  const bomb=()=>{throw Error('accessor invoked');};
  for (const key of ['length','buffer',Symbol.iterator]) Object.defineProperty(sub,key,{get:bomb});
  const owner=open(sub);
  source.fill(0);
  const r=owner.scan(2,4);
  assert.deepEqual(r.results,[{kind:'Valid',length:3,prefix:[1,2]}]);
  for (const x of [owner,r,r.results,r.results[0],r.results[0].prefix]) assert(Object.isFrozen(x));
  assert.throws(()=>r.results[0].prefix[0]=9,TypeError);
  assert.deepEqual(owner.scan(2,4),r);
});

test('reject malformed transport before scanning any text',()=>{
  const detached=pack('AAAA');
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  const bad=[null,{},new Uint16Array(264),new Uint8Array(527),new Uint8Array(529),
    new Uint8Array(new SharedArrayBuffer(528)),detached,new Proxy(pack(),{})];
  for (const [offset,value] of [[0,0],[3,50],[4,5],[7,255],[8,129],[9,254],
    [10,0],[14,0],[24,1],[527,255]]) {
    const b=pack('AAAA');
    b[offset]=value;
    bad.push(b);
  }
  // Even an invalid first character cannot hide an overflowing last slot.
  const overflow=pack('!'.repeat(128),'x'.repeat(128),'');
  overflow[12]=1;
  bad.push(overflow);
  for (const b of bad) {
    assert.throws(()=>open(b),/InvalidBatchFrame/);
    assert.throws(()=>ir.prepare(ir.lower(24),b),/InvalidBatchFrame/);
  }
  assert.throws(()=>pack(null,null,null,null,null),/BatchCount/);
  assert.throws(()=>pack({toString(){throw Error();}}),/BatchType/);
  assert.throws(()=>pack('😀'.repeat(65)),/EntryLimit/);
  assert.throws(()=>pack('a'.repeat(128),'a'.repeat(128),'a'),/BatchLimit/);
  for (const x of [-1,NaN,Infinity,0.1,'1',undefined,1n,0x100000000]) {
    assert.throws(()=>scanBad(x,0),/PrefixLimit/);
    assert.throws(()=>scanBad(0,x),/BudgetLimit/);
  }
  function scanBad(k,b) { return open(pack('!')).scan(k,b); }
  assert.throws(()=>scanBad(25,-1),/PrefixLimit/);
  assert.throws(()=>scanBad(0,257),/BudgetLimit/);
});

// Independent lexical cost oracle. Find the first code unit that cannot
// extend a quartet. Canonical trailing-bit checks occur after unit four.
function cost(s) {
  if (s===null || s.length%4) return 0;
  const illegal=s.search(/[^A-Za-z0-9+/]/);
  if (illegal<0) return s.length;
  if (s[illegal]==='=' && illegal>=s.length-2) return s.length;
  return illegal+1;
}
function expected(slots,k,b) {
  const results=[];
  let spent=0;
  for (const [slot,s] of slots.entries()) {
    const n=cost(s);
    if (spent+n>b) return {kind:'ScanLimit',spent:b,slot,offset:b-spent};
    spent+=n;
    if (s===null) results.push({kind:'Absent'});
    else {
      const data=Buffer.from(s,'base64');
      results.push(data.toString('base64')===s?
        {kind:'Valid',length:data.length,prefix:[...data.subarray(0,k)]}:{kind:'Invalid'});
    }
  }
  return {kind:'Complete',spent,results};
}

test('all scan budgets, terminal errors, early stop, full-size batches and zero cap',t=>{
  let comparisons=0;
  const cases=[
    ['A'.repeat(128),'B'.repeat(128)],
    ['A'.repeat(64),null,'','B'.repeat(128)],
    ['AB==','AA=A','AAB=','AAAA'],
    ['=AAA','A=AA','AA==AAAA','AAA=AAAA'],
    ['A','AA','AAA','AAA!'],
    ['A'.repeat(127)+'!','AAAA','AA==',null],
    ['AA==','\ud800AAA','!AAA','AA\u0100A'],
    ['AAAA','A'.repeat(124)+'AB==','!AAA','AAAA']
  ];
  for (const slots of cases) {
    const reads=slots.flatMap((s,i)=>Array.from({length:cost(s)},(_,j)=>[i,j]));
    const batch=open(pack(...slots));
    for (const k of [0,1,2,3,23,24]) for (let b=0;b<=256;b++) {
      const outcome=expected(slots,k,b);
      assert.deepEqual(batch.scan(k,b),outcome);
      const exec=ir.prepare(ir.lower(k),pack(...slots));
      assert.deepEqual(exec.run(b),outcome);
      const layout=resultFrame.prepare(ir.lower(k),pack(...slots),b);
      assert.deepEqual(layout.read(layout.write()),outcome);
      assert.deepEqual(exec.audit(b),{outcome,reads:reads.slice(0,b)});
      comparisons++;
    }
  }
  t.diagnostic(comparisons+' budget comparisons');
});

test('complete prefix range, generated valid data and truncation after prefix',t=>{
  let comparisons=0;
  for (let n=0;n<=96;n++) {
    const text=Buffer.from(Array.from({length:n},(_,j)=>(n*101+j*71)%256)).toString('base64');
    const slots=[text,text.slice(0,-1)+'!'];
    for (let k=0;k<=24;k++) {
      const outcome=expected(slots,k,256);
      assert.deepEqual(scan(slots,k),outcome);
      assert.deepEqual(ir.prepare(ir.lower(k),pack(...slots)).run(256),outcome);
      const layout=resultFrame.prepare(ir.lower(k),pack(...slots),256);
      assert.deepEqual(layout.read(layout.write()),outcome);
      comparisons++;
    }
  }
  t.diagnostic(comparisons+' prefix comparisons');
});
