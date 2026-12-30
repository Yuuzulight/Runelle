'use strict';
// Trusted checkout only. No executable inputs or user-controlled paths.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const pins=require('./qualification-pins.json');

function tests(tap,expected){
  const lines=tap.trim().split(/\r?\n/);
  assert.equal(lines.filter(l=>/^ok \d+ - /.test(l)).length,expected);
  assert.doesNotMatch(tap,/^not ok |# (skip|todo)\b(?! 0$)/mi);
  for(const [key,n] of Object.entries({tests:expected,pass:expected,fail:0,cancelled:0,skipped:0,todo:0})){
    assert.deepEqual(lines.filter(l=>l.startsWith('# '+key+' ')),['# '+key+' '+n]);
  }
}
function observations(key,output){
  const {count,fields,sha256}=pins[key];
  const rows=output.split(/\r?\n/).filter(l=>l.startsWith('{')).map(JSON.parse).filter(r=>r.name);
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
  const portable=['a64','calls','darwin','repeats','slots','win64'];
  const elf=['image','linux-pair','source'];
  const files=names(__dirname);
  assert.deepEqual(files,[...portable,...elf].map(n=>n+'.test.js').sort());
  assert.deepEqual(names(wasm),['direct.test.js','pair.test.js']);
  if(!linux)console.log('Assigned exclusively to Linux:',elf.join(', '));
  const list=files.filter(f=>linux||!elf.includes(f.slice(0,-8))).map(f=>join(__dirname,f));
  list.push(...names(wasm).map(f=>join(wasm,f)));
  const tap=run(['--test','--test-reporter=tap','--test-concurrency=1',...list]);
  process.stdout.write(tap);
  tests(tap,linux?51:34);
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
