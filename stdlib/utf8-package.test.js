'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {runner}=require('../pkg');
test('UTF-8 module works in an offline digest-pinned package and rejects stdlib drift',()=>{
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'runelle-utf8-')));
  try{
    const rootDir=path.join(tmp,'app'),stdlibDir=path.join(tmp,'stdlib');
    fs.mkdirSync(rootDir);fs.mkdirSync(stdlibDir);
    fs.writeFileSync(path.join(rootDir,'runelle.pkg.json'),JSON.stringify({
      schemaVersion:1,name:'utf8-demo',version:'1.0.0',offline:true,
      entry:'main.runelle',stdlib:['utf8'],dependencies:{}
    }));
    fs.copyFileSync(path.join(__dirname,'examples','utf8.runelle'),path.join(rootDir,'main.runelle'));
    const pinned=path.join(stdlibDir,'utf8.runelle');
    fs.copyFileSync(path.join(__dirname,'utf8.runelle'),pinned);
    const opts={rootDir,stdlibDir};
    const first=runner.buildLockfile({...opts,write:true});
    const second=runner.buildLockfile({...opts,write:false});
    assert.equal(first.text,second.text);
    assert.equal(first.lockfileDigest,second.lockfileDigest);
    const checked=runner.checkPackage(opts);
    assert.deepEqual(checked.checkedModules,['stdlib/utf8']);
    assert.equal(checked.moduleCount,1);
    assert.equal(runner.runPackage({...opts,input:Buffer.from('你好')}).value,true);
    assert.equal(runner.runPackage({...opts,input:Buffer.from([237,160,128])}).value,false);
    fs.appendFileSync(pinned,'\n');
    assert.throws(()=>runner.checkPackage(opts),e=>e.detail?.code==='TamperedDigest'||e.code==='TamperedDigest');
    assert.throws(()=>runner.runPackage({...opts,input:Buffer.from('ok')}),e=>e.detail?.code==='TamperedDigest'||e.code==='TamperedDigest');
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
