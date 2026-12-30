'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {pairInput:m}=require('./form-ir');
const {pairInputLayout,validatePairInput}=require('./form-wide-layout');
const {compilePairInput}=require('./form-native');
const {source,fields,programs}=require('./form-span-input-cases');
const reading=require('./form-pair-input-cases').source;
const {forSource,pack,unpack}=require('./form-pair-input');
const span=forSource(source);

test('PairInput1 Span exact source declarations and independent lane encoding',()=>{
  const original=require('./form-pair-map-cases').example;
  for (const line of original.split(/\r?\n/).slice(1,6)) assert(source.split('\n').includes(line));
  assert.equal(span.record,'Span');
  assert.equal(span.tag,83);
  assert.throws(()=>{span.tag=82;},TypeError);
  for (const xs of fields) {
    const expected=new Uint8Array(264),view=new DataView(expected.buffer);
    expected.set([1,0,0,0,20,0,0,0,1,83,2,xs.length/2]);
    xs.forEach((x,i)=>view.setInt32(12+4*i,x,true));
    assert.deepEqual(span.pack(...xs),expected);
    const rows=[];
    for (let j=0;j<xs.length;j+=2) rows.push({start:xs[j],width:xs[j+1]});
    const owned=span.unpack(expected);
    expected.fill(0);
    assert.deepEqual(owned.rows,rows);
    if (rows.length) assert.throws(()=>{owned.rows[0].width=1;},TypeError);
  }
  const frame=span.pack(0,3,3,3);
  const evaluate=m.prepare(source,m.lower(source),frame);
  frame.fill(0);
  assert.deepEqual(evaluate(),{value:true,spent:191});
  assert.deepEqual(evaluate(190),{fault:'Limit',spent:190});
});

test('PairInput1 data cannot choose a type, replace a callback or change field order',()=>{
  const a=pack(0,true),b=span.pack(0,1);
  assert.deepEqual(a.slice(10),b.slice(10));
  assert.throws(()=>unpack(b),/Reading/);
  assert.throws(()=>span.unpack(a),/Span/);
  assert.throws(()=>m.prepare(source,m.lower(source),a),/Span/);
  assert.throws(()=>m.prepare(reading,m.lower(reading),b),/Reading/);
  for (const xs of [[0],[1,true],[0,-2147483649],[0,2147483648],[NaN,0],[0,1,2,3,4,5]])
    assert.throws(()=>span.pack(...xs),/Invalid Span/);
  for (let i=0;i<264;i++) {
    const bad=span.pack(); bad[i]^=4;
    assert.throws(()=>span.unpack(bad),/Invalid/);
  }
  for (const s of [source.replaceAll('Span','Other'),source.replace('start:Int,width:Int','width:Int,start:Int'),
    source.replaceAll('Offsets','Result'),source.replace('Spans(Span,8)','Spans(Span,4)'),
    source.replace('struct Span','struct Extra(x:Int) struct Span')]) {
    assert.throws(()=>forSource(s));
    assert.throws(()=>m.lower(s));
  }
  const w=m.lower(source),{plan}=pairInputLayout(source,w);
  validatePairInput(source,plan);
  assert.throws(()=>validatePairInput(reading,plan),/Invalid wide/);
  assert.throws(()=>validatePairInput(source,plan.replace('"width","Int",4','"width","Int",0')),/Invalid wide/);
  assert.throws(()=>compilePairInput(programs[1],w,'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compilePairInput(source,w,'win32-x64'),/Unsupported target/);
});

// Independent exact integer reference. Complete every map before testing
// consecutive offsets or reading the selected index from either alias.
function expected(id,values) {
  const ends=[];
  for (let i=0;i<values.length;i+=2) {
    const a=BigInt(values[i]),b=BigInt(values[i+1]);
    if (id===1 && !b) return {fault:'Division'};
    const n=id===1?a/b:a+b;
    if (BigInt.asIntN(32,n)!==n) return {fault:'Overflow'};
    ends.push(Number(n));
  }
  if (id===2) return ends.length===2?{value:ends[1]}:{fault:'Bounds'};
  if (id===3) return ends.length?{value:values[1]}:{fault:'Bounds'};
  return {value:ends.every((x,i)=>x===(i+1)*3)};
}

test('PairInput1 Span checked runtime map, all, alias, fault precedence and exact visits',()=>{
  let comparisons=0;
  for (const [id,s] of programs.entries()) {
    const w=m.lower(s),at=s.lastIndexOf('return');
    for (const xs of fields) {
      const f=span.pack(...xs),evaluate=m.prepare(s,w,f);
      const {spent,...answer}=evaluate();
      assert.deepEqual(answer,expected(id,xs));
      for (const b of [0,1,2,3,Math.floor(spent/2),spent-1,spent,spent+1,10000]) {
        const padded=b===10000?s:s.slice(0,at)+'fn pad(x:Bool,i:Int)->Bool{return x} return if repeat('+
          (9996-b)+',true,pad){'+s.slice(at+6)+'}else{'+(id<2?'false':'0')+'}';
        let actual;
        try {actual={value:run(padded,f.slice(8,28))};}
        catch (e) {actual={fault:e.detail.code};}
        assert.deepEqual(actual,b<spent?{fault:'Limit'}:answer);
        assert.deepEqual(evaluate(b),{...actual,spent:Math.min(spent,b)});
        comparisons++;
      }
    }
  }
  console.log({spanComparisons:comparisons});
});
