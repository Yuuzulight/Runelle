'use strict';
const groups=require('./form-pair-variable-cases');
const max=2147483647,min=-2147483648;
const programs=groups.slice(0,2).map(g=>g.programs[0]);
const rows=[...groups[0].fields,[true,0,true,max],[true,max,true,1],[true,min,true,-2],
  Array(8).fill([true,-1]).flat(),
  [true,-1,true,max], // reassociation would hide the inner overflow
  [true,max,true,0,true,-3], // a later negative cannot rescue a running overflow
  [true,max,false,max,true,-2], // masked overflow, original index two
  [false,min,false,max,true,0],
  [true,max,true,0,true,min]]; // later signed row must be built before the fault
module.exports={programs,rows};
