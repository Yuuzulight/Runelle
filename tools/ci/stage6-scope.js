'use strict';
// Emit on Linux x64. Link on the matching target, then exercise the
// extracted applications from a separate directory with no build PATH.
const assert = require('node:assert/strict');
const {execFileSync,spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {bootstrapHostRc6,validateBinaryFormat} = require('./package-stage6-release');
const root = path.resolve(__dirname,'../..');
const source = path.join(root,'examples/stage6/scope');
const targets = {
  'win64-coff':['win32-x64','coff-x64','pe64-x64'],
  'arm64-macho':['darwin-arm64','macho64-arm64','macho64-arm64'],
  'arm64-elf':['linux-arm64','elf64-arm64','elf64-arm64'],
  'linux-x64':['linux-x64','elf64-x64','elf64-x64'],
};
const hash = data=>createHash('sha256').update(data).digest('hex');
const clean = {PATH:'/usr/bin:/bin',LC_ALL:'C'};
const host = process.platform+'-'+process.arch;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'scope-'));
const objects = ['canvas2d','audio_dsp','signal','export','monitor'];
const extension = t=>t==='win64-coff'?'.obj':'.o';

function emit(dir) {
  assert.equal(host,'linux-x64');
  const compiler=bootstrapHostRc6(tmp,clean,clean);
  console.log('rc6_3.o',hash(fs.readFileSync(compiler+'.o')));
  for(const [target,[,format]] of Object.entries(targets)){
    const out=path.join(dir,target);
    fs.mkdirSync(out,{recursive:true});
    const imports=[];
    for(const [i,name] of objects.entries()){
      const unit=path.join(i<2?path.join(root,'stdlib/stage6'):source,name+'.runelle');
      const obj=path.join(out,name+extension(target));
      const rmi=path.join(tmp,name+'.rmi');
      const args=[unit,'--target',target==='linux-x64'?'x64-elf':target,'-o',obj];
      if(i<3)args.push('--lib','--emit-rmi',rmi);
      if(i>=2)args.push(...imports);
      execFileSync(compiler,args,{cwd:tmp,env:clean,timeout:30000});
      const bytes=fs.readFileSync(obj);
      if(i<3)imports.push('--import-rmi',rmi);
      else validateBinaryFormat(bytes,format,'object');
      execFileSync(compiler,args,{cwd:tmp,env:clean,timeout:30000});
      assert.deepEqual(fs.readFileSync(obj),bytes);
      console.log(target,name,hash(bytes));
    }
  }
}

function replay(dir,target){
  const [platform,,format]=targets[target];
  assert.equal(host,platform);
  const bin=path.join(dir,'app');
  const suffix=process.platform==='win32'?'.exe':'';
  const names=['scope','monitor','cancel'].map(n=>n+suffix);
  const archive=path.join(tmp,'scope.tar.gz');
  const relocated=path.join(tmp,'relocated app');
  fs.mkdirSync(relocated);
  execFileSync('tar',['-czf',archive,...names],{cwd:bin});
  console.log(target,'archive',hash(fs.readFileSync(archive)));
  execFileSync('tar',['-xzf',archive],{cwd:relocated});
  assert.deepEqual(fs.readdirSync(relocated).sort(),names.sort());
  for(const name of names){
    const bytes=fs.readFileSync(path.join(relocated,name));
    assert.deepEqual(bytes,fs.readFileSync(path.join(bin,name)));
    validateBinaryFormat(bytes,format,'executable');
    console.log(name,hash(bytes));
  }
  const env={SDL_VIDEODRIVER:'invalid',SDL_AUDIODRIVER:'invalid'};
  if(process.platform==='win32')env.SystemRoot=process.env.SystemRoot;
  function invoke(name,args,code=0){
    const res=spawnSync(path.join(relocated,name+suffix),args,{cwd:relocated,env,timeout:10000});
    assert.equal(res.status,code,name+' '+args+' status '+res.status+' '+String(res.error||res.stderr));
    assert.equal(res.stderr.length,0);
    if(code)assert.equal(res.stdout.length,0);
    return res.stdout;
  }
  const {verifyExporter,verifyMonitor}=require('./scope-check');
  const digest=verifyExporter(invoke);
  verifyMonitor(invoke,digest);
  console.log(target,'relocated PNG/WAV, SDL dummy submit, cancel and restart passed',String(digest));
}

try {
  const [mode,dir,target]=process.argv.slice(2);
  if(mode==='emit')emit(path.resolve(dir));
  else if(mode==='replay')replay(path.resolve(dir),target);
  else throw Error('Expected emit <out> or replay <build> <target>');
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
