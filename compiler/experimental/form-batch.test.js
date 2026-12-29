'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {batch:m,moduleBatch:linked,sixteen,moduleSixteen}=require('./form-ir');
const {batchLayout,validateBatch,moduleBatchLayout,decodeState}=require('./form-wide-layout');
const t=require('./form-batch-cases');

test('persistent collection-bearing state, source order, storage and exact limits',()=>{
  const comparisons=require('./form-collection-oracle')(t,m,batchLayout);
  const evalAt=s=>m.prepare(s,m.lower(s));
  assert.deepEqual(evalAt(t.alias)(),{value:2523,spent:99});
  assert.deepEqual(evalAt(t.filled)(),{value:3976,spent:1430});
  const fail=evalAt(t.storage);
  assert.deepEqual(fail(1434),{fault:'Limit',spent:1434});
  assert.deepEqual(fail(),{fault:'Storage',spent:1435});
  assert.deepEqual(fail(),fail(1435));
  for (const b of [-1,0.5,10001]) assert.throws(()=>fail(b));
  console.log({batchPrograms:t.cases.length,comparisons});
});

test('original state declarations and combine under every short fuel cut',()=>{
  const {statistics,pack}=require('./form-module-cases');
  const [entry]=JSON.parse(t.digits);
  assert.throws(()=>linked.lower(pack(statistics,...JSON.parse(t.digits)[1])),/ModuleFoldProfile/);
  for (const line of statistics.split('\n').filter(x=>/^(struct |collection |fn (digit|value|plus)\()/.test(x)))
    assert(entry.includes(line));
  assert(entry.includes(statistics.match(/fn combine[^}]+}/)[0]));
  let comparisons=0;
  for (const [text,want] of t.modules) {
    const [s,units]=JSON.parse(text),wire=linked.lower(text);
    const evalAt=linked.prepare(text,wire),{spent,...answer}=evalAt();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    const [,,calls,peaks]=JSON.parse(moduleBatchLayout(text,wire).plan);
    assert.deepEqual(calls[5],[[['Stats',96,16],['Values',16,80]],'Stats',16]);
    assert.equal(peaks.at(-1),464);
    assert.equal(linked.lower(pack(s,...units.reverse())),wire);
    const at=s.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=s.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+s.slice(at+6)+'}else{0}';
      let ref;
      try { ref={value:run(padded,undefined,units)}; }
      catch (e) { ref={fault:e.detail.code}; }
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evalAt(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  assert.throws(()=>linked.prepare(t.count,linked.lower(t.digits)),/Invalid form IR/);
  assert.throws(()=>moduleSixteen.lower(t.digits));
  console.log({batchModules:t.modules.length,comparisons});
});

test('owned 96-byte layout, inner length, canonical padding and disjoint arguments',()=>{
  const {encodeState,plan}=batchLayout(t.pick,m.lower(t.pick));
  const [,rows,calls,peaks]=JSON.parse(plan);
  assert.deepEqual(rows[3],['Batch',[['pos','Int',0,4],['items','Samples',16,80]]]);
  assert.deepEqual(rows[4],['Stats',[['count','Int',0,4],['sum','Int',4,4]]]);
  assert.deepEqual(calls[0],[[['Batch',208,96],['Bool',192,16],['Values',112,80],['Batch',16,96]],'Batch',96]);
  assert.deepEqual(peaks,[0,384]);
  const input=Array.from({length:16},(_,i)=>['Sample','code',i-16]);
  const encoded=encodeState('Batch',-2147483648,input);
  const expected=Buffer.alloc(96);
  expected[3]=128;expected[16]=16;
  for (let i=0;i<16;i++) expected.writeInt32LE(i-16,20+i*4);
  input[0][2]=42;
  assert.deepEqual(Buffer.from(encoded),expected);
  const read=b=>decodeState(t.pick,'Batch','Batch',b);
  const result=read(encoded);
  encoded.fill(0);
  assert.deepEqual(result.fields[0],['pos',-2147483648]);
  const items=result.fields[1][1].items;
  assert.deepEqual(items[15],['Sample','code',-1]);
  assert.throws(()=>items[0][2]=42);
  assert.throws(()=>encodeState('Batch',1,[...input,input[0]]));
  assert.throws(()=>encodeState('Batch',1,[['Other','code',1]]));
  assert.throws(()=>encodeState('Batch',2147483648,[]));
  assert.throws(()=>decodeState(t.twin,'A','B',expected));
  for (const at of [4,15,16,19,84,95]) {
    const bad=Buffer.from(expected);bad[at]=17;assert.throws(()=>read(bad));
  }
  for (const n of [80,95,97]) assert.throws(()=>read(Buffer.alloc(n)));
  assert.throws(()=>read(new Uint8Array(new SharedArrayBuffer(96))));
  const s=t.flags+'ok',flags=batchLayout(s,m.lower(s)).encodeState('State',true,[false]);
  for (const at of [0,20]) {
    const bad=Buffer.from(flags);bad[at]=2;assert.throws(()=>decodeState(s,'State','State',bad));
  }
  for (const edit of [
    x=>x[1][3][1][1][2]=4,x=>x[1][3][1][1][3]=48,x=>x[1][3][1][1][1]='Values',
    x=>x[1][4][1][1][2]=0,x=>x[2][0][0][0][1]=192,x=>x[2][0][0][3][2]=80,
    x=>x[2][0][2]=80,x=>x[3][1]-=16
  ]) {
    const bad=JSON.parse(plan);edit(bad);
    assert.throws(()=>validateBatch(t.pick,JSON.stringify(bad)));
  }
});

test('reject type erasure, changed field paths, excessive depth and invalid element widths',()=>{
  const w=m.lower(t.single);
  for (const edit of [
    x=>x[0]='Sixteen1',x=>x[1][3][1][0][1]='Samples',x=>x[1][3][1][1][1]='Values',
    x=>x[1][3][1][1][1]='Sample',x=>x[1][3][1].push(['z','Int']),x=>x[1][3][1][1][0]='pos',
    x=>x[1].push(['Bad','Stats',16]),x=>x[1].push(['Bad','Batch',16]),
    (x,n)=>n[2][1]=0,(x,n)=>n[2][0]='Stats',(x,n)=>n[3][0][3].reverse(),(x,n)=>n[3][0][3].pop()
  ]) {
    const bad=JSON.parse(w);
    edit(bad,bad[2][0][2][3][0][3][0]);
    assert.throws(()=>m.verify(JSON.stringify(bad)),/Invalid form IR/);
  }
  for (const decl of ['struct C(x:Batch)','struct C(x:Int,y:Stats)','struct C(x:Samples,y:Samples)',
    'struct C(x:Int,y:Samples,z:Int)','collection C(Stats,16)','collection C(Batch,16)'])
    assert.throws(()=>m.lower(t.single.replace('return ',decl+' return ')));
  assert.throws(()=>m.lower(t.twin.replace('->B','->A')),/Type/);
  assert.throws(()=>m.lower(t.single.replace('.items.at(0).code','')),/ScalarRoot/);
  assert.throws(()=>sixteen.lower(t.single));
});
