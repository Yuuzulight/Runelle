'use strict';
// Fixed fixtures only, no path or program supplied by the caller.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {lower,verify}=require('../../scalar');
const {compilePairProduct,compilePairBounded,compilePairShift,compilePairInline,compilePairBranch}=require('../linux-x64');
const {assembly}=require('../reference');
const {validate,validateLinked}=require('../validate');
const {run}=require('../../../runelle/pure');
const branch=['branch','branch-triage','branch-confirm'].includes(process.argv[2]);
const leaf=branch||['leaf','leaf-triage','leaf-confirm'].includes(process.argv[2]);
const shifting=leaf||['shift','shift-triage','shift-confirm'].includes(process.argv[2]);
const mode=shifting?process.argv[2].split('-')[1]:process.argv[2];
assert(process.argv.length<=3 && [undefined,'triage','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const sha=s=>createHash('sha256').update(s).digest('hex');
const source=fs.readFileSync(join(__dirname,'key.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(source),'33f5af49abbff0667ab662eb227d6bc5b1d58e0e425f4bffdd63d5e045c732d8');

const cwd=fs.mkdtempSync('/tmp/runelle-calendar-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:name==='nm'?15000:5000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-lm','-o','main']);
}
function compile(s,version,eligible,changed=false) {
  const ir=lower(s);
  verify(ir);
  const api=[compilePairProduct,compilePairBounded,compilePairShift,compilePairInline,compilePairBranch][version];
  const {object,type}=api(s,'linux-x64');
  assert.equal(type,'Int');
  assert.deepEqual(api(s,'linux-x64'),{object,type});
  const prior=compilePairProduct(s,'linux-x64').object;
  const inline=version>=3 && require('./leaf-reference')(ir,version===4);
  if(version>=3) {
    assert.equal(object.equals(compilePairShift(s,'linux-x64').object),!inline);
    if(changed!==null) assert.equal(Boolean(inline),changed);
  } else if (version===2 && changed!==null) assert.equal(object.equals(compilePairBounded(s,'linux-x64').object),!changed);
  else if (eligible!==null) assert.equal(object.equals(prior),!version || !eligible);
  const ref=inline || assembly(ir,true,false,true,version!==0,version>=2);
  tool('as',['--64','-o','ref.o'],ref);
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
const min=-2147483648,max=2147483647,Overflow=max+1,Division=max+2,Limit=max+3;
function pack(s,rows) {
  const buf=Buffer.alloc(16*rows.length);
  for (const [i,[a,b,want]] of rows.entries()) {
    let result;
    try {result=run(s.trim().replace(/return key\(0,0\)$/,'return key('+a+','+b+')'));}
    catch(e) { result={Overflow,Division,Limit}[e.detail?.code]; }
    assert.equal(result,want);
    buf.writeInt32LE(a,16*i); buf.writeInt32LE(b,16*i+4); buf.writeBigInt64LE(BigInt(want),16*i+8);
  }
  return buf;
}
function date(y,m,d) {
  const v=new Date(0);
  v.setUTCFullYear(y,m-1,d);
  return v;
}
const encode=v=>512*v.getUTCFullYear()+32*(1+v.getUTCMonth())+v.getUTCDate();
function record(y,m,d,k) {
  const v=date(y,m,d);
  assert(Number.isInteger(y)&&y>=1&&y<=9999&&Number.isInteger(k)&&k>=min&&k<=max);
  assert.equal(v.getUTCFullYear(),y); assert.equal(v.getUTCMonth()+1,m); assert.equal(v.getUTCDate(),d);
  const value=encode(v);
  if (k<37||k>40) return [value,k,-value];
  v.setUTCDate(d+[-1,-7,1,7][k-37]);
  return [value,k,encode(v)];
}
function fixtures() {
  const edges=[];
  for(const y of [1,4,100,400,1582,1600,1900,1999,2000,2024,2100,2400,9999])
    for(let m=1;m<=12;m++) {
      const end=date(y,m+1,0).getUTCDate();
      for(const d of [1,7,8,end-7,end-6,end]) for(const k of [37,38,39,40]) edges.push(record(y,m,d,k));
    }
  for(const k of [min,-1,0,27,36,41,255,max]) edges.push(record(2024,2,29,k));
  for(const invalid of [[1900,2,29,39],[2024,4,31,37],[0,1,1,37],[2024,13,1,37],[2024,1,1,max+1]])
    assert.throws(()=>record(...invalid));
  let state=66051;
  const pick=n=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return Math.floor(state/2**32*n);};
  const mixed=[],crossing=[],ignored=[];
  for(let i=0;i<256;i++) {
    const y=1600+i*3+pick(3),m=1+pick(12),end=date(y,m+1,0).getUTCDate(),k=37+pick(4);
    const d=1+pick(end);
    mixed.push(record(y,m,d,k));
    crossing.push(record(y,m,k<39?1:end,k));
    ignored.push(record(y,m,d,i%8===0?k:[13,27,32,35,36,65,112][pick(7)]));
  }
  for(const rows of [mixed,crossing,ignored]) assert.equal(new Set(rows.map(r=>r[0])).size,256);
  if (!shifting) return {edges,mixed,crossing,ignored};
  const exterior=[];
  for(const y of [1,4,100,400,1600,1700,1800,1900,1999,2000,2004,2099,2100,2400,9996,9999])
    for(const [m,d] of [[1,1],[2,date(y,3,0).getUTCDate()],[3,1],[12,31]])
      for(const key of [37,38,39,40]) exterior.push(record(y,m,d,key));
  return {edges,mixed,crossing,ignored,exterior};
}
// One shared call graph with F0=1, Fi=5+2*F(i-1).
// For x=0 the four terms plus root and three adds cost 9990 visits.
function holdout() {
  let pre='program fn f0(x:Int)->Int{return x} ';
  for(let i=1;i<=10;i++) pre+='fn f'+i+'(x:Int)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
  const expr='add(add(f10(x),f9(x)),add(f7(x),f1(x)))';
  const pad=n=>'add('.repeat(n)+expr+',0)'.repeat(n);
  const program=(prefix,body)=>prefix+'fn key(x:Int,y:Int)->Int{return '+body+'} return key(0,0)';
  const fixture=body=>program('program fn id(v:Int)->Int{return v} ',body);
  const tests=[
    [program(pre,pad(5)),true,[[0,0,0],[1,0,1666],[max,0,Overflow]]],
    [program(pre,'if not(eq(y,0)){7}else{'+pad(3)+'}'),false,
      [[0,0,Limit],[0,1,7],[max,0,Overflow]]],
    [fixture('if eq(y,0){id(11)}else{div(add(x,1),sub(y,1))}'),true,
      [[max,0,11],[max,1,Overflow],[2,1,Division],[min,-1,1073741823]]],
    [fixture('add(div(x,y),id(add(x,1)))'),true,[[max,0,Division],[min,-1,Overflow],[max,1,Overflow]]],
    [program('program fn step(a:Int,i:Int)->Int{return add(a,i)} ','repeat(x,y,step)'),false,
      [[3331,2141937532,max],[3332,2141937532,Limit],[3332,2141937533,Overflow],[-1,max,Limit]]],
  ];
  const {profilePure}=require('../../../tools/profiler');
  assert.equal(profilePure(tests[0][0]).fuel.used,10000);
  assert.equal(profilePure(tests[1][0]).fault.code,'Limit');
  for(const [s,eligible,rows] of tests) {
    const buf=pack(s,rows);
    if(branch) {compile(s,4,null,null);check(buf);}
    if(leaf) {compile(s,3,null,null);check(buf);}
    for(const version of (shifting?[1,2]:[0,1])) {compile(s,version,eligible);check(buf);}
  }
  if(shifting) require('./shift-cases')({compile:(s,v,c)=>compile(s,branch?v+2:leaf?v+1:v,null,leaf?null:c),check,pack,program,pre,pad});
  if(leaf) require('./leaf-cases')({program,pre,check,pack,
    compile:(s,v,e,c)=>compile(s,branch?v+1:v,e,c)});
  if(branch) require('./branch-cases')({compile,program,check,pack});
  for(const target of [undefined,'darwin-arm64','win32-x64','linux-arm64'])
    for (const api of [compilePairBounded,compilePairShift,compilePairInline,compilePairBranch]) assert.throws(()=>api(source,target),/Unsupported target/);
  const bad=lower(source);bad[0][2][1]='Int';
  assert.throws(()=>require('../../x64').sysvBoundedText(bad),/Invalid scalar IR/);
  assert.throws(()=>compilePairBounded(source.replace('key(0,0)','key(0,1)'),'linux-x64'),/Invalid pair entry/);
  console.error('fault/fuel cases',tests.flatMap(x=>x[2]).length);
}
function qualify() {
  if(branch && !mode) require('./branch-profile')(source,fixtures());
  if(leaf && !branch && !mode) require('./call-profile')(source,fixtures());
  if (shifting && !leaf && !mode) require('./profile')(source,fixtures());
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
  assert.equal(sha(compilePairProduct(source,'linux-x64').object),'50c395cfc0cb86d972e3c01963d98560fd531be2a6768f1f63289ad838f25b2d');
  for(const path of ['../product/large.runelle','../frame-budget/budget.runelle']) {
    const s=fs.readFileSync(join(__dirname,path),'utf8');
    if(branch) assert.deepEqual(compilePairBranch(s,'linux-x64'),compilePairInline(s,'linux-x64'));
    if(leaf) assert.deepEqual(compilePairInline(s,'linux-x64'),compilePairShift(s,'linux-x64'));
    assert.deepEqual(compilePairShift(s,'linux-x64'),compilePairBounded(s,'linux-x64'));
    assert.deepEqual(compilePairBounded(s,'linux-x64'),compilePairProduct(s,'linux-x64'));
  }
  assert.equal(sha(compilePairBounded(source,'linux-x64').object),'2aae9ebe0081e8de61d6be6beb076ce5a893f0220a0834311739661c4979c97c');
  if(shifting) assert.equal(sha(compilePairShift(source,'linux-x64').object),'612e989ed498ccac7f08d15f3a5c1e699a6862f04e55dbd5eee09005ae610a3e');
  if(leaf) {
    assert.equal(sha(compilePairInline(source,'linux-x64').object),'00c2b6235c65556bd7903ef63776f64a2764a2f932c2787d43b5742aa7df4eef');
    assert.throws(()=>compilePairInline(source.replace('key(0,0)','key(0,1)'),'linux-x64'),/Invalid pair entry/);
    const bad=lower(source);bad[0][2][1]='Int';
    assert.throws(()=>require('../inline').inlineText(bad),/Invalid scalar IR/);
  }
  if(branch) {
    assert.equal(sha(compilePairBranch(source,'linux-x64').object),'a671f342b3f6227afd78360a5e67869498114f44beac909a0c08fcd0d70663e9');
    assert.throws(()=>compilePairBranch(source.replace('key(0,0)','key(0,1)'),'linux-x64'),/Invalid pair entry/);
    const bad=lower(source);bad[0][2][1]='Int';
    assert.throws(()=>require('../inline').inlineText(bad,true),/Invalid scalar IR/);
  }
  holdout();
  const datasets=Object.entries(fixtures()).map(([name,rows])=>[name,rows,pack(source,rows)]);
  const names=['Prior','Runelle','C','Rust'];
  for(const name of names) {
    if (name==='Prior'||name==='Runelle') compile(source,(branch?3:leaf?2:shifting?1:0)+Number(name==='Runelle'),true,true);
    else {
      if(name==='C') tool('cc',['-O3','-std=c11','-Wall','-Werror','-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        join(__dirname,'control.rs'),'-o','main.o']);
      link();
    }
    for(const [,rows,buf] of datasets) {check(buf);console.error(name,rows.length,'verified');}
    console.error(name,tool('objdump',['-d','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if(!mode) return;
  console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  let seed=mode==='confirm'?0x13159:0xba723;
  for(const [key,rows,input] of datasets.slice(1)) {
    if (!leaf && mode==='confirm' && key==='ignored') continue;
    const checksum=BigInt.asUintN(64,256n*rows.reduce((sum,r)=>sum+BigInt(r[2]),0n));
    let shuffle;
    for(let r=0;r<(mode==='confirm'?12:6);r++) {
      const offset=Math.floor(r/2)%names.length;
      if(leaf && !(r%2)) {
        shuffle=names.slice();
        for(let i=shuffle.length-1;i>0;i--) {
          seed=(Math.imul(seed,1664525)+1013904223)>>>0;
          const j=Math.floor(seed/2**32*(i+1));
          [shuffle[i],shuffle[j]]=[shuffle[j],shuffle[i]];
        }
      }
      const order=leaf?shuffle.slice():names.slice(offset).concat(names.slice(0,offset));
      if (r%2) order.reverse();
      for(const name of order) {
        const exe='./'+name,start=process.hrtime.bigint();
        const ready=tool(exe,[]);
        const elapsed=process.hrtime.bigint()-start;
        assert.equal(ready.toString(),'ready\n');
        const [total,ns]=tool(exe,['batch'],input).toString().trim().split(' ');
        assert.equal(BigInt(total),checksum); assert(Number(ns)>0);
        console.log([key,r,name,Number(ns)/65536,total,elapsed].join(','));
      }
    }
  }
}
try { qualify(); } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
