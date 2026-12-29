'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run,parse}=require('../../runelle/pure');
const {nestedMono,nested}=require('./form-ir');
const source=require('./form-source');
const {lower,expand,prepare}=source.composed;
const {composedLayout,validateComposed,decode}=require('./form-nested-layout');
const {cases,cast,twins,deep}=require('./form-composed-cases');

function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('source nested calls, grants and prefix budgets',()=>{
  let comparisons=0;
  for (const [s,want] of cases) {
    const w=lower(s),concrete=expand(w);
    assert.equal(w,lower(s));
    assert.equal(concrete,nestedMono.lower(s));
    composedLayout(s,concrete);
    const p=parse(s);
    const refusal=p.hasTraits?'UnsupportedTraits':p.hasGenerics?'UnsupportedGenerics':'UnsupportedData';
    assert.throws(()=>require('../pure').emitPure(s),e=>e.detail?.code===refusal);
    const evaluate=prepare(s,w);
    const {spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    assert.deepEqual(answer,oracle(s));
    comparisons++;
    if (s===deep) {
      assert.equal(spent,10000);
      assert.deepEqual(evaluate(9999),{fault:'Limit',spent:9999});
      continue;
    }
    const start=s.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=s.slice(0,start)+(s.startsWith('system')?'art':'fn')+
        ' pad(v:Bool,i:Int)->Bool{return v} return if repeat('+(9996-b)+',true,pad){'+
        s.slice(start+6)+'}else{0}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  console.log({composedPrograms:cases.length,comparisons});
});

test('opposite grants match an independent ordinary nested program',()=>{
  const ordinary=`program
struct Left(x:Int,ready:Bool) struct Right(x:Int,ready:Bool)
struct A(tag:Int,c:Left) struct B(tag:Int,c:Right)
fn high(a:A,b:A)->Bool{return lt(b.c.x,a.c.x)}
fn first(x:A,y:A)->A{return if high(x,y){x}else{y}}
fn low(a:B,b:B)->Bool{return lt(a.c.x,b.c.x)}
fn second(x:B,y:B)->B{return if low(x,y){x}else{y}}
return sub(first(A(11,Left(8,true)),A(12,Left(3,true))).tag,
           second(B(21,Right(8,true)),B(22,Right(3,true))).tag)`;
  const code=JSON.parse(expand(lower(twins)));
  assert.deepEqual(code.slice(1,3),JSON.parse(nested.lower(ordinary)).slice(1,3));
  assert.equal(run(ordinary),-11);
  const [, , , ,requests,grants]=JSON.parse(lower(cast));
  assert.deepEqual(requests,[[0,0,'Core',null],[1,0,'Bool',null],[2,0,'Spell',null],
    [3,1,'Spell',null],[5,2,'Spell',0]]);
  assert.deepEqual(grants,[['Stronger','compare','Spell',4]]);
});

test('nominal paths, malformed substitutions and noncanonical bindings',()=>{
  const edits=[
    x=>x[0]='SourceBody1',x=>x[1].reverse(),x=>x[1][2][1][1][1]='Right',
    x=>x[1][2][1].push(['third','Left']),x=>x[1].push(['Deep',[['child','B']]]),
    x=>x[4].reverse(),x=>x[4].pop(),x=>x[4][0][1]=2,x=>x[4][0][2]='B',
    x=>x[4][0][3]=1,x=>x[4][1][0]=1,x=>x[4]=Array(17).fill(x[4][0]),
    x=>x[5][0][3]=2,x=>x[5][0][2]='Left',x=>x[5].pop(),x=>x[5][1][1]='wrong',
    (x,f)=>f[2][0]='Right',(x,f)=>f[2][1]=2,(x,f)=>f[3][0][1]='Right',
    (x,f)=>f[3][0][2][0]='A',(x,f)=>f[3][0][2][1]=0,
    x=>x[2][4][1]='A',x=>x[2][4][2][3][0][3][0][2]=3
  ];
  for (const edit of edits) {
    const x=JSON.parse(lower(twins));
    edit(x,x[2][0][1][2][3][0]);
    assert.throws(()=>expand(JSON.stringify(x)),/Invalid (body|form) IR/);
  }
  const changed=lower(twins.replace('a.c.x,b.c.x','b.c.x,a.c.x'));
  expand(changed);
  assert.throws(()=>prepare(twins,changed),/Invalid body IR/);
  assert.throws(()=>source.lower(twins),e=>e.detail?.code==='UnsupportedFormProfile');
  for (const [s,reason] of [
    [twins.replace('impl Order for B=low;',''),'MissingImplementation'],
    [twins.replace('for B=low','for B=high'),'ImplementationType'],
    [twins.replace('B(21,Right','B(21,Left'),'Type'],
    [cast.replace('trait Stronger','form Extra(s:Spell) trait Stronger'),null]
  ]) assert.throws(()=>lower(s),e=>reason?e.detail?.code===reason:/Invalid form IR/.test(e.message));
  console.log({malformedComposed:edits.length});
});

test('nested child type, call argument and result slot validation',()=>{
  const {plan,encode}=composedLayout(twins,expand(lower(twins)));
  const edits=[
    ([,rows])=>rows[2][1][1][1]='Right',([,rows])=>rows[2][1][1][2]=0,
    ([,rows])=>rows[2][1][1][3]=4,([,,f])=>f[1][0][1][1]=32,
    ([,,f])=>f[1][0][0][0]='B',([,,f])=>f[1][1]='B',([,,f])=>f.at(-1)[1]='A'
  ];
  for (const edit of edits) {
    const x=JSON.parse(plan); edit(x);
    assert.throws(()=>validateComposed(twins,JSON.stringify(x)),/Invalid nested layout/);
  }
  const a=['A',[11,['Left',[8,true]]]],bytes=encode('A',a);
  assert.throws(()=>encode('A',['A',[11,['Right',[8,true]]]]));
  assert.throws(()=>decode(twins,'A','B',bytes));
  const snapshot=decode(twins,'A','A',bytes);
  bytes.fill(0);
  assert.deepEqual(snapshot,a);
  assert.throws(()=>snapshot[1][1][1][0]=2,TypeError);
});
