'use strict';
const source=require('node:fs').readFileSync(__dirname+'/variable-map.runelle','utf8').replaceAll('\r\n','\n');
require('node:assert/strict').equal(require('node:crypto').createHash('sha256').update(source).digest('hex'),
  'b333e8102ad3afed8520a25f9e8b4032c6deb74626eca26bf96e9fe1adc55f8e');
const programs=[source,source.replaceAll('Parcel','Ticket').replaceAll('weight','amount')];
const max=2147483647,min=-2147483648;
const rows=[...Array.from({length:9},(_,n)=>[true,11,false,max,true,-5,true,0,false,min,true,1,false,2,true,17].slice(0,n*2)),
  [true,min],[true,max],[true,1,true,max],[true,max,true,1],[true,min,true,-2],
  [true,max,true,1,true,max],Array(8).fill([true,-1]).flat(),
  [...Array(7).fill([false,max]).flat(),true,max-6]];
module.exports={programs,rows};
