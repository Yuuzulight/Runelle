'use strict';
const predicate=require('./form-pair-variable-cases')[0].programs[1];
const renamed=predicate.replaceAll('Parcel','Entry').replaceAll('weight','amount');
const prefix=n=>Array(n).fill([true,42]).flat();
const checks=[...Array.from({length:9},(_,i)=>prefix(i)),
  [true,1],[true,0],[false,0],[true,0,false,0],[true,-1,true,0],[true,43,true,0],
  [true,-2147483648,true,0],[true,2147483647,true,0],[...prefix(7),true,0],
  [...prefix(7),true,43],Array(8).fill([false,-1]).flat()];
for(let i=0;i<7;i++) checks.push([...prefix(i),false,0,true,0]);
const source=require('node:fs').readFileSync(__dirname+'/variable-all.runelle','utf8').replaceAll('\r\n','\n');
require('node:assert/strict').equal(source,predicate+'\n');
module.exports={programs:[predicate,renamed],rows:checks};
