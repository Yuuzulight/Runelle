'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {parseScalar,parseScalarConstants,run}=require('./runelle/pure');
const {verify}=require('./runelle/verify');
const {replay}=require('./runelle/replay');
const {emitPure,emitPureConstants}=require('./compiler/pure');
const {lower,lowerConstants,verify:validateIR}=require('./compiler/scalar');
const {object}=require('./compiler/x64');
const {native,nativeConstants}=require('./compiler/native');
const {profilePure}=require('./tools/profiler');
const cases=require('./examples/constants/compiled-cases');
const reject=(target,source,code,line)=>assert.throws(()=>target(source),e=>e.detail?.code===code&&(line===undefined||e.detail.line===line));
const strict=[parseScalar,emitPure,lower,native,verify,s=>replay(s,[])];
const opt=[parseScalarConstants,emitPureConstants,lowerConstants];
const trees=({functions,root})=>({functions,root});
const profile=(source,maxFuel)=>JSON.parse(profilePure(source,{maxFuel}).toJSON());
function equivalent(source,inline){
  assert.deepEqual(trees(parseScalarConstants(source)),trees(parseScalar(inline)));
  const i=lowerConstants(source),j=lower(inline);
  assert.deepEqual(i,j);validateIR(i);
  assert.equal(emitPureConstants(source),emitPure(inline));
  assert.deepEqual(object(i),object(j));
}
test('explicit compiled constants use checked literal AST and identical scalar output',()=>{
  for(const {source,inline,expected} of cases){
    equivalent(source,inline);
    for(const target of strict)reject(target,source,'UnsupportedConstants');
    if(typeof expected==='string'){reject(run,source,expected);reject(run,inline,expected);}
    else {assert.equal(run(source),expected);assert.equal(run(inline),expected);}
  }
  // An API opt-in alone is not new source syntax.
  const simple='system return 42';
  equivalent(simple,simple);
  const extrema='program const lo:Int=-2147483648; const hi:Int=2147483647; return lt(lo,hi)';
  equivalent(extrema,'program return lt(-2147483648,2147483647)');
  assert.equal(run(extrema),true);
});
test('strict APIs stay strict for unused declarations and proof/replay',()=>{
  const unused='system rune unused:Int=7; art f()->Int ensures true {return 1} return f()';
  for(const target of strict)reject(target,unused,'UnsupportedConstants');
  equivalent(unused,'program fn f()->Int ensures true {return 1} return f()');
  // Prior API signatures cannot activate the experiment with extra arguments.
  assert.throws(()=>parseScalar(unused,true),e=>e.detail?.code==='UnsupportedConstants');
  assert.throws(()=>emitPure(unused,{constants:true}),e=>e.detail?.code==='UnsupportedConstants');
  assert.throws(()=>lower(unused,{constants:true}),e=>e.detail?.code==='UnsupportedConstants');
});
test('compile-time errors including unused and dead dependencies preserve exact diagnostic',()=>{
  const bad=[
    ['program\nconst unused:Int=div(0,0);\nreturn 1','ConstantDivision',2],
    ['system\nrune bad:Int=add(2147483647,1);\nreturn 0','ConstantOverflow',2],
    ['program const n:Int=div(-2147483648,-1); return 0','ConstantOverflow',1],
    ['program\nconst a:Int=b;\nconst b:Int=if true {1} else {a};\nreturn 0','ConstantCycle',3],
    ['system rune n:Int=if false {repeat(0,1,f)} else {0}; return 0','ConstantEffect',1],
    ['program const n:Int=true; return 0','ConstantType',1],
    ['program const n:Int=read(); return 0','ConstantEffect',1],
    ['program const n:Int=missing; return 0','Unknown',1],
  ];
  const many=(count,depth)=>'program '+Array.from({length:count},(_,i)=>
    'const c'+i+':Bool='+'not('.repeat(depth)+'true'+')'.repeat(depth)+';').join(' ');
  bad.push([many(33,0)+' return true','ConstantLimit',1],
    [many(8,31)+' const extra:Int=1; return 0','ConstantLimit',1]);
  for(const [source,code,line] of bad)
    for(const target of [...opt,nativeConstants])reject(target,source,code,line);
  equivalent(many(32,0)+' return c31','program return true');
  equivalent(many(8,31)+' return c7','program return false');
});
test('compiled constants do not widen any other backend feature gates',()=>{
  for(const [source,code] of [
    ['domain m rune n:Int=1; export art f()->Int{return n}','UnsupportedModules'],
    ['program import m.f const n:Int=1; return n','UnsupportedModules'],
    ['system input Bytes rune n:Int=1; return n','UnsupportedBytes'],
    ['system strings rune n:Int=1; return n','UnsupportedStrings'],
    ['system rune n:Int=1; form X(a:Int) return n','UnsupportedData'],
    ['system rune n:Int=1; collection T(Int,1) return n','UnsupportedCollection'],
    ['system wards rune n:Int=1; return n','UnsupportedWard'],
    ['system weaves rune n:Int=1; return n','WeaveProfile'],
  ])for(const target of [...opt,nativeConstants])reject(target,source,code);
});
test('literal visits preserve first fault and runtime fuel, no initializer runtime charges',()=>{
  const pair=[
    ['program const a:Int=div(-7,2); return add(div(a,0),add(2147483647,1))',
      'program return add(div(-3,0),add(2147483647,1))','Division'],
    ['system rune a:Int=2147483647; return add(a,1)','program return add(2147483647,1)','Overflow'],
    ['program const a:Int=mul(6,7); return if true {a} else {div(a,0)}',
      'program return if true {42} else {div(42,0)}',42],
    ['system rune seed:Int=mul(6,7); art id(a:Int,i:Int)->Int{return a} return repeat(9997,seed,id)',
      'program fn id(a:Int,i:Int)->Int{return a} return repeat(9997,42,id)',42],
  ];
  for(const [source,inline,expected] of pair){
    equivalent(source,inline);
    if(typeof expected==='string'){reject(run,source,expected);reject(run,inline,expected);}
    else {assert.equal(run(source),expected);assert.equal(run(inline),expected);}
    for(const maxFuel of [0,1,2,3,4,10,10000]){
      const a=profile(source,maxFuel),b=profile(inline,maxFuel);
      assert.deepEqual(a,b);
    }
  }
});
