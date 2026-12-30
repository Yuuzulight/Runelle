'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {evaluateModule}=require('../../../ir/evaluator');
const {compile}=require('./darwin-source');
const {checkObject,checkLinked}=require('./darwin-check');
const {compileRepeatPair}=require('./index');
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const {budgets}=require('./pair-traces.json');
const prior=[...Array.from({length:151},(_,i)=>i),255,1024,5000,9995,9996,9997,9998,9999,10000];
const all=[...new Set([...prior,...budgets])];
const check=process.argv[2]==='--check-only';
assert.deepEqual(process.argv.slice(2),check?['--check-only']:[]);
assert.equal(process.cwd(),join(__dirname,'../../..'));
if(!check)assert.equal(process.platform+'-'+process.arch,'darwin-x64');
const rows=[...require('./source-fixtures').sourceCases(),...require('./pair-fixtures').pairRows()];
assert.equal(rows.length,112);
const fixtures=rows.map(([name,mod,{source,opt,original,want,trace}])=>{
  const args=[join(__dirname,'darwin-source.js'),'darwin-x64','--two-repeats'];
  if(opt)args.push('--optimize');
  const object=execFileSync(process.execPath,args,{input:source,timeout:10000});
  const built=compile(source,'darwin-x64',opt);
  assert.deepEqual(built.object,object);
  const {text,type}=compileRepeatPair(mod,'linux-x64');
  assert.equal(type,built.type);
  checkObject(object,text);
  const expected=Buffer.alloc(all.length*16);
  const packed=new Map();
  for(const [i,fuel] of all.entries()){
    const r=evaluateModule(original,{fuel});
    assert.deepEqual(evaluateModule(mod,{fuel}),r);
    if(fuel===10000)assert.equal(r.ok?r.value:r.fault,want);
    const status=r.ok?0:{Overflow:1,Division:2,Limit:3}[r.fault];
    const value=BigInt(status?2147483647+status:r.raw);
    expected.writeBigInt64LE(value,i*16);
    expected.writeBigUInt64LE(BigInt(r.fuelRemaining),i*16+8);
    packed.set(fuel,{value,status,remaining:r.fuelRemaining});
  }
  const win=Buffer.alloc(8*budgets.length);
  budgets.forEach((f,i)=>{
    const {value,status,remaining}=packed.get(f);
    win.writeInt32LE(status?0:Number(value),8*i);
    win.writeUInt16LE(f-remaining,8*i+4);
    win.writeUInt16LE(status,8*i+6);
  });
  const grid=trace?budgets:prior;
  const wasm=Buffer.alloc(8*grid.length);
  grid.forEach((f,i)=>{
    const {value,remaining}=packed.get(f);
    wasm.writeBigInt64LE((value<<16n)|BigInt(remaining),8*i);
  });
  if(trace)assert.equal(hash(wasm),trace);
  return {name,object,text,expected,pin:[name,hash(source),hash(text),hash(win)],trace:hash(wasm)};
});
// Ordered Linux source/text and actual Win64 output hashes, then the
// historical Rust and direct V8 traces. Pair traces are checked above.
assert.equal(hash(JSON.stringify(fixtures.map(f=>f.pin))),'bc56c1f6f47e6606e8d1cd184343a52a2fd010a4e359c678959bd05aa4190910');
assert.equal(hash(fixtures.slice(0,68).map(f=>f.trace).join('\n')),'e161a5791b0a14e558f6ad98e3895dd355c0dc37ada0dda2e378e5f9a8cddc0a');
const digest=hash(fixtures.map(f=>hash(f.object)).join('\n'));
assert.equal(digest,'dd4ce5bb32a558e9f5abf2b4f496e85b36da473dbae82d3deb61d6390076c7f3');
console.log('112 object and trace checks, ordered Mach-O digest',digest);
if(!check)replay();

function replay(){
  const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'rnintel-'));
  const run=(file,...args)=>execFileSync('/usr/bin/'+file,args,{cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:30000});
  const clang=(...args)=>run('xcrun','--sdk','macosx','clang','-arch','x86_64','-mmacosx-version-min=11.0',...args);
  const read=name=>fs.readFileSync(join(cwd,name));
  const write=(file,b)=>fs.writeFileSync(join(cwd,file),b);
  try{
    const sys=k=>execFileSync('/usr/sbin/sysctl',['-in',k]).toString().trim();
    assert.equal(sys('machdep.cpu.vendor'),'GenuineIntel');
    assert(['','0'].includes(sys('sysctl.proc_translated')));
    write('host.c',`
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t result; uint64_t remaining; } observation;
extern observation runelle_slots(uint32_t);
int main(void){
  static const uint32_t fuel[]={${all.join(',')}};
  for(size_t i=0;i<sizeof fuel/sizeof fuel[0];++i){
    observation o=runelle_slots(fuel[i]);
    if(fwrite(&o,sizeof o,1,stdout)!=1)return 1;
  }
  return fflush(stdout)!=0;
}`);
    clang('-O2','-Wall','-Werror','-c','host.c','-o','host.o');
    for(const {name,object,text,expected} of fixtures){
      write('slots.o',object);
      clang('host.o','slots.o','-o','probe');
      run('codesign','--force','--sign','-','--timestamp=none','probe');
      run('codesign','--verify','--strict','probe');
      assert.equal(run('lipo','-archs','probe').toString().trim(),'x86_64');
      const symbols=run('nm','-g','probe').toString();
      const matches=[...symbols.matchAll(/^([0-9a-fA-F]+) T _runelle_slots$/gm)];
      assert.equal(matches.length,1);
      const image=read('probe');
      checkLinked(image,BigInt('0x'+matches[0][1]),text);
      assert.deepEqual(read('probe'),image);
      const actual=execFileSync(join(cwd,'probe'),[],{cwd,env:{PATH:'/usr/bin:/bin'},timeout:10000});
      assert.deepEqual(actual,expected,name);
      console.log(JSON.stringify({name,object:hash(object),output:hash(actual)}));
    }
    console.log(fixtures.length,'native Intel macOS programs,',all.length*fixtures.length,'observations matched');
  }finally{fs.rmSync(cwd,{recursive:true,force:true});}
}
