'use strict';
// Only contiguous, ascending equality tests of the same Int parameter
// with literal Int results (including the default). Input already verified.
module.exports=function plan(args) {
  let param,start;
  const values=[];
  while(true) {
    const [test,yes,no]=args;
    if(test[0]!=='eq'||yes[0]!=='const'||yes[1]!=='Int') return null;
    const [x,key]=test[3];
    if(x[0]!=='param'||key[0]!=='const') return null;
    if(!param) {param=x;start=key[2];}
    if(x[2]!==param[2]||key[2]!==start+values.length) return null;
    values.push(yes[2]);
    if(no[0]!=='if') {
      if(no[0]!=='const'||values.length<4) return null;
      values.push(no[2]);
      return {param,start,values};
    }
    args=no[3];
  }
};
