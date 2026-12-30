'use strict';
// No user-supplied source, paths, tools or images.

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash,trusted}=require('./corpus');
const tools={
  'clang.exe':'57e32b1ea2456f12f97bf802453171bbff12d56b2c486b4eca0c75343c0cda2c',
  'lld-link.exe':'6590ac0122cd5e11fcd05cc9cd5b7ad01cb89961487b9b81c4330fb59abcb5d9'
};
const source=trusted('pair.c','3303d889bc39514ac8c84f42daaf6018634b01bbbb0c29d5a579d38c0652899b');
assert.equal(process.platform+'-'+process.arch,'win32-x64');
const local=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const ref=local('pair-windows.s');
const {object,inspect}=require('./child-pe');
const {coff}=require('./pair-pe');
const {requests}=require('./runtime-driver');
const {input}=require('./runtime-record');
const {source:program}=require('./pair-data');
module.exports=function build(cwd,argv,count) {
  const issuer=require('./child-grant')();
  const wire=local('runtime-manifest.json'),baseline=local('pair-manifest.json'),child=local('child-manifest.json');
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
  const caller=trusted('child-windows.s','14ef51d56624825acd98709ec8c27a6b539b439de0047bfdbe59fb92d5151c98');
  const imports=trusted('child-kernel32.def','58449914a926e9966cc4d1ce6476dcc8f6f74708b4d06e8632b9f7d3e47a0486');

  const inputs=JSON.stringify([source,caller,ref,imports].map(hash));
  const sessions=Array.from({length:count},()=>requests(argv)).flat().map(([x,y])=>{
    const target='win32-x64';
    const session=issuer.begin(issuer.grant(target,x,y),target,input(x,y).toString('hex'),
      program(x,y),wire,baseline,child);
    session.inputs(inputs);
    return session;
  });
  const obj=compile('caller.obj',caller);
  const leaf=compile('leaf.obj',source,true),control=compile('control.obj',ref);
  fs.writeFileSync(path.join(cwd,'kernel32.def'),imports);
  tool('lld-link.exe',['/lib','/def:kernel32.def','/machine:x64','/out:kernel32.lib']);
  const body=coff(control);
  assert.deepEqual(coff(leaf),body);
  object(obj);
  for(const pos of [obj.readUInt32LE(44),obj.readUInt32LE(44)+8,obj.readUInt32LE(40)+124]) {
    const bad=Buffer.from(obj); bad[pos]^=1;
    assert.throws(()=>object(bad));
  }
  const receipts=JSON.stringify([obj,leaf,control,read('kernel32.lib')].map(hash));
  for(const session of sessions) session.objects(receipts);
  for(const name of ['leaf','control']) {
    tool('lld-link.exe',['/entry:start','/nodefaultlib','/machine:x64','/subsystem:console',
      '/timestamp:0','/nxcompat','/out:'+name+'.exe','caller.obj',name+'.obj','kernel32.lib']);
  }
  assert(read('leaf.exe').equals(read('control.exe')));
  const pe=read('leaf.exe');
  inspect(pe,body);
  const opt=pe.readUInt32LE(60)+24,text=pe.readUInt32LE(opt+260),rdata=pe.readUInt32LE(opt+300);
  for(const pos of [opt+16,opt+120,rdata+80,rdata+122,text+11,text+124,text+128,text+224]) {
    const bad=Buffer.from(pe); bad[pos]^=1;
    assert.throws(()=>inspect(bad,body));
  }
  return sessions;
};
