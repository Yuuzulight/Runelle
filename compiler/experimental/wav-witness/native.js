'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {compile,compileExpression,compileRepeat}=require('../bytes-native-v1');
const {expand}=require('../bytes-explicit-v3');
const {validate,linked}=require('../bytes-native-checks');

module.exports=function build(cwd,allocated=false,ranged=false) {
  assert.equal(process.platform,'linux');
  assert.equal(process.arch,'x64');
  const {source,wire}=compile('pcm16');
  const plan=expand(wire);
  const read=file=>fs.readFileSync(join(cwd,file));
  const tool=(file,args,input)=>execFileSync(file,args,{cwd,input,timeout:15000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  function stage(name,object,assembly) {
    tool('as',['--64','-o','ref.o'],assembly);
    assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const text=read('ref.bin');
    validate(object,text);
    const renamed=Buffer.from(object);
    assert.equal(renamed.write(name,471,'ascii'),7);
    const restored=Buffer.from(renamed);
    restored.write('extract',471);
    validate(restored,text);
    fs.writeFileSync(join(cwd,name+'.o'),renamed);
    return {name,text};
  }
  const old=compileExpression(source);
  assert.equal(old.wire,wire);
  const allocation=allocated?require('../bytes-allocation').allocate(wire,plan):null;
  const certificate=ranged?require('../bytes-ranges').analyze(wire,plan):null;
  const object=ranged?require('../bytes-native-v1').compileRanged(wire,plan,allocation,certificate):
    allocated?require('../bytes-native-v1').compileAllocated(wire,plan,allocation):
    compileRepeat(wire,plan);
  const objects=[
    stage('extract',object,require('../bytes-explicit-reference').reference(source,true,true,allocation,certificate)),
    stage('classic',old.object,require('../bytes-expression-reference').reference(source)),
  ];
  tool('cc',['-std=c11','-O3','-Wall','-Werror','-fPIC','-shared',join(__dirname,'host.c'),
    'extract.o','classic.o','-Wl,-z,noexecstack,--fatal-warnings','-o','guard.node']);
  const exe=read('guard.node');
  const symbols=String(tool('readelf',['-Ws','guard.node']));
  const sections=String(tool('readelf',['-WS','guard.node']));
  for (const {name,text} of objects) {
    const offset=linked(exe,symbols,sections,text,name);
    const bad=Buffer.from(exe);
    bad[offset]^=1;
    assert.throws(()=>linked(bad,symbols,sections,text,name),assert.AssertionError);
  }
  return {api:require(join(cwd,'guard.node')),wire,plan,source};
};
