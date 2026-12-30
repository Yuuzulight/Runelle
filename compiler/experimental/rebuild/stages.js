'use strict';
// Separately remeasure phases. These observations are not additive.
const assert=require('node:assert/strict');
const {lower}=require('../../scalar');
const {inlineText}=require('../inline');
const {productText}=require('../product/lower');
const {compilePairInline}=require('../linux-x64');
const cases=require('./corpus');
const time=fn=>{
  const t=process.hrtime.bigint(),value=fn();
  return [Number(process.hrtime.bigint()-t),value];
};
console.log('pass,unit,version,bytes,object_bytes,lower_ns,verify_encode_ns,whole_ns');
for(let p=0;p<8;p++) for(let i=0;i<16;i++) {
  const c=cases[(i+5*p)%16],v=p%2?'b':'a',s=c[v];
  const [front,ir]=time(()=>lower(s));
  const [back,code]=time(()=>ir.length>2?inlineText(ir):productText(ir));
  const [whole,{object}]=time(()=>compilePairInline(s,'linux-x64'));
  assert.deepEqual(code,object.subarray(480));
  if(p>=2) console.log([p,c.name,v,Buffer.byteLength(s),object.length,front,back,whole].join(','));
}
