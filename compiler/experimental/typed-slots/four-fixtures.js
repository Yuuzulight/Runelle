'use strict';
const assert=require('node:assert/strict');
const {run}=require('../../../runelle/pure');
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerWidePair,lowerFourSites}=require('./index');

const s='fn s(x:Int,i:Int)->Int{return add(x,i)} ';
const id='fn k(x:Int,i:Int)->Int{return x} ';
const trap='fn t(x:Int,i:Int)->Int{return div(x,0)} ';
const deep=s+'fn a(x:Int,i:Int)->Int{return repeat(2,x,s)} '+
  'fn b(x:Int,i:Int)->Int{return repeat(2,x,a)} '+
  'fn c(x:Int,i:Int)->Int{return repeat(2,x,b)} ';
const wide='fn f('+Array.from({length:14},(_,i)=>'p'+i+':Int').join(',')+
  ',flag:Bool,x:Int)->Int{return if flag {sub(x,p0)} else {div(x,0)}} ';
const args=Array(13).fill(0).join(',');
const edge=n=>id+'return repeat(1,repeat(1,repeat(1,repeat('+n+',-1,k),k),k),k)';
const cases=[
  ['three siblings',s+'return add(repeat(2,3,s),sub(repeat(3,4,s),repeat(0,5,s)))',6],
  ['nested count',s+'return repeat(repeat(2,1,s),repeat(2,2,s),s)',4],
  ['four live loops',deep+'return repeat(2,1,c)',9],
  ['empty outer',deep+'return repeat(0,-3,c)',-3],
  ['bool arms','fn flip(x:Bool,i:Int)->Bool{return not(x)} return if repeat(1,false,flip) {repeat(2,repeat(1,true,flip),flip)} else {repeat(-1,true,flip)}',false],
  ['called twice',s+'fn r(x:Int)->Int{return repeat(2,repeat(2,x,s),s)} return add(r(repeat(1,1,s)),r(repeat(2,2,s)))',8],
  ['wide schedule',s+wide+'return f(repeat(2,3,s),'+args+',lt(repeat(1,0,s),repeat(1,1,s)),repeat(2,9,s))',6],
  ['wide first fault',s+trap+wide+'return f(repeat(1,0,t),'+args+',lt(repeat(1,0,s),repeat(1,1,s)),repeat(2,2147483647,s))','Division'],
  ['overflow before range',s+trap+'return add(repeat(2,2147483647,s),repeat(-1,repeat(1,1,t),s))','Overflow'],
  ['bad count after seed',s+trap+'return repeat(10001,repeat(1,repeat(1,1,t),s),s)','Division'],
  ['invalid without iteration',id+'return repeat(-1,repeat(0,repeat(2,1,k),k),k)','Limit'],
  ['exact budget',edge(9988),-1],
  ['one over',edge(9989),'Limit'],
  ['maximum count',id+'return repeat(10000,repeat(0,repeat(0,0,k),k),k)','Limit']
];
function fourRows(){
  return cases.flatMap(([name,body,want])=>{
    const source='program '+body;
    let actual;
    try{actual=run(source);}catch(e){if(!e.detail)throw e;actual=e.detail.code;}
    assert.equal(actual,want,name);
    const original=fromScalarIR(lower(source));
    assert.throws(()=>lowerWidePair(original),/instruction: repeat/);
    lowerFourSites(original);
    return [false,true].map(opt=>[(opt?'optimized ':'')+name,
      opt?optimizeModule(original).module:original,{source,opt,original,want}]);
  });
}
module.exports={fourRows};
