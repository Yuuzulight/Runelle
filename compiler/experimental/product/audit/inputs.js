'use strict';
const assert=require('node:assert/strict');
// All data synthetic. Timings cover caller-shaped examples and ABI stress.
module.exports=function distributions() {
  const low=[],high=[],boundary=[],guards=[],wide=[],fallback=[];
  let seed=0x44927ab3;
  const next=()=>seed=(Math.imul(1664525,seed)+1013904223)>>>0;
  const T=12582912;
  for(let i=0;i<256;i++) {
    const cols=(1+i%64)*256, q=Math.floor((T-1)/cols);
    low.push([1+(i>>>6)+4*((next()>>>8)%Math.floor(q/4)),cols]);
    high.push([q+1+(i>>>6)+4*((next()>>>8)%2048),cols]);
    const n=i>>>2,b=(n+1)*256;
    boundary.push([Math.floor((T-1)/b)-1+i%4,b]);
    const a=(next()|0x80000000),c=(next()|0x80000000);
    guards.push([[0,a],[c,0],[a,c],[a,i+1],[i+1,c],[0,i+1],[i+1,0],[q+1+i,cols]][i%8]);
    wide.push(i%2?[a,c]:[0x40000000+(next()>>>2),0x40000000+(next()>>>2)]);
  }
  for (const v of [low,high,boundary,guards,wide]) {
    for (let i=v.length-1;i>0;i--) {
      const j=Math.floor(next()/2**32*(i+1));
      [v[i],v[j]]=[v[j],v[i]];
    }
    assert.equal(new Set(v.map(r=>r.join(','))).size,256);
  }
  for(let i=0;i<256;i++) fallback.push([guards,low,high,wide][i%4][i]);
  return {low,high,boundary,guards,wide,fallback};
};
