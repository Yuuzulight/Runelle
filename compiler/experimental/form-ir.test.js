'use strict';
const assert=require('node:assert/strict');
const {test,after}=require('node:test');
const {run}=require('../../runelle/pure');
const {lower,verify,prepare}=require('./form-ir');
const {compile}=require('./linux-x64');
const {emitPure}=require('../pure');
const {createHash}=require('node:crypto');

// Exact examples/system files from Runelle #150, 8599fe06dd256b8a1c2a31b0045cec81ea879a38.
const incantation=`system
form Incantation(tier:Int, mana:Int, duration:Int)

art cast(spell:Incantation)->Int {
  return mul(spell.tier, 10)
}

return cast(generate Incantation(25, 100, 50))
`;
const choose=`system
form Catalyst(potency:Int, stability:Int)

art choose<T>(second:Bool, a:T, b:T)->T {
  return if second { b } else { a }
}

return choose<Catalyst>(true, generate Catalyst(120, 80), generate Catalyst(250, 60)).potency
`;
const strongest=`system
form Catalyst(potency:Int, stability:Int)
trait Stronger { art compare(Self, Self)->Bool }

art higher(a:Int, b:Int)->Bool {
  return lt(b, a)
}
art morePotent(a:Catalyst, b:Catalyst)->Bool {
  return lt(b.potency, a.potency)
}

grant Stronger for Int = higher;
grant Stronger for Catalyst = morePotent;

art strongest<T:Stronger>(a:T, b:T)->T {
  return if Stronger.compare(a, b) { a } else { b }
}

return strongest<Catalyst>(generate Catalyst(120, 80), generate Catalyst(250, 60)).potency
`;
const catalyst='system form Catalyst(potency:Int, stability:Int) ';
const typedChoose=catalyst+
  'art pick(second:Bool,a:Catalyst,b:Catalyst)->Catalyst{return if second {b} else {a}} '+
  'return pick(true,generate Catalyst(120,80),generate Catalyst(250,60)).potency';
const typedStrongest=catalyst+
  'art higher(a:Catalyst,b:Catalyst)->Catalyst{return if lt(b.potency,a.potency){a}else{b}} '+
  'return higher(generate Catalyst(120,80),generate Catalyst(250,60)).potency';
const inline=catalyst+'return generate Catalyst(250,60).potency';
const plain='program struct S(x:Int,b:Bool) ';
const div='div(1,0)',overflow='add(2147483647,1)';
const rejects=(action,code)=>assert.throws(action,e=>e.detail?.code===code);
function oracle(s) {
  try { return {value:run(s)}; }
  catch (e) { if (!e.detail) throw e; return {fault:e.detail.code}; }
}

// Consume exactly 4+n visits in the ordinary interpreter before entering
// the original root: if, repeat, count, seed, then n parameter reads.
function padded(s,budget,bool) {
  const pos=s.lastIndexOf('return');
  return s.slice(0,pos)+(s.startsWith('system')?'art':'fn')+
    ' pad(x:Bool,i:Int)->Bool{return x} return if repeat('+(9996-budget)+',true,pad) {'+
    s.slice(pos+6)+'} else {'+(bool?'false':'0')+'}';
}
let comparisons=0;
function compare(s,expected,bool=false) {
  const wire=lower(s),execute=prepare(s,wire);
  assert.deepEqual(oracle(s),expected);
  const {spent,...out}=execute();
  assert.deepEqual(out,expected);
  assert(spent>0 && spent<=10000);
  comparisons++;
  for (let b=0;b<=spent+1;b++) {
    const answer=oracle(padded(s,b,bool||typeof expected.value==='boolean'));
    assert.deepEqual(answer,b<spent?{fault:'Limit'}:expected);
    assert.deepEqual(execute(b),{...answer,spent:Math.min(b,spent)});
    comparisons++;
  }
  assert.deepEqual(execute(),{...out,spent});
}
test('real spell sources, concrete controls and unchanged scalar rejection',()=>{
  for (const [source,hash] of [
    [incantation,'14156eb5cf402d5d37d2a4209a996297c786f527e1375b7c27abcc63345d136d'],
    [choose,'05aa4b64b1bba617cee1f54727a5370ba5bfd3b1f3ff35be6ea63632082795d7'],
    [strongest,'7700a736a8e436d5f2c273408e2e68f9fd1bfa81e01eddadb6da9aaf956191fa']
  ]) {
    assert.equal(createHash('sha256').update(source).digest('hex'),hash);
    assert.equal(run(source),250);
  }
  for (const [s,code] of [[choose,'UnsupportedGenerics'],[strongest,'UnsupportedTraits']]) {
    rejects(()=>lower(s),code);
    rejects(()=>compile(s,'linux-x64'),code);
  }
  for (const s of [incantation,incantation.split('art cast')[0]+
    'return mul(generate Incantation(25,100,50).tier,10)',typedChoose,typedStrongest,inline]) {
    compare(s,{value:250});
    rejects(()=>compile(s,'linux-x64'),'UnsupportedData');
    rejects(()=>emitPure(s),'UnsupportedData');
    assert.throws(()=>require('../scalar').verify(JSON.parse(lower(s))),/Invalid scalar IR/);
  }
});
test('strict fields, ordered arguments, selected branches and signed faults',()=>{
  const pair='program struct A(x:Int,y:Int) fn take(a:A,b:A)->Int{return a.x} return ';
  const cases=[
    [plain+'return not(S(-2147483648,false).b)',{value:true}],
    [plain+'return S(div(-7,2),true).x',{value:-3}],
    [plain+'return S(div(-2147483648,-1),true).x',{fault:'Overflow'}],
    [plain+'return S(sub(-2147483648,1),false).b',{fault:'Overflow'},true],
    [plain+'return if S(0,false).b {'+div+'} else {2147483647}',{value:2147483647}],
    [plain+'return S(mul(-2147483648,-2147483648),true).x',{fault:'Overflow'}],
    [pair+'take(A(1,'+div+'),A('+overflow+',0))',{fault:'Division'}],
    [pair+'take(A('+overflow+','+div+'),A(1,2))',{fault:'Overflow'}],
    [pair+'take(A(1,2),A(3,'+div+'))',{fault:'Division'}],
    [typedChoose.replace('120',div),{fault:'Division'}],
    [typedStrongest.replace('120','260'),{value:260}],
    [plain+'return if eq(1,1) {S(9,true)} else {S('+div+',false)}.x',{value:9}]
  ];
  for (const [s,e,bool] of cases) compare(s,e,bool);
  let deep=plain+'fn f0(a:S)->Int{return a.x} ';
  for (let i=1;i<=12;i++) deep+='fn f'+i+'(a:S)->Int{return add(f'+(i-1)+'(a),f'+(i-1)+'(a))} ';
  deep+='return f12(S(0,true))';
  assert.deepEqual(oracle(deep),{fault:'Limit'});
  assert.deepEqual(prepare(deep,lower(deep))(),{fault:'Limit',spent:10000});

});
test('source typing and closed profile include dead declarations',()=>{
  for (const [s,code] of [
    [plain+'struct T(x:Int,b:Bool) fn f(a:S)->Bool{return a.b} return f(T(1,true))','Type'],
    [plain+'return S(true,1).b','Type'],[plain+'return S(1).b','Type'],
    [plain+'return S(1,false).missing','UnknownField'],[plain+'return S(1,true)','ScalarRoot'],
    [plain+'struct T(a:S) return 1','UnsupportedFormProfile'],
    [plain+'enum T(A) return 1','UnsupportedFormProfile'],
    [plain+'collection T(Int,4) return 1','UnsupportedFormProfile'],
    [plain+'fn f(x:Int,i:Int)->Int{return x} return if true {0} else {repeat(1,0,f)}','UnsupportedFormProfile'],
    ['program input Bytes struct S(x:Int) return 1','UnsupportedFormProfile'],
    ['program struct S(x:Int,x:Bool) return 1','Duplicate']
  ]) rejects(()=>lower(s),code);
  const fields=Array.from({length:16},(_,i)=>'x'+i+':Int').join(',');
  compare('program struct S('+fields+') return S('+Array.from({length:16},(_,i)=>i).join(',')+').x15',{value:15});
  rejects(()=>lower('program struct S('+fields+',y:Bool) return 1'),'Limit');
});
test('independently authored wire, same-layout nominal mismatch and bounds',()=>{
  const source='program struct A(x:Int,y:Int) struct B(x:Int,y:Int) '+
    'fn pick(a:A)->Int{return a.x} return pick(A(1,2))';
  const fields=[['x','Int'],['y','Int']];
  const layout=[['A',fields],['B',fields]];
  const field=['field','Int',['A',0],[['param','A',0,[]]]];
  const make=['construct','A',null,[['const','Int',1,[]],['const','Int',2,[]]]];
  const call=['call','Int',0,[make]];
  const good=JSON.stringify(['Forms1',layout,[[['A'],'Int',field],[[],'Int',call]]]);
  const execute=prepare(source,good);
  assert.deepEqual(execute(),{value:1,spent:6});
  for (const n of [-1,1.5,10001,NaN,'1',null]) assert.throws(()=>execute(n),/Invalid form IR/);
  const mutations=[
    x=>x.ir[0]='Forms2',x=>x.ir.push(1),x=>x.forms.length=0,
    x=>x.forms[1][0]='A',x=>x.forms[0][0]='Int',x=>x.forms[0][1][1][0]='x',
    x=>x.forms[0][1][0][1]='B',x=>x.forms[1][1]=[],
    x=>x.forms[1][1]=Array.from({length:17},(_,i)=>['x'+i,'Bool']),
    x=>x.forms.push(...Array.from({length:15},(_,i)=>['T'+i,fields])),
    x=>x.fn[0][0][0]='B',x=>x.fn[1][0]=['A'],x=>x.fn[1][1]='A',
    x=>x.field[2][0]='B',x=>x.field[2][1]=-1,x=>x.field[2][1]=2,
    x=>x.field[2][1]=0.5,x=>x.field[3][0][2]=1,x=>x.field[1]='Bool',
    x=>x.make[1]='B',x=>x.make[3].pop(),x=>x.make[2]=0,
    x=>x.make[3][0][1]='Bool',x=>x.make[3][1][2]=2147483648,
    x=>x.make[3][1][2]=-2147483649,x=>x.make[3][1][2]=false,
    x=>x.call[2]=1,x=>x.call[2]=-1,x=>x.call[0]='read',x=>x.call[3]=null,
    x=>x.fn[0][2]=['call','Int',0,[make]],
    x=>x.fn[1][2]=['if','Int',null,[['const','Bool',2,[]],call,call]],
    x=>{
      // 1,023 balanced nodes, within the depth and wire limits.
      let body=['const','Int',0,[]];
      for (let i=0;i<9;i++) body=['add','Int',null,[body,body]];
      x.fn[1][2]=body;
    },
    x=>x.fn.splice(1,0,...Array(32).fill(x.fn[0])),
    x=>{for(let i=0;i<64;i++) x.fn[1][2]=['add','Int',null,[x.fn[1][2],['const','Int',1,[]]]];}
  ];
  function mutate(edit) {
    const ir=JSON.parse(good),[,forms,fn]=ir,call=fn[1][2];
    edit({ir,forms,fn,field:fn[0][2],call,make:call[3][0]});
    return JSON.stringify(ir);
  }
  for (const bad of [null,{},good+' ',good.slice(1),'['.repeat(65537),...mutations.map(mutate)])
    assert.throws(()=>verify(bad),/Invalid form IR/);
  for (const wire of [mutate(x=>x.field[2][1]=1),mutate(x=>x.make[3].reverse())]) {
    verify(wire);
    assert.throws(()=>prepare(source,wire),/Invalid form IR/);
  }
  console.log({malformed:mutations.length+5,sourceMismatch:2});
});
after(()=>console.log({comparisons,fullLimit:1}));
