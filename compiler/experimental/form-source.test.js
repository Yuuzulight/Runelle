'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {mono}=require('./form-ir');
const {lower,expand,prepare}=require('./form-source');
const {cases,rich,bool,full,over,deep}=require('./form-source-cases');
const {many}=require('./form-mono-cases');

// Independent concrete oracle. No compiler module imports this test.
const concrete=`program
struct A(power:Int,ready:Bool)
struct B(power:Int,ready:Bool)
fn boost(x:Int)->Int{return add(x,div(12,x))}
fn high(x:A,y:A)->Bool{return if x.ready {lt(y.power,A(boost(x.power),true).power)} else {false}}
fn first(x:A,y:A)->A{return if high(x,y){x}else{y}}
fn low(x:B,y:B)->Bool{return if x.ready {lt(B(boost(x.power),true).power,y.power)} else {false}}
fn second(x:B,y:B)->B{return if low(x,y){x}else{y}}
return sub(first(A(8,true),A(4,false)).power,second(B(8,true),B(4,false)).power)`;

function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('source-only substitutions, original interpreter and tight visits',()=>{
  let comparisons=0;
  for (const [source,want] of cases) {
    const wire=lower(source);
    assert.equal(wire,lower(source));
    assert.equal(expand(wire),mono.lower(source));
    const evaluate=prepare(source,wire);
    const {spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    assert.deepEqual(answer,oracle(source));
    comparisons++;
    if ([full,over,deep].includes(source)) {
      assert.equal(spent,10000);
      assert.deepEqual(evaluate(9999),{fault:'Limit',spent:9999});
      continue;
    }
    const start=source.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=source.slice(0,start)+(source.startsWith('system')?'art':'fn')+
        ' pad(v:Bool,i:Int)->Bool{return v} return if repeat('+(9996-b)+',true,pad){'+
        source.slice(start+6)+'}else{'+(typeof want==='boolean'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  console.log({sourcePrograms:cases.length,comparisons});
});
test('one declaration, two grant targets and independently authored concrete tree',()=>{
  const wire=lower(rich),[, ,functions,templates,requests,grants]=JSON.parse(wire);
  assert.equal(templates.length,1);
  assert.deepEqual(requests,[[2,0,'A',0],[4,0,'B',1]]);
  assert.deepEqual(grants,[['Order','before','A',1],['Order','before','B',3]]);
  assert.equal(functions[2],null);
  assert.equal(functions[4],null);
  assert.equal(functions[1][0],'method');
  assert.equal(functions[3][0],'method');
  const compiled=JSON.parse(expand(wire));
  assert.deepEqual(compiled[2],JSON.parse(mono.lower(concrete))[2]);
  assert.deepEqual(prepare(rich,wire)(),{value:run(concrete),spent:61});
  assert.deepEqual(JSON.parse(expand(lower(rich.replaceAll('best','decide'))))[2],compiled[2]);
  assert.equal(JSON.parse(lower(many(14)))[4].length,16);
});
test('missing, duplicate, recursive, wrong and unsupported source bindings',()=>{
  for (const [source,code] of [
    [many(15),'InstantiationLimit'],
    [rich.replace('impl Order for B=right;',''),'MissingImplementation'],
    [rich.replace('for B=right','for A=right'),'DuplicateImplementation'],
    [rich.replace('for B=right','for B=left'),'ImplementationType'],
    [rich.replace('best<B>(B(8','best<B>(A(8'),'Type'],
    ['program fn f<T>(a:T)->T{return f<T>(a)} return 0','GenericBody'],
    ['program fn f<T>(a:T)->T{return add(a,1)} return 0','GenericBody'],
    ['program input Bytes return length(input())','UnsupportedFormProfile'],
    ['program fn f(x:Int,i:Int)->Int{return x} return repeat(2,1,f)','UnsupportedFormProfile']
  ]) assert.throws(()=>lower(source),e=>e.detail?.code===code);
});
test('untrusted symbolic wire, instance collisions, grant, capture and dependency checks',()=>{
  const edits=[
    x=>x[0]='Body1',x=>x.pop(),x=>x[3].pop(),x=>x[3].push(x[3][0]),
    x=>x[4].reverse(),x=>x[4][0][0]=0,x=>x[4][0][1]=1,x=>x[4][0][2]='B',
    x=>x[4][0][3]=1,x=>x[4].pop(),x=>x[5][0][3]=2,x=>x[5][0][3]=3,
    x=>x[5][0][1]='later',x=>x[5].pop(),x=>x[4]=Array(17).fill(x[4][0]),
    x=>x[2][1][1][0][0]='A',x=>x[2][3][1][2][3][0][2][1]=2,
    x=>x[2][1][1][2][3][1][3][1][3][0][3][0][2]=1,
    (x,b)=>b[3][0][2][0]='read',(x,b)=>b[3][0][3][0][2]=1,
    (x,b)=>b[3][2][2]=0,(x,b)=>b[1]='Bool',(x,b)=>b[3][1][1]='A'
  ];
  for (const edit of edits) {
    const x=JSON.parse(lower(rich)); edit(x,x[3][0][1][2]);
    assert.throws(()=>expand(JSON.stringify(x)),/Invalid (body|form) IR/);
  }
  const bad=JSON.parse(lower(bool));
  bad[3][0][1][2][3][0][1]='$';
  assert.throws(()=>expand(JSON.stringify(bad)),/Invalid body IR/);
  const changed=JSON.parse(lower(rich));
  changed[3][0][1][2][3][0][3].reverse();
  expand(JSON.stringify(changed));
  assert.throws(()=>prepare(rich,JSON.stringify(changed)),/Invalid body IR/);
  console.log({malformedSource:edits.length+1,sourceMismatch:1});
});
