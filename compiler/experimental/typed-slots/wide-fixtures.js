'use strict';
const assert = require('node:assert/strict');
const {run} = require('../../../runelle/pure');
const {lower} = require('../../scalar');
const {fromScalarIR} = require('../../../ir/schema');
const {optimizeModule} = require('../../../ir/optimizer');

function wideSources() {
  const rows=[];
  function add(name,source,want) {
    let value;
    try { value=run(source); }
    catch(e) { if(!e.detail) throw e; value=e.detail.code; }
    assert.equal(value,want,name);
    const original=fromScalarIR(lower(source));
    for(const opt of [false,true]) {
      const mod=opt ? optimizeModule(original).module : original;
      rows.push([(opt?'optimized ':'')+name,mod,{source,opt,original,want}]);
    }
  }
  const names=Array.from({length:16},(_,i)=>'x'+i);
  const ints=names.map(x=>x+':Int');
  const args=names.map((_,i)=>i+1);
  // Include the previous boundary, the last disp8 and both disp32 cases.
  for(let n=8;n<=16;n++) {
    const params=ints.slice(0,n);
    const body='sub(x0,x'+(n-1)+')';
    add('arity '+n,'program fn f('+params+')->Int{return '+body+'} return f('+args.slice(0,n)+')',1-n);
  }
  const mixed=[...ints.slice(0,14),'x14:Bool','x15:Int'];
  const relay='fn g('+mixed+')->Int{return add(f('+names+'),x1)}';
  const prefix='program fn f('+mixed+')->Int{return if x14 {sub(x15,x0)} else {div(x15,x2)}} '+relay+' return g(';
  const call=(...tail)=>prefix+[...args.slice(0,14),...tail]+')';
  add('relay true',call(true,-17),-16);
  add('relay false',call(false,-17),-3);
  add('callee overflow',call(true,-2147483648),'Overflow');
  add('early division',call('eq(div(1,0),0)','add(2147483647,1)'),'Division');
  add('early overflow',call('lt(add(2147483647,1),0)','div(1,0)'),'Overflow');
  add('bool result','program fn f('+mixed+')->Bool{return if x14 {lt(x15,x0)} else {false}} return f('+[...args.slice(0,14),true,-1]+')',true);
  add('repeat step','program fn f('+ints+')->Int{return add(x14,x15)} fn step(x:Int,i:Int)->Int{return f('+[...args.slice(0,14),'x','i']+')} return repeat(4,2,step)',8);
  return {rows,ints,args};
}
function wideRows(){
  const {rows,ints,args}=wideSources();
  checkBoundaries(rows,ints,args);
  return rows;
}
module.exports={wideRows,wideSources};

// Data only. Rejected inputs must never emit a partial object.
function checkBoundaries(rows,ints,args) {
  const {spawnSync}=require('node:child_process');
  const {compileWideCalls,lowerRepeats,lowerRepeatPair}=require('./index');
  const target='linux-x64';
  const [,mod,{source}]=rows.find(([name])=>name==='arity 16');
  for(const old of [lowerRepeats,lowerRepeatPair]) {
    assert.throws(()=>old(mod),/parameter limit/);
  }
  assert.throws(()=>compileWideCalls(mod,'windows-x64'),/Unsupported/);
  for(const mutate of [
    (fn,call)=>call.args.pop(),
    (fn,call)=>{call.callee=1;},
    (fn,call)=>{call.args[15]='missing';},
    fn=>{fn.params[15].type='Bool';},
    fn=>fn.params.push({name:'extra',type:'Int'})
  ]) {
    const copy=structuredClone(mod);
    mutate(copy.functions[0],copy.functions[1].body.instructions.at(-1));
    assert.throws(()=>compileWideCalls(copy,target));
  }
  function refuse(input,...flags) {
    const result=spawnSync(process.execPath,[require.resolve('./source'),target,...flags],{input,timeout:5000});
    assert.equal(result.status,1);
    assert.equal(result.stdout.length,0);
    assert(result.stderr.length>0);
  }
  refuse(source);
  refuse(source,'--two-repeats');
  refuse(source,'--wide-calls','--two-repeats');
  refuse(source.replace('15,16)','15,false)'),'--wide-calls');
  refuse('program fn f('+[...ints,'extra:Int']+')->Int{return x0} return f('+[...args,17]+')','--wide-calls','--optimize');
  refuse('program fn step(x:Int,i:Int)->Int{return x} return if true {repeat(1,1,step)} else {repeat(1,2,step)}','--wide-calls','--optimize');
}
