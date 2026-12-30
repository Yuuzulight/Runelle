'use strict';
// Trusted fixtures and numeric test records only, no external executable input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {lower,verify}=require('../../scalar');
const {compilePairIndex:prior,compilePairAccumulate:fast}=require('../linux-x64');
const {validate,validateLinked}=require('../validate');
const {assembly}=require('../reference');
const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const mode=process.argv[2];
assert([undefined,'pilot','confirm'].includes(mode)&&process.argv.length<=3);
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const fixture=fs.readFileSync(join(__dirname,'../../../sum.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(fixture),'862744bedd153a9870ee145187e02c91d95cc54da67819059a1a539adc9a8da5');
const source=fixture.replace('return repeat(10, 0, step)','fn entry(a:Int,b:Int)->Int{return repeat(a,b,step)} return entry(0,0)');
const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
const cwd=fs.mkdtempSync('/tmp/runelle-acc-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:15000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
// The test selects an expected plan per fixed fixture, independently
// of the compiler matcher. GNU as resolves labels, widths and encodings.
function listing(ir,plan) {
  const fallback=assembly(ir,true,false,true,false,false,'guard');
  if(!plan) return fallback;
  const {k,c,reverse,swap}=plan;
  const lines=['.intel_syntax noprefix','.text','cmp '+(swap?'esi':'edi')+',908','{disp32} ja original'];
  if(swap) lines.push('xchg esi,edi');
  lines.push('mov ecx,'+Math.min(908,Math.max(0,k)),'cmp edi,ecx','cmovb ecx,edi',
    'lea eax,[rcx-1]','imul eax,ecx','shr eax,1');
  if(reverse) lines.push('lea edx,[rdi-1]','imul edx,edi','shr edx,1','sub edx,eax','mov eax,edx');
  if(c) {
    if(!reverse) lines.push('sub edi,ecx','mov ecx,edi');
    if(c!==1) lines.push('imul ecx,ecx,'+c);
    lines.push('add eax,ecx');
  }
  lines.push('add eax,esi','jo failed','cdqe','ret','failed: mov eax,2147483648','ret','original:',fallback);
  return lines.join('\n');
}
function native(s,api,plan) {
  const ir=lower(s);verify(ir);
  const {object}=api(s,'linux-x64'),old=prior(s,'linux-x64').object;
  assert.deepEqual(api(s,'linux-x64').object,object);
  assert.equal(object.equals(old),!plan);
  if(plan) assert.deepEqual(object.subarray(-old.subarray(480).length),old.subarray(480));
  tool('as',['--64','-o','ref.o'],listing(ir,plan));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code,true);
  for(const i of [18,196,414,480,object.length-1]) {
    const bad=Buffer.from(object);bad[i]^=1;
    assert.throws(()=>validate(bad,code,true),assert.AssertionError);
  }
  fs.writeFileSync(join(cwd,'main.o'),object);
  link();
  validateLinked(cwd,tool,code,true);
  const bad=Buffer.from(code);bad[0]^=1;
  assert.throws(()=>validateLinked(cwd,tool,bad,true),assert.AssertionError);
}
function check(data) {
  for(let i=0;i<data.length;i+=4096) {
    const chunk=data.subarray(i,i+4096);
    assert.equal(Number(tool('./main',['verify'],chunk)),chunk.length/16);
  }
}
const call=(s,a,b)=>s.replace('entry(0,0)','entry('+a+','+b+')');
function pack(s,rows,interpret=true) {
  const data=Buffer.alloc(16*rows.length);
  for(const [i,[a,b,want]] of rows.entries()) {
    if(interpret) {
      let got;
      try {got=run(call(s,a,b));}
      catch(e){got={Overflow:overflow,Division:division,Limit:limit}[e.detail?.code];}
      assert.equal(got,want,s+' '+a+','+b);
    }
    data.writeInt32LE(a,i*16);data.writeInt32LE(b,i*16+4);data.writeBigInt64LE(BigInt(want),i*16+8);
  }
  return data;
}
function row(n,x,k=5,c=0,reverse=false,swap=false) {
  let value=BigInt(x),fuel=9994;
  if(n<0||n>10000) value=BigInt(limit);
  else for(let i=0;i<n;i++) {
    // Spend the outer addition, accumulator read, call, three-node
    // predicate, two eager arguments and three selector visits.
    fuel-=1+1+1+3+2+3;
    if(fuel<0) {value=BigInt(limit);break;}
    value+=BigInt((i<k)!==reverse?i:c);
    if(value>BigInt(max)) {value=BigInt(overflow);break;}
  }
  return [swap?x:n,swap?n:x,Number(value)];
}
function holdout() {
  let count=0;
  function test(s,plan,rows) {
    const data=pack(s,rows);
    for(const api of [prior,fast]) {native(s,api,api===fast?plan:null);check(data);}
    count+=rows.length;
  }
  for(const [k,c,reverse,swap] of [[-1,1,false,false],[0,345,true,true],[314,17,true,false],
    [909,0,false,true],[max,2000000,true,false],[907,0,true,true],[908,0,true,false]]) {
    const s=source.replace('i, 5), i, 0','i, '+k+'), '+(reverse?c+', i':'i, '+c))
      .replace('repeat(a,b',swap?'repeat(b,a':'repeat(a,b');
    const rows=[];
    for(const n of [-1,0,1,2,313,314,315,907,908,909,10000,10001]) {
      const delta=row(Math.max(0,Math.min(n,908)),0,k,c,reverse)[2];
      for(const x of [min,-1,0,max-delta,Math.min(max,max-delta+1),max])
        rows.push(row(n,x,k,c,reverse,swap));
    }
    test(s,{k,c,reverse,swap},rows);
  }
  test(source.replace('i, 0))','i, -1))'),null,[[6,2,11],[0,min,min]]);
  test(source.replace('i, 0))','i, 3000000))'),null,[[6,0,3000010],[908,0,overflow]]);
  test(source.replace('i, 0))','i, div(1,i)))'),null,[[1,max,division],[0,min,min]]);
  test(source.replace('lt(i, 5)','lt(sum, 5)'),null,[[8,0,6],[0,1,1]]);
  test(source.replace('repeat(a,b','repeat(add(a,1),div(1,b)'),null,[[max,0,overflow],[-2,0,division]]);
  test(source.replace('if flag { a } else { b }','if flag { b } else { a }'),null,[[6,0,5]]);
  // Reversed addition and two fully affordable nonzero segments.
  const reversed=source.replace('add(sum, choose(lt(i, 5), i, 0))','add(choose(lt(i, 127), i, 3), sum)');
  test(reversed,{k:127,c:3},[0,1,126,127,128,908,909].flatMap(n=>
    [min,0,max-8001,max].map(x=>row(n,x,127,3))));
  // Extra work on one arm changes the fuel cost and must forbid the rewrite.
  test(source.replace('if flag { a }','if flag { add(a,0) }'),null,
    [[5,0,10],[908,0,limit],[908,max,overflow]]);
  console.error('additional rows per revision',count);
}
function study() {
  assert.equal(run(fixture),10);
  assert.equal(run(call(source,10,0)),10);
  for(const n of [0,1,4,5,10,908,909]) {
    const p=profilePure(call(source,n,0));
    assert.equal(p.fuel.used,Math.min(10000,6+11*n));
    if(n===909) assert.equal(p.fault.code,'Limit');
  }
  for(const target of ['darwin-arm64','win32-x64','linux-arm64',undefined])
    assert.throws(()=>fast(source,target),/Unsupported target/);
  assert.throws(()=>fast(source.replace('entry(0,0)','entry(0,1)'),'linux-x64'),/Invalid pair entry/);
  const bad=lower(source);bad[0][2][1]='Bool';
  assert.throws(()=>require('./lower')(bad),/Invalid scalar IR/);
  const fixed=key=>require('../cross/build').fixture(key).source;
  for(const s of ['media','mana','calendar','aether'].map(fixed).concat(
    fs.readFileSync(join(__dirname,'../partition.runelle'),'utf8')))
    assert.deepEqual(fast(s,'linux-x64'),prior(s,'linux-x64'));
  assert.equal(sha(prior(source,'linux-x64').object),'bd0dc5874052c3c3b789249d562010f5869e69a5d8b73dbf0f4d1f6f19f742b1');
  assert.equal(sha(fast(source,'linux-x64').object),'928a212b0172d0fcdbbbf44040c1f05d62a9d56453a39ef54eb9127dab650010');
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
  holdout();
  const edges=[min,-1,0,1,2,4,5,6,10,907,908,909,9999,10000,10001,max].flatMap(n=>
    [min,-1,0,max-11,max-10,max-9,max].map(x=>row(n,x)));
  const grid=[];
  for(let n=0;n<=909;n++) {
    const delta=row(Math.min(n,908),0)[2];
    for(const x of [min,max-delta,Math.min(max,max-delta+1)]) grid.push(row(n,x));
  }
  const extra=[pack(source,edges),pack(source,grid,false)];
  const sets=[['short',21],['full',909]].map(([key,mod])=>{
    const rows=Array.from({length:256},(_,i)=>row((i*347+10)%mod,(i*67391+113)%2000001-1000000));
    assert.equal(new Set(rows.map(r=>String(r.slice(0,2)))).size,256);
    console.error(key,'steps',rows.reduce((s,r)=>s+r[0],0)/256);
    return {key,data:pack(source,rows),sum:BigInt.asUintN(64,256n*rows.reduce((v,r)=>v+BigInt(r[2]),0n))};
  });
  const names=['Prior','Runelle','C','Rust','CFormula','RustFormula'];
  for(const name of names) {
    const formula=name.endsWith('Formula');
    if(name==='Prior') native(source,prior,null);
    else if(name==='Runelle') native(source,fast,{k:5,c:0});
    else {
      if(name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',...(formula?['-DFORMULA']:[]),
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        ...(formula?['--cfg','formula']:[]),join(__dirname,'control.rs'),'-o','main.o']);
      link();
    }
    for(const data of extra) check(data);
    for(const {data} of sets) check(data);
    console.error(name,grid.length+edges.length+512,'verified',tool('objdump',['-dw','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if(!mode) return;
  let seed=mode==='pilot'?0x25179:0x51991;
  console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for(const {data,sum,key} of sets) {
    let order;
    function batch(name) {
      const [checksum,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(checksum),sum);assert(+ns>0);
      return +ns/65536;
    }
    for(const name of names) batch(name);
    for(let i=0;i<(mode==='pilot'?6:12);i++) {
      if(i%2) order.reverse();
      else {
        order=names.slice();
        for(let j=order.length-1;j>0;j--) {
          seed=(Math.imul(seed,1664525)+1013904223)>>>0;
          const k=Math.floor(seed/2**32*(j+1));
          [order[k],order[j]]=[order[j],order[k]];
        }
      }
      for(const name of order) {
        const start=process.hrtime.bigint();
        const ready=tool('./'+name,[]);
        const elapsed=process.hrtime.bigint()-start;
        assert.equal(ready.toString(),'ready\n');
        console.log([key,i,name,batch(name),sum,elapsed].join(','));
      }
    }
  }
}
try {study();} finally {fs.rmSync(cwd,{recursive:true,force:true});}
