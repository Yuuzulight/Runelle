'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {verifyExporter,verifyMonitor} = require('../tools/ci/scope-check');
const {bootstrapHostRc6} = require('../tools/ci/package-stage6-release');

const kit = process.env.RUNELLE_SCOPE_KIT;
const src = path.resolve(kit || path.join(__dirname, '..'), 'examples/stage6/scope');
const clean = {PATH:'/usr/bin:/bin', LC_ALL:'C'};
const dummy = process.env.RUNELLE_SCOPE_DUMMY === '1';

test('Stage-6 standalone oscilloscope', {
  skip: process.platform!=='linux' || process.arch!=='x64', timeout:240000
}, async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'r6-scope-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const compiler=kit ? path.join(kit,'bin/rc6') : bootstrapHostRc6(cwd,clean,clean);
  if (dummy && process.env.RUNELLE_SDL_PREFIX) {
    const prefix=path.resolve(process.env.RUNELLE_SDL_PREFIX);
    clean.C_INCLUDE_PATH=path.join(prefix,'include');
    clean.LIBRARY_PATH=path.join(prefix,'lib');
  }
  const out=path.join(cwd,'build');
  execFileSync('bash',[path.join(src,'build.sh'),out,...(dummy?['--dummy']:[])],
    {cwd,env:{...clean,RC6:compiler},timeout:60000});
  const imports=['canvas2d','audio_dsp','signal'].flatMap(m=>['--import-rmi',path.join(out,m+'.rmi')]);
  await t.test('cross-target entry object formats only',()=>{
    for(const [target,magic] of [['win64-coff','6486'],['arm64-macho','cffaedfe'],['arm64-elf','7f454c46']]){
      for(const name of ['export','monitor']){
        const obj=path.join(cwd,name+'-'+target+'.o');
        execFileSync(compiler,[path.join(src,name+'.runelle'),...imports,'--target',target,'-o',obj],{cwd,env:clean});
        const bytes=fs.readFileSync(obj);
        assert.equal(bytes.subarray(0,magic.length/2).toString('hex'),magic);
        if(target==='arm64-elf') assert.equal(bytes.readUInt16LE(18),183);
        if(target==='arm64-macho') assert.equal(bytes.readUInt32LE(4),0x100000c);
      }
    }
  });

  const bin=path.join(cwd,'standalone');
  fs.mkdirSync(bin);
  function relocate(name){
    const exe=path.join(bin,name);
    fs.copyFileSync(path.join(out,name),exe);
    const read=flag=>execFileSync('readelf',['-W',flag,exe],{env:clean,encoding:'utf8'});
    assert.match(read('-l'),/GNU_STACK.* RW /);
    const libs=[...read('-d').matchAll(/NEEDED.*\[(.+?)\]/g)].map(m=>m[1]).sort();
    assert.deepEqual(libs,name==='scope'?['libc.so.6']:['libSDL2-2.0.so.0','libc.so.6']);
  }
  function invoke(name,args,status=0){
    const r=spawnSync('./'+name,args,{cwd:bin,env:{SDL_VIDEODRIVER:'invalid',SDL_AUDIODRIVER:'invalid',LD_LIBRARY_PATH:clean.LIBRARY_PATH},timeout:5000});
    assert.equal(r.status,status,String(r.error||r.stderr));
    assert.equal(r.stderr.length,0);
    if(status)assert.equal(r.stdout.length,0);
    return r.stdout;
  }
  relocate('scope');
  const hash=verifyExporter(invoke);
  await t.test('explicit SDL dummy session and cancellation',{skip:!dummy},()=>{
    relocate('monitor');
    const objects=['monitor','signal','canvas2d','audio_dsp','runtime'].map(n=>path.join(out,n+'.o'));
    execFileSync('cc',['-std=c11','-Wall','-Wextra','-Werror','-DSCOPE_TEST_CANCEL',
      '-no-pie','-Wl,-z,noexecstack',...objects,path.join(src,'dummy.c'),'-l:libSDL2-2.0.so.0',
      '-o',path.join(bin,'cancel')],{cwd,env:clean});
    verifyMonitor(invoke,hash);
  });
});
