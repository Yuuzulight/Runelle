'use strict';
const {profilePure}=require('../../../tools/profiler');
function profile(source,cases) {
  for(const [name,rows] of Object.entries(cases)) {
    let selected=0,divisions=0;
    for(const [packed,key,want] of rows) {
      const result=profilePure(source.replace('key(0,0)','key('+packed+','+key+')'));
      require('node:assert/strict').equal(result.value,want);
      divisions+=result.opCounts.div||0;
      selected+=4*(result.functions.shift?.calls||0);
    }
    console.error({name,selected,divisions});
  }
}
module.exports=profile;
