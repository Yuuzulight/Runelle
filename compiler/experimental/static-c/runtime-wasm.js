'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash,trusted}=require('./corpus');
const source=trusted('pair.c','3303d889bc39514ac8c84f42daaf6018634b01bbbb0c29d5a579d38c0652899b');
const pack=trusted('runtime-pack.c','14a50a8f0b801b86bd57d103da85cf498709fcc83362919b81175cc0bb632051');
assert.equal(process.platform+'-'+process.arch,'win32-x64');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parts-wasm-'));
const read=f=>fs.readFileSync(path.join(cwd,f));
const env={SystemRoot:process.env.SystemRoot,TEMP:cwd,TMP:cwd};
function tool(name,args,input) {
  const exe=path.join('C:/Program Files/LLVM/bin',name);
  console.log(name,hash(fs.readFileSync(exe)));
  execFileSync(exe,args,{cwd,env,input,timeout:15000});
}
try {
  tool('clang.exe',['--target=wasm32-unknown-unknown','-c','-o','parts.o',
    '-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c','-'],source+pack);
  console.log('object',hash(read('parts.o')));
  tool('wasm-ld.exe',['--no-entry','--export=parts_word','--strip-all','-o','parts.wasm','parts.o']);
  const b=read('parts.wasm');
  console.log('linked',hash(b),b.toString('hex'));
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
