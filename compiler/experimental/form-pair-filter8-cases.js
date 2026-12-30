'use strict';
const source=require('node:fs').readFileSync(__dirname+'/variable-filter.runelle','utf8').replaceAll('\r\n','\n');
require('node:assert/strict').equal(require('node:crypto').createHash('sha256').update(source).digest('hex'),
  '3c1867eed4736b0f7459c3639b9a1bd9a510fca81e7cd7e97bb0e529f3925531');
const programs=[source,source.replaceAll('Parcel','Ticket').replaceAll('weight','amount')];
const max=2147483647;
const rows=[...require('./form-pair-map8-cases').rows,
  Array(8).fill([false,max]).flat(),Array(8).fill([true,-8]).flat(),
  [false,99,false,99,true,-1], // retain -1 at original index 2
  [true,max,true,1,true,-1], // intermediate overflow despite final mathematical fit
  [true,0,true,-1,true,-2,true,-3],
  [true,1,...Array(7).fill([true,2]).flat()],
  [true,1,true,1,...Array(6).fill([true,-1]).flat()]];
module.exports={programs,rows};
