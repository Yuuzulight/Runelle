'use strict';
// Only fixed reviewed source fixtures. No supplied executable or external path.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {evaluateModule}=require('../../../ir/evaluator');
const {validateMachoArm64}=require('../../../bootstrap/prelink-validate');
const {compile}=require('./a64-source');
const {code,checkBridge,checkProgram}=require('./a64-check');
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const {budgets}=require('./pair-traces.json');
const all=[...new Set([...Array.from({length:151},(_,i)=>i),255,1024,5000,9995,9996,9997,9998,9999,10000,...budgets])];
const check=process.argv[2]==='--check-only';
assert.deepEqual(process.argv.slice(2),check?['--check-only']:[]);
assert.equal(process.cwd(),join(__dirname,'../../..'));
if(!check)assert.equal(process.platform+'-'+process.arch,'darwin-arm64');
const rows=[...require('./source-fixtures').sourceCases(),...require('./pair-fixtures').pairRows()];
assert.equal(rows.length,112);
assert.equal(all.length,169);
const fixtures=rows.map(([name,mod,{source,opt,original,want}])=>{
  const args=[join(__dirname,'a64-source.js'),'darwin-arm64','--two-repeats'];
  if(opt)args.push('--optimize');
  const assembly=execFileSync(process.execPath,args,{input:source,encoding:'utf8',timeout:10000});
  const built=compile(source,'darwin-arm64',opt);
  assert.equal(built.assembly,assembly);
  assert.equal(built.type,mod.functions[mod.entry].returnType);
  const expected=Buffer.alloc(all.length*16);
  for(const [i,fuel] of all.entries()){
    const r=evaluateModule(original,{fuel});
    assert.deepEqual(evaluateModule(mod,{fuel}),r);
    if(fuel===10000)assert.equal(r.ok?r.value:r.fault,want);
    const value=r.ok?r.raw:{Overflow:2147483648,Division:2147483649,Limit:2147483650}[r.fault];
    expected.writeBigInt64LE(BigInt(value),16*i);
    expected.writeBigUInt64LE(BigInt(r.fuelRemaining),16*i+8);
  }
  return {name,assembly,expected};
});
// All source listings and the actual Intel host results from run 52664353809.
assert.equal(hash(fixtures.map(f=>hash(f.assembly)).join('\n')),'df69e8d8453ceaca96372e911f07ea053211c925541bbb1352977f1afd41e906');
assert.equal(hash(JSON.stringify(fixtures.map(f=>[f.name,hash(f.expected)]))),'a521e54a588e47a1233717b1a83236b060a7dc3fccb321866372fee03adfe41b');
const bridgeSource=fs.readFileSync(join(__dirname,'a64-bridge.s'));
assert.equal(hash(bridgeSource),'da382d89a92d9d1e0929f75754b1f73bd4cf4fdef4d13fc197173d6399df507f');
console.log('112 A64 assembly and Intel native result pins matched');
if(!check)replay();

function replay(){
  const sys=k=>execFileSync('/usr/sbin/sysctl',['-in',k]).toString().trim();
  assert.equal(sys('hw.optional.arm64'),'1');
  assert(['','0'].includes(sys('sysctl.proc_translated')));
  const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'rnarm-'));
  const run=(file,...args)=>execFileSync('/usr/bin/'+file,args,{cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:30000});
  const clang=(...args)=>run('xcrun','--sdk','macosx','clang','-arch','arm64','-mmacosx-version-min=11.0',...args);
  const read=name=>fs.readFileSync(join(cwd,name));
  const write=(file,b)=>fs.writeFileSync(join(cwd,file),b);
  try{
    write('host.c',`
#include <stdint.h>
#include <stdio.h>
typedef struct { uint64_t state, value; } Result;
extern Result probe(uint32_t);
int main(void){
  static const uint32_t fuel[]={${all.join(',')}};
  for(size_t i=0;i<sizeof fuel/sizeof fuel[0];++i){
    Result r=probe(fuel[i]);
    uint64_t status=r.state>>32, remaining=(uint32_t)r.state;
    if(status>3 || remaining>fuel[i] || (r.value>>32) || (status && r.value))return 2;
    int64_t value=status ? 2147483647LL+(int64_t)status : (int32_t)r.value;
    if(fwrite(&value,8,1,stdout)!=1 || fwrite(&remaining,8,1,stdout)!=1)return 1;
  }
  return fflush(stdout)!=0;
}`);
    clang('-O2','-Wall','-Werror','-c','host.c','-o','host.o');
    const host=read('host.o');
    validateMachoArm64(host);
    write('bridge.s',bridgeSource);
    clang('-c','bridge.s','-o','bridge.o');
    const probe=read('bridge.o'),bridge=checkBridge(probe);
    // No program can run until every contribution matches both offline LLVM builds.
    for(const fixture of fixtures){
      write('slots.s',fixture.assembly);
      clang('-c','slots.s','-o','slots.o');
      fixture.object=read('slots.o');
      fixture.text=code(fixture.object,fixture.assembly);
      clang('-c','slots.s','-o','slots.o');
      assert.deepEqual(read('slots.o'),fixture.object);
    }
    const digest=hash(fixtures.map(f=>hash(f.text)).join('\n'));
    assert.equal(digest,'47abbac4f81ee1041d61f644af1d4757ebc4b5f692686e40b8e85170aa585420');
    console.log('LLVM 17 and 19 text pins matched',digest);
    for(const {name,text,object,expected} of fixtures){
      write('slots.o',object);
      assert.deepEqual(read('host.o'),host);
      assert.deepEqual(read('bridge.o'),probe);
      assert.deepEqual(read('slots.o'),object);
      clang('host.o','bridge.o','slots.o','-o','program');
      run('codesign','--force','--sign','-','--timestamp=none','program');
      run('codesign','--verify','--strict','program');
      assert.equal(run('lipo','-archs','program').toString().trim(),'arm64');
      const symbols=run('nm','-g','program').toString().split('\n');
      function address(symbol){
        const lines=symbols.filter(s=>s.endsWith(' T '+symbol));
        assert.equal(lines.length,1);
        return BigInt('0x'+lines[0].split(' ')[0]);
      }
      const image=read('program');
      checkProgram(image,address('_runelle_leaf'),text,address('_probe'),bridge);
      assert.deepEqual(read('program'),image);
      const actual=execFileSync(join(cwd,'program'),[],{cwd,env:{PATH:'/usr/bin:/bin'},timeout:10000});
      assert.deepEqual(actual,expected,name);
      console.log(JSON.stringify({name,object:hash(object),text:hash(text),output:hash(actual)}));
    }
    console.log(fixtures.length,'native Apple Silicon programs,',all.length*fixtures.length,'observations matched');
  }finally{fs.rmSync(cwd,{recursive:true,force:true});}
}
