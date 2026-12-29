'use strict';
// Fixed fixtures only, no path or program supplied by the caller.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {lower,verify}=require('../../scalar');
const {compilePair,compilePairDecision}=require('../linux-x64');
const {assembly}=require('../reference');
const {validate,validateLinked}=require('../validate');
const {run}=require('../../../runelle/pure');
const mode=process.argv[2];
assert(process.argv.length<=3 && [undefined,'profile','triage','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const sha=s=>createHash('sha256').update(s).digest('hex');
const source=fs.readFileSync(join(__dirname,'budget.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(source),'c3bf3850d208f94d5bb0fc7811ad0a36690f73ecbba926922a08a2e49dcdb7ab');

// Mana 1073c9f455085d68dda9c6ab02a371c5208cfbaa
// plugins/video-watch/video-watch.js lines 17-19,44-52.
const MIN_FRAMES=8, MAX_FRAMES=20, HARD_FPS_CEILING=2;
function computeFrameBudget(durationSeconds) {
  const duration = Math.max(0, Number(durationSeconds) || 0);
  if (duration <= 0) return MIN_FRAMES;

  const raw = duration / 5;
  const scaled = Math.max(MIN_FRAMES, Math.min(Math.round(raw), MAX_FRAMES));
  const ceiling = Math.max(1, Math.floor(duration * HARD_FPS_CEILING));
  return Math.min(scaled, ceiling);
}
assert.equal(sha(computeFrameBudget.toString()+'\n'),'efee17342b24e8a3a750fd8597d1a6119551837648b9a8e9d841dc7197bb3d6e');

function bits(d) {
  const buf=Buffer.alloc(8);
  buf.writeDoubleBE(d);
  return buf.readBigUInt64BE();
}
function record(u) {
  const buf=Buffer.alloc(8);
  buf.writeBigUInt64BE(u);
  const d=buf.readDoubleBE(), h=buf.readInt32BE(), l=buf.readInt32BE(4);
  const result=computeFrameBudget(d);
  // Independent mathematical definition in half-second steps.
  let want=8;
  if (d>0) {
    want=1;
    for (let k=2;k<=20;k++) if (d>=(k<=8?k/2:5*k-2.5)) want=k;
  }
  assert.equal(result,want);
  return [h,l,want];
}
const edges=new Set([0n,1n,2n,0xffffffffn,1n<<32n,bits(5),bits(60),bits(3600)]);
for (let k=2;k<=20;k++) {
  const u=bits(k<=8?k/2:5*k-2.5);
  assert.equal(u&0xffffffffn,0n);
  for (const offset of [-2n,-1n,0n,1n,2n,0xffffffffn]) edges.add(u+offset);
}
for (const h of [0,1,0x000fffff,0x00100000,0x7fefffff,0x7ff00000,0x7ff80000,0x7fffffff])
  for (const l of [0,1,0x7fffffff,0x80000000,0xffffffff]) edges.add((BigInt(h)<<32n)|BigInt(l));
for (const u of [...edges]) edges.add(u|(1n<<63n));
for (let i=0n;i<1024n;i++) edges.add(BigInt.asUintN(64,i*0x9e3779b97f4a7c15n));
// Positive durations spread across the changing portion and both caps.
const dynamic=Array.from({length:256},(_,i)=>record(bits((1+(i*17401+971)%120000)/1000)));
assert.equal(new Set(dynamic.map(([h,l])=>h+','+l)).size,256);
function pack(rows,s=source) {
  const buf=Buffer.alloc(16*rows.length);
  rows.forEach(([a,b,want],i)=>{
    assert.equal(run(s.trim().replace(/return budget\(0,0\)$/,'return budget('+a+','+b+')')),want);
    buf.writeInt32LE(a,16*i); buf.writeInt32LE(b,16*i+4); buf.writeBigInt64LE(BigInt(want),16*i+8);
  });
  return buf;
}
const data=pack(dynamic), checks=pack(Array.from(edges,record));
const cwd=fs.mkdtempSync('/tmp/runelle-budget-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:name==='nm'?15000:5000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-lm','-o','main']);
}
function compile(s,fast) {
  const ir=lower(s);
  verify(ir);
  const api=fast?compilePairDecision:compilePair;
  const {object,type}=api(s,'linux-x64');
  assert.equal(type,'Int');
  assert.deepEqual(api(s,'linux-x64'),{object,type});
  tool('as',['--64','-o','ref.o'],assembly(ir,true,false,fast));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code,true);
  for (const at of [18,196,414,480,object.length-1]) {
    const bad=Buffer.from(object); bad[at]^=1;
    assert.throws(()=>validate(bad,code,true),assert.AssertionError);
  }
  fs.writeFileSync(join(cwd,'main.o'),object);
  link();
  validateLinked(cwd,tool,code,true);
  const bad=Buffer.from(code); bad[0]^=1;
  assert.throws(()=>validateLinked(cwd,tool,bad,true),assert.AssertionError);
  console.error(code.length,'text bytes',sha(object));
}
function check(buf) {
  for (let p=0;p<buf.length;p+=4096) {
    const chunk=buf.subarray(p,p+4096);
    assert.equal(Number(tool('./main',['verify'],chunk)),chunk.length/16);
  }
}
function checkShapes() {
  const min=-2147483648,max=2147483647,overflow=max+1,division=max+2;
  const fixtures=[
    ['if lt(l,h) {l} else {h}',true,[[min,max,min],[max,min,min],[1,1,1]]],
    ['if eq(l,-128) {if lt(h,128) {-2147483648} else {2147483647}} else {l}',true,
      [[127,-128,min],[128,-128,max],[min,-129,-129],[max,0,0]]],
    ['if eq(h,l) {h} else {if lt(l,-129) {7} else {l}}',true,
      [[-130,-130,-130],[0,-130,7],[min,-129,-129],[max,max,max]]],
    ['if lt(h,l) {div(h,l)} else {h}',false,
      [[min,-1,overflow],[-1,0,division],[3,0,3],[-9,4,-2]]],
    ['if eq(l,0) {h} else {div(add(h,1),l)}',false,
      [[max,0,max],[max,1,overflow],[min,-1,max]]],
    ['if lt(1,h) {l} else {h}',false,[[0,2,0],[2,min,min]]],
    ['if lt(add(h,1),l) {l} else {h}',false,[[max,0,overflow],[min,1,1]]],
  ];
  for (const [body,changed,rows] of fixtures) {
    const s='program fn budget(h:Int,l:Int)->Int{return '+body+'} return budget(0,0)';
    assert.equal(compilePairDecision(s,'linux-x64').object.equals(compilePair(s,'linux-x64').object),!changed);
    const buf=Buffer.alloc(16*rows.length);
    rows.forEach(([h,l,want],i)=>{
      let got;
      try { got=run(s.replace('return budget(0,0)','return budget('+h+','+l+')')); }
      catch(e) { got={Overflow:overflow,Division:division}[e.detail?.code]; }
      assert.equal(got,want);
      buf.writeInt32LE(h,16*i); buf.writeInt32LE(l,16*i+4); buf.writeBigInt64LE(BigInt(want),16*i+8);
    });
    compile(s,true);
    check(buf);
  }
  for (const target of [undefined,'linux-arm64','darwin-x64','win32-x64'])
    assert.throws(()=>compilePairDecision(source,target),/Unsupported target/);
  assert.throws(()=>compilePairDecision(source.replace('budget(0,0)','budget(1,0)'),'linux-x64'),/Invalid pair entry/);
  const bad=lower(source);
  bad[0][2][1]='Bool';
  assert.throws(()=>require('../../x64').sysvDecisionText(bad),/Invalid scalar IR/);
  console.error(fixtures.length,'other shapes verified');
}
function qualify() {
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-DCURSOR_BATCH','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
  assert.equal(sha(compilePair(source,'linux-x64').object),'fcbb2e1bc518830c9908782bc422b28226fda14768287d9efee5dc08880ba15d');
  if (mode!=='profile') checkShapes();
  const names=['Prior',...(mode==='profile'?[]:['Runelle']),'C','Rust','CFormula','RustFormula'];
  for (const name of names) {
    if (name==='Runelle'||name==='Prior') compile(source,name==='Runelle');
    else {
      const formula=name.endsWith('Formula');
      if (name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',...(formula?['-DFORMULA']:[]),
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        ...(formula?['--cfg','formula']:[]),join(__dirname,'control.rs'),'-o','main.o']);
      link();
    }
    check(checks); check(data);
    console.error(name,edges.size,'edges',dynamic.length,'dynamic',
      tool('objdump',['-d','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if (!mode) return;
  const checksum=2048n*dynamic.reduce((sum,r)=>sum+BigInt(r[2]),0n);
  console.log('round,name,ns_per_call,checksum');
  for (let r=0;r<(mode==='confirm'?12:6);r++) {
    const offset=Math.floor(r/2)%names.length;
    const order=names.slice(offset).concat(names.slice(0,offset));
    if (r%2) order.reverse();
    for (const name of order) {
      const [total,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(total),checksum); assert(Number(ns)>0);
      console.log([r,name,Number(ns)/524288,total].join(','));
    }
  }
}
try { qualify(); } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
