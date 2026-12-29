'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {run}=require('../../runelle/pure');
const {mono}=require('./form-ir');
const {lower,expand,prepare}=require('./form-body');
const {cases,pair,plain}=require('./form-body-cases');

function oracle(source) {
  try { return {value:run(source)}; }
  catch (e) {
    if (!['Division','Overflow','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('one symbolic body, two opposite grants and exact interpreter visits',()=>{
  let comparisons=0;
  for (const [source,want] of cases) {
    const wire=lower(source);
    const [, ,functions,,,types]=JSON.parse(wire);
    assert.deepEqual(types,['A','B']);
    assert.deepEqual(functions.slice(-3,-1),[null,null]);
    assert.equal(expand(wire),mono.lower(source));
    const execute=prepare(source,wire);
    const {spent,...answer}=execute();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    assert.deepEqual(answer,oracle(source));
    comparisons++;
    const start=source.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=source.slice(0,start)+'fn pad(v:Bool,i:Int)->Bool{return v} '+
        'return if repeat('+(9996-b)+',true,pad){'+source.slice(start+6)+'}else{'+(typeof want==='boolean'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(execute(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  const expanded=JSON.parse(expand(lower(pair)))[2];
  function calls([op,,key,args]) {
    return [...(op==='call'?[key]:[]),...args.flatMap(calls)];
  }
  assert.deepEqual(calls(expanded[5][2]),[4,1]);
  assert.deepEqual(calls(expanded[6][2]),[4,3]);
  assert.deepEqual(prepare(pair,lower(pair))(),{value:6,spent:75});
  console.log({bodyPrograms:cases.length,comparisons});
});

function many(n,extra=false) {
  const names=Array.from({length:n},(_,i)=>'S'+i);
  return 'program '+names.map(t=>'struct '+t+'(x:Int) ').join('')+
    (extra?'fn pass<T>(x:T)->T{return x} ':'')+
    names.map((t,i)=>'fn f'+i+'(a:'+t+')->Int{return mul(a.x,a.x)} ').join('')+
    'return '+(extra?'pass<Int>(9)':'f0(S0(3))');
}
test('independent template, nominal substitution and shared limits',()=>{
  const read=['field','Int',['$',0],[['param','$',0,[]]]];
  const template=[['$'],'Int',['mul','Int',null,[read,read]]];
  const source=many(16);
  const hand=JSON.stringify(['Body1',Array.from({length:16},(_,i)=>['S'+i,[['x','Int']]]),
    [...Array(16).fill(null),[[],'Int',['call','Int',0,[['construct','S0',null,[['const','Int',3,[]]]]]]]],
    [[],[],[],[]],template,Array.from({length:16},(_,i)=>'S'+i)]);
  assert.equal(lower(source,16),hand);
  assert.deepEqual(JSON.parse(lower(plain))[4],template);
  assert.deepEqual(prepare(source,hand)(),{value:9,spent:8});
  assert.equal(expand(lower(many(15,true),15)),mono.lower(many(15,true)));
  assert.throws(()=>lower(many(16,true),16),/Invalid body IR/);
  for (const n of [0,1,1.5,17]) assert.throws(()=>lower(source,n),/Invalid body IR/);
  assert.throws(()=>lower(plain.replace('mul(b.x,b.x)','add(b.x,b.x)')),/Invalid body IR/);
  assert.throws(()=>lower(plain.replace('B(x:Int)','B(y:Int)').replaceAll('b.x','b.y')),/Invalid body IR/);
  assert.throws(()=>lower('program fn square<T>(a:T)->T{return mul(a,a)} return 0'),
    e=>e.detail?.code==='GenericBody');
});

test('malformed generic wire, dependencies, recursion and source binding',()=>{
  const wire=lower(pair);
  const edits=[
    x=>x[0]='Mono1',x=>x.pop(),x=>x[5].pop(),x=>x[5][1]='A',x=>x[5][0]='Missing',
    x=>x[2][5]=x[2][0],x=>x[4][0][0]='Int',x=>x[4][1]='B',x=>x[4][2][1]='Bool',
    x=>x[4][2][3][0][2][1]=2,x=>x[4][2][3][0][2][0]='A',
    x=>x[4][2][3][2][2]=2,x=>x[4][2][3].pop(),x=>x[4][2][0]='read',
    (x,helper)=>helper[2]=5,(x,helper)=>helper[2]=6,(x,helper)=>helper[2]=1,
    (x,helper)=>helper[2]=0,(x,h,g)=>g[2]=['apply','missing'],
    (x,h,g)=>g[2]=['apply','best','A'],(x,h,g)=>g[2]=1,
    x=>x[3][3][1][3]=0,x=>x[3][2].pop(),x=>x[3][2][1][0]=1,
    x=>x[1][1][1][0][1]='Bool'
  ];
  for (const edit of edits) {
    const x=JSON.parse(wire),helper=x[4][2][3][1][3][0];
    edit(x,helper,helper[3][0][3][0]);
    assert.throws(()=>expand(JSON.stringify(x)),/Invalid (body|form) IR/);
  }
  for (const bad of [null,'[',wire+' ','['.repeat(137),' '.repeat(65537)])
    assert.throws(()=>expand(bad),/Invalid body IR/);
  const changed=JSON.parse(wire);
  changed[4][2][3][2][2]=0;
  const alternative=JSON.stringify(changed);
  expand(alternative);
  assert.throws(()=>prepare(pair,alternative),/Invalid form IR/);
  console.log({malformedBodies:edits.length+5,sourceMismatch:1});
});
