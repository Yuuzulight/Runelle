'use strict';
// Check profile selection and dead-code admission before optimizing.
// Never load a COFF file or execute the rejected sources.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {compileWindowsWidePair}=require('./index');
const {compileWide}=require('./win64-source');
assert.equal(process.argv.length,2);
const target='windows-x64';
const rows=require('./wide-pair-fixtures').widePairSources();
const [,mod,{source}]=rows.find(([name])=>name==='nested');
const third=source.replace('return repeat(3,1,outer)','return if true {repeat(3,1,outer)} else {repeat(0,0,s)}');
assert.throws(()=>compileWide(third,target,true),/Unsupported slots instruction: repeat/);
assert.throws(()=>compileWindowsWidePair(mod,'linux-x64'),/Unsupported/);
const invalid=structuredClone(mod);
invalid.functions.at(-1).body.instructions.at(-1).callee=invalid.entry;
assert.throws(()=>compileWindowsWidePair(invalid,target));
const args=Array.from({length:17},(_,i)=>'x'+i+':Int');
const oversized='program fn f('+args+')->Int{return x0} return 1';
for(const [input,...flags] of [
  [source,target,'--two-repeats'],[source,target,'--wide-pairs','--two-repeats'],
  [source,'linux-x64','--wide-pairs'],[third,target,'--wide-pairs','--optimize'],
  [oversized,target,'--wide-pairs','--optimize'],['program return div(true,2)',target,'--wide-pairs']
]){
  const child=spawnSync(process.execPath,[require.resolve('./win64-source'),...flags],{input,timeout:10000});
  assert.equal(child.status,1);
  assert.equal(child.stdout.length,0);
  assert(child.stderr.length>0);
}
console.log('6 Win64 CLI refusals and 3 checked API refusals matched');
