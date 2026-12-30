'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {pack,unpack}=require('./form-pair-input');
const {source,fields,programs}=require('./form-pair-input-cases');
const {pairInput:m,pairMap}=require('./form-ir');
const {pairInputLayout,validatePairInput}=require('./form-wide-layout');
const {compilePairInput}=require('./form-native');

test('PairInput1 independent frame layout and immutable snapshot',()=>{
  for (const args of fields) {
    const expected=new Uint8Array(264),view=new DataView(expected.buffer);
    expected.set([1,0,0,0,20,0,0,0,1,82,2,args.length/2]);
    const rows=[];
    for (let j=0;j<args.length;j+=2) {
      view.setInt32(12+j*4,args[j],true);
      expected[16+j*4]=args[j+1]?1:0;
      rows.push({value:args[j],enabled:args[j+1]});
    }
    assert.deepEqual(pack(...args),expected);
    const slice=new Uint8Array(280).subarray(7,271);
    slice.set(expected);
    const x=unpack(slice);
    slice.fill(255);
    assert.deepEqual(x.rows,rows);
    assert.deepEqual(x.bytes,Array.from(expected.slice(8,28)));
    assert.throws(()=>{x.bytes[3]=9;},TypeError);
    if (rows.length) assert.throws(()=>{x.rows[0].value=0;},TypeError);
  }
  const f=pack(12,true,7,true);
  const evaluate=m.prepare(source,m.lower(source),f);
  f.fill(255);
  assert.deepEqual(evaluate(),{value:20,spent:138});
  for (const fuel of [-1,10001,1.5,NaN,true]) assert.throws(()=>evaluate(fuel));
});

test('PairInput1 rejects malformed storage and headers before visits',()=>{
  const w=m.lower(source);
  for (const args of [[0],[0,1],[0,'false'],[true,true],[1.5,false],[0n,false],
    [-2147483649,true],[2147483648,false],[1,true,2,true,3,false]])
    assert.throws(()=>pack(...args),/Invalid Reading/);
  const detached=pack();
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  for (const bad of [undefined,null,[],new Uint8Array(263),new Uint8Array(265),detached,
    new Uint8Array(new SharedArrayBuffer(264)),new Int8Array(264),new Proxy(pack(),{})])
    assert.throws(()=>m.prepare(source,w,bad),/Invalid input frame/);
  // Empty slots must be all zero. XOR 4 also makes count zero invalid.
  for (let i=0;i<264;i++) {
    const bad=pack(); bad[i]^=4;
    assert.throws(()=>unpack(bad),/Invalid/);
  }
  for (const i of [16,17,18,19,24,25,26,27]) {
    const bad=pack(1,true,2,false); bad[i]=2;
    assert.throws(()=>m.prepare(source,w,bad),/Invalid Reading/);
  }
});

test('PairInput1 binds exact nominal schema, offsets, callback and target',()=>{
  const w=m.lower(source),{plan}=pairInputLayout(source,w);
  validatePairInput(source,plan);
  const other=source.replaceAll('Reading','Other');
  assert.throws(()=>validatePairInput(other,plan.replaceAll('Reading','Other')),/Invalid wide/);
  assert.throws(()=>pairMap.lower(source));
  assert.throws(()=>m.lower(source.replaceAll('Reading','Other')));
  assert.throws(()=>compilePairInput(source,w,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compilePairInput(programs[1],w,'linux-x64'),/Invalid form IR/);
  for (const edit of [r=>r[0]='PairMap1',r=>r[1][0][1].reverse(),
    r=>r[1][0][1][1][1]='Int',r=>r[1][1][2]++,r=>r[1][1][1]='Int',
    r=>r[2].at(-1)[2][3][0][2][1]=0]) {
    const row=JSON.parse(w); edit(row);
    assert.throws(()=>m.validate(source,JSON.stringify(row)),/Invalid form IR/);
  }
  for (const edit of [p=>p[0]='InputSlots1',p=>p[1][0][1][1][2]=0,p=>p[1][1][1][3][7]=80,
    p=>p[5][0]++,p=>p[5][1]--,p=>p[5][2]++,p=>p[3].pop()]) {
    const row=JSON.parse(plan); edit(row);
    assert.throws(()=>validatePairInput(source,JSON.stringify(row)),/Invalid wide/);
  }
});

test('PairInput1 full source, callback fault order, bounds and aliased receivers',()=>{
  let comparisons=0;
  const checked=n=>{
    if (n>2147483647 || n< -2147483648) throw 'Overflow';
    return n;
  };
  for (const [id,s] of programs.entries()) for (const args of fields) {
    const frame=pack(...args),input=frame.slice(8,28),evaluate=m.prepare(s,m.lower(s),frame);
    const {spent,...answer}=evaluate();
    let expected;
    try {
      const a=args[1]?args[0]:0;
      if (id===1 && args[1] && !a) throw 'Division';
      const left=id===1 && args[1]?Math.trunc(1/a)||0:a;
      const right=args[3]?checked(args[2]+1):0;
      if (id===2 && args.length===4) throw 'Bounds';
      expected={value:id===3?args[0]??0:checked(left+right)};
    } catch (fault) {expected={fault};}
    assert.deepEqual(answer,expected);
    const at=s.lastIndexOf('return');
    for (const b of new Set([0,1,2,3,Math.floor(spent/2),spent-1,spent,spent+1,10000])) {
      const padded=b===10000?s:s.slice(0,at)+'fn pad(x:Bool,i:Int)->Bool{return x} return if repeat('+
        (9996-b)+',true,pad){'+s.slice(at+6)+'}else{0}';
      let actual;
      try {actual={value:run(padded,input)};}
      catch (e) {actual={fault:e.detail.code};}
      assert.deepEqual(actual,b<spent?{fault:'Limit'}:expected);
      assert.deepEqual(evaluate(b),{...actual,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  console.log({comparisons});
});
