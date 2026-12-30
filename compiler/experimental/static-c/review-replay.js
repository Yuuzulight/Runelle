'use strict';
// Independent interpreter comparisons. No native program launch.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync,execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {cases}=require('./runtime-driver');
const abi=require('./review-intel-abi');
const root=path.resolve(__dirname,'../../..');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'static-review-'));
const file=path.join(dir,'test.runelle');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8').replaceAll('\r\n','\n');
const hash=b=>createHash('sha256').update(b).digest('hex');
function cli(cmd,files,expected,status=0) {
  const r=spawnSync(process.execPath,['cli.js',cmd,...files],{cwd:root,encoding:'utf8',timeout:10000});
  assert.equal(r.status,status,r.stderr);
  assert.equal((r.stdout+r.stderr).trim(),expected);
}
try {
  for(const [name,value] of Object.entries({division:'-3',negate:'true',compose:'14',offset:'42',pair:'42'})) {
    const files=[path.join(__dirname,name+'.runelle')];
    cli('check',files,'OK');
    cli('run',files,value);
  }
  const modules=['imports','helpers'].map(f=>path.join(__dirname,f+'.runelle'));
  cli('check-modules',modules,'OK');
  cli('run-modules',modules,'14');
  const template=read('pair.runelle'),results=[];
  for(const [x,y] of [...cases(),[-7654321,1337]]) {
    fs.writeFileSync(file,template.replace('split(83,2)','split('+x+','+y+')'));
    const fault=y===0?'Division':x===-2147483648 && y===-1?'Overflow':null;
    if(fault) {
      cli('run',[file],fault,1);
      results.push({fault});
    } else {
      const quotient=Math.trunc(x/y)||0,remainder=x-quotient*y,value=quotient+remainder;
      cli('run',[file],String(value));
      results.push({parts:{quotient,remainder},value});
    }
  }
  assert.deepEqual(results.pop(),{parts:{quotient:-5724,remainder:-1333},value:-7057});
  assert.equal(hash(JSON.stringify(results)),'e0e7bdb43f3f25899eec0bfa75094ffdacd60f7e17d0a81649f7911948c94442');
  console.log('CLI examples, modules, 85 outcomes and independent digest matched');
  if(process.platform==='linux' && process.arch==='x64') {
    for(const [f,digest] of [['review-intel.s',abi.entry],['review-intel-ref.s',abi.body]]) {
      const input=read(f).replace(/^\.subsections_via_symbols$/m,'');
      execFileSync('/usr/bin/as',['--64','-o','probe.o'],{cwd:dir,input,timeout:5000});
      execFileSync('/usr/bin/objcopy',['-j','.text','-O','binary','probe.o','text'],{cwd:dir,timeout:5000});
      assert.equal(hash(fs.readFileSync(path.join(dir,'text'))),digest);
    }
    console.log('GNU as reproduced caller and leaf instruction pins');
  }
} finally {fs.rmSync(dir,{recursive:true,force:true});}
