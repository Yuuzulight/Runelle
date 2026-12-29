'use strict';
// Independent inputs to the slot model and MASM. The first instance uses
// the statistics declaration and function unchanged, including unused i.
const cases=[];
function expr(v){return Array.isArray(v)?v[0]+'('+v[1]+','+v[2]+')':String(v);}
function sample(code,arg){
  const source='program\nstruct Sample(code:Int)\n'+
    'fn value(s:Sample,i:Int)->Int { return sub(s.code,48) }\n'+
    'return value(Sample('+expr(code)+'),'+expr(arg)+')\n';
  cases.push({source,name:'Sample',values:[code],lane:0,transfer:{arg,rhs:48}});
}
const min=-2147483648,max=2147483647,ov=['add',max,1],bad=['div',7,0];
for(const n of [55,48,57,47,58,0,255,min,min+47,min+48,max])sample(n,0);
sample(['add',48,9],['sub',max,1]);
sample(min,bad);sample(ov,bad);sample(bad,ov);sample(55,ov);
sample(['div',min,-1],0);
function pair(values,lane,arg,rhs){
  const fields=values.map((v,i)=>'v'+i+':'+(typeof v==='boolean'?'Bool':'Int')).join(',');
  const source='program struct Entry('+fields+') fn project(row:Entry,delta:Int)->Int{'+
    'return sub(row.v'+lane+','+(rhs==='index'?'delta':rhs)+')} '+
    'return project(Entry('+values.map(expr).join(',')+'),'+expr(arg)+')';
  cases.push({source,name:'Entry',values,lane,transfer:{arg,rhs}});
}
pair([max,min],0,-1,'index');
pair([min,max],1,1,'index');
pair([max,min],1,1,'index');
pair([3,90],1,-7,'index');
pair([3,90],0,9,'index');
pair([true,-77],1,11,-48);
pair([77,false],0,11,'index');
pair([55,bad],0,ov,48);
pair([55,ov],0,bad,48);
pair([['mul',-7,8],['div',-7,2]],1,['add',3,4],'index');
pair([['add',1,2],['sub',8,4]],0,['mul',2,3],min);
module.exports=cases;
