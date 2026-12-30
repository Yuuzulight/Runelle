'use strict';
// Closed replay metadata. Never accept external profile or artifact paths.
const assert=require('node:assert/strict');
function profile(four){
  const rows=four?require('./four-fixtures').fourRows():require('./wide-pair-fixtures').widePairRows();
  const pins=four?require('./four-pins.json'):require('./wide-image-pins.json');
  const count=four?28:48;
  assert.equal(rows.length,count);
  assert.equal(pins.length,count/2);
  assert.equal(new Set(pins.map(p=>p.source)).size,pins.length);
  for(const [i,p] of pins.entries()){
    assert.equal(p.index,i);
    if(four)for(const j of [0,1])rows[2*i+j][2].used=p.used;
  }
  return {count,rows,pins,flag:four?'--four-sites':'--wide-pairs',
    compile:four?require('./index').compileFourSites:require('./index').compileWidePair,
    compileSource:four?require('./source').compileFourSource:require('./source').compileWidePairSource,
    build:four?require('./image').buildFourImage:require('./image').buildWidePairImage};
}
module.exports={profile};
