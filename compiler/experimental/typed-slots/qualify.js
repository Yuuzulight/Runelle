'use strict';
// Trusted checkout only. No executable inputs or user-controlled paths.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const pins=require('./qualification-pins.json');

const {inventory}=require('./platform-cases');
const {parseTap,discoverTestFiles}=require('../../../tools/verify-m1-m2-parity');
const totals={
  linux:'10880 Linux x64 result and remaining fuel pairs matched',
  pairs:'3080 Linux x64 result and remaining fuel pairs matched',
  images:'26 reproducible static images, 52 native observations matched',
  pairImages:'44 reproducible static images, 88 native observations matched',
  windows:'112 native Windows x64 images, 7840 packed observations matched',
  abi:'1680 native canary calls, 476 Windows virtual unwinds matched',
  intel:'112 native Intel macOS programs, 18928 observations matched',
  apple:'112 native Apple Silicon programs, 18928 observations matched'
};
function tests(tap,host){
  parseTap(tap,'typed '+host);
  const required=inventory(host);
  const expected=required.length;
  const lines=tap.trim().split(/\r?\n/);
  const actual=lines.filter(l=>/^ok \d+ - /.test(l)).map(l=>l.replace(/^ok \d+ - /,'').replaceAll('\\#','#'));
  assert.deepEqual(actual.sort(),required.sort(),'Missing, duplicate or unknown test');
  assert.doesNotMatch(tap,/^not ok |# (skip|todo)\b(?! 0$)/mi);
  for(const [key,n] of Object.entries({tests:expected,pass:expected,fail:0,cancelled:0,skipped:0,todo:0})){
    assert.deepEqual(lines.filter(l=>l.startsWith('# '+key+' ')),['# '+key+' '+n]);
  }
}
function observations(key,output){
  assert(Object.hasOwn(pins,key));
  const {count,fields,sha256}=pins[key];
  assert(Number.isSafeInteger(count)&&count>0);
  const last=output.trim().split(/\r?\n/).at(-1);
  if(key==='wasm'){
    const {node,v8,...counts}=JSON.parse(last);
    assert.deepEqual(counts,{sourceModules:68,sourcePairs:10880,extraModules:39,extraPairs:6240});
  }else if(key==='wasmPairs')assert.deepEqual(JSON.parse(last),{modules:44,pairs:3080});
  else {
    assert(Object.hasOwn(totals,key));
    assert.equal(last,totals[key]);
  }
  const rows=output.trim().split(/\r?\n/).slice(0,-1).filter(l=>l.startsWith('{')).map(JSON.parse);
  if(key==='wasmPairs')assert.deepEqual(rows.shift().budgets,require('./pair-traces.json').budgets);
  assert(rows.every(r=>typeof r.name==='string'&&r.name.length>0));
  assert.equal(rows.length,count,key);
  const values=rows.map(r=>fields.map(f=>{assert(Object.hasOwn(r,f),f);return r[f];}));
  assert.equal(createHash('sha256').update(JSON.stringify(values)).digest('hex'),sha256,key);
  return count;
}
function main(host){
  assert.equal(process.argv.length,3);
  assert.equal(process.cwd(),join(__dirname,'../../..'));
  assert.equal(host,process.platform+'-'+process.arch);
  assert(['linux-x64','win32-x64','darwin-x64','darwin-arm64'].includes(host));
  const linux=host==='linux-x64';
  const run=args=>execFileSync(process.execPath,args,{encoding:'utf8',timeout:300000,maxBuffer:4194304});
  const wasm=join(__dirname,'../typed-wasm');
  const names=dir=>fs.readdirSync(dir).filter(f=>f.endsWith('.test.js')).sort();
  const portable=['a64','calls','cross','darwin','repeats','slots','win64'];
  const elf=['image','linux-pair','source'];
  const files=names(__dirname);
  assert.deepEqual(files,[...portable,...elf].map(n=>n+'.test.js').sort());
  assert.deepEqual(names(wasm),['direct.test.js','pair.test.js']);
  const list=files.map(f=>join(__dirname,f));
  list.push(...names(wasm).map(f=>join(wasm,f)));
  const discovered=discoverTestFiles().filter(f=>f.startsWith('compiler/experimental/typed-'));
  assert.deepEqual(discovered.map(f=>join(process.cwd(),f)).sort(),list.slice().sort());
  console.log('Ordinary discovery and parity parser required for',list.length,'typed files on',host);
  const tap=run(['--test','--test-reporter=tap','--test-concurrency=1',...list]);
  process.stdout.write(tap);
  tests(tap,host);
  function replay(key,script,...args){
    const output=run([join(__dirname,script),...args]);
    const count=observations(key,output);
    console.log(key,count,'pinned records matched',output.trim().split(/\r?\n/).at(-1));
  }
  if(linux){
    replay('linux','linux-proof.js','--source');
    replay('pairs','linux-proof.js','--pairs');
    replay('images','image-proof.js');
    replay('pairImages','image-proof.js','--pairs');
    replay('wasm','../typed-wasm/proof.js');
    replay('wasmPairs','../typed-wasm/pair-proof.js');
  }else if(host==='win32-x64'){
    replay('windows','win64-native.js');
    replay('abi','win64-abi.js');
  }else if(host==='darwin-x64')replay('intel','darwin-proof.js');
  else replay('apple','a64-proof.js');
  console.log('Qualified',host);
}
if(require.main===module)main(process.argv[2]);
module.exports={tests,observations};
