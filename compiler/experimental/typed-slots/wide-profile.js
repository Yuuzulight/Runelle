'use strict';
// Closed replay metadata. Never accept external profile or artifact paths.
const assert=require('node:assert/strict');
function profile(four,allocated=false){
  assert(!(four&&allocated));
  const ir=require('./index'),source=require('./source'),image=require('./image');
  const selected=allocated ? {
    flag:'--allocated',count:48,rows:require('./allocated-fixtures').allocatedRows(),
    pins:require('./allocated-pins.json'),compile:ir.compileAllocated,
    compileSource:source.compileAllocatedSource,build:image.buildAllocatedImage
  } : four ? {
    flag:'--four-sites',count:28,rows:require('./four-fixtures').fourRows(),
    pins:require('./four-pins.json'),compile:ir.compileFourSites,
    compileSource:source.compileFourSource,build:image.buildFourImage
  } : {
    flag:'--wide-pairs',count:48,rows:require('./wide-pair-fixtures').widePairRows(),
    pins:require('./wide-image-pins.json'),compile:ir.compileWidePair,
    compileSource:source.compileWidePairSource,build:image.buildWidePairImage
  };
  const {rows,pins,count}=selected;
  assert.equal(rows.length,count);
  assert.equal(pins.length,count/2);
  assert.equal(new Set(pins.map(p=>p.source)).size,pins.length);
  for(const [i,p] of pins.entries()){
    assert.equal(p.index,i);
    if(allocated||four)for(const j of [0,1])rows[2*i+j][2].used=p.used;
  }
  return selected;
}
module.exports={profile};
