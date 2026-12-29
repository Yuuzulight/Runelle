'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const statisticsTestEnv = require('./statistics-test-env');
const { build, prepare, result, verifyImage, runStatistics } = require('./statistics-linux-cli');
const { validate } = require('./form-object-check');
const { statistics, ascii, bounds } = require('./form-module-cases');
const { texts } = require('./form-win64-text');
const root = path.resolve(__dirname,'../..');
const sources = [statistics,ascii,bounds];
const [entry,...libs] = ['examples/statistics/digits.runelle','stdlib/ascii.runelle','stdlib/bounds.runelle']
  .map(p=>path.join(root,p));
const mode = 'experimental-linux-x64-statistics';
const supported = process.platform === 'linux' && process.arch === 'x64';

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'linux statistics '));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  function invoke(args,env={}) {
    const p = spawnSync(process.execPath,[path.join(root,'cli.js'),...args],{
      cwd,encoding:'utf8',timeout:30000,env:statisticsTestEnv(env)
    });
    if (p.error) throw p.error;
    return p;
  }
  function refused(args,code,env) {
    const p = invoke(['--format=json',mode,...args],env);
    assert.equal(p.status,1,p.stdout+p.stderr);
    const e = JSON.parse(p.stdout);
    assert.equal(e.command,mode);
    assert.equal(e.ok,false);
    assert.equal(e.diagnostic.code,code,p.stdout);
  }
  return { cwd,invoke,refused };
}

test('Linux statistics has explicit syntax, no implicit native fallback or target switch',t=>{
  const { cwd,refused } = workspace(t);
  const args = [entry,'--input','sample.bin',...libs];
  for(const bad of [[],args.slice(1),args.slice(0,-1),[...args,'--native'],
    [...args,'--target','linux-x64'],[entry,'--input','--format=json',...libs]])
    refused(bad,'Usage');
  if(!supported){
    refused(args,'UnsupportedTarget');
    assert.throws(()=>runStatistics(sources,Buffer.alloc(0)),/UnsupportedTarget/);
    return;
  }
  const sample=path.join(cwd,'sample.bin');
  fs.writeFileSync(sample,Buffer.alloc(1));
  refused(args,'UnsupportedToolchainOverride',{RUNELLE_LINK:'not-accepted'});
  refused(args,'UnsupportedToolchainOverride',{RUNELLE_KERNEL32:'not-accepted'});
  refused([entry,'--input','sample.bin',...libs.slice().reverse()],'UnsupportedStatisticsSource');
  fs.writeFileSync(path.join(cwd,'other.runelle'),statistics.replace('digitSum=','Sum='));
  refused(['other.runelle',...args.slice(1)],'UnsupportedStatisticsSource');
  fs.writeFileSync(path.join(cwd,'other.runelle'),'program return 1');
  refused(['other.runelle',...args.slice(1)],'UnsupportedStatisticsSource');
  fs.writeFileSync(path.join(cwd,'other.runelle'),ascii.replace('48,58','47,58'));
  refused([entry,'--input','sample.bin','other.runelle',libs[1]],'UnsupportedStatisticsSource');
  refused([entry,'--input','.',...libs],'File');
  refused([entry,'--input','/dev/null',...libs],'File');
  fs.writeFileSync(sample,Buffer.alloc(257));
  refused(args,'InputLimit');
});

if(supported){
  test('Linux statistics verifies the fixed linked image and rejects mutations in memory only',()=>{
    const input=Buffer.alloc(0);
    const { image,symbols,sections,code,expected }=build(sources,input);
    const { object }=prepare(sources,input);
    validate(object,code);
    for(const i of [0,18,136,152,196,232,414,432,480,object.length-1]){
      const bad=Buffer.from(object);bad[i]^=1;
      assert.throws(()=>validate(bad,code));
    }
    verifyImage(image,symbols,sections,code);
    for(const i of [0,16,24,32,56,68,72,80,124,180,4096,4096+0x5e0,4096+10349]){
      const bad=Buffer.from(image);bad[i]^=1;
      assert.throws(()=>verifyImage(bad,symbols,sections,code));
    }
    assert.throws(()=>verifyImage(image,symbols+symbols,sections,code));
    const good=require('./form-text').encode(expected);
    assert.equal(result(good,expected),expected.value);
    for (const i of [0,8,16,79]){
      const bad=Buffer.from(good);bad[i]^=1;
      assert.throws(()=>result(bad,expected));
    }
  });

  test('Linux statistics and run-modules return the same text and JSON on fixed inputs',t=>{
    const { cwd,invoke }=workspace(t);
    const samples=texts.filter(f=>!f.values).concat({
      input:fs.readFileSync(path.join(root,'examples/statistics/sample.txt')),
      value:'bytes=10 digits=4 digitSum=12'
    });
    for(const {input,value} of samples){
      fs.writeFileSync(path.join(cwd,'sample input.bin'),input);
      const args=[entry,'--input','sample input.bin',...libs];
      const oracle=invoke(['run-modules',...args]);
      assert.equal(oracle.status,0,oracle.stderr);
      assert.equal(oracle.stdout,value+'\n');
      const native=invoke([mode,...args],{PATH:cwd});
      assert.equal(native.status,0,native.stderr);
      assert.equal(native.stderr,'');
      assert.equal(native.stdout,oracle.stdout);
      if([0,35,256].includes(input.length)){
        const json=invoke([mode,...args,'--format=json']);
        assert.equal(json.status,0,json.stdout+json.stderr);
        assert.deepEqual(JSON.parse(json.stdout),{
          schemaVersion:'1.0',command:mode,ok:true,exitCode:0,result:value
        });
      }
      console.log('Linux native parity',value);
    }
  });
}
