'use strict';
const assert=require('node:assert/strict');
const {run}=require('../../../runelle/pure');
const {evaluateModule}=require('../../../ir/evaluator');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerLocal}=require('./local-form');
const pair='system form P(a:Int,b:Bool) ';
const box='program struct Box(a:Int,b:Int) fn keep(x:Int,i:Int)->Int{return x} ';
const step=pair+'art step(x:Int,i:Int)->Int{return P(add(x,i),lt(i,2)).a} ';
// Expected value/first fault and visited source nodes, independently counted.
const cases=[
  ['first',pair,'P(-7,false).a',-7,4],
  ['last',pair,'P(0,not(false)).b',true,5],
  ['early',pair,'P(div(1,0),lt(add(2147483647,1),2)).b','Division',5],
  ['late',pair,'P(4,eq(mul(2147483647,2),div(1,0))).a','Overflow',7],
  ['selected',box,'Box(add(2147483647,1),div(0,0)).a','Overflow',5],
  ['lazy',pair,'if false {P(div(1,0),true)} else {P(5,false)}.b',false,6],
  ['nested',pair+'form Q(x:Bool,y:Int) ','Q(P(2,true).b,P(5,false).a).y',5,10],
  ['branch',pair,'if P(5,true).b {sub(1,3)} else {div(0,0)}',-2,8],
  ['step',step,'repeat(3,2,step)',5,27],
  ['helper',pair+'art f(x:Int)->Int{return P(x,eq(x,0)).a} ','P(f(3),lt(f(0),1)).a',3,20],
  ['bad-count',box,'Box(2,repeat(10001,0,keep)).a','Limit',6],
  ['full',box,'Box(1,repeat(9994,0,keep)).a',1,10000],
  ['exhausted',box,'Box(1,repeat(9995,0,keep)).a','Limit',10000],
  ['eight','system form Row(a:Int,b:Bool,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int) ',
    'Row(1,true,3,4,5,6,7,8).h',8,10],
];
function hosted(source){
  try{return run(source);}catch(e){if(!e.detail)throw e;return e.detail.code;}
}
function checkedRows(cases,lower){
  const rows=[];
  for(const [name,decl,expr,want,used] of cases){
    const source=decl+'return '+expr;
    assert.equal(hosted(source),want,name);
    const original=lower(source);
    const fallback=original.functions.at(-1).returnType==='Bool'?'false':'0';
    // if, eq, repeat, count, seed, zero cost six. Each step reads one parameter.
    for(let fuel=0;fuel<=Math.min(150,used+1);fuel++){
      const pad=decl+(decl.startsWith('system')?'art':'fn')+' pad(x:Int,i:Int)->Int{return x} ';
      const wrapped=pad+'return if eq(repeat('+(9994-fuel)+',0,pad),0){'+expr+'}else{'+fallback+'}';
      assert.equal(hosted(wrapped),fuel<used?'Limit':want,name+' hosted '+fuel);
    }
    // One nullary call per missing unit at the upper boundary.
    let prefix=decl,tail=expr;
    for(let missing=1;missing<=5;missing++){
      prefix+=(decl.startsWith('system')?'art':'fn')+' wrap'+missing+'()->'+
        original.functions.at(-1).returnType+'{return '+tail+'} ';
      tail='wrap'+missing+'()';
      assert.equal(hosted(prefix+'return '+tail),10000-missing<used?'Limit':want,name);
    }
    for(const opt of [false,true]){
      const mod=opt?optimizeModule(original).module:original;
      const result=evaluateModule(mod);
      assert.equal(result.fuelUsed,used,name);
      assert.equal(result.ok?result.value:result.fault,want,name);
      rows.push([name+(opt?'-opt':''),mod,{source,opt,original,want,used}]);
    }
  }
  return rows;
}
function profile(){
  const rows=checkedRows(cases,lowerLocal);
  return {rows,count:28,flag:'--local-forms',pins:require('./local-form-pins.json'),
    compile:require('./index').compileAllocated,compileSource:require('./source').compileLocalSource};
}
module.exports={profile,checkedRows};
