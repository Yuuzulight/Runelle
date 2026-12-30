'use strict';
const budgets=[...Array.from({length:151},(_,i)=>i),255,1024,5000,9995,9996,9997,9998,9999,10000];
const {evaluateModule}=require('../../../ir/evaluator');
function expected(mod,fuels){
  const bytes=Buffer.alloc(8*fuels.length);
  for(const [i,fuel] of fuels.entries()){
    const r=evaluateModule(mod,{fuel});
    bytes.writeUInt32LE(r.ok?r.raw>>>0:0,i*8);
    bytes.writeUInt16LE(r.fuelUsed,i*8+4);
    bytes.writeUInt16LE(r.ok?0:{Overflow:1,Division:2,Limit:3}[r.fault],i*8+6);
  }
  return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
}
module.exports={budgets,expected};
