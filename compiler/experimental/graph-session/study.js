'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {sequence}=require('./fixtures');
const {compilePairModules}=require('../linux-x64');
const {createGraphSession,pair}=require('./session');
const clean=rs=>rs.map(r=>compilePairModules(r.entry,r.libraries,pair.target));
function digest({object,type}) {
  assert.equal(type,'Int');
  return createHash('sha256').update(object).digest('hex');
}
function child(n,mode) {
  assert([1,8].includes(n)&&['clean','cache'].includes(mode));
  const steps=sequence(n);
  // Resolve lazy modules identically without seeding either measured arm.
  clean(steps.initial);
  const build=mode==='clean'?clean:createGraphSession(pair);
  const results=[];
  for(const [shape,requests] of Object.entries(steps)) {
    const start=process.hrtime.bigint();
    const output=build(requests);
    const ns=Number(process.hrtime.bigint()-start);
    results.push({shape,ns,hashes:output.map(digest)});
  }
  return {results,rss:process.resourceUsage().maxRSS};
}
function study(rounds) {
  let state=rounds===6?6173:83147;
  console.log('graphs,round,mode,revision,ns,peak_kib,worker_ns');
  for(const n of [1,8]) {
    const expected=Object.entries(sequence(n)).map(([shape,rs])=>({shape,hashes:clean(rs).map(digest)}));
    let order;
    for(let r=0;r<rounds;r++) {
      if(r%2===0) {
        state=(Math.imul(state,1664525)+1013904223)>>>0;
        order=state>>>31?['clean','cache']:['cache','clean'];
      } else order.reverse();
      for(const mode of order) {
        const start=process.hrtime.bigint();
        const raw=execFileSync(process.execPath,[__filename,'child',String(n),mode],
          {timeout:15000,env:{PATH:process.env.PATH,LC_ALL:'C'}});
        const wall=Number(process.hrtime.bigint()-start);
        const {results,rss}=JSON.parse(raw);
        assert.deepEqual(results.map(({shape,hashes})=>({shape,hashes})),expected);
        for(const {shape,ns} of results) console.log([n,r,mode,shape,ns,rss,wall].join(','));
      }
    }
  }
}
const mode=process.argv[2];
if(mode==='child'&&process.argv.length===5)
  console.log(JSON.stringify(child(+process.argv[3],process.argv[4])));
else {
  assert(process.argv.length===3&&['pilot','confirm'].includes(mode));
  study(mode==='pilot'?6:12);
}
