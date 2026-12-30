'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const {join}=require('node:path');
const {compileSource}=require('./source');
const {buildImage}=require('./image');
const {expectedImage,exact}=require('./image-check');
const target='linux-x64';
const supported=process.platform==='linux'&&process.arch==='x64';
const linux={skip:!supported};
const source='system return add(40,2)';
const tools=supported&&['ld','as','objcopy','readelf'].every(name=>fs.existsSync('/usr/bin/'+name));

function refused(input,pattern,...args) {
  const child=spawnSync(process.execPath,[join(__dirname,'image.js'),...args],
    {input,timeout:10000,maxBuffer:131072});
  assert.ifError(child.error);
  assert.equal(child.signal,null);
  assert.equal(child.status,1);
  assert.equal(child.stdout.length,0);
  assert.match(child.stderr.toString(),pattern);
}

test('image command accepts only explicit Linux x64 source mode',()=>{
  for(const t of ['windows-x64','linux-arm64','darwin-x64',undefined])
    assert.throws(()=>buildImage(source,t),/Requires Linux x64/);
  refused(source,/Usage/);
  refused(source,/Requires Linux x64/,'windows-x64');
  refused(source,/Usage/,target,'--run');
  refused(source,/Usage/,target,'input.o');
  if(!supported) refused(source,/Requires Linux x64/,target);
});

test('bad input never yields an image, including dead unsupported code',linux,()=>{
  for(const [input,reason] of [
    ['system return add(true,1)',/Type at line 1/],
    ['program input Bytes return 1',/UnsupportedBytes/],
    ['program return 0\njob',/Syntax at line 2/],
    ['program fn f(x:Int)->Int{return f(x)} return 0',/Unknown/],
    ['program fn s(x:Int,i:Int)->Int{return x} return if true {1} else {repeat(1,repeat(1,1,s),s)}',/Unsupported slots/],
    [source.padEnd(8193),/Invalid scalar source/],
    [Buffer.from([0xff]),/UTF-8|utf-8/],
    [compileSource(source,target).object,/\S/],
    [JSON.stringify({functions:[],entry:0}),/\S/],
  ]) refused(input,reason,target,'--optimize');
  assert.throws(()=>buildImage({},target),/Invalid scalar source/);
  assert.throws(()=>buildImage(source,target,false,{}),/Invalid compiler options/);
});

// Exercise failure paths in isolated processes. The compiler itself has no
// tool injection option. No test ever launches an object or damaged image.
function simulate(body,pattern) {
  const script=`
    const fs=require('node:fs');
    const cp=require('node:child_process');
    const run=cp.execFileSync;
    cp.execFileSync=(file,args,options)=>{${body}};
    const {buildImage}=require('./image');
    try {buildImage('system return 1','linux-x64');}
    catch(e){console.error(e.message);process.exitCode=1;}
  `;
  const p=spawnSync(process.execPath,['-e',script],{cwd:__dirname,timeout:10000});
  assert.ifError(p.error);
  assert.equal(p.status,1);
  assert.equal(p.stdout.length,0);
  assert.match(p.stderr.toString(),pattern);
}

test('absent and unsupported tools fail closed',linux,()=>{
  simulate("throw Object.assign(Error(),{code:'ENOENT'});",/^Missing Linux toolchain\n$/);
  simulate("return Buffer.from('different tool');",/^Unsupported Linux toolchain\n$/);
});

test('reject a damaged linker output even on reported success',{skip:!tools},()=>{
  simulate(`
    const out=run(file,args,options);
    if(file==='/usr/bin/ld'&&args.includes('-static')){
      const path=options.cwd+'/result', image=fs.readFileSync(path);
      image[4097]^=1;
      fs.writeFileSync(path,image);
    }
    return out;
  `,/^Linked image mismatch\n$/);
});

test('every single-byte position, truncation and trailing bytes are checked',linux,()=>{
  const expected=expectedImage(compileSource(source,target).object.subarray(496));
  const copy=Buffer.from(expected);
  exact(copy,expected);
  for(let i=0;i<copy.length;i++){
    copy[i]^=1;
    assert.throws(()=>exact(copy,expected),/Linked image mismatch/);
    copy[i]^=1;
  }
  assert.throws(()=>exact(copy.subarray(0,-1),expected),/Linked image mismatch/);
  assert.throws(()=>exact(Buffer.concat([copy,Buffer.alloc(1)]),expected),/Linked image mismatch/);
});
