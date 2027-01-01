'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const {bootstrapHostRc6} = require('../tools/ci/package-stage6-release');

const src = path.resolve(__dirname, '../examples/stage6/scope');
const clean = {PATH:'/usr/bin:/bin', LC_ALL:'C'};
const dummy = process.env.RUNELLE_SCOPE_DUMMY === '1';

function decode(png, hz) {
  assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 128);
  assert.equal(png.readUInt16BE(24), 0x0806);
  const chunks = [];
  for (let i=8; i<png.length;) {
    const end = i + 8 + png.readUInt32BE(i);
    assert.ok(end+4 <= png.length);
    if (zlib.crc32) assert.equal(zlib.crc32(png.subarray(i+4,end)),png.readUInt32BE(end));
    if (png.toString('ascii',i+4,i+8)==='IDAT') chunks.push(png.subarray(i+8,end));
    i = end+4;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  assert.equal(raw.length, 128*1025);
  const rgba = Buffer.alloc(128*1024);
  for (let y=0; y<128; y++) {
    assert.equal(raw[y*1025],0);
    raw.copy(rgba,y*1024,y*1025+1,(y+1)*1025);
  }
  const pixel = (x,y) => rgba.readUInt32BE((y*256+x)*4);
  assert.equal(pixel(0,0),0x0b1726ff);
  assert.equal(pixel(32,24),0x223a4dff);
  assert.equal(pixel(64,8),hz===125 ? 0xffb753ff : 0x223a4dff);
  assert.equal(pixel(192,8),hz===250 ? 0xffb753ff : 0x223a4dff);
  for (let x=0;x<256;x++) {
    const y = 72-Math.trunc(45*Math.sin(2*Math.PI*hz*x/8000));
    assert.equal(pixel(x,y),0x6af4c5ff,`trace ${hz} Hz at ${x}`);
  }
  return rgba;
}

function pcm(wav,hz) {
  assert.equal(wav.length,556);
  assert.equal(wav.subarray(0,44).toString('hex'),
    '524946462402000057415645666d74201000000001000100401f0000803e0000020010006461746100020000');
  for(let i=0;i<256;i++){
    const expected=Math.round(32767*0.75*Math.sin(2*Math.PI*hz*i/8000));
    assert.equal(wav.readInt16LE(44+i*2),expected || 0);
  }
  return wav.subarray(44);
}

test('Stage-6 standalone oscilloscope', {
  skip: process.platform!=='linux' || process.arch!=='x64', timeout:240000
}, async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'r6-scope-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const compiler=bootstrapHostRc6(cwd,clean,clean);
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
    const r=spawnSync('./'+name,args,{cwd:bin,env:{SDL_VIDEODRIVER:'invalid',SDL_AUDIODRIVER:'invalid'},timeout:5000});
    assert.equal(r.status,status,String(r.error||r.stderr));
    assert.equal(r.stderr.length,0);
    if(status)assert.equal(r.stdout.length,0);
    return r.stdout;
  }
  relocate('scope');
  for(const args of [[],['--png'],['--other','125'],['--wav','0'],['--png','250','extra']])
    invoke('scope',args,2);
  let hash=14695981039346656037n;
  for(const hz of [125,250]){
    const output=flag=>invoke('scope',[flag,String(hz)]);
    const rgba=decode(output('--png'),hz);
    const samples=pcm(output('--wav'),hz);
    for(const data of [rgba,samples])
      for(const b of data) hash=BigInt.asUintN(64,(hash^BigInt(b))*1099511628211n);
  }

  await t.test('explicit SDL dummy session and cancellation',{skip:!dummy},()=>{
    relocate('monitor');
    for(const args of [[],['--video'],['--dummy','extra']])invoke('monitor',args,2);
    const objects=['monitor','signal','canvas2d','audio_dsp','runtime'].map(n=>path.join(out,n+'.o'));
    execFileSync('cc',['-std=c11','-Wall','-Wextra','-Werror','-DSCOPE_TEST_CANCEL',
      '-no-pie','-Wl,-z,noexecstack',...objects,path.join(src,'dummy.c'),'-l:libSDL2-2.0.so.0',
      '-o',path.join(bin,'cancel')],{cwd,env:clean});
    for(const name of ['monitor','cancel','monitor']){
      const result=invoke(name,['--dummy'],name==='cancel'?4:0);
      if(name==='monitor') assert.equal(result.toString(),hash+'\n');
    }
  });
});
