'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {run}=require('../../runelle/pure');
const forms=require('./form-ir');
const {lower,prepare,verify}=forms.grants;
const {cases,strongest,trait,pick,less,bind,base,twins,opposite,deep}=require('./form-grant-cases');
const rejects=(fn,code)=>assert.throws(fn,e=>e.detail?.code===code);
function oracle(source) {
  try { return {value:run(source)}; }
  catch (e) {
    if (!['Division','Overflow','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('static grant selections, source fuel and first fault',()=>{
  assert.equal(require('node:crypto').createHash('sha256').update(strongest).digest('hex'),
    '7700a736a8e436d5f2c273408e2e68f9fd1bfa81e01eddadb6da9aaf956191fa');
  let matches=0;
  for (const [source,want] of cases) {
    const wire=lower(source),exec=prepare(source,wire);
    const expected=typeof want==='string'?{fault:want}:{value:want};
    assert.deepEqual(oracle(source),expected);
    const {spent,...answer}=exec();
    assert.deepEqual(answer,expected);
    matches++;
    for (const action of [forms.lower,forms.selectors.lower,require('../pure').emitPure,
      s=>require('./linux-x64').compile(s,'linux-x64')]) rejects(()=>action(source),'UnsupportedTraits');
    assert.throws(()=>forms.selectors.verify(wire),/Invalid form IR/);
    if (source===deep) { assert.equal(spent,10000); continue; }
    const pos=source.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=source.slice(0,pos)+(source.startsWith('system')?'art':'fn')+
        ' pad(x:Bool,i:Int)->Bool{return x} return if repeat('+(9996-b)+',true,pad){'+
        source.slice(pos+6)+'}else{'+(typeof want==='boolean'?'false':'0')+'}';
      const ref=oracle(padded);
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:expected);
      assert.deepEqual(exec(b),{...ref,spent:Math.min(b,spent)});
      matches++;
    }
  }
  assert.deepEqual(prepare(strongest,lower(strongest))(),{value:250,spent:18});
  console.log({grantPrograms:cases.length,matches});
});
test('scope, duplicate and missing grants, nominal implementation and signature',()=>{
  const use='fn use()->Int{return pick<Int>(1,2)} ';
  for (const [s,code] of [
    ['program '+trait+pick+'return pick<Int>(1,2)','MissingImplementation'],
    ['program '+trait+less+pick+use+bind+'return use()','MissingImplementation'],
    [base+bind+'return 1','DuplicateImplementation'],
    [base+'fn alt(a:Int,b:Int)->Bool{return false} impl Order for Int=alt; return 1','DuplicateImplementation'],
    [base.replace('Int=less','Int=missing')+'return 1','UnknownImplementation'],
    [base.replace('Int=less','Int=pick')+'return 1','UnknownImplementation'],
    [base.replace('->Bool{return lt(x,y)}','->Int{return x}')+'return 1','ImplementationType'],
    [base+'return if true {true}else{pick<Bool>(false,true)}','MissingImplementation'],
    [twins.replace('impl Order for B=large;',''),'MissingImplementation'],
    [twins.replace('B=large','B=small'),'ImplementationType'],
    [twins.replace('pick<B>(B(3)','pick<B>(A(3)'),'Type'],
    [base.replace('before(a,b)','before(b,b)')+'return 1','GenericBody'],
    [base.replace('Order.before','Order.wrong')+'return 1','TraitMethod'],
    [base+'fn id<T>(x:T)->T{return x} return pick<Int>(1,2)','UnsupportedGrantProfile'],
    [base+'return 1','UnsupportedGrantProfile']
  ]) rejects(()=>lower(s),code);
});

test('independent concrete wire and grant verification',()=>{
  const param=i=>['param','Int',i,[]];
  const method=[['Int','Int'],'Bool',['lt','Bool',null,[param(0),param(1)]]];
  const condition=['call','Bool',0,[param(0),param(1)]];
  const instance=[['Int','Int'],'Int',['if','Int',null,[condition,param(0),param(1)]]];
  const entry=[[],'Int',['call','Int',1,[['const','Int',3,[]],['const','Int',1,[]]]]];
  const wire=JSON.stringify(['Grant1',[],[method,instance,entry],[[1,'pick',0,0,0]],[['Order','before','Int',0]]]);
  const source=base+'return pick<Int>(3,1)';
  assert.deepEqual(prepare(source,wire)(),{value:1,spent:11});
  const edits=[
    (i,g)=>g.pop(),(i,g)=>g.push(g[0]),(i,g)=>g[0][3]=1,(i,g)=>g[0][3]=-1,
    (i,g)=>g[0][2]='Bool',(i,g)=>g[0][1]='',(i,g)=>g[0].pop(),i=>i.pop(),
    i=>i.push(i[0]),i=>i[0][0]=0,i=>i[0][2]=1,i=>i[0][2]=-1,
    i=>i[0][3]=1,i=>i[0][4]=1,i=>i[0][3]=2,
    (i,g,b)=>b[0][3].reverse(),(i,g,b)=>b[0][3][0][2]=1,
    (i,g,b)=>b[1][2]=1,(i,g,b)=>b[0]=['const','Bool',1,[]],
    (i,g,b)=>b[0][2]=1
  ];
  for (const edit of edits) {
    const x=JSON.parse(wire);
    edit(x[3],x[4],x[2][1][2][3]);
    assert.throws(()=>verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const wrong=JSON.parse(lower(opposite));
  wrong[2][3][2][3][0][2]=0;
  assert.throws(()=>verify(JSON.stringify(wrong)),/Invalid form IR/);
  const swapped=JSON.parse(lower(opposite));
  [swapped[4][0][0],swapped[4][1][0]]=[swapped[4][1][0],swapped[4][0][0]];
  verify(JSON.stringify(swapped));
  assert.throws(()=>prepare(opposite,JSON.stringify(swapped)),/Invalid form IR/);
  console.log({malformedGrants:edits.length+1,sourceMismatch:1});
});
