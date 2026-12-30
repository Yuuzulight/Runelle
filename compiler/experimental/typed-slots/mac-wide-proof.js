'use strict';
// Trusted fixture replay only. No user paths, programs or tool overrides.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {evaluateModule}=require('../../../ir/evaluator');
const {armStack,guardText,resolveGuard,hash}=require('./mac-wide-check');
const {budgets}=require('./win64-wide');
const match=process.argv[3]==='--local-match';
const local=match||process.argv[3]==='--local-forms';
const allocated=process.argv[3]==='--allocated';
const four=process.argv[3]==='--four-sites';
const windows=match?require('./win64-match-pins.json'):local?require('./win64-local-pins.json'):allocated?require('./win64-allocated-pins.json'):four?require('./win64-four-pins.json'):require('./win64-wide-pins.json');
const pins=match?require('./local-match-pins.json'):local?require('./local-form-pins.json'):allocated?require('./allocated-pins.json'):four?require('./four-pins.json'):require('./wide-image-pins.json');
const target=process.argv[2],arm=target==='darwin-arm64';
const start=local||allocated||four?4:3;
const check=process.argv[start]==='--check-only';
assert((arm&&!local&&!four&&!allocated)||target==='darwin-x64');
assert.deepEqual(process.argv.slice(start),check?['--check-only']:[]);
assert.equal(process.cwd(),join(__dirname,'../../..'));
if(!check)assert.equal(process.platform+'-'+process.arch,target);
const entry=require.resolve(arm?'./a64-source':'./darwin-source');
const verify=arm?require('./a64-check'):require('./darwin-check');
const rows=match?require('./local-match-fixtures').profile().rows:local?require('./local-form-fixtures').profile().rows:allocated?require('./allocated-fixtures').allocatedRows():four?require('./four-fixtures').fourRows():require('./wide-pair-fixtures').widePairSources();
assert.equal(rows.length,match?32:local||four?28:48);
assert.equal(budgets.length,160);
const digest=items=>hash(items.map(hash).join('\n'));
const fixtures=rows.map(([name,m,{source,opt,original,want,used}],k)=>{
  const [id,,,output,src]=windows[k];
  assert.equal(id,name);
  assert.equal(hash(source),src);
  const args=[entry,target,match?'--local-match':local?'--local-forms':allocated?'--allocated':four?'--four-sites':'--wide-pairs'];
  if(opt)args.push('--optimize');
  const bytes=execFileSync(process.execPath,args,{input:source,timeout:10000});
  const built=(match?require(entry).compileMatch:local?require(entry).compileLocal:allocated?require(entry).compileAllocated:four?require(entry).compileFour:require(entry).compileWide)(source,target,opt);
  assert.equal(built.type,m.functions[m.entry].returnType);
  const fixture={name,bytes,expected:Buffer.alloc(16*budgets.length)};
  if(arm){
    assert.equal(bytes.toString(),built.assembly);
    armStack(m,built.assembly);
  }else{
    assert.deepEqual(bytes,built.object);
    // Use the same instruction stream as the GNU-checked ELF without
    // requiring the Linux-only source CLI on Darwin.
    const {text}=((local||allocated)?require('./index').compileAllocated:four?require('./index').compileFourSites:require('./index').compileWidePair)(m,'linux-x64');
    require('./wide-stack').checkStack(require('./linux-assembly').assembly(m,true),m);
    verify.checkObject(bytes,text);
    fixture.text=text;
    fixture.object=bytes;
  }
  assert.equal(hash(source),pins[k>>1].source);
  const packed=Buffer.alloc(8*budgets.length);
  for(const [i,fuel] of budgets.entries()){
    const r=evaluateModule(original,{fuel});
    assert.deepEqual(evaluateModule(m,{fuel}),r);
    if(fuel===10000)assert.equal(r.ok?r.value:r.fault,want);
    if(local){
      assert.equal(r.fuelRemaining,Math.max(0,fuel-used),name);
      assert.equal(r.ok?r.value:r.fault,fuel<used?'Limit':want,name);
    }
    const status=r.ok?0:{Overflow:1,Division:2,Limit:3}[r.fault];
    packed.writeUInt32LE(status?0:r.raw>>>0,8*i);
    packed.writeUInt16LE(fuel-r.fuelRemaining,8*i+4);
    packed.writeUInt16LE(status,8*i+6);
    fixture.expected.writeBigInt64LE(BigInt(status?2147483647+status:r.raw),16*i);
    fixture.expected.writeBigUInt64LE(BigInt(r.fuelRemaining),16*i+8);
  }
  assert.equal(hash(packed),output);
  return fixture;
});
assert.equal(digest(fixtures.map(f=>f.bytes)),match?
  '4a85d84a5c46a40c6c866c96f027093e244ac4dccb21c5746d6530fc3eeb5fee':local?
  '2d7b46089193e6db858dde72922d700d68a28533dba75e7d1878fd710e3e7ed6':allocated?
  'f2d211b63425bcb02e80b887ffa433bdd17e4043cbd856344decaeeb697302d5':four?
  '50aaa17fb52aa4e0c1a9ca94f27b4f0aa2085e5916c309a3ee32bc16c96b4cbc':arm?
  'e5ded33409aa4f1cc99d1488e8eba6785366ecad993c15beca75ba0aa3ab3337':
  '839dc41a34a150c1c1c5310f53729c86c2392844a8828752856c10dccf498b7b');
if(local){
  // Ordered text hashes from the independent linux-proof.js GNU as replay.
  assert.equal(digest(fixtures.map(f=>f.text)),match?
    'a67df4f3e108ac935f0bb35a33d3f81ba044ee1f690cb422ba5153b48a2a54fb':'34974087dc6144e2b6974061cf4c7f52799b58df3fe0767e038626933aac567c');
  const compile=match?require(entry).compileMatch:require(entry).compileLocal;
  assert.throws(()=>compile(rows[0][2].source,'darwin-arm64'),/darwin-x64/);
  console.log(target,rows.length,'CLI objects, GNU text and Win64 trace pins matched');
}else if(allocated){
  require('./allocated-x64-check').verify(rows,target);
}else if(four){
  require('./four-x64-check').refusals(rows,target);
  console.log(target,rows.length,'CLI and Win64 trace pins matched');
}else{
  const source=rows.find(r=>r[0]==='nested')[2].source;
  const dead=source.replace('return repeat(3,1,outer)','return if true {repeat(3,1,outer)} else {repeat(0,0,s)}');
  assert.throws(()=>require(entry).compileWide(dead,target,true),/Unsupported slots instruction/);
  for(const [input,...flags] of [[source,'--two-repeats'],[dead,'--wide-pairs','--optimize'],
    [source,'--wide-pairs','--two-repeats'],['program return add(true,1)','--wide-pairs']]){
    const p=require('node:child_process').spawnSync(process.execPath,[entry,target,...flags],{input,timeout:10000});
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
  }
  console.log(target,'48 CLI and Win64 trace pins, 4 CLI refusals matched');
}
if(!check)replay();

function replay(){
  const arch=arm?'arm64':'x86_64';
  const sys=k=>execFileSync('/usr/sbin/sysctl',['-in',k]).toString().trim();
  assert.equal(sys(arm?'hw.optional.arm64':'machdep.cpu.vendor'),arm?'1':'GenuineIntel');
  assert(['','0'].includes(sys('sysctl.proc_translated')));
  const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'wide-'));
  const options={cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:30000};
  const run=(file,...args)=>execFileSync('/usr/bin/'+file,args,options);
  const clang=(...args)=>run('xcrun','--sdk','macosx','clang','-arch',arch,'-mmacosx-version-min=11.0',...args);
  const read=f=>fs.readFileSync(join(cwd,f));
  const write=(f,b)=>fs.writeFileSync(join(cwd,f),b);
  function assemble(file,source){
    write(file+'.s',source);
    const build=()=>{
      clang('-c',file+'.s','-o',file+'.o');
      return read(file+'.o');
    };
    const first=build();
    assert.deepEqual(first,build());
    return first;
  }
  try{
    write('host.c',`
#include <stdint.h>
#include <stdio.h>
typedef struct {uint64_t a,b;} observation;
extern observation guard(uint32_t);
int main(void){
  static const uint32_t fuels[]={${budgets.join(',')}};
  for(size_t i=0;i<sizeof fuels/sizeof fuels[0];i++){
    observation o=guard(fuels[i]);
#if defined(__arm64__)
    uint64_t status=o.a>>32, remaining=(uint32_t)o.a;
    if(status>3 || o.b>>32 || (status && o.b))return 2;
    o.a=status?2147483647LL+(int64_t)status:(int32_t)o.b;
    o.b=remaining;
#endif
    if(o.b>fuels[i] || fwrite(&o,sizeof o,1,stdout)!=1)return 1;
  }
  return fflush(stdout)!=0;
}`);
    clang('-O2','-Wall','-Werror','-c','host.c','-o','host.o');
    const host=read('host.o');
    const guard=assemble('guard',require('./mac-wide-canary').canary(arm));
    const probe=guardText(guard,arm);
    if(arm){
      for(const f of fixtures){
        f.object=assemble('slots',f.bytes);
        f.text=verify.code(f.object,f.bytes.toString());
      }
      assert.equal(digest(fixtures.map(f=>f.text)),'409fcf2c3bbbdfe49926045f1948da879572b3e9c332e031c9bc3b596e0ad0e6');
    }
    function link(){
      clang('host.o','guard.o','slots.o','-Wl,-no_uuid','-o','program');
      run('codesign','--force','--sign','-','--timestamp=none','program');
      run('codesign','--verify','--strict','program');
      return read('program');
    }
    for(const {name,object,text,expected} of fixtures){
      write('slots.o',object);
      assert.deepEqual(read('slots.o'),object);
      assert.deepEqual(read('host.o'),host);
      assert.deepEqual(read('guard.o'),guard);
      const image=link();
      assert.deepEqual(image,link());
      assert.equal(run('lipo','-archs','program').toString().trim(),arch);
      const symbols=run('nm','-g','program').toString().split('\n');
      function address(symbol){
        const lines=symbols.filter(s=>s.endsWith(' T '+symbol));
        assert.equal(lines.length,1);
        return BigInt('0x'+lines[0].split(' ')[0]);
      }
      const fn=address(arm?'_runelle_leaf':'_runelle_slots'),g=address('_guard');
      verify.checkLinked(image,fn,text);
      verify.checkLinked(image,g,resolveGuard(probe,arm,g,fn));
      assert.deepEqual(read('program'),image);
      const actual=execFileSync(join(cwd,'program'),[],options);
      assert.deepEqual(actual,expected,name);
      console.log(JSON.stringify({name,object:hash(object),image:hash(image),output:hash(actual)}));
    }
    console.log(target,fixtures.length,'signed reproducible images,',fixtures.length*budgets.length,'ABI and fuel comparisons matched');
  }finally{fs.rmSync(cwd,{recursive:true,force:true});}
}
