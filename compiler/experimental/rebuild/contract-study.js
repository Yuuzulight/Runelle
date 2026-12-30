'use strict';
// Measure validation overhead with the same trusted worker at both revisions.
// No source or executable selection through arguments. No object execution.
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const corpus=require('./corpus');
const {compilePairInline}=require('../linux-x64');
assert.equal(process.argv.length,2);
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const old=join(__dirname,'../../../../rebuild241');
const git=(...args)=>execFileSync('git',['-C',old,...args]).toString().trim();
assert.equal(git('rev-parse','HEAD'),'b7296ac76596274d19a9b04aa0be8d3bb046ab4f');
assert.equal(git('status','--porcelain'),'');
const worker={baseline:join(old,'compiler/experimental/rebuild/study.js'),session:join(__dirname,'study.js')};
const oracle=corpus.map(({a,b})=>[a,b].map(s=>{
  const {type,object}=compilePairInline(s,'linux-x64');
  assert.equal(type,'Int');
  return createHash('sha256').update(object).digest('hex');
}));
console.log('units,round,mode,shape,edits,compile_ns,peak_kib,worker_ns');
for(const n of [1,4,16]) {
  for(let r=0;r<6;r++) {
    const edit=n===16?[15,6,3,12,0,14][r]:r%n;
    const changes={initial:()=>0,unchanged:()=>0,edit:i=>+(i===edit)};
    if(n>1) changes.all=i=>+(i!==edit);
    const order=['baseline','session'];
    if((r+n)%2) order.reverse();
    for(const mode of order) {
      const start=process.hrtime.bigint();
      const raw=execFileSync(process.execPath,[worker[mode],'child',String(n),String(r),'session','confirm'],
        {timeout:15000,env:{LC_ALL:'C',PATH:process.env.PATH}});
      const wall=Number(process.hrtime.bigint()-start);
      const {results,peak}=JSON.parse(raw);
      assert.deepEqual(results.map(x=>x.shape),Object.keys(changes));
      for(const {shape,ns,hashes} of results) {
        assert.deepEqual(hashes,oracle.slice(0,n).map((pair,i)=>pair[changes[shape](i)]));
        const edits=shape==='unchanged'?0:shape==='edit'?1:n;
        console.log([n,r,mode,shape,edits,ns,peak,wall].join(','));
      }
    }
  }
}
