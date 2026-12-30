'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {trusted,hash}=require('./corpus');
const {corpus}=require('./offset');
const {model}=require('./darwin-model');
const caller=require('./darwin-caller');
const {object,linked,read}=require('./darwin-macho');
const data=corpus(trusted('offset.runelle','051a845a0d9cf53235203841b30577422ef9e0f4a8236e24e9cc81981017af70'));
const source=trusted('offset.c','a3cdbecd927f295860e670ce6d5e7f3c45a8d7c01f9d5c5ab020810cb076da12');
assert.equal(hash(data.payload),'d514ce067b62833ba5744ee171115ff94ce0fd7b3dfb9903596ec9eaf9faf274');
const apple=process.platform==='darwin';
assert(apple || process.platform==='linux');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'offset-macho-'));
const bytes=f=>fs.readFileSync(path.join(cwd,f));
const tool=(file,args,input)=>execFileSync(file,args,{input,cwd,timeout:20000,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}});
try {
  const clang='/usr/bin/clang';
  const ld=apple?'/usr/bin/ld':['/usr/local/swift/usr/bin/ld64.lld','/usr/bin/ld64.lld'].find(f=>fs.existsSync(f));
  const sdk=apple?tool('/usr/bin/xcrun',['--show-sdk-path']).toString().trim():null;
  console.log(tool(clang,['--version']).toString());
  for(const arch of ['x64','arm64']) {
    const cpu=arch==='x64'?'x86_64':'arm64';
    function compile(input,c,file) {
      tool(clang,['-target',cpu+'-apple-macos15','-c','-o',file,
        ...(c?['-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c']:['-x','assembler']),'-'],input);
      return bytes(file);
    }
    const leaf=compile(source,true,'leaf.o');
    const body=read(leaf,arch,false).text.code;
    console.log(arch,'leaf',hash(leaf),body.toString('hex'));
    object(leaf,arch,body);
    for(const negative of [false,true]) {
      const asm=caller(arch,data,negative),plan=model(arch,data,negative);
      const obj=compile(asm,false,'caller.o');
      const text=object(obj,arch,plan.code,plan.sites);
      const corrupted=Buffer.from(obj);
      corrupted[text.rel+7]^=1;
      assert.throws(()=>object(corrupted,arch,plan.code,plan.sites));
      tool(ld,['-arch',cpu,'-platform_version','macos','15.0','15.0','-e','_main',
        '-no_uuid','-o','probe','caller.o','leaf.o',...(apple?['-syslibroot',sdk,'-lSystem']:[])]);
      if(apple) {
        tool('/usr/bin/codesign',['--force','--sign','-','--identifier','org.runelle.offset','--timestamp=none','probe']);
        tool('/usr/bin/codesign',['--verify','--strict','probe']);
      }
      const image=bytes('probe');
      console.log(arch,negative,hash(asm),hash(obj),hash(image));
      linked(image,arch,plan,body,apple);
    }
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
