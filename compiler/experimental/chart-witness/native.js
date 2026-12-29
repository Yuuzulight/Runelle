'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {validate,linked}=require('../bytes-native-checks');

module.exports=function build(cwd) {
  assert.equal(process.platform,'linux');
  assert.equal(process.arch,'x64');
  const source=fs.readFileSync(join(__dirname,'chart.runelle'),'utf8');
  const wire=require('../bytes-ir-v1').lower(source);
  const plan=require('../bytes-explicit-v3').expand(wire);
  const alloc=require('../bytes-allocation').allocate(wire,plan);
  const object=require('../bytes-native-v1').compileAllocated(wire,plan,alloc);
  const read=file=>fs.readFileSync(join(cwd,file));
  const tool=(file,args,input)=>execFileSync(file,args,{cwd,input,timeout:15000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  const assembly=require('../bytes-explicit-reference').reference(source,true,true,alloc);
  tool('as',['--64','-o','ref.o'],assembly);
  assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=read('ref.bin');
  validate(object,code);
  const damaged=Buffer.from(object);
  damaged[480]^=1;
  assert.throws(()=>validate(damaged,code),assert.AssertionError);
  fs.writeFileSync(join(cwd,'kernel.o'),object);
  execFileSync('rustc',['--crate-type=lib','--emit=obj','-C','opt-level=3',
    '-C','panic=abort','-C','overflow-checks=yes',join(__dirname,'chart.rs'),'-o','chart.o'],
    {cwd,timeout:15000});
  tool('cc',['-std=c11','-O3','-Wall','-Werror','-fPIC','-shared',join(__dirname,'host.c'),
    'kernel.o','chart.o','-Wl,-z,noexecstack,--fatal-warnings','-o','chart.node']);
  const exe=read('chart.node');
  const symbols=String(tool('readelf',['-Ws','chart.node']));
  const sections=String(tool('readelf',['-WS','chart.node']));
  const offset=linked(exe,symbols,sections,code);
  exe[offset]^=1;
  assert.throws(()=>linked(exe,symbols,sections,code),assert.AssertionError);
  return {api:require(join(cwd,'chart.node')),source,wire,plan};
};
