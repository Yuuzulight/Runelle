'use strict';
const {profilePure}=require('../../../tools/profiler');
const assert=require('node:assert/strict');
// In the hash-pinned fixture only multiple() hides a comparison behind a call.
module.exports=function profile(source,cases) {
  for(const [name,rows] of Object.entries(cases)) {
    let total=0, indirect=0;
    for(const [packed,key,want] of rows) {
      const p=profilePure(source.replace('key(0,0)','key('+packed+','+key+')'));
      assert.equal(p.value,want);
      total+=p.opCounts.if;
      indirect+=p.functions.multiple?.calls||0;
    }
    assert(total>indirect);
    console.error({name,rows:rows.length,total,direct:total-indirect});
  }
};
