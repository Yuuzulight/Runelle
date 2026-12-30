'use strict';
// Trusted fixtures and numeric test records only, no external executable input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {lower,verify}=require('../../scalar');
const {compilePairAccumulate:prior,compilePairRemainder:fast}=require('../linux-x64');
const {validate,validateLinked}=require('../validate');
const {assembly}=require('../reference');
const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const mode=process.argv[2];
assert([undefined,'pilot','confirm'].includes(mode)&&process.argv.length<=3);
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const source=fs.readFileSync(join(__dirname,'kernel.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(source),'ad652db19c4add3c389271691d619a7cb6f1b36cec8ffd7f3d69ef60f35f0216');
const lib=fs.readFileSync(join(__dirname,'../../../stdlib/math.runelle'),'utf8').replaceAll('\r\n','\n');
assert(lib.includes('export '+source.split('\n')[1]+'\n'));
const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
const cwd=fs.mkdtempSync('/tmp/runelle-remainder-');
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
  const lines=['.intel_syntax noprefix','.text'];
  const [,,,inputs]=ir.at(-2)[2];
  const swap=inputs[0][2]===1;
  function size(n) {return n[3].reduce((sum,k)=>sum+size(k),1);}
  const step=ir[ir.at(-2)[2][2]][2];
  const visits=size(step)+size(ir[step[2]][2]);
  const cap=Math.floor((10000-sizeAfterRoot())/visits);
  function sizeAfterRoot() {return size(ir.at(-1)[2])+size(ir.at(-2)[2]);}
  lines.push('cmp '+(swap?'esi':'edi')+','+cap,'{disp32} ja original');
  if(swap) lines.push('xchg esi,edi');
  lines.push('test edi,edi','{disp32} je remDone','xor r8d,r8d','step:');
  function operand(t) {return t[0]==='const'?String(t[2]):['esi','r8d'][t[2]];}
  function render(t) {
    const pending=[];
    while(t[3].length) {
      pending.unshift([t[0],operand(t[3][1])]);
      t=t[3][0];
    }
    lines.push('mov eax,'+operand(t));
    for(const [op,right] of pending)
      lines.push('mov ecx,'+right,(op==='mul'?'imul':op)+' eax,ecx','{disp32} jo remOverflow');
  }
  render(step[3][0]);lines.push('mov r9d,eax');render(step[3][1]);
  lines.push('mov ecx,eax','mov eax,r9d','test ecx,ecx','{disp32} je remDivision',
    'cmp ecx,-1','{disp32} jne divide','cmp eax,-2147483648','{disp32} je remOverflow',
    'divide: cdq','idiv ecx','mov esi,edx','inc r8d','cmp r8d,edi','{disp32} jb step',
    'remDone: movsxd rax,esi','ret','remOverflow: mov eax,2147483648','ret',
    'remDivision: mov eax,2147483649','ret','original:',fallback);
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
function row(n,x,stats) {
  let fuel=9994;
  if(n<0||n>10000) return [n,x,limit];
  let v=BigInt(x);
  for(let i=0;i<n;i++) {
    // Charge the call and numerator, then the denominator, then helper.
    if((fuel-=6)<0) return [n,x,limit];
    const product=v*37n,a=product+BigInt(i);
    if(product<min||product>max||a<min||a>max) return [n,x,overflow];
    if((fuel-=3)<0) return [n,x,limit];
    const b=10000019n+BigInt(i);
    if((fuel-=7)<0) return [n,x,limit];
    const next=a%b;
    if(stats) {
      stats.steps++;if(next!==v) stats.changed++;
      if(i===stats.checkpoint) stats.states.add(next);
    }
    v=next;
  }
  return [n,x,Number(v)];
}
function holdout() {
  let count=0;
  const expr='rem_int(add(mul(x,37),i),add(i,10000019))';
  function test(body,rows,eligible=true,swap=false,edit=s=>s) {
    const s=edit(source.replace(expr,body).replace('repeat(n,seed',swap?'repeat(seed,n':'repeat(n,seed'));
    const data=pack(s,rows);
    for(const api of [prior,fast]) {native(s,api,api===fast&&eligible);check(data);}
    count+=rows.length;
  }
  const xs=[min,min+1,-281,-3,-1,0,1,2,3,187,max-1,max];
  for(const k of [min,-13,-1,0,1,17,max]) {
    const rows=[];
    for(const n of [-1,0,1,2,999,1000,10001]) for(const x of xs) {
      const y=n<0||n>10000?limit:n===0?x:!k?division:x===min&&k===-1?overflow:
        n===1000?limit:Number(BigInt(x)%BigInt(k));
      rows.push([x,n,y]);
    }
    test('rem_int(x,'+k+')',rows,true,true);
  }
  test('rem_int(sub(i,x),add(x,1))',[[1,min,overflow],[1,max,overflow],[1,-1,division],[1,5,-5]]);
  test('rem_int(add(x,1),0)',[[0,max,max],[1,max,overflow],[1,min,division],[10001,max,limit]]);
  // Iteration 625 has 10 visits. Arithmetic in the first argument can
  // overflow, while a zero divisor in the helper cannot be reached.
  test('rem_int(add(add(i,2147483024),0),add(i,1))',
    [[624,0,max%624],[625,0,overflow],[10000,0,overflow]]);
  test('rem_int(add(add(i,0),0),sub(i,624))',[[624,0,0],[625,0,limit],[10000,0,limit]]);
  test('rem_int(add(add(i,0),0),sub(i,623))',[[624,0,division],[625,0,division]]);
  test('rem_int(x,i)',[[1,8,division],[0,min,min]]);
  test('rem_int(add(x,add(i,1)),2)',[[1,max,overflow],[1,2,1]],false);
  test('rem_int(div(x,i),1)',[[1,1,division]],false);
  test('rem_int(x,1)',[[1,7,7]],false,false,s=>s.replace('sub(a,mul(div(a,b),b))','a'));
  test('rem_int(x,1)',[[1,7,0],[0,1,0]],false,false,s=>s.replace('repeat(n,seed','repeat(n,n'));
  test('rem_int(x,1)',[[max,0,overflow],[-2,0,division]],false,false,
    s=>s.replace('repeat(n,seed','repeat(add(n,1),div(1,seed)'));
  console.error(count,'additional rows per revision');
}
function study() {
  for(const n of [0,1,623,624,625]) {
    const p=profilePure(call(source,n,-421));
    assert.equal(p.fuel.used,Math.min(10000,6+16*n));
    if(n===625) assert.equal(p.fault.code,'Limit');
  }
  for(const target of ['darwin-arm64','win32-x64','linux-arm64',undefined])
    assert.throws(()=>fast(source,target),/Unsupported target/);
  assert.throws(()=>fast(source.replace('entry(0,0)','entry(0,1)'),'linux-x64'),/Invalid pair entry/);
  const bad=lower(source);bad[0][2][1]='Bool';
  assert.throws(()=>require('./lower')(bad),/Invalid scalar IR/);
  const fixed=key=>require('../cross/build').fixture(key).source;
  const previous=fs.readFileSync(join(__dirname,'../../../sum.runelle'),'utf8').replaceAll('\r\n','\n')
    .replace('return repeat(10, 0, step)','fn entry(a:Int,b:Int)->Int{return repeat(a,b,step)} return entry(0,0)');
  for(const s of ['media','mana','calendar','aether'].map(fixed).concat(previous,
    fs.readFileSync(join(__dirname,'../partition.runelle'),'utf8')))
    assert.deepEqual(fast(s,'linux-x64'),prior(s,'linux-x64'));
  assert.equal(sha(prior(source,'linux-x64').object),'c24730b69b1443915459585c952e50eacc891c26b3b54bfe15d963551882400a');
  assert.equal(sha(fast(source,'linux-x64').object),'e4b6644652156cc5bedc7c30c85463ac33bf5fc5fa5fd69c9bf6c1f92ffe847b');
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
  holdout();
  const threshold=Math.floor(max/37);
  const edges=[min,-1,0,1,2,3,623,624,625,9999,10000,10001,max].flatMap(n=>
    [min,-threshold-1,-threshold,-1,0,1,threshold,threshold+1,max].map(x=>row(n,x)));
  const grid=[];
  for(let n=0;n<=625;n++) for(const x of [-threshold,threshold,max]) grid.push(row(n,x));
  const extra=[pack(source,edges),pack(source,grid,false)];
  const sets=[['short',20,81],['long',369,256]].map(([key,base,width])=>{
    const stats={steps:0,changed:0,states:new Set(),checkpoint:base-1};
    const rows=Array.from({length:256},(_,i)=>row(base+(i*131+19)%width,(i*573817+19733)%100000001-50000000,stats));
    assert.equal(new Set(rows.map(r=>r[1])).size,256);
    assert(rows.every(r=>r[2]<=max));assert.equal(stats.states.size,256);
    assert.equal(stats.steps,stats.changed);
    console.error(key,stats.steps,'state changes per pass');
    return {key,data:pack(source,rows),sum:BigInt.asUintN(64,256n*rows.reduce((v,r)=>v+BigInt(r[2]),0n))};
  });
  const names=['Prior','Runelle','C','Rust'];
  for(const name of names) {
    if(name==='Prior') native(source,prior,null);
    else if(name==='Runelle') native(source,fast,true);
    else {
      if(name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        join(__dirname,'control.rs'),'-o','main.o']);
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
