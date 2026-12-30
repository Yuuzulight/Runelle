'use strict';
// Closed replay only. No source, path, binary or budget from argv.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {evaluateModule}=require('../../../ir/evaluator');
const match=process.argv[2]==='--local-match';
const local=match||process.argv[2]==='--local-forms';
const allocated=process.argv[2]==='--allocated';
const four=process.argv[2]==='--four-sites';
const wide=local||allocated||four||process.argv[2]==='--wide-pairs';
const profile=match?require('./local-match-fixtures').profile():local?require('./local-form-fixtures').profile():wide?require('./wide-profile').profile(four,allocated):null;
const pairs=process.argv[2]==='--pairs';
assert.deepEqual(process.argv.slice(2),wide?[profile.flag]:pairs?['--pairs']:[]);
const {compileSource,compilePairSource}=require('./source');
const {buildImage,buildPairImage}=require('./image');
const {exact,expectedImage}=require('./image-check');
const {sourceCases}=require('./source-fixtures');
const pins=local?profile.pins.map((pin,index)=>({...pin,index,images:(match?require('./local-match-images.json'):require('./local-images.json'))[index]})):wide?profile.pins:pairs?require('./image-pair-pins.json'):require('./image-pins.json');
const historical=require('./image-hashes.json');
const hash=data=>createHash('sha256').update(data).digest('hex');
assert.equal(process.cwd(),join(__dirname,'../../..'));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
assert.equal(pins.length,wide?profile.count/2:pairs?22:13);
assert.equal(historical.length,26);
const rows=wide?profile.rows:pairs?require('./pair-fixtures').pairRows():sourceCases();
if(wide||pairs)assert.deepEqual(pins.map(p=>p.index),Array.from({length:pins.length},(_,i)=>i));
let index=0;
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
    const [name,m,{source,opt,original,want,used}]=rows[2*pin.index+mode];
    assert.equal(hash(source),pin.source);
    assert.equal(opt,!!mode);
    const {object,type}=(wide?profile.compileSource:pairs?compilePairSource:compileSource)(source,'linux-x64',opt);
    assert.equal(hash(object),pin.objects[mode]); // da99af4 or 216d5b3
    const expected=expectedImage(object.subarray(496));
    assert.equal(hash(expected),wide||pairs?pin.images[mode]:historical[index++]);
    const r=evaluateModule(original);
    assert.deepEqual(evaluateModule(m),r);
    assert.equal(r.ok?r.value:r.fault,want);
    assert.equal(type,m.functions[m.entry].returnType);
    if(local||allocated||four||pairs)assert.equal(r.fuelRemaining,10000-used,name);
    const raw=typeof want!=='string'?Number(want):{Overflow:2147483648,Division:2147483649,Limit:2147483650}[want];
    if(r.ok)assert.equal(r.raw,raw,name);
    // Independent fresh API and actual stdin command builds must both
    // reproduce the exact image derived from the historical object pin.
    const built=(match?require('./image').buildMatchImage:local?require('./image').buildLocalImage:wide?profile.build:pairs?buildPairImage:buildImage)(source,'linux-x64',opt);
    assert.equal(built.type,type);
    exact(built.image,expected);
    const args=[join(__dirname,'image.js'),'linux-x64'];
    if(wide)args.push(profile.flag);
    if(pairs)args.push('--two-repeats');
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
