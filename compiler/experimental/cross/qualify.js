'use strict';
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {fixture,sha}=require('./build');
const generators=require('./fixtures');
const {lower,verify}=require('../../scalar');
const {validate,validateLinked}=require('../validate');
const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const {compilePairInline}=require('../linux-x64');
const sharing=['index','index-pilot','index-confirm','share','share-pilot','share-confirm'].includes(process.argv[2]);
const pilot=process.argv[2]==='pilot';
assert(process.argv.length===(pilot||sharing?3:2));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const cwd=fs.mkdtempSync('/tmp/scalar-cross-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:15000,maxBuffer:262144});
}
const elapsed=f=>{const t=process.hrtime.bigint();f();return Number(process.hrtime.bigint()-t);};
function reference(key,source,api=compilePairInline,profile=false) {
  const ir=lower(source);
  verify(ir);
  const text=key==='calendar'?require('../calendar/leaf-reference')(ir):
    key==='aether'?['.intel_syntax noprefix','.text','mov eax,edi','mov ecx,esi',
      'imul rax,rcx','cmp rax,12582911','seta al','movzx eax,al','ret',''].join('\n'):
      require('../reference').assembly(ir,true,false,true,false,false,profile);
  assert(text);
  tool('as',['--64','-o','ref.o'],text);
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  const obj=api(source,'linux-x64').object;
  validate(obj,code,true);
  for(const index of [18,196,414,480,obj.length-1]) {
    const bad=Buffer.from(obj); bad[index]^=1;
    assert.throws(()=>validate(bad,code,true),assert.AssertionError);
  }
  for(const target of ['win32-x64','linux-arm64','darwin-arm64'])
    assert.throws(()=>api(source,target),/Unsupported target/);
  return code;
}
function inputs(key,source,entry) {
  return Object.entries(generators[key]()).map(([shape,rows])=>{
    const data=Buffer.alloc(16*rows.length);
    let total=0n,min=Infinity,max=0;
    for(const [i,[a,b,want]] of rows.entries()) {
      const s=source.replace('return '+entry+'(0,0)','return '+entry+'('+a+','+b+')');
      assert.equal(run(s),want);
      const p=profilePure(s);
      assert.equal(p.value,want);
      assert(p.fuel.used>0 && p.fuel.used<=10000);
      min=Math.min(min,p.fuel.used); max=Math.max(max,p.fuel.used);
      data.writeInt32LE(a,16*i);data.writeInt32LE(b,16*i+4);data.writeBigInt64LE(BigInt(want),16*i+8);
      total+=BigInt(want);
    }
    console.error(key,shape,rows.length,'visits',min,max);
    return {shape,data,sum:BigInt.asUintN(64,total*2048n)};
  });
}
let batchObjects;
function compile(name,key,dir) {
  if(name==='Runelle' && batchObjects) return fs.writeFileSync(join(cwd,'main.o'),batchObjects[key].object,{flag:'wx'});
  if(name==='Runelle') return tool(process.execPath,[join(__dirname,'build.js'),key]);
  const formula=name.endsWith('Formula');
  if(name.startsWith('C')) return tool('cc',['-O3','-std=c11','-Wall','-Werror',
    ...(formula?['-DFORMULA']:[]),'-c',join(dir,'control.c'),'-o','main.o']);
  return tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
    ...(formula?['--cfg','formula']:[]),join(dir,'control.rs'),'-o','main.o']);
}
function batch(name,{data,sum}) {
  const [result,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
  assert.equal(BigInt(result),sum);assert(+ns>0);
  return Number(ns)/524288;
}
let seed=0x47338;
function shuffle(names) {
  const a=names.slice();
  for(let i=a.length-1;i>0;i--) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const j=Math.floor(seed/2**32*(i+1));
    [a[i],a[j]]=[a[j],a[i]];
  }
  return a;
}
function study(key) {
  const {dir,source,entry,objectHash}=fixture(key);
  const code=reference(key,source);
  const datasets=inputs(key,source,entry);
  const names=['Runelle','C','Rust'];
  if(key==='mana') names.push('CFormula','RustFormula');
  let order;
  for(let r=0;r<(pilot?6:1);r++) {
    if(r%2===0) order=shuffle(names); else order.reverse();
    const metrics={};
    for(const name of order) {
      const build=elapsed(()=>compile(name,key,dir));
      if(name==='Runelle') {
        const obj=fs.readFileSync(join(cwd,'main.o'));
        assert.equal(sha(obj),objectHash);validate(obj,code,true);
      }
      const link=elapsed(()=>tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-lm','-o',name]));
      fs.unlinkSync(join(cwd,'main.o'));
      if(name==='Runelle') {
        fs.renameSync(join(cwd,name),join(cwd,'main'));
        validateLinked(cwd,tool,code,true);
        const bad=Buffer.from(code);bad[0]^=1;
        assert.throws(()=>validateLinked(cwd,tool,bad,true),assert.AssertionError);
        fs.renameSync(join(cwd,'main'),join(cwd,name));
      }
      if(!r) console.error(key,name,tool('objdump',['-dw','--disassemble=pairi32',name]).toString());
      const startup=elapsed(()=>assert.equal(tool('./'+name,[]).toString(),'ready\n'));
      for(const {data} of datasets) for(let i=0;i<data.length;i+=4096) {
        const chunk=data.subarray(i,i+4096);
        assert.equal(Number(tool('./'+name,['verify'],chunk)),chunk.length/16);
      }
      metrics[name]=[build,link,startup];
    }
    if(!pilot) return;
    for(const set of datasets.slice(1)) {
      if(!r) for(const name of order) batch(name,set);
      for(const name of order) console.log([key,r,name,set.shape,...metrics[name],batch(name,set),set.sum].join(','));
    }
  }
}
try {
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-DCURSOR_BATCH','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
  if(sharing) {
    require('./share-study')({cwd,tool,reference,inputs,compile,batch,shuffle,elapsed});
  } else {
    suites();
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
function suites() {
  if(!pilot) {
    require('./faults')(cwd,tool);
    const keys=Object.keys(generators);
    const outputs=require('./batch').compileBatch(keys.map(k=>fixture(k).source),'linux-x64');
    batchObjects=Object.fromEntries(keys.map((key,i)=>[key,outputs[i]]));
  }
  if(pilot) console.log('kernel,round,name,shape,build_ns,link_ns,startup_ns,ns_call,checksum');
  for(const key of Object.keys(generators)) study(key);
}
