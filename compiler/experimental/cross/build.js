'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {compilePairInline}=require('../linux-x64');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const inputs={
  calendar:['../calendar','key','33f5af49abbff0667ab662eb227d6bc5b1d58e0e425f4bffdd63d5e045c732d8','00c2b6235c65556bd7903ef63776f64a2764a2f932c2787d43b5742aa7df4eef'],
  mana:['../frame-budget','budget','c3bf3850d208f94d5bb0fc7811ad0a36690f73ecbba926922a08a2e49dcdb7ab','58eefda40a083bf03c1270bbb3dc3206018263b6504ca10ee67a0f1d0527491a'],
  aether:['../product','large','ba639cb198264fce05395b57c03d3ff1714b7ab59c6ecf7474a8b33d35422b07','85b5e5b43677e88c6e39ddd629d2d659645bdf440bb4d343a33c85cc5b038c6e'],
  media:['.','command','18ef3d08f138d0eff529737b8e4082c625c14634bc74ab343a5fdd4d0320a1b8','320868a9e4871b30e10df5ccc072228ba92f629d69e269e8e8218a93d83dd3d7']
};
function fixture(key) {
  assert(Object.hasOwn(inputs,key));
  const [path,entry,hash,objectHash]=inputs[key];
  const dir=join(__dirname,path);
  const source=fs.readFileSync(join(dir,entry+'.runelle'),'utf8').replaceAll('\r\n','\n');
  assert.equal(sha(source),hash);
  return {dir,entry,source,objectHash};
}
if(require.main===module) {
  assert.equal(process.argv.length,3);
  const {source}=fixture(process.argv[2]);
  fs.writeFileSync('main.o',compilePairInline(source,'linux-x64').object,{flag:'wx'});
}
module.exports={fixture,sha};
