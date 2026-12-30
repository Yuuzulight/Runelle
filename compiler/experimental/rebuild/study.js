'use strict';
// Closed compiler-only measurement. No generated object is linked or run.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {compilePairInline}=require('../linux-x64');
const {compileBatch}=require('../cross/batch');
const {createSession}=require('./session');
const corpus=require('./corpus');
const target='linux-x64';
const digest=({object,type})=>{
  assert.equal(type,'Int');
  return createHash('sha256').update(object).digest('hex');
};
function baseline(input) {
  const output=[];
  for(let i=0;i<input.length;i+=4) output.push(...compileBatch(input.slice(i,i+4),target));
  return output;
}
function index(n,round,phase) {
  // Preselect confirmation edits across the size range, including both
  // largest fixtures. The pilot simply walked the first six positions.
  return n===16 && phase==='confirm'?[15,6,3,12,0,14,10,1,8,2,9,11][round]:round%n;
}
function states(n,round,phase) {
  const initial=Array(n).fill('a');
  const edit=initial.slice();
  edit[index(n,round,phase)]='b';
  const sets={initial,unchanged:initial,edit};
  if(n>1) sets.all=edit.map(v=>v==='b'?'a':'b');
  return sets;
}
function child(n,round,mode,phase) {
  assert(['pilot','confirm'].includes(phase));
  assert([1,4,16].includes(n)&&Number.isInteger(round)&&round>=0&&round<12);
  assert(['baseline','session'].includes(mode));
  const compile=mode==='baseline'?baseline:createSession(target);
  const results=[];
  for(const [shape,versions] of Object.entries(states(n,round,phase))) {
    const input=versions.map((v,i)=>corpus[i][v]);
    const start=process.hrtime.bigint();
    const objects=compile(input);
    const ns=Number(process.hrtime.bigint()-start);
    results.push({shape,ns,hashes:objects.map(digest)});
  }
  return {results,peak:process.resourceUsage().maxRSS};
}
function study(rounds) {
  const oracle=corpus.map(c=>Object.fromEntries(['a','b'].map(v=>[v,digest(compilePairInline(c[v],target))])));
  let seed=rounds===6?39177:2973;
  const bit=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>31;};
  console.log('units,round,mode,shape,edits,compile_ns,peak_kib,worker_ns');
  for(const n of [1,4,16]) {
    let order;
    for(let r=0;r<rounds;r++) {
      if(r%2===0) order=bit()?['session','baseline']:['baseline','session'];
      else order.reverse();
      const phase=rounds===6?'pilot':'confirm';
      const expected=states(n,r,phase);
      for(const mode of order) {
        const start=process.hrtime.bigint();
        const raw=execFileSync(process.execPath,[__filename,'child',String(n),String(r),mode,phase],
          {timeout:15000,env:{LC_ALL:'C',PATH:process.env.PATH}});
        const wall=Number(process.hrtime.bigint()-start);
        const {results,peak}=JSON.parse(raw);
        assert.deepEqual(results.map(x=>x.shape),Object.keys(expected));
        for(const {shape,ns,hashes} of results) {
          assert.deepEqual(hashes,expected[shape].map((v,i)=>oracle[i][v]));
          const edits=shape==='unchanged'?0:shape==='edit'?1:n;
          console.log([n,r,mode,shape,edits,ns,peak,wall].join(','));
        }
      }
    }
  }
}
assert.equal(process.platform+'-'+process.arch,target);
const mode=process.argv[2];
if(mode==='child' && process.argv.length===7)
  console.log(JSON.stringify(child(+process.argv[3],+process.argv[4],process.argv[5],process.argv[6])));
else {
  assert(process.argv.length===3 && ['pilot','confirm'].includes(mode));
  study(mode==='pilot'?6:12);
}
