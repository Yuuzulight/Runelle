'use strict';
// No user-supplied source, paths, tools or images.

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash,trusted}=require('./corpus');
const {rows,payload}=require('./pair-data');
const {coff}=require('./pair-pe');
const {object,inspect}=require('./single-pe');
const issuer=require('./single-grant')();
const {caller}=require('./single-code');
const tools={
  'clang.exe':'57e32b1ea2456f12f97bf802453171bbff12d56b2c486b4eca0c75343c0cda2c',
  'lld-link.exe':'6590ac0122cd5e11fcd05cc9cd5b7ad01cb89961487b9b81c4330fb59abcb5d9'
};
const source=trusted('pair.c','3303d889bc39514ac8c84f42daaf6018634b01bbbb0c29d5a579d38c0652899b');
assert.equal(process.platform+'-'+process.arch,'win32-x64');
const local=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const ref=local('pair-windows.s');
const wire=local('single-manifest.json'),baseline=local('pair-manifest.json');
assert.deepEqual(process.argv.slice(2),['--run']);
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
  for(const index of rows.keys()) {
    const session=issuer.begin(issuer.grant(index),process.platform+'-'+process.arch,index,wire,baseline,payload);
    const asm=caller(index);
    session.inputs(JSON.stringify([hash(source),hash(ref),hash(asm)]));
    const leaf=compile('leaf.obj',source,true),control=compile('control.obj',ref);
    const body=coff(control);
    assert.deepEqual(coff(leaf),body);
    const obj=compile('caller.obj',asm);
    object(obj,index);
    for(const pos of [obj.readUInt32LE(44),obj.readUInt32LE(44)+8,obj.readUInt32LE(40)+36]) {
      const bad=Buffer.from(obj); bad[pos]^=1;
      assert.throws(()=>object(bad,index));
    }
    session.objects(JSON.stringify([hash(leaf),hash(control),hash(obj)]));
    for(const name of ['leaf','control']) {
      tool('lld-link.exe',['/entry:single','/nodefaultlib','/machine:x64','/subsystem:console',
        '/timestamp:0','/nxcompat','/out:'+name+'.exe','caller.obj',name+'.obj']);
    }
    const pe=read('leaf.exe');
    assert(pe.equals(read('control.exe')),'Independent link');
    inspect(pe,index,body);
    const opt=pe.readUInt32LE(60)+24,start=pe.readUInt32LE(opt+260);
    for(const pos of [opt+16,opt+120,start+15,start+36,start+252,start+272]) {
      const bad=Buffer.from(pe); bad[pos]^=1;
      assert.throws(()=>inspect(bad,index,body));
    }
    session.consume(hash(read('leaf.exe')));
    const r=require('node:child_process').spawnSync(path.join(cwd,'leaf.exe'),[],
      {cwd,env,timeout:5000,maxBuffer:1024,windowsHide:true});
    assert.ifError(r.error);
    assert.equal(r.signal,null);
    assert.equal(r.stdout.length+r.stderr.length,0);
    const result=session.finish(r.status);
    assert.throws(()=>session.finish(r.status),/Lifetime/);
    console.log('single',index,r.status.toString(16),result);
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
