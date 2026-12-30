'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {trusted,hash}=require('./corpus');
const {corpus}=require('./offset');
const {model}=require('./darwin-model');
const caller=require('./darwin-caller');
const {object,linked}=require('./darwin-macho');
const data=corpus(trusted('offset.runelle','051a845a0d9cf53235203841b30577422ef9e0f4a8236e24e9cc81981017af70'));
const source=trusted('offset.c','a3cdbecd927f295860e670ce6d5e7f3c45a8d7c01f9d5c5ab020810cb076da12');
assert.equal(hash(data.payload),'d514ce067b62833ba5744ee171115ff94ce0fd7b3dfb9903596ec9eaf9faf274');
const host=require('./darwin-grant')();
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const wire=read('darwin-manifest.json');
assert.deepEqual(process.argv.slice(2),[]);
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'offset-macho-'));
const bytes=f=>fs.readFileSync(path.join(cwd,f));
const tool=(file,args,input)=>execFileSync('/usr/bin/'+file,args,{input,cwd,timeout:20000,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}});
try {
  for(const arch of ['x64','arm64']) {
    const cpu=arch==='x64'?'x86_64':'arm64';
    const ref=read('darwin-'+arch+'.s');
    function compile(input,c,file) {
      tool('clang-18',['-target',cpu+'-apple-macos15','-c','-o',file,
        ...(c?['-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c']:['-x','assembler']),'-'],input);
      return bytes(file);
    }
    function link(leaf) {
      // Same basename for both outputs, including the arm64 ad hoc identifier.
      tool('ld64.lld-18',['-arch',cpu,'-platform_version','macos','15.0','15.0','-e','_main',
        '-no_uuid','-o','probe','caller.o',leaf]);
      return bytes('probe');
    }
    for(const id of ['positive','negative']) {
      const session=host.begin(host.grant(arch,id),arch,id,wire,data.payload);
      const asm=caller(arch,data,id==='negative'),plan=model(arch,data,id==='negative');
      session.inputs(JSON.stringify([hash(source),hash(ref),hash(asm)]));
      const leaf=compile(source,true,'leaf.o'),control=compile(ref,false,'control.o');
      const obj=compile(asm,false,'caller.o');
      const body=Buffer.from(session.body,'hex');
      object(leaf,arch,body);
      object(control,arch,body);
      const text=object(obj,arch,plan.code,plan.sites);
      for(const pos of [text.offset+plan.sites[0],text.rel,text.rel+4,text.rel+7]) {
        const bad=Buffer.from(obj); bad[pos]^=1;
        assert.throws(()=>object(bad,arch,plan.code,plan.sites));
      }
      session.objects(JSON.stringify([hash(leaf),hash(obj)]));
      const reference=link('control.o'),image=link('leaf.o');
      const result=linked(image,arch,plan,body);
      linked(reference,arch,plan,body);
      assert(image.equals(reference),'Independent link');
      for(const pos of [4,result.offset+plan.sites[0],result.offset+result.code.length-1]) {
        const bad=Buffer.from(image); bad[pos]^=1;
        assert.throws(()=>linked(bad,arch,plan,body));
      }
      session.consume(hash(bytes('probe')));
      assert.throws(()=>session.consume(hash(image)),/Lifetime/);
      console.log(arch,id,plan.sites.length,'calls verified offline',hash(image));
    }
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
