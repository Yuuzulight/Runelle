'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {sixteen:m,moduleSixteen:linked,records,moduleRecords,wide}=require('./form-ir');
const {sixteenLayout,validateSixteen,moduleSixteenLayout,decodeSixteen,decode}=require('./form-wide-layout');
const t=require('./form-sixteen-cases');

test('sixteen lanes, old versions, exact shared slots and first faults',()=>{
  const comparisons=require('./form-collection-oracle')(t,m,sixteenLayout);
  const evalAt=s=>m.prepare(s,m.lower(s));
  assert.deepEqual(evalAt(t.alias)(),{value:1523,spent:68});
  assert.deepEqual(evalAt(t.filled)(),{value:3976,spent:1425});
  const fail=evalAt(t.over);
  assert.deepEqual(fail(1429),{fault:'Limit',spent:1429});
  assert.deepEqual(fail(1430),{fault:'Storage',spent:1430});
  assert.deepEqual(fail(),fail(1430));
  for (const b of [-1,0.1,10001]) assert.throws(()=>fail(b));
  console.log({sixteenPrograms:t.cases.length,comparisons});
});

test('exact statistics declarations, Sample callbacks and all fuel cuts',()=>{
  const {statistics,pack}=require('./form-module-cases');
  const [entry]=JSON.parse(t.digits);
  for (const line of statistics.split('\n').filter(x=>/^(fn (digit|value|plus)\(|struct Sample\(|collection )/.test(x)))
    assert(entry.includes(line));
  let comparisons=0;
  for (const [text,want] of t.modules) {
    const [s,units]=JSON.parse(text),w=linked.lower(text);
    const evaluate=linked.prepare(text,w),{spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    const [,,calls,peaks,sites]=JSON.parse(moduleSixteenLayout(text,w).plan);
    assert.deepEqual(calls[sites[0][2]][0],[['Sample',32,16],['Int',16,16]]);
    assert.deepEqual(sites[0][3].slice(-6),[[10,44],[11,48],[12,52],[13,56],[14,60],[15,64]]);
    assert.equal(peaks.at(-1),320);
    assert.equal(linked.lower(pack(s,...units.reverse())),w);
    const at=s.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=s.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+s.slice(at+6)+'}else{0}';
      let ref;
      try { ref={value:run(padded,undefined,units)}; }
      catch (e) { ref={fault:e.detail.code}; }
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  assert.throws(()=>linked.prepare(t.digits,linked.lower(t.digits.replace('sub(s.code,48)','sub(s.code,49)'))),/Invalid form IR/);
  console.log({sixteenModules:t.modules.length,comparisons});
});

test('80-byte owned frames, canonical tail, field identity and malformed lengths',()=>{
  const {encode}=sixteenLayout(t.alias,m.lower(t.alias));
  const items=Array.from({length:16},(_,i)=>i===15?-2147483648:i);
  const expected=Buffer.alloc(80);
  expected[0]=16;
  items.forEach((x,i)=>expected.writeInt32LE(x,4+4*i));
  const bytes=encode('N',...items),read=b=>decodeSixteen(t.alias,'N','N',b);
  assert.deepEqual(Buffer.from(bytes),expected);
  const owned=read(bytes);
  bytes.fill(0);
  assert.deepEqual(owned.items,items);
  assert.throws(()=>owned.items[15]=1);
  assert.throws(()=>encode('N',...items,1));
  assert.throws(()=>encode('N',2147483648));
  assert.throws(()=>decode(t.alias,'N','N',expected));
  assert.throws(()=>decodeSixteen(t.alias,'N','Other',expected));
  for (const size of [48,64,68,79,81]) assert.throws(()=>read(Buffer.alloc(size)));
  assert.throws(()=>read(new Uint8Array(new SharedArrayBuffer(80))));
  for (const i of [0,3,68,79]) {
    const bad=Buffer.from(expected);bad[i]=17;assert.throws(()=>read(bad));
  }
  expected[0]=15;assert.throws(()=>read(expected));
  const flags=sixteenLayout(t.flags,m.lower(t.flags));
  const field=['Flag','on',true],packed=flags.encode('F',...Array(16).fill(field));
  field[2]=false;
  assert.equal(packed[64],1);
  const unpack=()=>decodeSixteen(t.flags,'F','F',packed);
  assert.deepEqual(unpack().items[15],['Flag','on',true]);
  packed[64]=2;assert.throws(unpack);
  assert.throws(()=>flags.encode('F',['Other','on',true]));
});

test('mixed argument widths, disjoint stack spans and separately versioned capacity',()=>{
  const w=m.lower(t.alias),{plan}=sixteenLayout(t.alias,w);
  const [,rows,calls,peaks]=JSON.parse(plan);
  assert.deepEqual(rows[0][1][3],Array.from({length:16},(_,i)=>4*(i+1)));
  assert.deepEqual(calls[0],[[['N',128,80],['Int',112,16],['N',32,80],['Bool',16,16]],'N',80]);
  assert.deepEqual(peaks,[80,112,448,544]);
  for (const edit of [
    x=>x[0]='RecordSlots1',x=>x[1][0][1][3][15]=68,x=>x[1][0][1][3][12]=48,
    x=>x[1][0][1][1]=17,x=>x[2][0][0][0][1]=112,x=>x[2][0][0][2][2]=48,
    x=>x[2][0][2]=16,x=>x[3][3]-=16,x=>x[3][1]=65536
  ]) {
    const bad=JSON.parse(plan);edit(bad);
    assert.throws(()=>validateSixteen(t.alias,JSON.stringify(bad)));
  }
  for (const edit of [x=>x[0]='Collection2',x=>x[1][0][2]=17,x=>x[1][0][2]=8,
    x=>x[1][0][1]='Bool',x=>x[2][0][0][2]='Int']) {
    const bad=JSON.parse(w);edit(bad);
    assert.throws(()=>m.verify(JSON.stringify(bad)),/Invalid form IR/);
  }
  const bad=JSON.parse(linked.lower(t.digits));
  bad[1][2][2]=15;
  assert.throws(()=>linked.verify(JSON.stringify(bad)),/Invalid form IR/);
  assert.throws(()=>wide.lower(t.alias),/UnsupportedCollectionProfile/);
  assert.throws(()=>records.lower(t.flags),/UnsupportedCollectionProfile/);
  assert.throws(()=>moduleRecords.lower(t.digits),/UnsupportedCollectionProfile/);
  const source=n=>'program collection N(Int,'+n+') return N().size()';
  for (const n of [17,64]) {
    assert.equal(run(source(n)),0);
    assert.throws(()=>m.lower(source(n)),/UnsupportedCollectionProfile/);
  }
  assert.throws(()=>run(source(65)),/Capacity/);
});
