'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const statisticsTestEnv = require('./statistics-test-env');
const { texts } = require('./form-win64-text');
const root = path.resolve(__dirname, '../..');
const cli = path.join(root, 'cli.js');
const command = 'experimental-statistics';
const entry = path.join(root, 'examples/statistics/digits.runelle');
const libs = ['ascii','bounds'].map(name => path.join(root,'stdlib',name+'.runelle'));
const supported = process.arch === 'x64' && ['win32','linux'].includes(process.platform);

function invoke(args, env = {}, prefix = [cli]) {
  const p = spawnSync(process.execPath, [...prefix,...args], {
    timeout:90000, encoding:'utf8', env:statisticsTestEnv(env)
  });
  if (p.error) throw p.error;
  assert.equal(p.stderr,'');
  return p;
}
function refused(args, code, env, prefix) {
  const p = invoke(['--format=json',command,...args],env,prefix);
  assert.equal(p.status,1,p.stdout);
  const d = JSON.parse(p.stdout);
  assert.equal(d.command,command);
  assert.equal(d.ok,false);
  assert.equal(d.diagnostic.code,code,p.stdout);
}
function inputFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'shared statistics '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,'sample input.bin');
}

test('shared statistics rejects target flags and unsupported hosts before file access',()=>{
  const args = [entry,'--input','missing.bin',...libs];
  for(const bad of [[],args.slice(0,-1),[...args,'--target','linux-x64'],
    [...args,'--native'],[entry,'--input','--format=json',...libs]])
    refused(bad,'Usage');
  if(!supported) refused(args,'UnsupportedTarget');
  // Simulate refusal only. Never use a simulated host to enter a backend.
  for(const [platform,arch] of [['darwin','x64'],['darwin','arm64'],['linux','arm64'],['win32','arm64'],['freebsd','x64']]){
    const stub = 'Object.defineProperties(process,{platform:{value:'+JSON.stringify(platform)+
      '},arch:{value:'+JSON.stringify(arch)+'}});require(process.argv[1])';
    refused(args,'UnsupportedTarget',{},['-e',stub,cli]);
  }
});

if(supported){
  test('shared command enforces the same pinned graph, toolchain and byte bound',t=>{
    const file = inputFile(t);
    const args = [entry,'--input',file,...libs];
    fs.writeFileSync(file,Buffer.alloc(0));
    refused([entry,'--input',file,...libs.slice().reverse()],'UnsupportedStatisticsSource');
    const changed = file+'.runelle';
    fs.writeFileSync(changed,fs.readFileSync(entry,'utf8').replace('digitSum=','sum='));
    refused([changed,...args.slice(1)],'UnsupportedStatisticsSource');
    for(const key of ['RUNELLE_LINK','RUNELLE_KERNEL32'])
      refused(args,'UnsupportedToolchainOverride',{[key]:'disabled'});
    fs.writeFileSync(file,Buffer.alloc(257));
    refused(args,'InputLimit');
  });

  test('shared native statistics agrees with fixed results and the default interpreter',t=>{
    const file = inputFile(t);
    const args = [entry,'--input',file,...libs];
    const fixtures = texts.filter(f=>!f.values).concat({
      input:fs.readFileSync(path.join(root,'examples/statistics/sample.txt')),
      value:'bytes=10 digits=4 digitSum=12'
    });
    assert.equal(fixtures.length,16);
    for(const {input,value} of fixtures){
      fs.writeFileSync(file,input);
      const interpreted = invoke(['run-modules',...args],{RUNELLE_LINK:'ignored'});
      assert.equal(interpreted.status,0,interpreted.stdout);
      assert.equal(interpreted.stdout,value+'\n');
      const native = invoke([command,...args]);
      assert.equal(native.status,0,native.stdout);
      assert.equal(native.stdout,interpreted.stdout);
      if([0,35,256].includes(input.length)){
        const json = invoke([command,...args,'--format=json']);
        assert.equal(json.status,0,json.stdout);
        assert.deepEqual(JSON.parse(json.stdout),{
          schemaVersion:'1.0',command,ok:true,exitCode:0,result:value
        });
      }
      console.log('Shared native parity',value);
    }
  });
}
