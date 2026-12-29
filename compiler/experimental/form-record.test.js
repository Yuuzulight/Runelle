'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {records:m,moduleRecords:linked,map,moduleMap}=require('./form-ir');
const {recordLayout,validateRecords,moduleRecordLayout,decodeRecords}=require('./form-wide-layout');
const t=require('./form-record-cases');

test('owned record operations, exact fuel and shared storage through the interpreter',()=>{
  const comparisons=require('./form-collection-oracle')(t,m,recordLayout);
  const evalAt=s=>m.prepare(s,m.lower(s));
  assert.deepEqual(evalAt(t.single)(),{value:42,spent:7});
  assert.deepEqual(evalAt(t.alias)(),{value:123,spent:37});
  assert.deepEqual(evalAt(t.filled)(),{value:4068,spent:3588});
  const fail=evalAt(t.over);
  assert.deepEqual(fail(),{fault:'Storage',spent:3594});
  assert.deepEqual(fail(3593),{fault:'Limit',spent:3593});
  assert.deepEqual(fail(3594),fail());
  for (const b of [-1,0.1,10001]) assert.throws(()=>fail(b));
  console.log({recordPrograms:t.cases.length,comparisons});
});

test('original Sample callbacks, exact visit costs and private module resolution',()=>{
  const {statistics,pack}=require('./form-module-cases');
  const [entry]=JSON.parse(t.digits);
  for (const line of statistics.split('\n').filter(x=>/^fn (digit|value|plus)\(/.test(x)))
    assert(entry.includes(line));
  let comparisons=0;
  for (const [text,want] of t.modules) {
    const [s,units]=JSON.parse(text),w=linked.lower(text);
    const evaluate=linked.prepare(text,w),{spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    const [,,calls,,sites]=JSON.parse(moduleRecordLayout(text,w).plan);
    assert.deepEqual(sites.map(row=>[row[1],calls[row[2]][0][0]]),[
      ['Samples',['Sample',32,16]],['Samples',['Sample',32,16]],['Values',['Int',48,16]]].slice(0,s.includes('.fold(')?3:2));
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
  assert.throws(()=>moduleMap.lower(t.digits),/UnsupportedCollectionProfile/);
  console.log({linkedRecordPrograms:t.modules.length,comparisons});
});

test('independent nominal field, collection and call layout controls',()=>{
  const {plan,encode}=recordLayout(t.single,m.lower(t.single));
  assert.deepEqual(JSON.parse(plan),['RecordSlots1',[
    ['Sample',[['code','Int',0,4]]],['Samples',['Sample',8,0,[4,8,12,16,20,24,28,32]]]
  ],[[[],'Int',16]],[64],[]]);
  const input=['Sample','code',-2147483648],bytes=encode('Samples',input);
  const expected=Buffer.alloc(48);expected[0]=1;expected[7]=128;
  input[2]=1;
  assert.deepEqual(Buffer.from(bytes),expected);
  const read=b=>decodeRecords(t.single,'Samples','Samples',b);
  const owned=read(bytes);
  bytes.fill(0);
  assert.deepEqual(owned.items,[['Sample','code',-2147483648]]);
  assert.throws(()=>owned.items[0][2]=0);
  for (const v of [42,['Sample','code',true],['Other','code',1],['Sample','x',1],
    ['Sample','code',2147483648],['Sample','code',1,2]]) assert.throws(()=>encode('Samples',v));
  assert.throws(()=>encode('Samples',...Array(9).fill(input)));
  assert.throws(()=>decodeRecords(t.single,'Samples','Other',expected));
  for (const i of [0,8,32,36,47]) {
    const bad=Buffer.from(expected);bad[i]=9;assert.throws(()=>read(bad));
  }
  const flag=recordLayout(t.flags,m.lower(t.flags)).encode('Flags',['Flag','on',true]);
  flag[4]=2;
  assert.throws(()=>decodeRecords(t.flags,'Flags','Flags',flag));
  for (const edit of [
    x=>x[1][0][1][0][2]=4,x=>x[1][0][1][0][3]=8,x=>x[1][1][1][0]='Int',
    x=>x[1][1][1][3][7]=36,x=>x[1][1][1][1]=9,x=>x[3][0]-=16
  ]) {
    const bad=JSON.parse(plan);edit(bad);
    assert.throws(()=>validateRecords(t.single,JSON.stringify(bad)));
  }
  const mixed=JSON.parse(recordLayout(t.alias,m.lower(t.alias)).plan);
  assert.deepEqual(mixed[2][0],[[['Samples',32,48],['Sample',16,16]],'Samples',48]);
  mixed[2][0][0][1][2]=48;
  assert.throws(()=>validateRecords(t.alias,JSON.stringify(mixed)));
});

test('reject scalar erasure, wrong forms, malformed construction and unsupported widths',()=>{
  for (const edit of [
    x=>x[1].reverse(),x=>x[1][1][1]='Int',x=>x[1][1][1]='Unknown',x=>x[1][1][2]=9,
    x=>x[1][0][1].push(['more','Bool']),x=>x[1][0][1][0][1]='Bool',x=>x[1][1][0]='Sample',
    (x,f)=>f[2][1]=1,(x,f)=>f[2][0]='Samples',(x,f,a)=>a[1]='Int',
    (x,f,a,p)=>p[3][1]=p[3][1][3][0],(x,f,a,p)=>p[3][1][3].pop(),
    (x,f,a,p)=>p[3][1][3].push(p[3][1][3][0]),(x,f,a,p)=>p[3].reverse()
  ]) {
    const x=JSON.parse(m.lower(t.single)),f=x[2][0][2],a=f[3][0];
    edit(x,f,a,a[3][0]);
    assert.throws(()=>m.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const bad=JSON.parse(m.lower(t.convert));
  bad[2][0][0][0]='Other';
  assert.throws(()=>m.verify(JSON.stringify(bad)),/Invalid form IR/);
  assert.throws(()=>m.lower(t.convert.replace('copy(s:Sample','copy(s:Other')),/Type/);
  assert.throws(()=>m.lower(t.convert.replace('push(Sample(3))','push(Other(3))')),/Type/);
  assert.throws(()=>m.lower(t.single.replace('code:Int','code:Int,more:Bool').replace('42','42,true')),/Invalid form IR/);
  assert.throws(()=>m.lower(t.single.replace('Sample,8','Sample,16')),/UnsupportedCollectionProfile/);
  assert.throws(()=>m.lower(t.single.replace('struct Sample(code:Int)','struct Box(x:Int) struct Sample(code:Box)')
    .replace('42','Box(42)').replace('.code','.code.x')),/UnsupportedFormProfile/);
  assert.throws(()=>map.lower(t.single),/UnsupportedCollectionProfile/);
});
