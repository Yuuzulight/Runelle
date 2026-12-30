'use strict';
// Private library experiment only. Independent source units share module
// initialization, never a fuel budget, compiler result, or mutable IR.
const {compilePairInline}=require('../linux-x64');
function compileBatch(sources,target) {
  if(target!=='linux-x64') throw new Error('Unsupported target');
  if(!Array.isArray(sources)) throw new Error('Invalid batch');
  const count=sources.length;
  if(!Number.isInteger(count)||count<1||count>4)
    throw new Error('Invalid batch');
  const checked=[];
  for(let i=0;i<count;i++) {
    const source=sources[i];
    if(typeof source!=='string'||Buffer.byteLength(source)>65536)
      throw new Error('Invalid source');
    checked.push(source);
  }
  // No files are written and no results returned if a later unit fails.
  return checked.map(source=>compilePairInline(source,target));
}
module.exports={compileBatch};
