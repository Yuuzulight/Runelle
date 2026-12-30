'use strict';
const {profilePure}=require('../../../tools/profiler');
const assert=require('node:assert/strict');
// Only for the pinned key fixture. The baseline pushes each frame,
// argument and binary operand except for the four folded divisions.
module.exports=function profile(source,cases) {
  for(const [name,rows] of Object.entries(cases)) {
    let calls=0,pushes=0;
    for(const [packed,key,want] of rows) {
      const p=profilePure(source.replace('key(0,0)','key('+packed+','+key+')'));
      assert.equal(p.value,want);
      const count=f=>p.functions[f]?.calls||0;
      const args=2*(count('key')+count('days')+count('multiple'))+
        count('delta')+count('feb')+3*(count('prior')+count('pack')+count('shift'));
      const binary=['add','sub','mul','div','eq','lt'].reduce((n,k)=>n+(p.opCounts[k]||0),0);
      calls+=p.opCounts.call;
      pushes+=2+p.opCounts.call+args+2*(binary-4*count('shift'));
    }
    console.error({name,rows:rows.length,calls,pushes});
  }
};
