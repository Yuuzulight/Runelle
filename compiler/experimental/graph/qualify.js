'use strict';
// Fixed inputs only. Do not accept paths, programs, or external objects.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {cases}=require('./cases');
const {lowerGraph}=require('./lower');
const {lower,verify}=require('../../scalar');
const {run}=require('../../../runelle/pure');
const {profilePure}=require('../../../tools/profiler');
const {compile,compilePair,compileModules,compilePairModules}=require('../linux-x64');
const {assembly}=require('../reference');
const {validate,validateLinked}=require('../validate');
assert.equal(process.argv.length,2);
require('./refusals')();

// Closed hand-authored cases only for native qualification. Check the
// library count and total text limits separately without native execution.
const chain=Array.from({length:16},(_,i)=>'module m'+i+' '+
  (i?'import m'+(i-1)+'.v'+(i-1)+' ':'')+
  'export fn v'+i+'(x:Int)->Int{return '+(i?'v'+(i-1)+'(x)':'x')+'}');
const top='program import m15.v15 return v15(7)';
let pad=32768-top.length-chain.join('').length;
const padded=chain.map(s=>{const k=Math.min(8192-s.length,pad);pad-=k;return s.padEnd(s.length+k);});
assert.equal(pad,0);
const target='linux-x64';
assert.deepEqual(compileModules(top,chain,target),compileModules(top,padded.slice().reverse(),target));
assert.equal(run(top,undefined,padded),7);
assert.throws(()=>compileModules(top+' ',padded,target),e=>e.detail?.code==='ModuleLimit');
const tags={Overflow:2147483648,Division:2147483649,Limit:2147483650};
function result(s,libs) {
  try {return run(s,undefined,libs);}
  catch(e) {
    if(!Object.hasOwn(tags,e.detail?.code)) throw e;
    return tags[e.detail.code];
  }
}
function inputs({entry,libs,flat,rows,pair,want}) {
  if(!pair) {
    assert.equal(result(entry,libs),want);
    assert.equal(result(flat,[]),want);
    if(entry.includes('4998')) {
      const p=profilePure(entry,{sources:libs});
      assert.equal(p.fuel.used,10000);
      assert.equal(p.fault?.code,want===true?undefined:'Limit');
    }
    return null;
  }
  const buf=Buffer.alloc(16*rows.length);
  for(const [i,[x,y,value]] of rows.entries()) {
    const inject=s=>s.replace('key(0,0)','key('+x+','+y+')');
    assert.equal(result(inject(entry),libs),value);
    assert.equal(result(inject(flat),[]),value);
    buf.writeInt32LE(x,16*i);buf.writeInt32LE(y,16*i+4);
    buf.writeBigInt64LE(BigInt(value),16*i+8);
  }
  return buf;
}
function permutations(xs) {
  if(!xs.length) return [[]];
  return xs.flatMap((x,i)=>permutations(xs.filter((_,j)=>i!==j)).map(t=>[x,...t]));
}
const digest=createHash('sha256');
const builds=cases.map(c=>{
  const {entry,libs,flat,pair}=c;
  const expected=lower(flat);
  verify(expected);
  const baseline=(pair?compilePair:compile)(flat,target);
  const build=pair?compilePairModules:compileModules;
  for(const order of permutations(libs)) {
    assert.deepEqual(lowerGraph(entry,order),expected);
    assert.deepEqual(build(entry,order,target),baseline);
  }
  const {object,type}=build(entry,libs,target);
  assert.deepEqual({object,type},baseline);
  digest.update(object);
  return {...c,object,type,asm:assembly(expected,pair),data:inputs(c)};
});
const hash=digest.digest('hex');
assert.equal(hash,'8110796e2daff0e1791d70a66e384849958db1440814cef340adb5238a919759');
console.log('objects',builds.length,hash);
function native() {
  const cwd=fs.mkdtempSync('/tmp/runelle-graph-');
  function tool(cmd,args,input) {
    return execFileSync(cmd,args,{cwd,input,timeout:cmd==='nm'?15000:5000,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},maxBuffer:262144});
  }
  const read=name=>fs.readFileSync(join(cwd,name));
  try {
    tool('cc',['-O2','-std=c11','-Wall','-Werror','-c','-x','c','-','-o','closed.o'],
      '#include <stdint.h>\n#include <stdio.h>\nextern int64_t execute(void);\n'+
      'int main(void){int64_t n=execute();return fwrite(&n,8,1,stdout)!=1;}\n');
    tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','pair.o']);
    tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
    let closed=0,pairs=0;
    for(const {object,pair,asm,want,data} of builds) {
      tool('as',['--64','-o','ref.o'],asm);
      assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
      const code=read('ref.bin');
      validate(object,code,pair);
      for(const i of [18,196,414,480,object.length-1]) {
        const bad=Buffer.from(object);bad[i]^=1;
        assert.throws(()=>validate(bad,code,pair),assert.AssertionError);
      }
      fs.writeFileSync(join(cwd,'main.o'),object);
      const link=()=>tool('cc',[...(pair?['pair.o','probe.o']:['closed.o']),'main.o',
        '-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
      link();
      validateLinked(cwd,tool,code,pair);
      const first=read('main');
      link();
      assert.deepEqual(read('main'),first);
      validateLinked(cwd,tool,code,pair);
      const bad=Buffer.from(code);bad[0]^=1;
      assert.throws(()=>validateLinked(cwd,tool,bad,pair),assert.AssertionError);
      if(pair) {
        assert.equal(Number(tool('./main',['verify'],data)),data.length/16);
        pairs+=data.length/16;
      } else {
        const out=tool('./main',[]);
        assert.equal(out.length,8);
        assert.equal(out.readBigInt64LE(),BigInt(want));
        closed++;
      }
    }
    console.log(closed,'closed executions and',pairs,'dynamic pairs directly and via ABI probe');
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
}
if(process.platform==='linux' && process.arch==='x64') native();
else console.log('Cross-check only, native execution unsupported on this host');
