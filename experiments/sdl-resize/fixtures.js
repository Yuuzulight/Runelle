'use strict';
function packet(sizes) {
  const events = sizes.flatMap(([w,h],i) => [i,1,w,h]);
  return Buffer.from([82,68,82,49,sizes.length+1,...events,sizes.length,2,0,0]);
}
const capacity = [[128,64],[64,128],[128,64]];
const cases = [
  packet([[1,1]]),
  packet([[75,48],[1,1],[63,47],[63,47],[1,128],[128,1],[64,48]]),
  packet(capacity),
];
const bad = [packet([]), packet([[0,1]]), packet([[1,0]]), packet([[129,1]]),
  packet([[1,129]]), packet([[128,65]]), packet([...capacity,[1,1]]),
  packet(Array(8).fill([1,1])), cases[0].subarray(0,-1), Buffer.concat([cases[0],Buffer.of(0)])];
for (const [offset, value] of [[0,0],[4,1],[5,1],[6,2],[6,3],[9,0],[10,1],[11,1],[12,1]]) {
  const copy = Buffer.from(cases[0]);
  copy[offset] = value;
  bad.push(copy);
}
module.exports = { cases, bad };
