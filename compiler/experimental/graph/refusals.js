'use strict';
const assert=require('node:assert/strict');
const {compileModules,compilePairModules}=require('../linux-x64');
const {createSession}=require('../rebuild/session');
const {main,score,arithmetic,cases}=require('./cases');
const target='linux-x64';
module.exports=function refusals() {
  let count=0;
  function reject(fn,reason) {
    assert.throws(fn,typeof reason==='string'?e=>e.detail?.code===reason:reason);
    count++;
  }
  const libs=[score,arithmetic];
  for(const api of [compileModules,compilePairModules]) {
    for(const bad of ['linux-arm64','win32-x64','darwin-x64',null,undefined])
      reject(()=>api(main,libs,bad),/Unsupported target/);
    for(const extra of [undefined,{profile:'inline'},{fuel:5},{dependencies:libs}])
      reject(()=>api(main,libs,target,extra),/Invalid graph arguments/);
    const meta=libs.slice();
    Object.defineProperty(meta,'profile',{get:()=>assert.fail('metadata read')});
    const getter=libs.slice();
    Object.defineProperty(getter,1,{get:()=>assert.fail('getter read')});
    for(const arg of [meta,null,new Proxy(libs,{}),{},Object.setPrototypeOf(libs.slice(),{})])
      reject(()=>api(main,arg,target),/Invalid graph/);
    for(const arg of [getter,Array(1),[null],[' '.repeat(8193)]])
      reject(()=>api(main,arg,target),'Source');
    reject(()=>api(main.padEnd(8193),libs,target),'Source');
    for(const [code,units] of [
      ['ModuleLimit',[]],['ModuleLimit',Array(17).fill(score)],
      ['ModuleLimit',Array.from({length:4},(_,i)=>('module m'+i).padEnd(8192))],
      ['ModuleHeader',['program return 0']],
      ['MissingModule',[score]],['DuplicateModule',[score,arithmetic,arithmetic]],
      ['MissingExport',[score,arithmetic.replace('scale','missing')]],
      ['PrivateExport',[score,arithmetic.replace('export ','')]],
      ['UnusedModule',[...libs,'module extra']],
      ['ModuleCycle',[score,arithmetic.replace('module arithmetic','module arithmetic import scoring.score')]],
      ['Type',[score,arithmetic.replace('scale(n:Int)','scale(n:Bool)')]],
      ['Unknown',[score,arithmetic.replace('twice(n) }','unknown(n) }')]]
    ]) reject(()=>api(main,units,target),code);
    reject(()=>api(main.replace('program','program import scoring.score'),libs,target),'DuplicateImport');
    for(const declaration of ['struct A(x:Int)','collection A(Int,8)','fn id<T>(x:T)->T{return x}',
      'const a:Int = 1;','fn check(x:Int)->Int requires eq(x,x) {return x}','strings'])
      reject(()=>api(main,[score,arithmetic.replace('module arithmetic','module arithmetic '+declaration)],target),
        'UnsupportedGraphFeature');
    reject(()=>api('program input Bytes return 0',libs,target),'UnsupportedGraphFeature');
  }
  reject(()=>compilePairModules(main,libs,target),/Invalid pair entry/);
  const pair=cases.find(c=>c.pair);
  reject(()=>compilePairModules(pair.entry.replace('key(0,0)','key(1,0)'),libs,target),/Invalid pair entry/);
  const cache=createSession(target);
  reject(()=>cache([pair.entry]),'UnsupportedModules');
  reject(()=>cache([pair.entry],libs),/Unsupported session arguments/);
  console.log(count,'refusals');
};
