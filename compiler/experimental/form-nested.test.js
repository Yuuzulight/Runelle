'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const forms=require('./form-ir');
const {lower,verify,prepare}=forms.nested;
const {layout,validate,decode}=require('./form-nested-layout');
const {cases,spell,pair,one,sibling,deep}=require('./form-nested-cases');

function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('nested model agrees with source including each tight budget',()=>{
  let comparisons=0;
  for (const [source,want] of cases) {
    const wire=lower(source),evaluate=prepare(source,wire);
    layout(source,wire);
    assert.throws(()=>forms.lower(source),e=>e.detail?.code==='UnsupportedFormProfile');
    assert.throws(()=>require('../pure').emitPure(source),e=>e.detail?.code==='UnsupportedData');
    const {spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    assert.deepEqual(answer,oracle(source));
    comparisons++;
    if (source===deep) {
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
  console.log({nestedPrograms:cases.length,comparisons});
});

test('nested bounds, nominal identity and source binding',()=>{
  for (const source of [one+'struct D(s:S) return D(S(A(1))).s.inner.x',
    one+'struct W(a:A,b:A,c:A,d:A,e:A) return 1']) {
    assert.equal(run(source),1);
    assert.throws(()=>lower(source),/Invalid form IR/);
  }
  assert.throws(()=>lower(pair.replace('P(x,y)','P(y,x)')),e=>e.detail?.code==='Type');
  assert.throws(()=>lower(one+'fn id<T>(x:T)->T{return x} return id<Int>(2)'),e=>e.detail?.code==='UnsupportedGenerics');
  for (const change of [
    ([,d])=>d.reverse(),([,d])=>d[2][1][0][1]='P',([,d])=>d[2][1][1][1]='A',
    ([,d])=>d[0][1][0][1]='Unknown',([,d])=>d[1][1].push(['z','Int']),
    ([,d])=>d[1][1][0][0]='y',([,d])=>d.push(['D',[['v','P']]]),
    ([,,f])=>f[0][2][3].reverse(),([,,f])=>f[0][2][3].pop(),
    ([,,f])=>f[1][2][2][1]=0,([,,f])=>f[1][2][2][1]=2,
    ([,,f])=>f[1][2][2][0]='A',([,,f])=>f[1][1]='A'
  ]) {
    const ir=JSON.parse(lower(pair));
    change(ir);
    assert.throws(()=>verify(JSON.stringify(ir)),/Invalid form IR/);
  }
  const swapped=lower(sibling.replace('.a.x','.b.x'));
  verify(swapped);
  assert.throws(()=>prepare(sibling,swapped),/Invalid form IR/);
  const evalSpell=prepare(spell,lower(spell));
  for (const n of [-1,1.5,10001]) assert.throws(()=>evalSpell(n),/Invalid form IR/);
});

test('independent nested offsets, widths, signature and owned state',()=>{
  const {plan,encode}=layout(pair,lower(pair));
  assert.deepEqual(JSON.parse(plan)[1][2],['P',[['a','A',0,8],['b','B',8,8]]]);
  for (const change of [
    ([,d])=>d[2][1][1][2]=4,([,d])=>d[2][1][0][2]=-4,([,d])=>d[2][1][1][3]=12,
    ([,d])=>d[2][1][0][1]='B',([,d])=>d[2][1].reverse(),
    ([,,f])=>f[0][0][0][1]=16,([,,f])=>f[1][1]='A'
  ]) {
    const bad=JSON.parse(plan);
    change(bad);
    assert.throws(()=>validate(pair,JSON.stringify(bad)),/Invalid nested layout/);
  }
  const a=['A',[-2147483648,true]],b=['B',[2147483647,false]],v=['P',[a,b]];
  const bytes=encode('P',v);
  assert.equal(Buffer.from(bytes).toString('hex'),'0000008001000000ffffff7f00000000');
  const decoded=decode(pair,'P','P',bytes);
  bytes.fill(0);
  assert.deepEqual(decoded,v);
  assert.throws(()=>decoded[1][0][1][1]=false,TypeError);
  for (const bad of [['P',[b,a]],['P',[a]],['P',[a,['B',[2147483648,false]]]],
    ['P',[a,['B',[0,1]]]],['A',[a,b]]]) assert.throws(()=>encode('P',bad),/Invalid nested layout/);
  const flat=encode('A',a);
  assert.throws(()=>decode(pair,'B','A',flat));
  for (const bad of [flat.slice(1),new Uint8Array(17),new Uint8Array(new SharedArrayBuffer(16))])
    assert.throws(()=>decode(pair,'A','A',bad));
  for (const at of [4,5,6,7,8,9,10,11,12,13,14,15]) {
    const bad=flat.slice(); bad[at]=2;
    assert.throws(()=>decode(pair,'A','A',bad),/Invalid nested layout/);
  }
});
