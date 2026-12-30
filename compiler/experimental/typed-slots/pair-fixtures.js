'use strict';
const assert=require('node:assert/strict');
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {pairCases}=require('../typed-wasm/pair-cases');
const {traces,budgets}=require('./pair-traces.json');

function pairRows() {
  assert.deepEqual(Object.keys(traces),pairCases.map(([name])=>name));
  assert.equal(budgets.length,70);
  return pairCases.flatMap(([name,source,want,used])=>{
    const original=fromScalarIR(lower(source));
    return [false,true].map(opt=>[
      (opt?'optimized ':'')+name,opt?optimizeModule(original).module:original,
      {original,source,opt,want,used,trace:traces[name]}
    ]);
  });
}
module.exports={pairRows};
