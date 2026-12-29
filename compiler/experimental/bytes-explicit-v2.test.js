'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {run}=require('../../runelle/pure');
const {lower,model}=require('./bytes-ir-v1');
const v1=require('./bytes-explicit-v1');
const {expand,check,replay}=require('./bytes-explicit-v2');
const {prefix,expressions,literals,divisions,repeats,reusablePCM}=require('./bytes-general-fixtures');

const fault=code=>e=>e.detail?.code===code;
function compare(source,inputs) {
  const wire=lower(source), plan=expand(wire);
  assert.equal(plan,expand(wire));
  check(wire,plan);
  const bool=JSON.parse(wire)[1].at(-1)[1]==='Bool';
  const split=source.lastIndexOf('return ');
  // Test-only interpreter padding. add, repeat, count and seed cost four.
  // A Boolean condition adds an if visit and, on success, one literal.
  const expr=source.slice(split+7);
  const padded=n=>source.slice(0,split)+'fn burn(a:Int,i:Int)->Int{return a} '+
    'return add(repeat('+n+',0,burn),'+(bool?'if '+expr+' {1} else {0}':expr)+')';
  return inputs.map(input=>{
    const result=replay(wire,plan,input);
    const count=10000-4-result.fuel-(bool?(result.fault?1:2):0);
    if (result.fault) {
      assert.throws(()=>model(wire,input),fault(result.fault));
      assert.throws(()=>run(source,input),fault(result.fault));
      assert.throws(()=>run(padded(count),input),fault(result.fault));
    } else {
      assert.deepEqual(model(wire,input),result);
      assert.equal(run(source,input),result.value);
      assert.equal(run(padded(count),input),Number(result.value));
    }
    assert.throws(()=>run(padded(count+1),input),fault('Limit'));
    return result;
  });
}

test('V2 adds structured if only and retains V1 wire separation',t=>{
  let same=0, added=0, rejected=0;
  const inputs=[Buffer.alloc(0),Buffer.from([0]),Buffer.from([1,128]),Buffer.alloc(256,255)];
  for (const {source} of [...expressions,...literals,...divisions,...repeats,...reusablePCM]) {
    const w=lower(source);
    if (/\brepeat\b/.test(source)) {
      assert.throws(()=>expand(w),fault('UnsupportedExplicitOperation'));
      rejected++;
    } else if (/\bif\b/.test(source)) {
      assert.throws(()=>v1.expand(w),fault('UnsupportedExplicitOperation'));
      compare(source,inputs);
      added++;
    } else {
      const old=v1.expand(w), plan=expand(w);
      assert.deepEqual(JSON.parse(plan).slice(1),JSON.parse(old).slice(1));
      assert.throws(()=>check(w,old),fault('InvalidExplicitValues'));
      assert.throws(()=>v1.check(w,plan),fault('InvalidExplicitValues'));
      for (const b of inputs) assert.deepEqual(replay(w,plan,b),v1.replay(w,old,b));
      same++;
    }
  }
  assert.deepEqual([same,added,rejected],[56,4,35]);
  t.diagnostic('224 straight-line replays and 16 conditional interpreter comparisons');
});

test('pinned PCM decode, nearZero and step retain their complete nested arms',t=>{
  const source=reusablePCM[0].source, wire=lower(source);
  assert.equal(createHash('sha256').update(wire).digest('hex'),
    'ba939c94634cb25f5bb167245b3e40a93a795c0deca756adda836aa73afcfd07');
  const firstThree=JSON.parse(wire)[1].slice(0,3);
  const head=source.slice(0,source.indexOf('fn silent_pcm16_chunk'));
  const samples=[-32768,-32767,-257,-256,-129,-128,-2,-1,0,1,2,127,128,255,256,32767];
  let comparisons=0;
  for (const index of [0,127]) {
    const inputs=[Buffer.alloc(0),Buffer.alloc(index*2+1)];
    for (const x of samples) {
      const b=Buffer.alloc((index+1)*2);
      b.writeInt16LE(x,index*2);
      inputs.push(b);
    }
    for (const enabled of [false,true]) {
      const program=head+'return step('+enabled+','+index+')';
      assert.deepEqual(JSON.parse(lower(program))[1].slice(0,3),firstThree);
      const results=compare(program,inputs);
      for (const [i,r] of results.entries()) {
        if (!enabled) assert.deepEqual(r,{value:false,fuel:6,byteReads:0});
        else if (i<2) {
          assert.equal(r.fault,'Bounds');
          assert.equal(r.byteReads,i);
        } else {
          assert.equal(r.value,Math.abs(samples[i-2])<=1);
          assert.equal(r.byteReads,2);
        }
        comparisons++;
      }
    }
  }
  t.diagnostic(comparisons+' exact step comparisons, without repeat');
});

test('only chosen faults and reads occur, including nested calls and argument order',()=>{
  const inputs=[Buffer.alloc(0),Buffer.from([0]),Buffer.from([1,9])];
  const select='fn pick(x:Int)->Int{return if eq(x,0) {7} else {byte(input(),1)}} ';
  const cases=[
    ['return if true {1} else {div(1,0)}',[1,1,1]],
    ['return if false {byte(input(),-1)} else {2}',[2,2,2]],
    ['return if eq(byte(input(),0),0) {div(1,0)} else {add(2147483647,1)}',
      ['Bounds','Division','Overflow']],
    ['return if eq(div(1,0),0) {byte(input(),0)} else {add(2147483647,1)}',
      ['Division','Division','Division']],
    [select+'return add(pick(0),pick(length(input())))',[14,'Bounds',16]],
    [select+'return pick(if eq(length(input()),0) {0} else {byte(input(),0)})',[7,7,9]],
    ['fn first(a:Int,b:Int)->Int{return a} return first(if true {div(1,0)} else {0},byte(input(),-1))',
      ['Division','Division','Division']],
    ['fn first(a:Int,b:Int)->Int{return a} return first(byte(input(),-1),if true {div(1,0)} else {0})',
      ['Bounds','Bounds','Bounds']],
  ];
  for (const [body,expected] of cases)
    assert.deepEqual(compare(prefix+body,inputs).map(r=>r.fault??r.value),expected);
});

test('branch-local IDs, yields, joins, order and fuel rows are not interchangeable',t=>{
  const source=prefix+'fn inc(x:Int)->Int{return add(x,1)} '+
    'return add(if true {inc(5)} else {inc(6)},9)';
  const wire=lower(source), plan=expand(wire);
  const edits=[
    (s,v)=>v[0]=1,(s,v)=>v[2]=1,
    (s,v,b)=>b[1]=0,(s,v,b)=>b[2]=0,
    (s,v,b,y)=>b[2]=y[0][3],
    (s,v,b,y)=>y[0][3]=y[1][3],
    (s,v,b,y)=>y[1][3]=y[0][3],
    (s,v,b,y)=>y[0][2]=1,(s,v,b,y)=>y[1][1]=0,
    (s,v,b,y,m)=>m[2]='Bool',(s,v,b,y,m)=>m[1]=y[0][3],
    (s,v,b,y,m)=>s.splice(s.indexOf(m),1),
    (s,v,b,y,m)=>s.splice(s.indexOf(m),0,m),
    (s,v,b,y)=>s.splice(s.indexOf(y[0]),1),
    (s,v,b,y)=>s.splice(s.indexOf(y[1]),0,y[0]),
    (s,v,b,y)=>s.at(-1)[4][0]=y[0][3],
    (s,v,b,y)=>s.at(-1)[4][0]=y[1][3],
    s=>{const a=s.filter(r=>r[0]==='param');a[1][4]=a[0][4];},
    s=>{const a=s.filter(r=>r[0]==='bind');a[1][3]=a[0][3];},
    s=>{const a=s.filter(r=>r[0]==='call');a[1][1]=a[0][1];},
    (s,v,b)=>s.splice(s.indexOf(b)+1,1),
    (s,v,b,y)=>s.splice(s.indexOf(y[0])+1,1),
    (s,v,b)=>s.splice(s.indexOf(b),0,['visit',b[1]]),
    (s,v,b)=>{const i=s.indexOf(b);[s[i-1],s[i]]=[s[i],s[i-1]];},
    (s,v,b,y,m)=>{const i=s.indexOf(m);[s[i-1],s[i]]=[s[i],s[i-1]];},
    (s,v,b)=>b.push(999),
    s=>s.push(['merge',0,'Int']),
  ];
  for (const edit of edits) {
    const v=JSON.parse(plan), s=v[1];
    edit(s,v,s.find(r=>r[0]==='branch'),s.filter(r=>r[0]==='yield'),s.find(r=>r[0]==='merge'));
    const bad=JSON.stringify(v);
    assert.notEqual(bad,plan);
    assert.throws(()=>replay(wire,bad,undefined),fault('InvalidExplicitValues'));
  }
  t.diagnostic(edits.length+' corrupt schedules rejected before input');
});

test('snapshot errors precede control and unselected code is checked statically',()=>{
  const wire=lower(prefix+'return if true {1} else {byte(input(),0)}'),plan=expand(wire);
  assert.throws(()=>replay(wire,plan),fault('MissingInput'));
  assert.throws(()=>replay(wire,plan,Buffer.alloc(257)),fault('InputLimit'));
  assert.throws(()=>replay(wire,plan,new Uint8Array(new SharedArrayBuffer(4))),fault('InputType'));
  assert.throws(()=>expand(lower(prefix+'return if true {true} else {not(true)}')),
    fault('UnsupportedExplicitOperation'));
  const other=lower(prefix+'return if eq(length(input()),1) {byte(input(),0)} else {-1}');
  const read=expand(other), payload=Buffer.from([4,8,9]).subarray(1,2);
  assert.equal(replay(other,read,payload).value,8);
  payload[0]=255;
  assert.equal(replay(other,read,payload).value,255);
});

test('a discarded arm can exceed the whole budget, and a selected fault can land exactly at it',()=>{
  const functions=Array.from({length:13},(_,i)=>'fn f'+i+'()->Int{return '+
    (i?'add(f'+(i-1)+'(),f'+(i-1)+'())':'0')+'} ').join('');
  // add(fN(),tail) costs 2^(N+2)-1 plus the tail. End with div(1,0).
  function expression(cost) {
    if (cost===3) return 'div(1,0)';
    if (cost===4) return 'div(length(input()),0)';
    if (cost===5) return 'add(0,div(1,0))';
    const i=Math.floor(Math.log2(cost-2))-2;
    return 'add(f'+i+'(),'+expression(cost-(2**(i+2)-1))+')';
  }
  const data=Buffer.alloc(0);
  for (const [test,yes,no,expected] of [
    ['true','42','f12()',{value:42,fuel:3,byteReads:0}],
    ['false','f12()','42',{value:42,fuel:3,byteReads:0}],
    ['true','f12()','42',{fault:'Limit',fuel:10000,byteReads:0}],
    ['false','f12()',expression(9998),{fault:'Division',fuel:10000,byteReads:0}],
    ['false','f12()',expression(9999),{fault:'Limit',fuel:10000,byteReads:0}],
  ]) {
    const source=prefix+functions+'return if '+test+' {'+yes+'} else {'+no+'}';
    const wire=lower(source);
    assert.deepEqual(replay(wire,expand(wire),data),expected);
    if (expected.fault) {
      assert.throws(()=>run(source,data),fault(expected.fault));
      assert.throws(()=>model(wire,data),fault(expected.fault));
    } else {
      assert.equal(run(source,data),expected.value);
      assert.deepEqual(model(wire,data),expected);
    }
  }
});
