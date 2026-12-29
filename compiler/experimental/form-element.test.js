'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {elements:{lower,verify,prepare}}=require('./form-ir');
const {layout,validate,decode}=require('./form-element-layout');
const {cases,spell,twin,deep}=require('./form-element-cases');

function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('element constructors, lexical payloads and tight interpreter budgets',()=>{
  let comparisons=0;
  for (const [s,want] of cases) {
    const w=lower(s),evaluate=prepare(s,w);
    layout(s,w);
    assert.equal(lower(s),w);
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
        s.slice(start+6)+'}else{'+(typeof want==='boolean'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  console.log({elementPrograms:cases.length,comparisons});
});

test('element shape, owner, tag, arity, scope and exhaustive arms',()=>{
  const canonical=spell.replace('Ready(b)->if b {1}else{0},Power(n)->mul(n,10),Empty()->div(1,0)',
    'Empty()->div(1,0),Power(n)->mul(n,10),Ready(b)->if b {1}else{0}');
  assert.equal(lower(spell),lower(canonical));
  const edits=[
    x=>x[0]='Nested1',x=>x[1][0][1][0][0]='Ready',x=>x[1][0][1][1][1]='Rune',
    x=>x[1][0][1].push(['X',null],['Y',null]),x=>x[1][0][1].reverse(),
    ...[-1,0,2,3,1.5,null,4294967295].map(tag=>(x,v)=>v[2]=tag),
    (x,v)=>v[3].pop(),(x,v)=>v[3].push(v[3][0]),(x,v)=>v[0]='construct',
    (x,v,m)=>m[2]='Other',(x,v,m)=>m[3].pop(),(x,v,m)=>m[3].push(m[3][1]),
    (x,v,m)=>m[3][1]=['param','Int',1,[]],(x,v,m)=>m[3][2][3][0][2]=2,
    (x,v,m)=>m[3][3][3][0][1]='Int',(x,v,m)=>m[3][0]=['field','Rune',['Rune',0],[]],
    (x,v,m)=>m[3][2]=m[3][3]
  ];
  for (const edit of edits) {
    const x=JSON.parse(lower(spell));
    edit(x,x[2][1][2][3][0],x[2][0][2]);
    assert.throws(()=>verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const bad=JSON.parse(lower(twin));
  bad[2][1][2][3][0][1]='B';
  assert.throws(()=>verify(JSON.stringify(bad)),/Invalid form IR/);
  const legal=lower(spell.replace('25','26'));
  verify(legal);
  assert.throws(()=>prepare(spell,legal),/Invalid form IR/);
  for (const [s,code] of [
    [spell.replace(',Empty()->div(1,0)',''),'NonExhaustive'],
    [spell.replace('Ready(b)','Ready(x)'),'Duplicate'],
    [spell.replace('Power(25)','Power(false)'),'Type'],
    ['program enum E(A) enum F(B:E) return 0','UnsupportedFormProfile']
  ]) assert.throws(()=>lower(s),e=>e.detail?.code===code);
  const token=require('node:fs').readFileSync(require('node:path').join(__dirname,'../../token.runelle'),'utf8');
  assert.equal(run(token),5);
  assert.throws(()=>lower(token),e=>e.detail?.code==='UnsupportedFormProfile');
  assert.throws(()=>lower('program enum E(A,B,C,D,F) return 0'),/Invalid form IR/);
  console.log({malformedElements:edits.length+1});
});

test('element slot byte ownership, canonical payload, tag and padding',()=>{
  const {plan,encode}=layout(spell,lower(spell));
  assert.deepEqual(JSON.parse(plan)[1][0],['Rune',[
    ['Empty',0,null,null],['Power',1,'Int',4],['Ready',2,'Bool',4]]]);
  for (const edit of [
    ([,r])=>r[0][1][0][1]=1,([,r])=>r[0][1][1][3]=0,([,r])=>r[0][1][1][3]=16,
    ([,r])=>r[0][1][2][2]='Int',([,,f])=>f[0][0][0][1]=32,([,,f])=>f[0][1]='Rune'
  ]) {
    const changed=JSON.parse(plan); edit(changed);
    assert.throws(()=>validate(spell,JSON.stringify(changed)),/Invalid element layout/);
  }
  const bytes=encode('Rune','Power',-2147483648);
  assert.equal(Buffer.from(bytes).toString('hex'),'01000000000000800000000000000000');
  const snapshot=decode(spell,'Rune','Rune',bytes);
  bytes.fill(0);
  assert.deepEqual(snapshot,['Rune','Power',-2147483648]);
  assert(Object.isFrozen(snapshot));
  for (const args of [['Empty',1],['Power'],['Power',2147483648],['Ready',1],['Unknown']])
    assert.throws(()=>encode('Rune',...args),/Invalid element layout/);
  for (const args of [['Empty'],['Power',0],['Ready',true]]) {
    const b=encode('Rune',...args);
    assert.deepEqual(decode(spell,'Rune','Rune',b),['Rune',...args]);
    for (let i=0;i<16;i++) {
      if (args[0]==='Power' && i>=4 && i<8) continue;
      const bad=b.slice(); bad[i]=255;
      assert.throws(()=>decode(spell,'Rune','Rune',bad),/Invalid element layout/);
    }
  }
  assert.throws(()=>decode(twin,'A','B',bytes));
  assert.throws(()=>decode(spell,'Rune','Rune',bytes.slice(1)));
  assert.throws(()=>decode(spell,'Rune','Rune',new Uint8Array(new SharedArrayBuffer(16))));
});
