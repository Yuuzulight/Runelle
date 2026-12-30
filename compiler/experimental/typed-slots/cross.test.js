'use strict';
// All hosts check the three build-only cross-target APIs on the same source.
// Native execution belongs to the required platform-specific replay jobs.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createHash}=require('node:crypto');
const {cross}=require('./platform-cases.json');
const {crossName}=require('./platform-cases');
const {pairRows}=require('./pair-fixtures');
const {budgets}=require('./pair-traces.json');
const {evaluateModule}=require('../../../ir/evaluator');
const {compileRepeatPair}=require('./index');
const {checkObject}=require('./darwin-check');
const targets=[
  ['windows-x64',require('./win64-source').compile],
  ['darwin-x64',require('./darwin-source').compile],
  ['darwin-arm64',require('./a64-source').compile]
];
const rows=pairRows();
for(const name of cross)test(crossName(name),()=>{
  const variants=rows.filter(([n])=>n===name||n==='optimized '+name);
  assert.deepEqual(variants.map(([,,f])=>f.opt),[false,true]);
  for(const [,mod,{source,opt,trace,original}] of variants){
    const words=Buffer.alloc(8*budgets.length);
    for(const [i,fuel] of budgets.entries()){
      const r=evaluateModule(mod,{fuel});
      assert.deepEqual(r,evaluateModule(original,{fuel}));
      const value=r.ok?r.raw:{Overflow:2147483648,Division:2147483649,Limit:2147483650}[r.fault];
      words.writeBigInt64LE((BigInt(value)<<16n)|BigInt(r.fuelRemaining),8*i);
    }
    assert.equal(createHash('sha256').update(words).digest('hex'),trace);
    const {text,type}=compileRepeatPair(mod,'linux-x64');
    for(const [target,compile] of targets){
      const built=compile(source,target,opt);
      assert.equal(built.type,type);
      assert.deepEqual(compile(source,target,opt),built);
      assert.throws(()=>compile(source,'linux-x64',opt),/Expected/);
      if(target==='darwin-x64')checkObject(built.object,text);
      if(target==='windows-x64')assert.equal(built.object.readUInt16LE(0),0x8664);
      if(target==='darwin-arm64')assert.match(built.assembly,/^bl LF\d+$/m);
    }
  }
});
