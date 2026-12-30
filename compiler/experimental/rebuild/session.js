'use strict';
const {compilePairInline}=require('../linux-x64');
const budget=128*1024;

// Independent private pair sources only. No imports, flags, file paths,
// external compiler hooks, persisted entries or changes of target.
function createSession(target) {
  if(target!=='linux-x64') throw new Error('Unsupported target');
  let previous=new Map(),busy=false;
  return function compile(sources) {
    if(busy) throw new Error('Busy session');
    busy=true;
    try {
      if(!Array.isArray(sources)) throw new Error('Invalid batch');
      const count=sources.length;
      if(!Number.isInteger(count)||count<1||count>16) throw new Error('Invalid batch');
      const input=[];
      for(let i=0;i<count;i++) {
        const s=sources[i];
        if(typeof s!=='string'||s.length>65536||Buffer.byteLength(s)>65536)
          throw new Error('Invalid source');
        input.push(s);
      }
      const next=new Map(),results=[];
      let free=budget;
      for(const source of input) {
        const prior=next.get(source)||previous.get(source);
        const value=prior||compilePairInline(source,target);
        if(!next.has(source)) {
          const charge=source.length*2+value.object.length;
          if(charge<=free) {
            // Detach sliced keys from potentially much larger strings.
            const key=prior?prior.key:Buffer.from(source,'utf16le').toString('utf16le');
            next.set(key,prior||{key,type:value.type,object:value.object});
            free-=charge;
          }
        }
        // Nothing returned aliases retained storage, even via .buffer.
        // Unretained misses are already fresh standalone allocations.
        if(prior||next.has(source)) {
          const object=Buffer.alloc(value.object.length);
          value.object.copy(object);
          results.push({type:value.type,object});
        } else results.push(value);
      }
      previous=next;
      return results;
    } finally {busy=false;}
  };
}
module.exports={createSession};
