'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {fixture,sha}=require('./build');
const {compileBatch}=require('./batch');
const {compilePairInline}=require('../linux-x64');
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const rounds={pilot:6,confirm:12}[process.argv[2]];
assert(process.argv.length===3 && Number.isInteger(rounds));
const keys=['calendar','mana','aether','media'];
const sources=keys.map(k=>fixture(k).source);
const build=xs=>compileBatch(xs,'linux-x64');
const expected=sources.map(s=>compilePairInline(s,'linux-x64'));
for(const [i,v] of expected.entries()) assert.equal(sha(v.object),fixture(keys[i]).objectHash);
for(const target of [undefined,'linux-arm64','darwin-arm64','win32-x64'])
  assert.throws(()=>compileBatch(sources,target),/Unsupported target/);
for(const bad of [null,[],[...sources,sources[0]]]) assert.throws(()=>build(bad),/Invalid batch/);
for(const bad of [Array(1),[null],['é'.repeat(32769)]]) assert.throws(()=>build(bad),/Invalid source/);
for(const i of [0,1,2,3]) {
  const invalid=sources.slice();
  invalid[i]=invalid[i].replace('(0,0)','(0,1)');
  assert.throws(()=>build(invalid),/Invalid pair entry/);
  assert.deepEqual(build(sources.slice(0,i+1)),expected.slice(0,i+1));
}
const duplicate=build([sources[2],sources[2]]);
duplicate[0].object[0]^=1;
assert.deepEqual(duplicate[1],expected[2]);
const cwd=fs.mkdtempSync('/tmp/scalar-build-');
function worker(list) {
  execFileSync(process.execPath,[join(__dirname,'worker.js'),...list],
    {cwd,timeout:15000,env:{LC_ALL:'C',PATH:process.env.PATH}});
}
function measure(order,version) {
  const start=process.hrtime.bigint();
  if(version==='single') for(const key of order) worker([key]);
  else worker(order);
  const elapsed=process.hrtime.bigint()-start;
  for(const key of keys) {
    const file=join(cwd,key+'.o');
    assert.deepEqual(fs.readFileSync(file),expected[keys.indexOf(key)].object);
    fs.unlinkSync(file);
  }
  return elapsed;
}
try {
  console.log('round,mode,order,wall_ns');
  let state=rounds===6?0x17684:0x408113;
  const draw=n=>Math.floor((state=(Math.imul(state,1664525)+1013904223)>>>0)*n/2**32);
  let versions;
  for(let i=0;i<rounds;i++) {
    const order=keys.slice();
    for(let j=3;j>0;j--) {const t=draw(j+1);[order[j],order[t]]=[order[t],order[j]];}
    if(i%2===0) versions=draw(2)?['single','batch']:['batch','single'];
    else versions.reverse();
    for(const version of versions) console.log([i,version,order.join('-'),measure(order,version)].join(','));
  }
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
