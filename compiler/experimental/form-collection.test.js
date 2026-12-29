'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {collections:{lower,verify,prepare}}=require('./form-ir');
const {layout,validate,decode,collectionResult}=require('./form-collection-layout');
const {cases,offsets,filled,over,capacityFirst}=require('./form-collection-cases');

function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit','Capacity','Bounds','Storage'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('collection costs, selection, eager arguments and first faults against interpreter',()=>{
  let comparisons=0;
  for (const [s,want] of cases) {
    const w=lower(s),evaluate=prepare(s,w);
    layout(s,w);
    assert.equal(lower(s),w);
    assert.throws(()=>require('../pure').emitPure(s),e=>e.detail?.code==='UnsupportedCollection');
    const {spent,...answer}=evaluate();
    assert.deepEqual(answer,typeof want==='string'?{fault:want}:{value:want});
    assert.deepEqual(answer,oracle(s));
    comparisons++;
    const start=s.lastIndexOf('return');
    const budgets=spent>128?[spent-1,spent,spent+1]:Array.from({length:spent+2},(_,i)=>i);
    for (const b of budgets) {
      if (b>9996) continue;
      const padded=s.slice(0,start)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+s.slice(start+6)+'}else{'+(typeof want==='boolean'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
    assert.deepEqual(evaluate(spent-1),{fault:'Limit',spent:spent-1});
    assert.deepEqual(evaluate(),{...answer,spent});
    if ([filled,over,capacityFirst].includes(s)) console.log({spent,...answer});
  }
  console.log({collectionPrograms:cases.length,comparisons});
});

test('capacity, owner, receiver, index and element types are checked before evaluation',()=>{
  const edits=[
    x=>x[0]='Forms1',x=>x[1].push(x[1][0]),x=>x[1][0][1]='Offsets',
    ...[-1,0,1.5,4,null].map(cap=>x=>x[1][0][2]=cap),
    (x,at)=>at[2]='Other',(x,at)=>at[1]='Bool',(x,at)=>at[3].pop(),
    (x,at)=>at[3][1]=['const','Bool',1,[]],(x,at)=>at[3][0]=['const','Int',1,[]],
    (x,a,p)=>p[2]=3,(x,a,p)=>p[3][1]=['const','Bool',1,[]],
    (x,a,p)=>p[3][0]=['construct','Offsets',null,[]],
    (x,a,p)=>p[3][0]=['empty','Offsets',3,[]],(x,a,p)=>p[0]='map'
  ];
  for (const edit of edits) {
    const x=JSON.parse(lower(offsets));
    edit(x,x[2][0][2],x[2][2][2][3][0]);
    assert.throws(()=>verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const changed=lower(offsets.replace('Int,3','Int,2'));
  verify(changed);
  assert.throws(()=>prepare(offsets,changed),/Invalid form IR/);
  for (const [s,code] of [
    ['collection N(Int,0) return 0','Capacity'],
    ['collection N(Int,4) return N().size()','UnsupportedCollectionProfile'],
    ['collection N(Int,2) collection M(N,1) return 1','UnsupportedCollectionProfile'],
    ['collection N(Int,2) return N().at(true)','Type'],
    ['collection N(Int,2) collection M(Int,2) fn f(n:N)->Int{return n.size()} return f(M())','Type'],
    ['collection N(Int,2) fn f(n:Int,i:Int)->Bool{return true} return N().all(f)','UnsupportedCollectionProfile']
  ]) assert.throws(()=>lower('program '+s),e=>e.detail?.code===code);
  const example=require('node:fs').readFileSync(require('node:path').join(__dirname,
    '../../examples/iterators/sequential.runelle'),'utf8');
  assert.equal(run(example),false);
  assert.throws(()=>lower(example),e=>e.detail?.code==='UnsupportedCollectionProfile');
  const callbacks='program collection N(Int,3) fn p(x:Int,i:Int)->Bool{return true} '+
    'fn f(x:Int,i:Int)->Int{return x} fn g(a:Int,x:Int,i:Int)->Int{return a} return N().';
  for (const op of ['all(p)','any(p)','map(f).size()','filter(p).size()','fold(0,g)'])
    assert.throws(()=>lower(callbacks+op),e=>e.detail?.code==='UnsupportedCollectionProfile');
  const evaluate=prepare(offsets,lower(offsets));
  for (const b of [-1,1.5,10001]) assert.throws(()=>evaluate(b));
  console.log({malformedCollections:edits.length});
});

test('owned lanes, length and inactive padding, private result extension',()=>{
  const s='program collection A(Int,3) collection B(Int,3) collection F(Bool,2) return 1';
  const {plan,encode}=layout(s,lower(s));
  for (const edit of [
    ([,r])=>r[0][1][1]=4,([,r])=>r[0][1][2]=4,([,r])=>r[0][1][3][0]=0,
    ([,r])=>r[0][1][3][2]=16,([,r])=>r[0][1][3][1]=4,([,,f])=>f[0][1]='A'
  ]) {
    const bad=JSON.parse(plan); edit(bad);
    assert.throws(()=>validate(s,JSON.stringify(bad)),/Invalid collection layout/);
  }
  const b=encode('A',-2147483648,0,2147483647);
  assert.equal(Buffer.from(b).toString('hex'),'030000000000008000000000ffffff7f');
  assert.throws(()=>decode(s,'A','B',b));
  const value=decode(s,'A','A',b);
  b.fill(0);
  assert.deepEqual(value.items,[-2147483648,0,2147483647]);
  assert.throws(()=>value.items[1]=4,TypeError);
  for (const args of [['A',1,2,3,4],['A',2147483648],['F',1],['F',true,false,true]])
    assert.throws(()=>encode(...args));
  for (let i=0;i<16;i++) {
    const bad=encode('F',true);
    bad[i]=255;
    assert.throws(()=>decode(s,'F','F',bad));
  }
  for (const bad of [b.slice(1),new Uint8Array(new SharedArrayBuffer(16))])
    assert.throws(()=>decode(s,'A','A',bad));
  const out=Buffer.alloc(16);
  out.writeUInt32LE(2147483651); out.writeUInt32LE(3,8);
  assert.deepEqual(collectionResult(out,'Int',3),{fault:'Bounds',spent:3});
  assert.throws(()=>require('./form-layout').result(out,'Int',3));
  assert.throws(()=>collectionResult(out,'Int',2));
  out.writeUInt32LE(2147483654);
  assert.throws(()=>collectionResult(out,'Int',3));
});
