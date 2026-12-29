'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {collections,wide}=require('./form-ir');
const {layout,validate,decode}=require('./form-wide-layout');
const fixtures=require('./form-wide-cases');
const {alias,many,offsets}=fixtures;
test('wider copies, aliasing, ordering, storage and source visit boundaries',()=>{
  const comparisons=require('./form-collection-oracle')(fixtures,wide,layout);
  console.log({widePrograms:fixtures.cases.length,comparisons});
  for (const [s] of fixtures.cases)
    assert.throws(()=>collections.lower(s),e=>e.detail?.code==='UnsupportedCollectionProfile');
});

test('mixed signatures, high-water marks and accessible lanes are independently checked',()=>{
  const {plan}=layout(alias,wide.lower(alias));
  const [,rows,calls,highs]=JSON.parse(plan);
  assert.deepEqual(rows,[['N',['Int',8,0,[4,8,12,16,20,24,28,32]]]]);
  assert.deepEqual(calls[0],[[['Int',128,16],['N',80,48],['Bool',64,16],['N',16,48]],'N',48]);
  assert.deepEqual(highs,[64,80,304,368]);
  const [, ,args,water]=JSON.parse(layout(many,wide.lower(many)).plan);
  assert.deepEqual(args[0][0][0],['N',736,48]);
  assert.deepEqual(water,[64,848]);
  for (const edit of [
    x=>x[0]='CollectionSlots1',([,r])=>r[0][1][1]=9,([,r])=>r[0][1][2]=4,
    ([,r])=>r[0][1][3][7]=48,([,r])=>r[0][1][3][3]=12,
    ([,,f])=>f[0][0][0][1]=112,([,,f])=>f[0][0][1][2]=16,
    ([,,f])=>f[0][2]=16,([,,f])=>f[0][0][3][1]=-16,
    ([,,,h])=>h[3]-=16,([,,,h])=>h[2]=65536
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validate(alias,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
});

test('capacity, type, indices, call binding and fuel reject malformed inputs',()=>{
  const wire=wide.lower(offsets);
  for (const edit of [
    x=>x[0]='Collection1',x=>x[1][0][1]='Bool',x=>x[1].push(x[1][0]),
    ...[0,3,9,64,3.5,null].map(n=>x=>x[1][0][2]=n),
    x=>x[2][0][2][2]='Other',x=>x[2][0][2][3][1]=['const','Bool',1,[]],
    x=>x[2][1][2][3][0][2]=1,x=>x[2][2][2][3][0][3].pop()
  ]) {
    const bad=JSON.parse(wire); edit(bad);
    assert.throws(()=>wide.verify(JSON.stringify(bad)),/Invalid form IR/);
  }
  assert.throws(()=>wide.prepare(offsets.replace('Int,8','Int,7'),wire));
  for (const fuel of [-1,10001,1.5]) assert.throws(()=>wide.prepare(offsets,wire)(fuel));
  for (const n of [9,64]) {
    const s=offsets.replace('Int,8','Int,'+n);
    assert.equal(run(s),7);
    assert.throws(()=>wide.lower(s),e=>e.detail?.code==='UnsupportedCollectionProfile');
  }
  assert.throws(()=>wide.lower(offsets.replace('Int,8','Int,65')),e=>e.detail?.code==='Capacity');
  for (const s of ['program collection X(Int,8) collection Y(X,8) return 0',
    'program collection X(Int,8) fn p(x:Int,i:Int)->Bool{return true} return X().all(p)'])
    assert.throws(()=>wide.lower(s),e=>e.detail?.code==='UnsupportedCollectionProfile');
});

test('owned three-block representation, canonical length and padding',()=>{
  const s='program collection A(Int,8) collection B(Int,8) collection F(Bool,8) return 0';
  const {encode}=layout(s,wide.lower(s));
  const values=[-2147483648,2,3,4,5,6,7,2147483647];
  const b=encode('A',...values);
  assert.equal(b.length,48);
  assert.equal(Buffer.from(b).readInt32LE(32),2147483647);
  assert(b.slice(36).every(x=>x===0));
  const snap=decode(s,'A','A',b);
  b.fill(0);
  assert.deepEqual(snap.items,values);
  assert.throws(()=>snap.items[7]=0,TypeError);
  for (let n=0;n<=8;n++) {
    const bytes=encode('F',...Array(n).fill(true));
    assert.equal(decode(s,'F','F',bytes).items.length,n);
    for (let i=0;i<48;i++) {
      const bad=bytes.slice(); bad[i]=255;
      assert.throws(()=>decode(s,'F','F',bad));
    }
  }
  assert.throws(()=>encode('A',...values,0));
  assert.throws(()=>decode(s,'A','B',b));
  for (const bad of [new Uint8Array(16),b.slice(1),new Uint8Array(49),new Uint8Array(new SharedArrayBuffer(48))])
    assert.throws(()=>decode(s,'A','A',bad));
});
