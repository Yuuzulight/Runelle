'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {cases}=require('./form-forward-cases');
const {full,scans}=require('./form-text-cases');
const m=require('./form-ir').moduleText;
const {encode}=require('./form-input');
const {plan,verify}=require('./form-forward');
const life=require('./form-lifetime');
const {compileGenerationText,compileForwardText}=require('./form-native');

test('source-derived displacements exclude both linkage headers and respect nominal identity',()=>{
  const s=cases.alias,w=m.lower(s),text=plan(s,w);
  const [caller,gap,slots]=JSON.parse(text)[2].find(Boolean);
  assert.deepEqual([caller,gap,slots],[2,32,[['Meter',0,48,96],['Int',null,16,16],['Meter',0,48,96]]]);
  const row=src=>JSON.parse(plan(src,m.lower(src)))[2].filter(Boolean);
  assert.deepEqual(row(full)[0][2],[['Stats',0,144,16],['Values',null,16,80]]);
  assert.equal(row(cases.collection)[1][2][0][3],80);
  assert.equal(row(cases.ordinary)[0][2][0][2],64);
  for (const edit of [r=>r[0]++,r=>r[1]-=16,r=>r[2][0][0]='Rates',r=>r[2][0][1]=1,
    r=>r[2][0][2]=0,r=>r[2][0][2]=32,r=>r[2][0][2]++,r=>r[2][0][2]=64,
    r=>r[2][0][3]=80,r=>r[2][1][2]=48,r=>r[2][2][2]=65536,
    r=>r[2].pop(),r=>r[3]='writable',r=>r[4]='return-slot']) {
    const p=JSON.parse(text);
    edit(p[2].find(Boolean));
    assert.throws(()=>verify(s,w,JSON.stringify(p)),/Invalid forwarded frame/);
  }
  for (const src of [cases.computed,cases.shared]) {
    assert.deepEqual(row(src),[]);
    const wire=m.lower(src);
    assert.deepEqual(compileForwardText(src,wire,'linux-x64'),compileGenerationText(src,wire,'linux-x64'));
  }
  assert.throws(()=>compileForwardText(s,w,'linux-arm64'));
  assert.throws(()=>compileForwardText(cases.meter,w,'linux-x64'));
});

test('detached replacement, callback trace, first faults and fuel prefixes',()=>{
  let checked=0;
  const input=Buffer.from([3,5,8,10]);
  const expected={meter:'charge=16',alias:'charge=16',replace:'charge=20',
    broken:'Division',overflow:'Overflow',bounds:'Bounds'};
  for (const [name,src] of Object.entries(cases)) {
    const w=m.lower(src),frame=encode(input),ref=m.prepare(src,w,frame);
    const run=life.prepare(src,w,life.plan(src,w),frame);
    const result=run().result;
    assert.equal(result.value??result.fault,expected[name]??'charge=16');
    for (let i=0;i<=result.spent+1;i++) {
      assert.deepEqual(run(i).result,ref(i));
      checked++;
    }
  }
  const w=m.lower(cases.meter);
  for (const b of scans) {
    const {result,trace}=life.prepare(cases.meter,w,life.plan(cases.meter,w),encode(b))();
    const total=Math.ceil(b.length/2)*(b[0]||0)+Math.floor(b.length/2)*(b[1]||0);
    assert.equal(result.value,'charge='+total);
    assert.equal(trace.filter(([op,id])=>op==='call'&&id===1).length,b.length);
  }
  console.log({forwardCuts:checked});
});
