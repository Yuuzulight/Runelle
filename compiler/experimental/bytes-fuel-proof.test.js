'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');

// Exhaust the local transition relation, independently of source fixtures.
// 'stop' distinguishes exhaustion from a visit that exactly fills the budget.
// This checks arithmetic only. See BYTES_NATIVE_V1.md for the control-flow
// argument that makes this transition sufficient at each emission boundary.
test('grouped fuel matches single visits at every start and group size',()=>{
  let pairs=0;
  for (let start=0;start<=10000;start++) {
    let used=start, stop=false;
    for (let size=1;size<=10001;size++) {
      if (used===10000) stop=true;
      else used++;
      const sum=(start+size)>>>0;
      const exhausted=sum>10000;
      if (stop!==exhausted || used!==(exhausted ? 10000 : sum))
        assert.fail(JSON.stringify({start,size,used,stop}));
      pairs++;
    }
  }
  assert.equal(pairs,100020001);
});
