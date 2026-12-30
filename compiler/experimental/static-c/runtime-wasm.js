'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash}=require('./corpus');
const {prepare,report}=require('./runtime-driver');
const {isolate}=require('./runtime-module');
assert.equal(process.platform+'-'+process.arch,'win32-x64');
const {c,caller,sessions}=prepare('windows-wasm32',process.argv.slice(2));
const pins={
  'clang.exe':'57e32b1ea2456f12f97bf802453171bbff12d56b2c486b4eca0c75343c0cda2c',
  'wasm-ld.exe':'6590ac0122cd5e11fcd05cc9cd5b7ad01cb89961487b9b81c4330fb59abcb5d9'
};
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parts-wasm-'));
const read=f=>fs.readFileSync(path.join(cwd,f));
const env={SystemRoot:process.env.SystemRoot,TEMP:cwd,TMP:cwd};
function tool(name,args,input) {
  const exe=path.join('C:/Program Files/LLVM/bin',name);
  assert.equal(hash(fs.readFileSync(exe)),pins[name]);
  execFileSync(exe,args,{cwd,env,input,timeout:15000});
}
try {
  tool('clang.exe',['--target=wasm32-unknown-unknown','-c','-o','parts.o',
    '-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c','-'],c+caller);
  const objects=JSON.stringify([hash(read('parts.o'))]);
  for(const session of sessions) session.objects(objects);
  tool('wasm-ld.exe',['--no-entry','--export=parts_word','--strip-all','-o','parts.wasm','parts.o']);
  const b=read('parts.wasm'),image=isolate(b);
  for(const i of [0,18,43,80,b.length-1]) {
    const bad=Buffer.from(b); bad[i]^=1;
    assert.throws(()=>isolate(bad),/Link/);
  }
  const mod=new WebAssembly.Module(image);
  assert.deepEqual(WebAssembly.Module.imports(mod),[]);
  assert.deepEqual(WebAssembly.Module.exports(mod),[{name:'parts_word',kind:'function'}]);
  const results=[];
  for(const {session,frame} of sessions) {
    const frame=session.consume(hash(image));
    const instance=new WebAssembly.Instance(mod);
    const value=instance.exports.parts_word(frame.readInt32LE(),frame.readInt16LE(4));
    const out=Buffer.alloc(8);
    out.writeBigUInt64LE(value);
    results.push(session.finish(out));
  }
  report(results);
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
