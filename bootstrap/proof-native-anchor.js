'use strict';
// Test-harness trust boundary, not an external binary certification API.
// Only the caller holding independently compiled pinned native stage2/3
// bytes and the captured diagnostic trace may create this internal anchor.
const assert=require('node:assert/strict');
const {validate}=require('./proof-trace-validator');
const {SOURCE_BLOB}=require('./proof-trace');
const anchors=new WeakMap();
function createAnchor(compilerBlob,source,stage2,stage3,events){
  assert.equal(compilerBlob,SOURCE_BLOB,'wrong pinned compiler source');
  assert.ok(typeof source==='string'&&source.length<=65536&&Array.isArray(events)&&events.length<=1024);
  assert.ok(Buffer.isBuffer(stage2)&&Buffer.isBuffer(stage3)&&stage2.length<=262144);
  assert.deepEqual(stage2,stage3,'independent native stage outputs differ');
  validate(source,stage2,events);
  const h=Object.freeze({version:1});
  anchors.set(h,{source,raw:Buffer.from(stage2),events:events.map(e=>[...e])});
  return h;
}
function checkAnchor(h,source,raw,events){
  const a=anchors.get(h);
  assert.ok(a,'missing captured native stage2/3 anchor');
  assert.equal(source,a.source,'source differs from captured native compile');
  assert.deepEqual(raw,a.raw,'raw differs from captured native stage2/3 bytes');
  assert.deepEqual(events,a.events,'trace differs from captured diagnostic events');
}
module.exports={createAnchor,checkAnchor};
