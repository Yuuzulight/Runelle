'use strict';
// No user-supplied source, paths, tools or images.
const {host,target,coff,inspect,checkCaller}=require('./win-offset-proof');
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
  return b;
}
try {
  const run=process.argv[2]==='--run';
  assert.deepEqual(process.argv.slice(2),run?['--run']:[]);
  const issuer=host();
  const wire=fs.readFileSync(path.join(__dirname,'win-offset-manifest.json'),'utf8').replaceAll('\r\n','\n');
  for(const id of ['positive','negative']) {
    const session=issuer.begin(issuer.grant(id),id,target,wire,data.payload);
    const assembly=caller(data,id==='negative');
    session.inputs(JSON.stringify([hash(source),hash(reference),hash(assembly)]));
    const leaf=compile('offset.obj',source,true),control=compile('ref.obj',reference);
    const obj=compile('caller.obj',assembly);
    assert.deepEqual(coff(leaf),coff(control));
    const text=coff(obj,true);
    checkCaller(text,data.args,session.image.text);
    const broken=Buffer.from(obj);
    broken[broken.readUInt32LE(44)+8]^=1;
    assert.throws(()=>coff(broken,true));
    session.objects(JSON.stringify([hash(leaf),hash(control),hash(obj)]));
    for(const name of ['offset','ref']) {
      tool('lld-link.exe',['/entry:start','/nodefaultlib','/machine:x64','/subsystem:console',
        '/timestamp:0','/nxcompat','/out:'+name+'.exe','caller.obj',name+'.obj']);
    }
    const pe=read('offset.exe');
    assert.deepEqual(pe,read('ref.exe'));
    inspect(pe,text);
    const opt=pe.readUInt32LE(60)+24,start=pe.readUInt32LE(opt+260);
    for(const at of [opt+120,start+10,start+6027+39,start+7168]) {
      const bad=Buffer.from(pe); bad[at]^=1;
      assert.throws(()=>inspect(bad,text));
    }
    session.consume(hash(read('offset.exe')));
    console.log(id,'checked',hash(pe));
    if(run) {
      const r=require('node:child_process').spawnSync(path.join(cwd,'offset.exe'),[],
        {cwd,env,timeout:5000,maxBuffer:1024,windowsHide:true});
      assert.ifError(r.error);
      assert.equal(r.status,session.image.exit);
      assert.equal(r.stdout.length+r.stderr.length,0);
      console.log(id,'native exit',r.status,'expected records',data.expected.length);
    }
    assert.throws(()=>session.consume(hash(pe)),/Lifetime/);
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
