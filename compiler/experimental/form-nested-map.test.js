'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nestedMap,pairMap}=require('./form-ir');
const {nestedMapLayout,validateNestedMap,decodeNestedMap}=require('./form-wide-layout');
const fixtures=require('./form-nested-map-cases');
const {example,alias,distinct,storage}=fixtures;

test('NestedMap1 hosted span functions, eager order, immutable aliases and visit cuts',()=>{
  const original=require('./form-pair-map-cases').example;
  for (const line of original.split('\n').filter(l=>/^(struct Span|fn )/.test(l)))
    assert(example.split('\n').includes(line));
  const comparisons=require('./form-collection-oracle')(fixtures,nestedMap,nestedMapLayout);
  console.log({nestedMapPrograms:fixtures.cases.length,comparisons});
  const run=s=>nestedMap.prepare(s,nestedMap.lower(s));
  assert.deepEqual(run(example)(52),{fault:'Limit',spent:52});
  assert.deepEqual(run(example)(53),{value:true,spent:53});
  assert.deepEqual(run(storage)(6667),{fault:'Limit',spent:6667});
  assert.deepEqual(run(storage)(6668),{fault:'Storage',spent:6668});
  for (const b of [-1,1.2,10001]) assert.throws(()=>run(example)(b));
});

test('NestedMap1 rejects stale paths, cycles, same-layout child substitution and wrong callback',()=>{
  for (const edit of [
    x=>x[0]='PairMap1',x=>x[1][0][1][0][1]='Entry',x=>x[1][1][1][1][1]='Entry',
    x=>x[1][1][1][0][1]='Entries',x=>x[1][1][1].pop(),x=>x[1][2][2]=5,
    x=>x[1][3][2]=3,x=>x[1][2][1]='Span',x=>x[2][0][2][3][0][2][1]=2,
    x=>x[2][2][0][0]='Span',x=>x[2][3][2][3][0][2][1]=0,
    x=>x[1].push(['Deep',[['inner','Entry'],['n','Int']]])
  ]) {
    const x=JSON.parse(nestedMap.lower(example)); edit(x);
    assert.throws(()=>nestedMap.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const twin=JSON.parse(nestedMap.lower(distinct));
  twin[1].find(([name])=>name==='Tagged')[1][1][1]='Point';
  assert.throws(()=>nestedMap.verify(JSON.stringify(twin)),/Invalid form IR/);
  const swapped=nestedMap.lower(alias.replace('Edge(e.b,e.a)','Edge(e.a,e.b)'));
  nestedMap.verify(swapped);
  assert.throws(()=>nestedMap.prepare(alias,swapped),/Invalid form IR/);
});

test('NestedMap1 independent field and row offsets, call order and stack ceiling',()=>{
  const {plan}=nestedMapLayout(example,nestedMap.lower(example));
  const [version,rows,calls,peaks,sites]=JSON.parse(plan);
  assert.equal(version,'NestedMapSlots1');
  assert.deepEqual(rows[1],['Entry',[['valid','Bool',0,4],['span','Span',4,8]]]);
  assert.deepEqual(calls[2],[[['Entry',32,16],['Int',16,16]],'Int',16]);
  assert.deepEqual(peaks,[16,32,64,272]);
  const steps=[[0,16],[1,32],[2,48],[3,64]];
  assert.deepEqual(sites,[[3,'Entries',2,steps,'Offsets'],[3,'Offsets',1,steps]]);
  for (const edit of [
    x=>x[0]='PairMapSlots1',x=>x[1][1][1][1][2]=0,x=>x[1][1][1][1][3]=4,
    x=>x[1][1][1][1][2]=12,x=>x[1][2][1][3][3]=80,x=>x[1][3][1][3][0]=8,
    x=>x[2][2][0].reverse(),x=>x[3][3]-=16,x=>x[4].reverse(),x=>x[4].pop(),
    x=>x[4][0][3][2][1]=32,x=>x[4][1][3][3][1]=72,x=>x[4][0][4]='Entries'
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validateNestedMap(example,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
});

test('NestedMap1 detached storage, signed leaves, canonical padding and nominal identity',()=>{
  const {encode}=nestedMapLayout(example,nestedMap.lower(example));
  const decode=b=>decodeNestedMap(example,'Entries','Entries',b);
  const row=['Entry',[true,['Span',[-2147483648,2147483647]]]];
  const b=encode('Entries',row,row,row,row),copy=decode(b);
  assert.equal(Buffer.from(b).subarray(64).toString('hex'),'0100000000000080ffffff7f00000000');
  b.fill(0);
  assert.deepEqual(copy.items,[row,row,row,row]);
  assert.throws(()=>copy.items[0][1][1][1][1]=0);
  assert.throws(()=>encode('Entries',row,row,row,row,row));
  assert.throws(()=>encode('Entries',['Entry',[true,['Twin',[1,2]]]]));
  assert.throws(()=>encode('Entries',['Entry',[1,['Span',[1,2]]]]));
  assert.throws(()=>decodeNestedMap(example,'Entries','Offsets',b));
  for (const i of [0,4,15,16,28,31,32,63,79]) {
    const bad=encode('Entries',row); bad[i]=9;
    assert.throws(()=>decode(bad));
  }
  for (const bad of [b.subarray(1),new Uint8Array(81),new Uint8Array(new SharedArrayBuffer(80))])
    assert.throws(()=>decode(bad));
});

test('NestedMap1 source boundaries preserve previous flat map behavior',()=>{
  const refused=e=>e.detail?.code==='UnsupportedCollectionProfile';
  const flat=require('./form-pair-map-cases').example.replaceAll(',8)',',4)');
  assert.throws(()=>nestedMap.lower(flat),refused);
  assert.throws(()=>pairMap.lower(example),refused);
  for (const s of [example.replaceAll(',4)',',5)'),example.replace('collection Entries',
    'struct Deep(inner:Entry,x:Int) collection Entries'),example.replace('.all(','.any(')])
    assert.throws(()=>nestedMap.lower(s),refused);
  assert.throws(()=>nestedMap.lower(distinct.replace('Tag(e.b.y,i)','Point(e.b.y,i)')),e=>e.detail?.code==='Type');
});
