'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run,MAX_BYTES}=require('../../runelle/pure');
const {moduleInput:m,moduleRepeat}=require('./form-ir');
const {encode,decode}=require('./form-input');
const {inputLayout,validateInput}=require('./form-wide-layout');
const {statistics,ascii,bounds,pack}=require('./form-module-cases');
const t=require('./form-input-cases');

function compare(text,input,want) {
  const [s,units]=JSON.parse(text),wire=m.lower(text);
  const evaluate=m.prepare(text,wire,encode(input));
  const {spent,...answer}=evaluate();
  assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
  const cuts=new Set([0,1,2,3,4,spent-1,spent,spent+1,10000]);
  if (spent<=256) for (let i=0;i<=spent;i++) cuts.add(i);
  const at=s.lastIndexOf('return');
  for (const b of cuts) {
    const padded=b===10000?s:s.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
      (9996-b)+',true,pad){'+s.slice(at+6)+'}else{0}';
    let ref;
    try { ref={value:run(padded,input,units)}; }
    catch (e) { ref={fault:e.detail.code}; }
    assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
    assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
  }
  return cuts.size;
}

test('original statistics readNext, scan and imports with bounded scalar projections',()=>{
  const [s]=JSON.parse(t.sum);
  assert(s.includes(statistics.slice(statistics.indexOf('import'),statistics.indexOf('fn format'))));
  let comparisons=0;
  for (const b of t.scans) {
    const digits=Array.from(b).filter(x=>x>=48 && x<=57);
    const sum=digits.reduce((a,x)=>a+x-48,0);
    assert.equal(run(statistics,b,[ascii,bounds]),'bytes='+b.length+' digits='+digits.length+' digitSum='+sum);
    comparisons+=compare(t.sum,b,sum)+compare(t.count,b,digits.length);
  }
  for (const [b,s,want] of t.controls) comparisons+=compare(s,b,want);
  console.log({inputComparisons:comparisons,formattedInterpreterOnly:t.scans.length});
});

test('canonical fixed input snapshot, no aliases, missing and invalid inputs fail before visits',()=>{
  assert.equal(MAX_BYTES,256);
  for (let n=0;n<=256;n++) {
    const source=t.ramp(n),frame=encode(source),expected=Buffer.alloc(264);
    expected.writeUInt32LE(1); expected.writeUInt32LE(n,4); source.copy(expected,8);
    assert.deepEqual(Buffer.from(frame),expected);
    assert.deepEqual(decode(expected),Array.from(source));
  }
  const raw=t.ramp(35),frame=encode(raw);
  raw.fill(0);
  const wire=m.lower(t.sum),evaluate=m.prepare(t.sum,wire,frame);
  frame.fill(0);
  assert.deepEqual(evaluate(),{value:93,spent:1203});
  assert.deepEqual(evaluate(1202),{fault:'Limit',spent:1202});
  assert.deepEqual(evaluate(),{value:93,spent:1203});
  class Tricky extends Uint8Array {
    get length(){throw Error('getter');}
    [Symbol.iterator](){throw Error('iterator');}
  }
  assert.deepEqual(decode(encode(new Tricky([1,2]))),[1,2]);
  const detached=new Uint8Array(8);
  structuredClone(detached,{transfer:[detached.buffer]});
  const [s,units]=JSON.parse(t.sum);
  for (const [bad,code] of [[undefined,'MissingInput'],[null,'InputType'],[detached,'InputType'],
    [new Uint8Array(new SharedArrayBuffer(1)),'InputType'],[new Tricky(257),'InputLimit']]) {
    for (const invoke of [()=>encode(bad),()=>run(s,bad,units)]) assert.throws(invoke,e=>e.detail?.code===code);
  }
});

test('reject noncanonical frames and unbound offsets independently of runtime fuel',()=>{
  const w=m.lower(t.sum),{plan}=inputLayout(t.sum,w);
  const bad=b=>assert.throws(()=>m.prepare(t.sum,w,b),/Invalid input frame/);
  for (const b of [undefined,new Uint16Array(132),Buffer.alloc(263),Buffer.alloc(265),
    new Uint8Array(new SharedArrayBuffer(264))]) bad(b);
  for (const n of [257,65536,4294967295]) {
    const b=Buffer.from(encode(t.ramp(0))); b.writeUInt32LE(n,4);bad(b);
  }
  for (let i=0;i<264;i++) {
    if (i===4) continue; // a different valid logical length
    const b=encode(t.ramp(0)); b[i]^=2;assert.throws(()=>decode(b));
  }
  const row=JSON.parse(plan);
  assert.deepEqual(row[5],[36,40,256]);
  for (const i of [0,1,2]) {
    const p=JSON.parse(plan);p[5][i]++;
    assert.throws(()=>validateInput(t.sum,JSON.stringify(p)));
  }
});

test('only direct declared input in the entry unit, source-bound and scalar-root',()=>{
  const text=t.entry('byte(input(),1)'),wire=m.lower(text);
  const [s,units]=JSON.parse(text);
  for (const edit of [n=>n[1]='Bool',n=>n[2]=0,n=>n[3].reverse(),n=>n[3].pop(),
    n=>n[3][0][1]='Int',n=>n[3][0][2]=0,n=>n[3][0][0]='param',
    n=>n[3][0]=['if','Bytes',null,[['const','Bool',1,[]],n[3][0],n[3][0]]]]) {
    const ir=JSON.parse(wire);edit(ir[2].at(-1)[2]);
    assert.throws(()=>m.verify(JSON.stringify(ir)));
  }
  assert.throws(()=>moduleRepeat.lower(text));
  assert.throws(()=>m.lower(require('./form-repeat-cases').sum));
  assert.throws(()=>m.lower(pack(statistics,...units)));
  assert.throws(()=>m.lower(pack(s.replace('input Bytes',''),...units)));
  assert.throws(()=>m.lower(pack(s,...units.map(x=>x.replace('module ascii','module ascii input Bytes')))));
  assert.throws(()=>m.prepare(t.sum,wire,encode(t.ramp(0))));
  assert.throws(()=>m.lower(t.entry('input()')));
});
