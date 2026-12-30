'use strict';
const assert=require('node:assert/strict');
const {run}=require('../../../runelle/pure');
const {fromScalarIR}=require('../../../ir/schema');
const {lower}=require('../../scalar');
const {optimizeModule}=require('../../../ir/optimizer');

function widePairRows(){
  return appendPairs(require('./wide-fixtures').wideRows());
}
function widePairSources(){
  return appendPairs(require('./wide-fixtures').wideSources().rows);
}
function appendPairs(rows){
  const params=Array.from({length:14},(_,i)=>'p'+i+':Int');
  const prefix=Array(14).fill(0).join(',')+',';
  const step='fn sum('+params+',a:Int,b:Int)->Int{return add(a,b)} '+
    'fn s(x:Int,i:Int)->Int{return sum('+prefix+'x,i)} ';
  const nested=step+'fn outer(x:Int,i:Int)->Int{return repeat(i,x,s)} ';
  const trap='fn fail('+params+',a:Int)->Int{return div(a,0)} '+
    'fn t(x:Int,i:Int)->Int{return fail('+prefix+'x)} ';
  const edge='fn keep(x:Int,i:Int)->Int{return x} fn f('+params+
    ',n:Int)->Int{return repeat(n,7,keep)} return repeat(1,f('+prefix;
  function add(label,body,want){
    const source='program '+body;
    let actual;
    try{actual=run(source);}catch(e){if(!e.detail)throw e;actual=e.detail.code;}
    assert.equal(actual,want,label);
    const original=fromScalarIR(lower(source));
    for(const opt of [false,true])rows.push([(opt?'optimized ':'')+label,
      opt?optimizeModule(original).module:original,{source,opt,original,want}]);
  }
  add('sequential',step+'return repeat(2,repeat(2,1,s),s)',3);
  add('nested',nested+'return repeat(3,1,outer)',2);
  add('zero',step+trap+'return repeat(1,repeat(0,7,t),s)',7);
  add('first division',step+trap+'return add(repeat(1,1,t),repeat(2,2147483647,s))','Division');
  add('first overflow',step+trap+'return add(repeat(2,2147483647,s),repeat(1,1,t))','Overflow');
  add('invalid inner',step+'fn outer(x:Int,i:Int)->Int{return repeat(-1,x,s)} return repeat(1,2,outer)','Limit');
  add('exact',edge+'9978),keep)',7);
  add('exhausted',edge+'9979),keep)','Limit');
  return rows;
}
module.exports={widePairRows,widePairSources};
