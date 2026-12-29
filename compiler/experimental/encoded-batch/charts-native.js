'use strict';
const fs=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {validate,linked}=require('../bytes-native-checks');
const stage=require('./scan-stage');

module.exports=function build(cwd) {
  const {api}=require('../chart-witness/native')(cwd);
  const read=name=>fs.readFileSync(join(cwd,name));
  const write=(name,data)=>fs.writeFileSync(join(cwd,name),data);
  const tool=(file,args)=>execFileSync(file,args,{cwd,timeout:15000,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  const codes=new Map();
  for (const name of ['extract','classic']) {
    const {obj,code}=stage(tool,read,24,name==='extract');
    const renamed=Buffer.from(obj);
    assert.equal(renamed.write(name,471,'ascii'),7);
    const restored=Buffer.from(renamed);
    restored.write('extract',471);
    validate(restored,code);
    write(name+'.o',renamed);
    codes.set(name,code);
  }
  tool('cc',['-std=c11','-O3','-Wall','-Werror','-fPIC','-shared',join(__dirname,'charts-host.c'),
    'extract.o','classic.o','-Wl,-z,noexecstack,--fatal-warnings','-o','scan.node']);
  const exe=read('scan.node'),symbols=String(tool('readelf',['-Ws','scan.node']));
  const sections=String(tool('readelf',['-WS','scan.node']));
  for (const [name,code] of codes) {
    const index=linked(exe,symbols,sections,code,name);
    const bad=Buffer.from(exe);
    bad[index]^=1;
    assert.throws(()=>linked(bad,symbols,sections,code,name),assert.AssertionError);
  }
  return {chart:api.run, ...require(join(cwd,'scan.node'))};
};
