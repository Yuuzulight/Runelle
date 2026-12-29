'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run,parse}=require('../../runelle/pure');
const {taggedMono,payloads}=require('./form-ir');
const {tagged:{lower,expand,prepare}}=require('./form-source');
const {taggedLayout,validateTagged,decode}=require('./form-payload-layout');
const {cases,cast,twins,deep}=require('./form-tagged-cases');

function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('tagged source substitutions agree with parser instances and interpreter visits',()=>{
  let comparisons=0;
  for (const [s,want] of cases) {
    const w=lower(s),concrete=expand(w),evaluate=prepare(s,w);
    assert.equal(lower(s),w);
    assert.equal(concrete,taggedMono.lower(s));
    taggedLayout(s,concrete);
    const p=parse(s);
    const refusal=p.hasTraits?'UnsupportedTraits':p.hasGenerics?'UnsupportedGenerics':'UnsupportedData';
    assert.throws(()=>require('../pure').emitPure(s),e=>e.detail?.code===refusal);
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
  console.log({taggedPrograms:cases.length,comparisons});
});

test('two nominal sums and opposite grants agree with independent ordinary bodies',()=>{
  const plain=`program
struct A(x:Int) struct B(x:Int)
enum East(N,V:A) enum West(N,V:B)
fn high(a:East,b:East)->Bool{return match(a){N()->false,V(p)->match(b){N()->true,V(q)->lt(q.x,p.x)}}}
fn first(x:East,y:East)->East{return if high(x,y){x}else{y}}
fn low(a:West,b:West)->Bool{return match(a){N()->false,V(p)->match(b){N()->true,V(q)->lt(p.x,q.x)}}}
fn second(x:West,y:West)->West{return if low(x,y){x}else{y}}
return sub(match(first(East.V(A(8)),East.V(A(3)))){N()->0,V(p)->p.x},
match(second(West.V(B(8)),West.V(B(3)))){N()->0,V(p)->p.x})`;
  assert.deepEqual(JSON.parse(expand(lower(twins))).slice(1,3),JSON.parse(payloads.lower(plain)).slice(1,3));
  assert.deepEqual(prepare(twins,lower(twins))(),{value:run(plain),spent:49});
  const [,,,,requests,grants]=JSON.parse(lower(cast));
  assert.deepEqual(requests,[[0,0,'Rune',null],[1,0,'Bool',null],[2,0,'Core',null],
    [3,1,'Rune',null],[5,2,'Rune',0]]);
  assert.deepEqual(grants,[['Stronger','compare','Rune',4]]);
});

test('reject incorrect substitutions, captured match owners, tags, grants and bindings',()=>{
  const edits=[
    x=>x[0]='SourceNested1',x=>x[1][2][1][1][1]='B',x=>x[1][2][2]='struct',
    x=>x[1][0][1].push(['b','Bool'],['c','Int'],['d','Int']),
    x=>x[4].pop(),x=>x[4].reverse(),x=>x[4][0][1]=1,x=>x[4][0][2]='West',
    x=>x[4][0][3]=1,x=>x[4][1][0]=1,x=>x[4]=Array(17).fill(x[4][0]),
    x=>x[5][0][3]=1,x=>x[5][0][2]='A',x=>x[5].pop(),x=>x[5][0][1]='after',
    (x,m)=>m[2]='East',(x,m)=>m[3][2][2]='West',(x,m)=>m[3].pop(),
    (x,m)=>m[3][1]=['param','Bool',2,[]],
    (x,m,f)=>f[2][0]='B',(x,m,f)=>f[3][0][2]=4,(x,m,f)=>f[2][1]=1,
    ...[-1,0,2,1.5,null].map(tag=>(x,m,f,v)=>v[2]=tag),
    (x,m,f,v)=>v[3][0][1]='B',(x,m,f,v)=>v[3].pop()
  ];
  for (const edit of edits) {
    const x=JSON.parse(lower(twins)),m=x[2][0][1][2];
    edit(x,m,m[3][2][3][2][3][0],x[2][4][2][3][0][3][0][3][0]);
    assert.throws(()=>expand(JSON.stringify(x)),/Invalid (body|form) IR/);
  }
  const changed=lower(twins.replace('lt(p.x,q.x)','lt(q.x,p.x)'));
  expand(changed);
  assert.throws(()=>prepare(twins,changed),/Invalid body IR/);
  for (const [s,reason] of [
    [twins.replace('impl Order for West=low;',''),'MissingImplementation'],
    [twins.replace('for West=low','for West=high'),'ImplementationType'],
    [twins.replace('East.V(A(8))','East.V(B(8))'),'Type'],
    [twins.replace('pick<East>','pick<West>'),'Type']
  ]) assert.throws(()=>lower(s),e=>e.detail?.code===reason);
  console.log({malformedTagged:edits.length});
});

test('tagged layout verifies nominal signatures, payload spans and owned padding',()=>{
  const {plan,encode}=taggedLayout(twins,expand(lower(twins)));
  for (const edit of [
    ([,r])=>r[2][1][1][2]='B',([,r])=>r[2][1][1][1]=0,
    ([,r])=>r[2][1][1][3]=0,([,r])=>r[2][1][1][4]=16,
    ([,,f])=>f[1][0][1][1]=32,([,,f])=>f[1][0][1][0]='West',
    ([,,f])=>f[1][1]='West',([,,f])=>f.at(-1)[1]='East'
  ]) {
    const x=JSON.parse(plan); edit(x);
    assert.throws(()=>validateTagged(twins,JSON.stringify(x)),/Invalid payload layout/);
  }
  const a=['A',[8]],bytes=encode('East','V',a);
  a[1][0]=0;
  assert.equal(Buffer.from(bytes).toString('hex'),'01000000080000000000000000000000');
  assert.throws(()=>encode('East','V',['B',[8]]));
  assert.throws(()=>decode(twins,'East','West',bytes));
  const snapshot=decode(twins,'East','East',bytes);
  for (const i of [0,1,2,3,8,9,10,11,12,13,14,15]) {
    const bad=bytes.slice(); bad[i]=255;
    assert.throws(()=>decode(twins,'East','East',bad));
  }
  bytes.fill(0);
  assert.deepEqual(snapshot,['East','V',['A',[8]]]);
  assert.throws(()=>snapshot[2][1][0]=1,TypeError);
});
