'use strict';
// Closed replay only. No source, path, binary, budget or flags from argv.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {evaluateModule}=require('../../../ir/evaluator');
const {compileSource}=require('./source');
const {buildImage}=require('./image');
const {exact,expectedImage}=require('./image-check');
const {sourceCases}=require('./source-fixtures');
const pins=require('./image-pins.json');
const hash=data=>createHash('sha256').update(data).digest('hex');
assert.equal(process.argv.length,2);
assert.equal(process.cwd(),join(__dirname,'../../..'));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
assert.equal(pins.length,13);
const rows=sourceCases();
const cwd=fs.mkdtempSync('/tmp/runelle-image-proof-');
const options={cwd,env:{LC_ALL:'C',PATH:'/usr/bin:/bin'},timeout:10000,
  killSignal:'SIGKILL',maxBuffer:131072};
function output(child) {
  assert.ifError(child.error);
  assert.equal(child.signal,null);
  assert.equal(child.stderr.length,0,child.stderr.toString());
  assert.equal(child.status,0);
  return child.stdout;
}
try {
  for(const pin of pins)for(const mode of [0,1]){
    const [name,m,{source,opt,original,want}]=rows[2*pin.index+mode];
    assert.equal(hash(source),pin.source);
    assert.equal(opt,!!mode);
    const {object,type}=compileSource(source,'linux-x64',opt);
    assert.equal(hash(object),pin.objects[mode]); // da99af4 object qualification
    const expected=expectedImage(object.subarray(496));
    const r=evaluateModule(original);
    assert.deepEqual(evaluateModule(m),r);
    assert.equal(r.ok?r.value:r.fault,want);
    assert.equal(type,m.functions[m.entry].returnType);
    const raw=r.ok?r.raw:{Overflow:2147483648,Division:2147483649,Limit:2147483650}[r.fault];
    // Independent fresh API and actual stdin command builds must both
    // reproduce the exact image derived from the historical object pin.
    const built=buildImage(source,'linux-x64',opt);
    assert.equal(built.type,type);
    exact(built.image,expected);
    const args=[join(__dirname,'image.js'),'linux-x64'];
    if(opt)args.push('--optimize');
    const image=output(spawnSync(process.execPath,args,{...options,input:source}));
    exact(image,expected);
    const file=join(cwd,'fixture');
    fs.writeFileSync(file,image,{flag:'wx',mode:0o500});
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try {
      fs.unlinkSync(file);
      exact(fs.readFileSync(fd),expected);
      // Execute the same now-unlinked inode, never reopen a supplied path.
      const result=output(spawnSync('/proc/self/fd/3',[],{...options,stdio:['ignore','pipe','pipe',fd]}));
      assert.equal(result.length,32);
      for(const offset of [0,16]){
        assert.equal(result.readBigInt64LE(offset),BigInt(raw),name);
        assert.equal(result.readBigUInt64LE(offset+8),BigInt(r.fuelRemaining),name);
      }
      console.log(JSON.stringify({name,type,bytes:image.length,sha256:hash(image),want,remaining:r.fuelRemaining}));
    } finally { fs.closeSync(fd); }
  }
  console.log(pins.length*2,'reproducible static images,',pins.length*4,'native observations matched');
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
