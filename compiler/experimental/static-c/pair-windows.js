'use strict';
// No user-supplied source, paths, tools or images.

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash,trusted}=require('./corpus');
const {rows,payload}=require('./pair-data');
const {windows}=require('./pair-caller');
const tools={
  'clang.exe':'57e32b1ea2456f12f97bf802453171bbff12d56b2c486b4eca0c75343c0cda2c',
  'lld-link.exe':'6590ac0122cd5e11fcd05cc9cd5b7ad01cb89961487b9b81c4330fb59abcb5d9'
};
const source=trusted('pair.c','3303d889bc39514ac8c84f42daaf6018634b01bbbb0c29d5a579d38c0652899b');
assert.equal(process.platform+'-'+process.arch,'win32-x64');
const {coff,inspect}=require('./pair-pe');
const {check}=require('./pair');
const issuer=require('./pair-grant')();
const local=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const manifest=local('pair-manifest.json'),ref=local('pair-windows.s');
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
  for(const [index,row] of rows.entries()) {
    const halves=[];
    for(const entry of ['low','high']) {
      const scope=['win32-x64',index,entry];
      const session=issuer.begin(issuer.grant(...scope),...scope,manifest,payload);
      const assembly=windows(row);
      session.inputs(JSON.stringify([hash(source),hash(ref),hash(assembly)]));
      const leaf=compile('leaf.obj',source,true),control=compile('control.obj',ref);
      const obj=compile('caller.obj',assembly);
      const body=coff(control);
      assert.deepEqual(coff(leaf),body);
      coff(obj,row);
      const bad=Buffer.from(obj);
      bad[bad.readUInt32LE(44)+8]^=1;
      assert.throws(()=>coff(bad,row));
      session.objects(JSON.stringify([hash(leaf),hash(obj)]));
      for(const name of ['pair','control']) {
        tool('lld-link.exe',['/entry:'+entry,'/nodefaultlib','/machine:x64','/subsystem:console',
          '/timestamp:0','/nxcompat','/out:'+name+'.exe','caller.obj',name==='pair'?'leaf.obj':'control.obj']);
      }
      const pe=read('pair.exe');
      assert(pe.equals(read('control.exe')),'Independent link');
      inspect(pe,row,entry,body);
      const opt=pe.readUInt32LE(60)+24,start=pe.readUInt32LE(opt+260);
      for(const pos of [opt+16,opt+120,start+15,start+39,start+64]) {
        const changed=Buffer.from(pe); changed[pos]^=1;
        assert.throws(()=>inspect(changed,row,entry,body));
      }
      session.consume(hash(read('pair.exe')));
      const r=require('node:child_process').spawnSync(path.join(cwd,'pair.exe'),[],
        {cwd,env,timeout:5000,maxBuffer:1024,windowsHide:true});
      assert.ifError(r.error);
      assert.equal(r.signal,null);
      assert(Number.isInteger(r.status));
      assert.equal(r.stdout.length+r.stderr.length,0);
      halves.push(BigInt(r.status>>>0));
      assert.throws(()=>session.consume(hash(pe)),/Lifetime/);
    }
    console.log(row,check(...row,halves[0]|(halves[1]<<32n)));
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
