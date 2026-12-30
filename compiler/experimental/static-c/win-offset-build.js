'use strict';
// Measurement only. The compiler and linker never receive user inputs.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash,trusted}=require('./corpus');
const {corpus}=require('./offset');
const caller=require('./win-offset-caller');
const tools={
  'clang.exe':'57e32b1ea2456f12f97bf802453171bbff12d56b2c486b4eca0c75343c0cda2c',
  'lld-link.exe':'6590ac0122cd5e11fcd05cc9cd5b7ad01cb89961487b9b81c4330fb59abcb5d9'
};
const source=trusted('offset.c','a3cdbecd927f295860e670ce6d5e7f3c45a8d7c01f9d5c5ab020810cb076da12');
const reference=trusted('win-offset.s','44aba286540f6973c89d4146156c31e2986000f622e2c196b71c9ad30d819a91');
const data=corpus(trusted('offset.runelle','051a845a0d9cf53235203841b30577422ef9e0f4a8236e24e9cc81981017af70'));
assert.equal(hash(data.payload),'d514ce067b62833ba5744ee171115ff94ce0fd7b3dfb9903596ec9eaf9faf274');
assert.equal(process.platform+'-'+process.arch,'win32-x64');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'offset-'));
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
  console.log(file,hash(b),hash(input));
  for(let i=0;i<b.readUInt16LE(2);i++){
    const at=20+40*i,n=b.readUInt16LE(at+32),r=b.readUInt32LE(at+24);
    const text=b.subarray(b.readUInt32LE(at+20),b.readUInt32LE(at+20)+b.readUInt32LE(at+16));
    console.log(b.toString('ascii',at,at+8).replaceAll('\0',''),text.length,hash(text),n,hash(b.subarray(r,r+n*10)));
    if(i===0)console.log(text.subarray(0,70).toString('hex'),text.subarray(-85).toString('hex'));
  }
}
try {
  compile('offset.obj',source,true);
  compile('ref.obj',reference);
  for(const negative of [false,true]) {
    compile('caller.obj',caller(data,negative));
    for(const name of ['offset','ref']) {
      tool('lld-link.exe',['/entry:start','/nodefaultlib','/machine:x64','/subsystem:console',
        '/timestamp:0','/nxcompat','/out:'+name+'.exe','caller.obj',name+'.obj']);
    }
    assert.deepEqual(read('offset.exe'),read('ref.exe'));
    console.log('PE',hash(read('offset.exe')));
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
