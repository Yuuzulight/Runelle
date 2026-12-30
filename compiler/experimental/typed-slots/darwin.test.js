'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compile}=require('./darwin-source');
const {compileDarwinPair,compileRepeatPair}=require('./index');
const {checkObject}=require('./darwin-check');
const {pairRows}=require('./pair-fixtures');
const rows=pairRows();
const target='darwin-x64';
test('Darwin object requires checked profile, explicit architecture and ordered flags',()=>{
  const [,mod,{source}]=rows.find(([n])=>n==='inner step');
  for(const t of ['linux-x64','darwin-arm64',undefined]){
    assert.throws(()=>compile(source,t),/darwin-x64/);
    assert.throws(()=>compileDarwinPair(mod,t),/target/);
  }
  mod.functions[1].body.instructions.at(-1).callee=1;
  assert.throws(()=>compileDarwinPair(mod,target),e=>e.code==='INVALID_CONTROL_FLOW');
  const dead='system art s(x:Int,i:Int)->Int{return x} art t(x:Int,i:Int)->Int{return repeat(1,x,s)} '+
    'return if true {repeat(1,1,s)} else {repeat(0,2,s)}';
  assert.throws(()=>compile(dead,target,true),/Unsupported slots/);
  const flag='--two-repeats';
  for(const [input,...args] of [[source,target],[source,target,flag,flag],[source,'darwin-arm64',flag],
    [dead,target,flag,'--optimize'],['system return add(true,1)',target,flag],[Buffer.from([255]),target,flag]]){
    const p=require('node:child_process').spawnSync(process.execPath,
      [require('node:path').join(__dirname,'darwin-source.js'),...args],{input,timeout:10000});
    assert.ifError(p.error);
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
  }
});

test('every byte in an Intel nested fixture is checked before linking',()=>{
  const [,mod,{source}]=pairRows().find(([n])=>n==='inner step');
  const {object}=compile(source,target);
  const {text}=compileRepeatPair(mod,'linux-x64');
  checkObject(object,text);
  for(let i=0;i<object.length;i++){
    object[i]^=1;
    assert.throws(()=>checkObject(object,text));
    object[i]^=1;
  }
  assert.throws(()=>checkObject(object.subarray(0,-1),text));
  assert.throws(()=>checkObject(Buffer.concat([object,Buffer.alloc(1)]),text));
});
