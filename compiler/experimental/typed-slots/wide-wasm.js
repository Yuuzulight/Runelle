'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {widePairs}=require('../typed-wasm');
function replay(mod,{source,opt}){
  const target='wasm32-unknown-unknown';
  const args=[require.resolve('../typed-wasm/source'),target,'--wide-pairs'];
  if(opt)args.push('--optimize');
  const bytes=execFileSync(process.execPath,args,{input:source,timeout:10000});
  assert.deepEqual(bytes,widePairs.compileTyped(mod,target).bytes);
  const module=new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module),[]);
  assert.deepEqual(WebAssembly.Module.exports(module).map(e=>e.name),['execute','observe']);
  return {bytes,api:new WebAssembly.Instance(module).exports};
}
module.exports={replay};
