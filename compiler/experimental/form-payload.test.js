'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {payloads:{lower,verify,prepare},elements}=require('./form-ir');
const {layout,validate,decode}=require('./form-payload-layout');
const {cases,token,spell,twin,deep}=require('./form-payload-cases');

function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('token.runelle and scalar-root payloads at interpreter visit boundaries',()=>{
  let comparisons=0;
  for (const [s,want] of cases) {
    const w=lower(s),evaluate=prepare(s,w);
    layout(s,w);
    assert.equal(lower(s),w);
    assert.throws(()=>elements.lower(s),e=>e.detail?.code==='UnsupportedFormProfile');
    assert.throws(()=>require('../pure').emitPure(s),e=>e.detail?.code==='UnsupportedData');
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
        s.slice(start+6)+'}else{'+(JSON.parse(w)[2].at(-1)[1]==='Bool'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  console.log({payloadPrograms:cases.length,comparisons});
});

test('reject malformed tags, nominal substitution, stale bindings and excess depth',()=>{
  const edits=[
    x=>x[0]='Element1',x=>x[1].reverse(),x=>x[1][0][2]='enum',x=>x[1][1][2]='struct',
    x=>x[1][1][1][2][1]='Token',x=>x[1][0][1].push(['a','Int'],['b','Int']),
    x=>x[1][1][1].push(['X',null],['Y',null]),
    ...[-1,0,1,3,1.5,null,4294967295].map(tag=>(x,v)=>v[2]=tag),
    (x,v)=>v[3].pop(),(x,v)=>v[3].push(v[3][0]),(x,v)=>v[0]='construct',
    (x,v)=>v[3][0][0]='variant',(x,v)=>v[3][0][3].pop(),
    (x,v,m)=>m[2]='Span',(x,v,m)=>m[3].pop(),(x,v,m)=>m[3][1]=m[3][3],
    (x,v,m)=>m[3][3][2][0]='Token',(x,v,m)=>m[3][3][2][1]=2,
    (x,v,m)=>m[3][3][3][0][2]=2
  ];
  for (const edit of edits) {
    const x=JSON.parse(lower(token));
    edit(x,x[2][1][2][3][0],x[2][0][2]);
    assert.throws(()=>verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const swapped=JSON.parse(lower(twin));
  swapped[1][2][1][0][1]='B';
  assert.throws(()=>verify(JSON.stringify(swapped)),/Invalid form IR/);
  assert.throws(()=>lower(twin.replace('L(A(9))','L(B(9))')),e=>e.detail?.code==='Type');
  const changed=lower(token.replace('span.width','span.start'));
  verify(changed);
  assert.throws(()=>prepare(token,changed),/Invalid form IR/);
  for (const decl of ['struct P(a:Int,b:Int,c:Int,d:Int) enum E(V:P)',
    'struct S(n:Int) struct P(s:S) enum E(V:P)',
    'struct P(x:Int) enum E(V:P) enum F(Y:E)']) {
    const s='program '+decl+' return 1';
    assert.equal(run(s),1);
    assert.throws(()=>lower(s),/Invalid form IR/);
  }
  console.log({malformedPayloads:edits.length+1});
});

test('payload spans, type identity, immutable codec and padding',()=>{
  const {plan,encode}=layout(token,lower(token));
  assert.deepEqual(JSON.parse(plan)[1][1][1][2],['Word',2,'Span',4,8]);
  for (const edit of [
    ([,r])=>r[0][1][1][2]=0,([,r])=>r[1][1][2][1]=0,([,r])=>r[1][1][2][2]='Int',
    ([,r])=>r[1][1][2][3]=0,([,r])=>r[1][1][2][4]=16,([,r])=>r[1][1][2][4]=4,
    ([,,f])=>f[0][0][0][1]=32,([,,f])=>f[0][1]='Span'
  ]) {
    const changed=JSON.parse(plan); edit(changed);
    assert.throws(()=>validate(token,JSON.stringify(changed)),/Invalid payload layout/);
  }
  const v=['Span',[8,5]],b=encode('Token','Word',v);
  v[1][0]=0;
  assert.equal(Buffer.from(b).toString('hex'),'02000000080000000500000000000000');
  const snap=decode(token,'Token','Token',b);
  b.fill(0);
  assert.deepEqual(snap,['Token','Word',['Span',[8,5]]]);
  assert.throws(()=>snap[2][1][0]=1,TypeError);
  const pair=layout(twin,lower(twin));
  assert.throws(()=>pair.encode('E','L',['B',[9]]));
  for (const bad of [['Word'],['End',v],['Number',v],['Word',['Span',[1]]],
    ['Word',['Span',[true,1]]],['Word',['Span',[1,2147483648]]]])
    assert.throws(()=>encode('Token',...bad));
  for (const [args,size] of [[['End'],4],[['Number',-1],8],[['Word',v],12]]) {
    const bytes=encode('Token',...args);
    assert.deepEqual(decode(token,'Token','Token',bytes),['Token',...args]);
    for (let i=0;i<16;i++) {
      if (i>=4 && i<size) continue;
      const bad=bytes.slice(); bad[i]=255;
      assert.throws(()=>decode(token,'Token','Token',bad),/Invalid payload layout/);
    }
  }
  const full=layout(spell,lower(spell)).encode('Rune','Power',['Core',[-2147483648,true,2147483647]]);
  assert.equal(Buffer.from(full).toString('hex'),'020000000000008001000000ffffff7f');
  full[8]=2;
  assert.throws(()=>decode(spell,'Rune','Rune',full));
  assert.throws(()=>decode(token,'Token','Other',b));
  assert.throws(()=>decode(token,'Token','Token',b.slice(1)));
  assert.throws(()=>decode(token,'Token','Token',new Uint8Array(new SharedArrayBuffer(16))));
});
