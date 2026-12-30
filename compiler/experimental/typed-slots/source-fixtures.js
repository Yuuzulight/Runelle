'use strict';
const assert=require('node:assert/strict');
const {cases}=require('../../scalar-cases');
const {lower}=require('../../scalar');
const {run}=require('../../../runelle/pure');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');

// Fixed source inputs only. The model is generated separately from the
// command under test, without accepting any emitted representation.
function sourceCases() {
  const rows=[];
  const fixtures=[...cases,
    ...require("../../../examples/system/spell-scalar-cases"),
    ...require("../../../examples/system/weave-scalar-cases"),
    ['system art double(x:Int)->Int{return add(x,x)} return double(5)',10],
    ['system art step(x:Int,i:Int)->Int{return if lt(i,3) {add(x,i)} else {div(1,0)}} return repeat(4,2,step)','Division'],
    ['program fn f(x:Int)->Int{return add(x,1)} return if true {f(2147483647)} else {div(1,0)}','Overflow'],
  ];
  for(const [i,[raw,want]] of fixtures.entries()){
    const source=/^(program|system)\b/.test(raw)?raw:'program '+raw;
    let value;
    try { value=run(source); } catch(e) { if(!e.detail)throw e; value=e.detail.code; }
    assert.equal(value,want);
    const original=fromScalarIR(lower(source));
    for(const opt of [false,true]){
      const mod=opt?optimizeModule(original).module:original;
      rows.push([(opt?'optimized ':'')+'source '+i,mod,{source,opt,original,want}]);
    }
  }
  return rows;
}

const {validate}=require('./linux-object-check');
module.exports={sourceCases,validate};
