'use strict';
const source=require('node:fs').readFileSync(__dirname+'/variable-any.runelle','utf8').replaceAll('\r\n','\n');
require('node:assert/strict').equal(require('node:crypto').createHash('sha256').update(source).digest('hex'),
  '4f984e23ddca5163186fbdf3c1621f2e5d3a226e7d50b2335a7eb4c172eefe2e');
const programs=[source,source.replaceAll('Parcel','Entry').replaceAll('weight','amount')];
const max=2147483647,min=-2147483648;
const prefix=n=>Array(n).fill([true,min]).flat();
const rows=Array.from({length:9},(_,i)=>prefix(i));
for(let i=0;i<8;i++){
  // First positive score at i. Every later active addition would overflow.
  rows.push([...prefix(i),true,1-i,...Array(7-i).fill([true,max]).flat()]);
  if(i)rows.push([...prefix(i),true,max]);
}
rows.push([true,0,true,-1,true,-2],[false,0,false,max,true,-1],
  [true,1,true,max],[true,-1,true,max],[true,1,false,min],Array(8).fill([false,max]).flat());
module.exports={programs,rows};
