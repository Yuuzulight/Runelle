'use strict';

// Data-only reference for the one entry jump. The source owns all indices.
// No input buffer, destination or instruction stream is accepted.
const assert = require('node:assert/strict');

function checkedWord({site,target,pc,slots,offset,capacity}) {
  for (const n of [site,target,pc,offset,capacity])
    assert(Number.isInteger(n) && n >= -2147483648 && n <= 2147483647);
  assert.equal(site,1);
  assert.equal(pc,6);
  assert(target === pc && target < capacity && capacity === 7);
  assert.equal(offset,target-(site+4));
  assert.deepEqual(slots,[1,2,3,4]);
  const result = Buffer.of(233,0,0,0,0,195,195);
  result.writeInt32LE(offset,site);
  assert.equal(site+4+result.readInt32LE(site),target);
  return result;
}

module.exports = function check() {
  const plan = {site:1,target:6,pc:6,slots:[1,2,3,4],offset:1,capacity:7};
  const word = checkedWord(plan);
  assert.equal(word.toString('hex'),'e901000000c3c3');
  let rejected = 0;
  for (const [key,values] of Object.entries({
    site:[-1,0,2,4,6,7,2147483647],target:[-1,0,1,4,5,7,8,2147483648],
    pc:[5,7],capacity:[-1,0,5,6,8],
    slots:[[],[1,2,3],[1,2,2,4],[2,1,3,4],[1,2,3,5],[1,2,3,4,1,2,3,4]],
    offset:[-2147483649,-2147483648,-1,0,1.5,2,2147483647,2147483648,NaN,'1'],
  })) {
    for (const value of values) {
      assert.throws(()=>checkedWord({...plan,[key]:value}),assert.AssertionError);
      rejected++;
    }
  }
  console.log(rejected,'malformed forward fixup plans rejected without execution');
  return word;
};
