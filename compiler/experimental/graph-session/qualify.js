'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {createGraphSession,pair,closed}=require('./session');
const {cases}=require('../graph/cases');
const {original,revisions,request,sequence}=require('./fixtures');
const {compilePair,compilePairModules}=require('../linux-x64');
const {lower}=require('../../scalar');
const {run}=require('../../../runelle/pure');
const {assembly}=require('../reference');
const {validate,validateLinked}=require('../validate');
assert.equal(process.argv.length,2);
const cached=createGraphSession(pair),fixed=createGraphSession(closed);
const previous=createHash('sha256');
for(const c of cases) {
  const build=c.pair?cached:fixed;
  build([request(c)]);
  previous.update(build([request(c)])[0].object);
}
assert.equal(previous.digest('hex'),'8110796e2daff0e1791d70a66e384849958db1440814cef340adb5238a919759');
const min=-2147483648,max=2147483647;
const xs=[min,min+1,-1073741824,-31,-1,0,1,20,1073741823,max-2,max];
const pairs=xs.flatMap(x=>[min,-9,0,1,2,max].map(y=>[x,y]));
const fit=n=>n<min||n>max?max+1:n;
function expected(i,x,y) {
  const value=fit(i===3||i===5||i===7?x+3:x+x);
  if(value===max+1) return value;
  if(i===4||i===5) return fit(value-y);
  return fit(value+(y===(i===1||i>=6?1:0)?(i===2||i>=6?2:1):0));
}
const wrapper=' fn key(x:Int,y:Int)->Int{return adjust(x,y)} return key(0,0)';
const sibling='program fn helper(x:Int)->Int{return add(x,x)} fn scale(x:Int)->Int{return helper(x)} '+
  'fn adjust(a:Int,b:Int)->Int{return sub(scale(a),b)}'+wrapper;
const tests=revisions.concat([{...original[1],flat:sibling},
  {...sequence(8).transitive[1],flat:sibling.replace('add(x,x)','add(x,3)')},
  {...sequence(8).direct[0],flat:revisions[2].flat.replace('eq(y,0)','eq(y,1)')},
  {...sequence(8).transitive[0],flat:revisions[2].flat.replace('eq(y,0)','eq(y,1)').replace('add(n,n)','add(n,3)')}]);
const tags={Overflow:max+1,Division:max+2,Limit:max+3};
function oracle(source,libs,x,y) {
  try {return run(source.replace('key(0,0)','key('+x+','+y+')'),undefined,libs);}
  catch(e) {
    if(!Object.hasOwn(tags,e.detail?.code)) throw e;
    return tags[e.detail.code];
  }
}
const builds=tests.concat(cases.filter(c=>c.pair).slice(-3).map(c=>({...request(c),flat:c.flat,rows:c.rows})))
  .map(({entry,libraries,flat,rows},i)=>{
    const input=[{entry,libraries}];
    const fresh=compilePairModules(entry,libraries,pair.target);
    assert.deepEqual(cached(input)[0],fresh);
    const hit=cached(input)[0];
    assert.deepEqual(hit,compilePair(flat,pair.target));
    const asm=assembly(lower(flat),true);
    const vectors=rows||pairs.map(([x,y])=>[x,y,expected(i,x,y)]);
    const data=Buffer.alloc(vectors.length*16);
    for(const [j,[x,y,want]] of vectors.entries()) {
      assert.equal(oracle(entry,libraries,x,y),want);
      assert.equal(oracle(flat,[],x,y),want);
      data.writeInt32LE(x,16*j);data.writeInt32LE(y,16*j+4);data.writeBigInt64LE(BigInt(want),16*j+8);
    }
    return {object:hit.object,asm,data};
  });
const digest=createHash('sha256');
for(const b of builds) digest.update(b.object);
const hash=digest.digest('hex');
console.log(hash);

assert.equal(hash,'1cd6f35583510cadb9cc382d84bfe5edb0f9d59308127c556d5996e84c368fec');
function native() {
  const cwd=fs.mkdtempSync('/tmp/graph-hit-');
  function tool(cmd,args,input) {
    return execFileSync(cmd,args,{cwd,input,timeout:cmd==='nm'?15000:5000,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},maxBuffer:262144});
  }
  const read=name=>fs.readFileSync(join(cwd,name));
  try {
    tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','pair.o']);
    tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
    let pairs=0;
    for(const {object,asm,data} of builds) {
      tool('as',['--64','-o','ref.o'],asm);
      assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
      const code=read('ref.bin');
      validate(object,code,true);
      for(const i of [18,196,414,480,object.length-1]) {
        const bad=Buffer.from(object);bad[i]^=1;
        assert.throws(()=>validate(bad,code,true),assert.AssertionError);
      }
      fs.writeFileSync(join(cwd,'main.o'),object);
      tool('cc',['pair.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
      validateLinked(cwd,tool,code,true);
      const bad=Buffer.from(code);bad[0]^=1;
      assert.throws(()=>validateLinked(cwd,tool,bad,true),assert.AssertionError);
      assert.equal(Number(tool('./main',['verify'],data)),data.length/16);
      pairs+=data.length/16;
    }
    console.log(builds.length,'cache hits,',pairs,'dynamic pairs directly and via ABI probe');
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
}
if(process.platform==='linux' && process.arch==='x64') native();
else console.log('Cross-check only, native execution unsupported on this host');
