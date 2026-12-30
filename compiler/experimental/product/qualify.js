'use strict';
// Fixed fixtures only, no path or program supplied by the caller.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {lower,verify}=require('../../scalar');
const {compilePairProduct,compilePairDecision}=require('../linux-x64');
const {assembly}=require('../reference');
const {validate,validateLinked}=require('../validate');
const {run}=require('../../../runelle/pure');
const audit=['audit','audit-triage','audit-confirm'].includes(process.argv[2]);
const mode=audit?process.argv[2].split('-')[1]:process.argv[2];
assert(process.argv.length<=3 && [undefined,'triage','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const sha=s=>createHash('sha256').update(s).digest('hex');
const source=fs.readFileSync(join(__dirname,'large.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(source),'ba639cb198264fce05395b57c03d3ff1714b7ab59c6ecf7474a8b33d35422b07');

const cwd=fs.mkdtempSync('/tmp/runelle-product-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:name==='nm'?15000:5000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-lm','-o','main']);
}
function compile(s,fast,k=null) {
  const ir=lower(s);
  verify(ir);
  const api=fast?compilePairProduct:compilePairDecision;
  const {object,type}=api(s,'linux-x64');
  assert.equal(type,'Int');
  assert.deepEqual(api(s,'linux-x64'),{object,type});
  const prior=compilePairDecision(s,'linux-x64').object;
  assert.equal(object.equals(prior),!fast || k===null);
  const ref=fast && k!==null ? [
    '.intel_syntax noprefix','.text','mov eax,edi','mov ecx,esi','imul rax,rcx',
    'cmp rax,'+k,'seta al','movzx eax,al','ret',''
  ].join('\n') : assembly(ir,true,false,true);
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
const K=12582911;
function expected(a,b,k=K) {
  return Number(BigInt(a>>>0)*BigInt(b>>>0)>=BigInt(k)+1n);
}
function pack(s,rows) {
  const buf=Buffer.alloc(rows.length*16);
  for (const [i,[a,b,want]] of rows.entries()) {
    let result;
    try { result=run(s.trim().replace(/return large\(0,0\)$/,'return large('+a+','+b+')')); }
    catch(e) { result={Overflow:2147483648,Division:2147483649,Limit:2147483650}[e.detail?.code]; }
    assert.equal(result,want);
    buf.writeInt32LE(a,16*i); buf.writeInt32LE(b,16*i+4); buf.writeBigInt64LE(BigInt(want),16*i+8);
  }
  return buf;
}
const min=-2147483648,max=2147483647;
const values=[min,min+1,-2,-1,0,1,2,3,127,128,255,256,1024,3072,4096,K,K+1,K+2,max];
const grid=k=>values.flatMap(a=>values.map(b=>[a,b,expected(a,b,k)]));
const edges=grid(K);
for (let b=256;b<=32768;b+=256) {
  const q=Math.floor(K/b);
  for (const a of [q-1,q,q+1,q+2]) edges.push([a,b,expected(a,b)]);
}
// Index 1 Q4_K projections require positive dimensions and cols % 256 == 0.
const dynamic=Array.from({length:256},(_,i)=>{
  const b=256*(1+(i*37)%64);
  const a=1+((i*7919+6211)%4096);
  return [a,b,expected(a,b)];
});
assert.equal(new Set(dynamic.map(([a,b])=>a+','+b)).size,256);
const checks=pack(source,edges),data=pack(source,dynamic);
function holdout() {
  for (const k of [0,1,127,128,65537,max]) {
    const s=source.replace('12582911',String(k)).replace('large(rows:Int,cols:Int)','large(cols:Int,rows:Int)');
    compile(s,true,k); check(pack(s,grid(k)));
  }
  const simple=body=>'program fn large(x:Int,y:Int)->Int{return '+body+'} return large(0,0)';
  const overflow=max+1,division=max+2,limit=max+3;
  const rejected=[
    [source.replace('12582911','-1'),[[1,1,1],[0,5,0]]],
    [source.replace('eq(rows,0)','eq(rows,1)'),[[0,1,division],[1,1,0]]],
    [source.replace('eq(cols,0)','eq(rows,0)'),[[-1,0,1],[1,0,0]]],
    [source.replace('lt(rows,0)','lt(rows,-1)'),[[-1,2,1],[-1,0,0]]],
    [source.replace('12582911,rows','12582911,cols'),[[2,4096,1],[0,0,0]]],
    [source.replace('),cols) {1}', '),cols) {-1}'),[[4096,4096,-1],[1,1,0]]],
    [simple('if eq(x,0) {7} else {div(add(y,1),0)}'),[[0,max,7],[1,max,overflow],[1,0,division]]],
    [simple('add(div(x,0),add(y,1))'),[[1,max,division]]],
    ['program fn step(x:Int,i:Int)->Int{return add(x,i)} fn large(a:Int,b:Int)->Int{return repeat(a,b,step)} return large(0,0)',
      [[3331,2141937532,max],[3332,2141937532,limit],[3332,2141937533,overflow],[-1,max,limit]]],
  ];
  for (const [s,rows] of rejected) { compile(s,true); check(pack(s,rows)); }
  const bad=lower(source); bad[0][2][1]='Bool';
  assert.throws(()=>require('./lower').productText(bad),/Invalid scalar IR/);
  for(const target of [undefined,'linux-arm64','darwin-x64','win32-x64'])
    assert.throws(()=>compilePairProduct(source,target),/Unsupported target/);
  assert.throws(()=>compilePairProduct(source.replace('large(0,0)','large(1,0)'),'linux-x64'),/Invalid pair entry/);
  console.error('holdout',6*grid(0).length,'fallback',rejected.flatMap(x=>x[1]).length);
}
function qualify() {
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-DCURSOR_BATCH','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
  assert.equal(sha(compilePairDecision(source,'linux-x64').object),'8332e4d0a27e2ea6f720dcf3f69d901d2419997449c2d301f962e8efc1ccc08b');
  holdout();
  const datasets={};
  if (audit) {
    assert.equal(sha(compilePairProduct(source,'linux-x64').object),'85b5e5b43677e88c6e39ddd629d2d659645bdf440bb4d343a33c85cc5b038c6e');
    require('./audit/held')({compile,pack,check,source});
    const fallback=source.replace('eq(rows,0)','eq(cols,0)').replace('    if eq(cols,0)','    if eq(rows,0)');
    for(const [key,pairs] of Object.entries(require('./audit/inputs')())) {
      const rows=pairs.map(([a,b])=>[a,b,expected(a,b)]);
      const input=pack(key==='fallback'?fallback:source,rows);
      datasets[key]={input,rows};
    }
    for(const fast of [false,true]) {
      compile(fallback,fast);
      check(datasets.fallback.input);
      fs.renameSync(join(cwd,'main'),join(cwd,fast?'RunelleFallback':'PriorFallback'));
    }
  } else datasets.original={input:data,rows:dynamic};
  const names=['Prior','Runelle','C','Rust','CQuotient','RustQuotient'];
  for (const name of names) {
    if (name==='Runelle'||name==='Prior') compile(source,name==='Runelle',K);
    else {
      const quotient=name.endsWith('Quotient');
      if (name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',...(quotient?['-DQUOTIENT']:[]),
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        ...(quotient?['--cfg','quotient']:[]),join(__dirname,'control.rs'),'-o','main.o']);
      link();
    }
    check(checks); check(data);
    if (audit) for(const {input} of Object.values(datasets)) check(input);
    console.error(name,edges.length,'edges',dynamic.length,'dynamic',
      tool('objdump',['-d','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if (!mode) return;
  if (audit) console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for(const [key,{input,rows}] of Object.entries(datasets)) {
    if (mode==='confirm' && key==='fallback') continue;
    measure(names,key,input,rows);
  }
}
function measure(names,key,input,rows) {
  const checksum=2048n*rows.reduce((sum,r)=>sum+BigInt(r[2]),0n);
  if (!audit) console.log('round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for (let r=0;r<(mode==='confirm'?12:6);r++) {
    const offset=(2*Math.floor(r/2))%names.length;
    const order=names.slice(offset).concat(names.slice(0,offset));
    if (r%2) order.reverse();
    for (const name of order) {
      const exe='./'+name+(key==='fallback' && ['Prior','Runelle'].includes(name)?'Fallback':'');
      const start=process.hrtime.bigint();
      const ready=tool(exe,[]);
      const elapsed=process.hrtime.bigint()-start;
      assert.equal(ready.toString(),'ready\n');
      const [total,ns]=tool(exe,['batch'],input).toString().trim().split(' ');
      assert.equal(BigInt(total),checksum); assert(Number(ns)>0);
      console.log([...(audit?[key]:[]),r,name,Number(ns)/524288,total,elapsed].join(','));
    }
  }
}
try { qualify(); } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
