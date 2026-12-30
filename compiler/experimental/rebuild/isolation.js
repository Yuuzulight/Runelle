'use strict';
// Standalone test process only. Count actual compiler calls without a
// production test hook. Restore the export immediately after importing.
const assert=require('node:assert/strict');
const api=require('../linux-x64');
const original=api.compilePairInline;
let calls=0,createSession;
try {
  api.compilePairInline=(s,t)=>{ calls++;return original(s,t); };
  ({createSession}=require('./session'));
} finally {api.compilePairInline=original;}
const target='linux-x64',corpus=require('./corpus');
const a=corpus.map(c=>c.a),b=corpus.map(c=>c.b);
const session=createSession(target),other=createSession(target);
function check(xs,count,compile=session) {
  calls=0;
  assert.deepEqual(compile(xs),xs.map(x=>original(x,target)));
  assert.equal(calls,count);
}
check(a,16);
check(a.slice().reverse(),0);
check(a,16,other);
check([a[1],b[1],b[1],a[1]],1);
check(a,15);
assert.throws(()=>session([...b.slice(0,15),'program']));
check(a,0); // failed replacement retained previous successful generation
check(b,16); // no staged keys leaked
check(a,16); // previous generation evicted
check([a[4],a[4]+' '],1); // bytes differ even though object is the same
const pressure=Array.from({length:16},(_,i)=>a[15].replace('x,1)','x,'+(100+i)+')'));
let free=128*1024,misses=0;
for(const s of pressure) {
  const size=2*s.length+original(s,target).object.length;
  if(size>free) misses++; else free-=size;
}
assert(misses>0 && misses<16);
check(pressure,16);
check(pressure,misses);
check(a,0,other);
console.log('pressure misses',misses,'of 16, rollback and isolation OK');
