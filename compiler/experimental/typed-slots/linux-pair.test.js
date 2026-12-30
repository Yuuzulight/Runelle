'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {IRValidationError}=require('../../../ir/validator');
const {compileRepeatPair}=require('./index');
const {compileSource,compilePairSource}=require('./source');
const {sourceCases,validate}=require('./source-fixtures');
const {pairRows}=require('./pair-fixtures');
const target='linux-x64';
const {linuxOnly}=require('./platform-cases');
const hash=x=>createHash('sha256').update(x).digest('hex');

linuxOnly('linux-pair', 'both Linux profiles preserve the 68 historical ELF objects',()=>{
  const hashes=sourceCases().map(([, ,{source,opt}])=>{
    const old=compileSource(source,target,opt);
    assert.deepEqual(compilePairSource(source,target,opt),old);
    return hash(old.object);
  });
  assert.equal(hashes.length,68);
  assert.equal(hash(hashes.join('\n')),'b6a97aacb99a5197ceca42959d96192876be9a7b653e23a0d108daefc7800e10');
});

linuxOnly('linux-pair', 'deterministic Linux pair objects and data-only corruption checks',()=>{
  for(const [,mod,{source,opt}] of pairRows()){
    assert.throws(()=>compileSource(source,target,opt),/Unsupported slots/);
    const {object}=compilePairSource(source,target,opt);
    const {text}=compileRepeatPair(structuredClone(mod),target);
    validate(object,text);
    assert.deepEqual(compilePairSource(source,target,opt).object,object);
    object[object.length-1]^=1;
    assert.throws(()=>validate(object,text),/mismatch/);
  }
});

test('Linux pair lowering still requires validated typed IR and target',()=>{
  const [,mod]=pairRows().find(([name])=>name==='inner step');
  assert.throws(()=>compileRepeatPair(mod,'windows-x64'),/target/);
  for(const change of [
    (a,b)=>{b.at(-1).callee=1;},
    (a,b)=>{b.at(-1).type='Bool';},
    (a,b)=>{b.at(-1).count='missing';},
    (a,b)=>{b.at(-1).cost=10001;},
    a=>{a[0].op='read';},
    a=>{a.shift();a.forEach(v=>{v.cost=0;});}
  ]){
    const bad=structuredClone(mod);
    change(...bad.functions.map(f=>f.body.instructions));
    assert.throws(()=>compileRepeatPair(bad,target),IRValidationError);
  }
});

linuxOnly('linux-pair', 'Linux CLI fails without output for unsupported options, sources and dead third site',()=>{
  const source=pairRows()[0][2].source;
  const dead='system art s(x:Int,i:Int)->Int{return x} art t(x:Int,i:Int)->Int{return repeat(1,x,s)} '+
    'return if true {repeat(1,1,s)} else {repeat(0,2,s)}';
  const flag='--two-repeats';
  assert.throws(()=>compilePairSource(dead,target,true),/Unsupported slots/);
  for(const [input,...args] of [[source,target],[source,target,flag,flag],[source,target,'--optimize',flag],
    [source,'windows-x64',flag],[dead,target,flag,'--optimize'],['system return repeat(',target,flag]]){
    const p=spawnSync(process.execPath,[join(__dirname,'source.js'),...args],{input,timeout:10000});
    assert.ifError(p.error);
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
  }
});
