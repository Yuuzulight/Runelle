'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {run}=require('../../runelle/pure');
const forms=require('./form-ir');
const {lower,prepare,verify}=forms.selectors;
const {choose,pick,mixed,same,main,data,deep,cases}=require('./form-choose-cases');
const rejects=(fn,code)=>assert.throws(fn,e=>e.detail?.code===code);
function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}
test('closed selector instances and interpreter fuel boundaries',()=>{
  assert.equal(require('node:crypto').createHash('sha256').update(choose).digest('hex'),
    '05aa4b64b1bba617cee1f54727a5370ba5bfd3b1f3ff35be6ea63632082795d7');
  let matches=0;
  for (const [source,want] of cases) {
    const wire=lower(source),exec=prepare(source,wire);
    const expected=typeof want==='string'?{fault:want}:{value:want};
    assert.deepEqual(oracle(source),expected);
    const {spent,...out}=exec();
    assert.deepEqual(out,expected);
    matches++;
    rejects(()=>forms.lower(source),'UnsupportedGenerics');
    rejects(()=>require('../pure').emitPure(source),'UnsupportedGenerics');
    rejects(()=>require('./linux-x64').compile(source,'linux-x64'),'UnsupportedGenerics');
    assert.throws(()=>forms.verify(wire),/Invalid form IR/);
    if (source===deep) { assert.equal(spent,10000); continue; }
    const i=source.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=source.slice(0,i)+(source.startsWith('system')?'art':'fn')+
        ' pad(x:Bool,i:Int)->Bool{return x} return if repeat('+(9996-b)+',true,pad){'+
        source.slice(i+6)+'}else{'+(typeof want==='boolean'?'false':'0')+'}';
      const answer=oracle(padded);
      assert.deepEqual(answer,b<spent?{fault:'Limit'}:expected);
      assert.deepEqual(exec(b),{...answer,spent:Math.min(b,spent)});
      matches++;
    }
  }
  assert.deepEqual(prepare(choose,lower(choose))(),{value:250,spent:12});
  assert.deepEqual(JSON.parse(lower(mixed))[3],[
    [0,'pick','A',1],[1,'pick','Int',1],[2,'pick','Bool',1],[3,'pick','B',1],[5,'other','B',2]]);
  assert.equal(JSON.parse(lower(main('pick<Int>(true,1,pick<Int>(true,2,3))')))[3].length,1);
  console.log({selectorPrograms:cases.length,matches});
});

test('source scope, unsupported declarations and specialization limits',()=>{
  const names=Array.from({length:16},(_,i)=>'S'+i);
  const tooMany='program '+names.map(n=>'struct '+n+'(x:Int) ').join('')+pick+
    names.map((n,i)=>'fn f'+i+'()->Int{return pick<'+n+'>(true,'+n+'(1),'+n+'(2)).x} ').join('')+
    'return pick<Int>(true,1,2)';
  for (const [source,code] of [
    [tooMany,'InstantiationLimit'],[main('pick(true,1,2)'),'GenericArgument'],
    [main('pick<Int,Bool>(false,1,2)'),'GenericArity'],
    [main('pick<Bool>(false,1,true)'),'Type'],
    [data+pick+'return pick<A>(true,A(1),B(1)).v','Type'],
    ['program fn f()->Int{return pick<Int>(true,1,2)} '+pick+'return f()','NotGeneric'],
    ['program '+pick.replace('{x}', '{pick<U>(c,x,y)}')+'return 1','GenericBody'],
    ['program '+pick.replace('{x}','{y}')+'return 1','GenericBody'],
    ['program '+pick+'fn id<T>(x:T)->T{return x} return pick<Int>(true,1,2)','UnsupportedSelector'],
    ['program '+pick+'return 1','UnsupportedSelector'],
    ['program trait Compare {fn less(Self,Self)->Bool} '+pick+'return pick<Int>(true,1,2)','UnsupportedTraits'],
    ['program strings '+pick+'return pick<Int>(true,1,2)','UnsupportedFormProfile'],
    ['program enum E(A) '+pick+'return pick<Int>(true,1,2)','UnsupportedFormProfile'],
    ['program input Bytes '+pick+'return pick<Int>(true,1,2)','UnsupportedFormProfile']
  ]) rejects(()=>lower(source),code);
});

test('independent Bool selector wire, malformed type, scope and body controls',()=>{
  const param=i=>['param','Bool',i,[]];
  const fn=[['Bool','Bool','Bool'],'Bool',['if','Bool',null,[param(0),param(1),param(2)]]];
  const call=['call','Bool',0,[1,0,1].map(k=>['const','Bool',k,[]])];
  const good=JSON.stringify(['Choose1',[],[fn,[[],'Bool',call]],[[0,'pick','Bool',1]]]);
  const source=main('pick<Bool>(true,false,true)');
  assert.deepEqual(prepare(source,good)(),{value:false,spent:7});
  const edits=[
    (f,c,m)=>m.pop(),(f,c,m)=>m.push(m[0]),(f,c,m)=>m[0][0]=1,
    (f,c,m)=>m[0][1]='',(f,c,m)=>m[0][2]='Int',(f,c,m)=>m[0][3]=2,
    (f,c,m)=>m[0].push(0),f=>f[2][3][0][2]=1,f=>f[2][3][1][2]=0,
    f=>f[2][3][2][2]=1,f=>f[0][0]='Int',f=>f[2]=param(2),
    f=>f[2][3][1]=['const','Bool',1,[]],(f,c)=>c[2]=1,(f,c)=>c[3].pop(),
    (f,c,m,ir)=>ir[2][1][2]=['const','Bool',0,[]]
  ];
  for (const edit of edits) {
    const ir=JSON.parse(good);
    edit(ir[2][0],ir[2][1][2],ir[3],ir);
    assert.throws(()=>verify(JSON.stringify(ir)),/Invalid form IR/);
  }
  const swapped=JSON.parse(lower(same));
  const args=swapped[2].at(-1)[2][3];
  args.reverse();
  const changed=JSON.stringify(swapped);
  verify(changed);
  assert.throws(()=>prepare(same,changed),/Invalid form IR/);
  const crossed=JSON.parse(lower(mixed));
  crossed[2][4][2][2]=3;
  assert.throws(()=>verify(JSON.stringify(crossed)),/Invalid form IR/);
  console.log({malformedSelectors:edits.length+1,sourceMismatch:1});
});
