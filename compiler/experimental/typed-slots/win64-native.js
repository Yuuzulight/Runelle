'use strict';
// No supplied source, executable, options, paths or tool overrides.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const {evaluateModule}=require('../../../ir/evaluator');
const {compile}=require('./win64-source');
const {budgets}=require('./pair-traces.json');
const {linked}=require('./win64-linked');
assert.equal(process.cwd(),join(__dirname,'../../..'));
const check=process.argv[2]==='--check-only';
assert.deepEqual(process.argv.slice(2),check?['--check-only']:[]);
if(!check)assert.equal(process.platform+'-'+process.arch,'win32-x64');
const rows=[...require('./source-fixtures').sourceCases(),...require('./pair-fixtures').pairRows()];
assert.equal(rows.length,112);
assert.equal(budgets.length,70);
const fixtures=rows.map(([name,mod,{source,opt,original,want,used,trace}])=>{
  const args=[join(__dirname,'win64-source.js'),'windows-x64','--two-repeats'];
  if(opt)args.push('--optimize');
  const object=execFileSync(process.execPath,args,{input:source,timeout:10000});
  assert.deepEqual(object,compile(source,'windows-x64',opt).object);
  const code=object.subarray(140,140+object.readUInt32LE(36));
  const starts=mod.functions.map((_,i)=>object.readUInt32LE(140+code.length+12*i));
  const expected=Buffer.alloc(8*budgets.length),frozen=Buffer.alloc(expected.length);
  const words=budgets.map((fuel,i)=>{
    const r=evaluateModule(original,{fuel});
    assert.deepEqual(r,evaluateModule(mod,{fuel}));
    if(fuel===10000){
      assert.equal(r.ok?r.value:r.fault,want);
      if(trace)assert.equal(r.fuelUsed,used);
    }
    const status=r.ok?0:{Overflow:1,Division:2,Limit:3}[r.fault];
    const packed=(BigInt(status)<<48n)|(BigInt(r.fuelUsed)<<32n)|BigInt(r.ok?r.raw>>>0:0);
    expected.writeBigUInt64LE(packed,i*8);
    frozen.writeBigInt64LE((BigInt(r.ok?r.raw:2147483647+status)<<16n)|BigInt(r.fuelRemaining),i*8);
    return [fuel,packed.toString(16)];
  });
  if(trace)assert.equal(hash(frozen),trace);
  return {object,code,starts,expected,pin:[name,hash(source),hash(object),starts,hash(JSON.stringify(words))]};
});
// SHA-256 of the corresponding ordered fields from the independent GNU proof.
assert.equal(hash(JSON.stringify(fixtures.map(f=>f.pin))),'6da1457a6b97972e993e4d3edcd4d6d8533446e6fcaedece5f8d95d12f1a3218');
console.log('112 source, COFF, frame and trace pins matched');
if(!check)replay();

function replay(){
  const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'rnslots-'));
  const env={...process.env};
  for(const key of Object.keys(env))if(/^(CL|_CL_|LINK|_LINK_)$/i.test(key))delete env[key];
  const run=(file,args)=>execFileSync(file,args,{cwd,env,timeout:15000});
  const write=(file,b)=>fs.writeFileSync(join(cwd,file),b);
  try{
    write('host.c',`
#include <stdint.h>
#include <stdio.h>
#include <io.h>
#include <fcntl.h>
extern uint64_t rnslots(uint32_t);
int main(void) {
  static const uint32_t fuels[]={${budgets.join(',')}};
  if (_setmode(_fileno(stdout),_O_BINARY)==-1) return 1;
  for (size_t i=0;i<sizeof fuels/sizeof fuels[0];++i) {
    uint64_t v=rnslots(fuels[i]);
    if (fwrite(&v,sizeof v,1,stdout)!=1) return 2;
  }
  return fflush(stdout)!=0;
}
`);
    run('cl.exe',['/nologo','/W4','/WX','/O2','/MD','/c','host.c']);
    const path=join(cwd,'probe.exe');
    const link=()=>{
      run('link.exe',['/nologo','/WX','/Brepro','/incremental:no','/opt:noref,noicf',
        '/machine:x64','/subsystem:console','/out:probe.exe','host.obj','slots.obj']);
      return fs.readFileSync(path);
    };
    for(const {object,code,starts,expected,pin} of fixtures){
      write('slots.obj',object);
      const pe=link();
      assert.deepEqual(link(),pe);
      linked(pe,code,starts);
      assert.deepEqual(fs.readFileSync(path),pe);
      const result=run(path,[]);
      assert.deepEqual(result,expected,pin[0]);
      console.log(JSON.stringify({name:pin[0],pe:hash(pe),output:hash(result)}));
    }
    console.log('112 native Windows x64 images, 7840 packed observations matched');
  } finally {fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3});}
}
