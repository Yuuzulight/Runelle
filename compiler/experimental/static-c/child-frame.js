'use strict';
// Data-only receiver. Collect at most one record. No bytes become visible to
// the consumer until stdout and stderr end and the child closes successfully.
module.exports=function receiver() {
  const record=Buffer.alloc(8);
  let used=0,outEnd=false,errEnd=false,failure,closed=false;
  function refuse(reason) {
    if(closed) throw Error('Lifetime');
    if(!failure) {
      failure=reason;
      record.fill(0);
    }
    return false;
  }
  function output(chunk) {
    if(closed) throw Error('Lifetime');
    if(failure) return false;
    if(outEnd || !Buffer.isBuffer(chunk) || chunk.length>8-used) return refuse('Output');
    record.set(chunk,used);
    used+=chunk.length;
    return true;
  }
  function close(status,signal) {
    if(closed) throw Error('Lifetime');
    closed=true;
    if(failure) throw Error(failure);
    if(signal!==null || status!==0) throw Error('Child status');
    if(!outEnd || !errEnd || used!==8) throw Error('Incomplete');
    return record;
  }
  return Object.freeze({output,refuse,close,
    stdoutEnd(){if(outEnd || closed) throw Error('Lifetime'); outEnd=true;},
    stderrEnd(){if(errEnd || closed) throw Error('Lifetime'); errEnd=true;}
  });
};
