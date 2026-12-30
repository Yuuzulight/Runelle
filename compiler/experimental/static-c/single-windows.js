'use strict';
// No user-supplied source, paths, tools or images.

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash,trusted}=require('./corpus');
const {rows}=require('./pair-data');
const {caller}=require('./single-code');
const tools={
  'clang.exe':'57e32b1ea2456f12f97bf802453171bbff12d56b2c486b4eca0c75343c0cda2c',
  'lld-link.exe':'6590ac0122cd5e11fcd05cc9cd5b7ad01cb89961487b9b81c4330fb59abcb5d9'
};
const source=trusted('pair.c','3303d889bc39514ac8c84f42daaf6018634b01bbbb0c29d5a579d38c0652899b');
assert.equal(process.platform+'-'+process.arch,'win32-x64');
const local=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const ref=local('pair-windows.s');
assert.deepEqual(process.argv.slice(2),[]);
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parts-'));
const read=f=>fs.readFileSync(path.join(cwd,f));
const env={SystemRoot:process.env.SystemRoot,TEMP:cwd,TMP:cwd};
function tool(name,args,input) {
  const exe=path.join('C:/Program Files/LLVM/bin',name);
  assert.equal(hash(fs.readFileSync(exe)),tools[name]);
  execFileSync(exe,args,{cwd,env,input,timeout:15000});
}
function compile(file,input,c=false) {
  tool('clang.exe',['--target=x86_64-pc-windows-msvc','-c','-o',file,
    ...(c?['-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c']:['-x','assembler']),'-'],input);
  const b=read(file);
  b.writeUInt32LE(0,4);
  fs.writeFileSync(path.join(cwd,file),b);
  return b;
}
try {
  const leaf=compile('leaf.obj',source,true),control=compile('control.obj',ref);
  console.log('LEAVES',hash(leaf),hash(control));
  for(const index of rows.keys()) {
    const asm=caller(index),obj=compile('caller.obj',asm);
    for(const name of ['leaf','control']) {
      tool('lld-link.exe',['/entry:single','/nodefaultlib','/machine:x64','/subsystem:console',
        '/timestamp:0','/nxcompat','/out:'+name+'.exe','caller.obj',name+'.obj']);
    }
    assert(read('leaf.exe').equals(read('control.exe')));
    console.log('PINS',hash(asm),hash(obj),hash(read('leaf.exe')));
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
