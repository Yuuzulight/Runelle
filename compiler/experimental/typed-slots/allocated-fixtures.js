'use strict';
const assert=require('node:assert/strict');
const {run}=require('../../../runelle/pure');
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerAllocated}=require('./index');

const add='fn s(x:Int,i:Int)->Int{return add(x,i)} ';
const keep='fn k(x:Int,i:Int)->Int{return x} ';
const trap='fn t(x:Int,i:Int)->Int{return div(x,0)} ';
function chain(n,seed,step='s',count=1){
  for(let i=0;i<n;i++)seed='repeat('+count+','+seed+','+step+')';
  return seed;
}
function split(left,right){
  return add+'fn r(x:Int)->Int{return '+chain(left,'x','s',2)+'} return '+chain(right,'r(1)','s',2);
}
function levels(depth,fan){
  let body=add,step='s';
  for(let i=1;i<depth;i++){
    body+='fn r'+i+'(x:Int,i:Int)->Int{return '+chain(fan,'x',step)+'} ';
    step='r'+i;
  }
  return body+'return repeat(1,7,'+step+')';
}
const wide='fn f('+Array.from({length:16},(_,i)=>'p'+i+':Int').join(',')+
  ')->Int{return sub(p15,p0)} ';
const args=Array.from({length:16},(_,i)=>i);
function cases(){
  const rows=[];
  // Vary site placement independently of step count and function identity.
  for(const n of [5,6,8,9,10,12,14,15,16])
    rows.push(['split '+n,split(Math.floor(n/2),Math.ceil(n/2)),n+1]);
  for(const n of [5,6,7])rows.push(['live '+n,levels(n,1),7]);
  rows.push(['fourteen siblings',add+'return '+chain(14,'-3','s',2),11]);
  rows.push(['nested bool','fn b(x:Bool,i:Int)->Bool{return not(x)} return '+chain(9,'true','b'),false]);
  rows.push(['unused arm',add+trap+'return if lt(1,2) {'+chain(6,'11')+'} else {'+chain(6,'1','t')+'}',11]);
  rows.push(['callee through call',add+'fn r(x:Int)->Int{return '+chain(5,'x','s',2)+'} '+
    'fn a(x:Int,i:Int)->Int{return r(x)} return repeat(2,3,a)',13]);
  rows.push(['wide schedule',add+wide+'return f('+args.map((a,i)=>i===0?chain(3,'1'):i===15?chain(4,'15'):a)+')',14]);
  rows.push(['first division',add+trap+wide+'return f('+args.map((a,i)=>i===0?chain(3,'1','t'):i===15?chain(3,'2147483647','s',2):a)+')','Division']);
  rows.push(['first overflow',add+trap+'return add('+chain(4,'2147483647','s',2)+',repeat(1,0,t))','Overflow']);
  rows.push(['zero seed',trap+keep+'return repeat(0,'+chain(5,'2','t')+',k)','Division']);
  rows.push(['count fault',trap+keep+'return repeat('+chain(4,'1','t')+',repeat(-1,0,k),k)','Division']);
  rows.push(['invalid count',keep+'return repeat(10001,'+chain(5,'0','k')+',k)','Limit']);
  rows.push(['exact budget',keep+'return '+chain(9,'repeat(9970,1,k)','k'),1]);
  rows.push(['exhausted',keep+'return '+chain(9,'repeat(9971,1,k)','k'),'Limit']);
  return rows;
}
function allocatedRows(){
  return cases().flatMap(([name,body,want])=>{
    const source='program '+body;
    let value;
    try{value=run(source);}catch(e){if(!e.detail)throw e;value=e.detail.code;}
    assert.equal(value,want,name);
    const original=fromScalarIR(lower(source));
    assert(lowerAllocated(original).sites.length>4);
    return [false,true].map(opt=>[(opt?'optimized ':'')+name,
      opt?optimizeModule(original).module:original,{source,opt,original,want}]);
  });
}
module.exports={allocatedRows,split,chain,levels};
