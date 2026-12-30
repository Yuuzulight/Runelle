'use strict';
// Test-only fixed sources and object names, in a fresh harness directory.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {fixture}=require('./build');
const {compilePairInline}=require('../linux-x64');
const keys=process.argv.slice(2);
assert([1,4].includes(keys.length) && new Set(keys).size===keys.length);
const sources=keys.map(k=>fixture(k).source);
const results=keys.length===1?[compilePairInline(sources[0],'linux-x64')]:
  require('./batch').compileBatch(sources,'linux-x64');
for(const [i,key] of keys.entries())
  fs.writeFileSync(key+'.o',results[i].object,{flag:'wx'});
