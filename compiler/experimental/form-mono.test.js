'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {parse,run}=require('../../runelle/pure');
const forms=require('./form-ir');
const {lower,verify,prepare}=forms.mono;
const {cases,mixed,twins,identity,deep,many,incantation,choose,strongest}=require('./form-mono-cases');
const rejects=(action,code)=>assert.throws(action,e=>e.detail?.code===code);
function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Division','Overflow','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}

test('one closed program across all parser-supported template shapes',()=>{
  for (const [source,digest] of [
    [incantation,'14156eb5cf402d5d37d2a4209a996297c786f527e1375b7c27abcc63345d136d'],
    [choose,'05aa4b64b1bba617cee1f54727a5370ba5bfd3b1f3ff35be6ea63632082795d7'],
    [strongest,'7700a736a8e436d5f2c273408e2e68f9fd1bfa81e01eddadb6da9aaf956191fa']
  ]) assert.equal(createHash('sha256').update(source).digest('hex'),digest);
  let matches=0;
  for (const [source,want] of cases) {
    const wire=lower(source),evaluate=prepare(source,wire);
    const expected=typeof want==='string'?{fault:want}:{value:want};
    assert.deepEqual(oracle(source),expected);
    const {spent,...actual}=evaluate();
    assert.deepEqual(actual,expected);
    matches++;
    const p=parse(source);
    const refusal=p.hasTraits?'UnsupportedTraits':p.hasGenerics?'UnsupportedGenerics':'UnsupportedData';
    rejects(()=>require('../pure').emitPure(source),refusal);
    rejects(()=>require('./linux-x64').compile(source,'linux-x64'),refusal);
    for (const prior of [forms,forms.selectors,forms.grants])
      assert.throws(()=>prior.verify(wire),/Invalid form IR/);
    if (source===deep) { assert.equal(spent,10000); continue; }
    const cut=source.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      // Prefix spends 4+n interpreter visits, leaving b for the actual root.
      const padded=source.slice(0,cut)+(source.startsWith('system')?'art':'fn')+
        ' pad(x:Bool,i:Int)->Bool{return x} return if repeat('+(9996-b)+',true,pad){'+
        source.slice(cut+6)+'}else{'+(typeof want==='boolean'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:expected);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      matches++;
    }
  }
  console.log({monoPrograms:cases.length,matches});
});

test('independent instance and type checks, cache identity, source limits',()=>{
  const wire=lower(mixed);
  assert.deepEqual(JSON.parse(wire)[3],[
    [[0,'keep','Int'],[1,'keep','Bool']],[[2,'select','Int',1]],
    [[4,'pick',0,0,0]],[['Order','before','Int',3]]]);
  assert.equal(lower(mixed),wire);
  assert.deepEqual(JSON.parse(lower(twins))[3][0],[[0,'keep','A'],[1,'keep','B']]);
  assert.equal(JSON.parse(lower(many(14)))[3][0].length,14);
  rejects(()=>lower(many(15)),'InstantiationLimit');
  rejects(()=>lower('program fn self<T>(x:T)->T{return self<T>(x)} return 1'),'GenericBody');
  rejects(()=>lower('program fn f<T>(x:T)->T{return add(x,1)} return 1'),'GenericBody');
  rejects(()=>lower('program '+identity+'return keep<Int>(true)'),'Type');
  rejects(()=>lower(twins.replace('keep<A>(x)','keep<A>(y)')),'Type');
  rejects(()=>lower(mixed.replace('impl Order for Int=less;','')),'MissingImplementation');
  rejects(()=>lower(mixed.replace('impl Order for Int=less;','impl Order for Int=keep;')),'ImplementationType');
  rejects(()=>lower('program input Bytes '+identity+'return keep<Int>(1)'),'UnsupportedFormProfile');
  rejects(()=>lower('program '+identity+'fn step(x:Int,i:Int)->Int{return x} return repeat(1,keep<Int>(2),step)'),
    'UnsupportedFormProfile');
  rejects(()=>forms.grants.lower(mixed),'UnsupportedGrantProfile');
  rejects(()=>forms.selectors.lower('program '+identity+'return keep<Int>(1)'),'UnsupportedSelector');
});

test('hand-built identity and malformed closure records',()=>{
  const hand=JSON.stringify(['Mono1',[],[
    [['Int'],'Int',['param','Int',0,[]]],
    [[],'Int',['call','Int',0,[['const','Int',9,[]]]]]
  ],[[[0,'keep','Int']],[],[],[]]]);
  const s='program '+identity+'return keep<Int>(9)';
  assert.deepEqual(prepare(s,hand)(),{value:9,spent:3});
  const edits=[
    (f,t)=>t.pop(),(f,t)=>t[0]=null,(f,t)=>t[0].push(t[0][0]),
    (f,t)=>t[0][0][0]=-1,(f,t)=>t[0][0][0]=2,(f,t)=>t[0][0][2]='Bool',
    (f,t)=>t[0][1][1]='select',(f,t)=>t[0][1][1]='pick',
    (f,t)=>t[0].reverse(),(f,t)=>t[0][0].push(1),
    (f,t)=>t[1][0][3]=2,(f,t)=>t[2][0][3]=1,(f,t)=>t[3][0][3]=2,
    (f,t)=>t[2].pop(),(f,t)=>t[3].pop(),
    f=>f[0][2]=['const','Int',2,[]],
    f=>f[0][2]=['call','Int',0,[['param','Int',0,[]]]],
    f=>f[3][2][3][0][2]=1,
    f=>f[4][2][3][0][2]=5,
    f=>f[1][2][2]=1
  ];
  for (const edit of edits) {
    const x=JSON.parse(lower(mixed));
    edit(x[2],x[3]);
    assert.throws(()=>verify(JSON.stringify(x)),/Invalid form IR/);
  }
  // An unlabelled helper is legal concrete IR. Rebinding to source must
  // reject missing metadata and well-typed substitutions.
  for (const edit of [x=>x[3][0].pop(),x=>x[3][0][0][1]='other',x=>x[2][1][2][3][0][2]=7]) {
    const x=JSON.parse(hand); edit(x);
    const changed=JSON.stringify(x);
    verify(changed);
    assert.throws(()=>prepare(s,changed),/Invalid form IR/);
  }
  console.log({malformedMono:edits.length,sourceMismatch:3});
});

test('mixed closure equals separately authored concrete functions',()=>{
  const concrete='program fn pass(n:Int)->Int{return n} fn flag(c:Bool)->Bool{return c} '+
    'fn either(c:Bool,a:Int,b:Int)->Int{return if c {a} else {b}} '+
    'fn lower(x:Int,y:Int)->Bool{return lt(pass(x),either(true,y,0))} '+
    'fn first(a:Int,b:Int)->Int{return if lower(a,b){a}else{b}} '+
    'fn reduce(a:Int,b:Int)->Int{return pass(first(a,b))} '+
    'return either(flag(false),reduce(8,4),add(reduce(3,5),pass(6)))';
  assert.deepEqual(JSON.parse(lower(mixed))[2],require('../scalar').lower(concrete));
  assert.equal(run(concrete),9);
  const renamed=mixed.replaceAll('keep','forward').replaceAll('pick','compareTwo').replaceAll('select','oneOf');
  assert.deepEqual(JSON.parse(lower(renamed))[2],JSON.parse(lower(mixed))[2]);
  assert.throws(()=>prepare(mixed,lower(renamed)),/Invalid form IR/);
});
