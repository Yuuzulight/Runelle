'use strict';
// Trusted fixtures and numeric test records only, no external executable input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {lower,verify}=require('../../scalar');
const {compilePairBranch:prior,compilePairLiteral:fast}=require('../linux-x64');
const {validate,validateLinked}=require('../validate');
const {assembly}=require('../reference');
const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const mode=process.argv[2];
assert([undefined,'baseline','pilot','confirm'].includes(mode)&&process.argv.length<=3);
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const lib=fs.readFileSync(join(__dirname,'../../../stdlib/math.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(lib),'e893468aa1e8ec0cfaf6ff572b66071dc4c0df8d886c59c44ab293d471e8067b');
function fixture(name,scale) {
  const decl=['trapStep','trapLimit','scaleFactor',name].map(f=>{
    const start=lib.indexOf('fn '+f+'(');
    assert(start>0);
    return lib.slice(start,lib.indexOf(f.startsWith('trap')?'}\n':'\n}\n',start)+Number(!f.startsWith('trap'))+1);
  });
  return ['program',...decl,'fn entry(a:Int,b:Int)->Int { return '+name+'(a,b,'+scale+') }','return entry(0,0)',''].join('\n');
}
const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
const cwd=fs.mkdtempSync('/tmp/runelle-fixed-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:15000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
// Expected expansion independently follows the published fixed-point equations.
function listing(plan,factor=1000) {
  const save='mov r8d,eax',load='mov eax,r8d';
  const literal='mov eax,'+factor;
  const divide=plan===2&&factor===1?[]:[save,plan===1?'mov eax,esi':literal,
    'mov ecx,eax',load,'test ecx,ecx','{disp32} je division','cmp ecx,-1','{disp32} jne safe',
    'cmp eax,-2147483648','{disp32} je overflow','safe: cdq','idiv ecx'];
  return ['.intel_syntax noprefix','.text','mov eax,edi',save,plan===1?literal:'mov eax,esi',
    'mov ecx,eax',load,'imul eax,ecx','{disp32} jo overflow',...divide,'cdqe','ret',
    'overflow: mov eax,2147483648','ret','division: mov eax,2147483649','ret',''].join('\n');
}
function native(s,api,plan) {
  const ir=lower(s);verify(ir);
  const {object}=api(s,'linux-x64');
  assert.deepEqual(api(s,'linux-x64').object,object);
  console.error('text',object.length-480,sha(object));
  tool('as',['--64','-o','ref.o'],plan?listing(...plan):assembly(ir,true,false,true,false,false,'guard'));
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
function oracle(a,b,divide,scale) {
  const valid=scale>=0&&scale<=9;
  if(divide&&!valid) return limit;
  const factor=valid?10n**BigInt(scale):0n;
  const p=BigInt(a)*(divide?factor:BigInt(b));
  if(p<min||p>max) return overflow;
  if(!valid) return limit;
  const d=divide?BigInt(b):factor;
  if(!d) return division;
  const q=p/d;
  return q>max?overflow:Number(q);
}
function holdouts(divide,title,edges) {
  const standard=fixture(title,3);
  assert.throws(()=>fast(standard,'win32-x64'),/Unsupported target/);
  assert.throws(()=>fast(call(standard,1,0),'linux-x64'),/Invalid pair entry/);
  assert.throws(()=>fast(standard,'linux-x64',{}),/Invalid compiler arguments/);
  const same=s=>assert.deepEqual(fast(s,'linux-x64').object,prior(s,'linux-x64').object);
  for(const scale of [-1,0,1,2,3,4,5,6,7,8,9,10]) {
    const s=fixture(title,scale);
    const invalid=scale<0||scale>9;
    const fuel=invalid?(scale<0?20:24)+Number(!divide):26+4*Math.min(8,scale);
    assert.equal(profilePure(call(s,2,3)).fuel.used,fuel);
    const rows=edges.flatMap(a=>[-1,0,2].map(b=>[a,b,oracle(a,b,divide,scale)]));
    for(const [a,b,want] of rows) {
      let value;
      try {value=run('program import math.'+title+' return '+title+'('+[a,b,scale]+')',undefined,[lib]);}
      catch(e) {value={Overflow:overflow,Limit:limit,Division:division}[e.detail?.code];}
      assert.equal(value,want);
    }
    if(invalid) same(s);
    native(s,fast,invalid?null:[divide?1:2,10**scale]);
    check(pack(s,rows));
  }
  if(divide) return;
  same(standard.replace('a,b,3','a,b,b'));
  same(standard.replace('a,b,3','a,div(b,0),3'));
  const other=`program
fn choose(x:Int,y:Int,z:Int)->Int {
  return if lt(z,-9) { div(mul(x,y),-7) } else { div(1,0) }
}
fn entry(a:Int,b:Int)->Int { return choose(a,b,-10) }
return entry(0,0)`;
  native(other,fast,[2,-7]);
  check(pack(other,edges.flatMap(a=>[-7,0,1].map(b=>{
    const p=BigInt(a)*BigInt(b);
    return [a,b,p<min||p>max?overflow:Number(p/-7n)];
  }))));
  // Dynamic choice cannot be decided from the signature witness.
  same(other.replace('a,b,-10','a,b,a'));
  const chain=['program','fn f0(x:Int)->Int { return if eq(1,1) { x } else { div(1,0) } }'];
  for(let i=1;i<=12;i++) chain.push('fn f'+i+'(x:Int)->Int { return add(f'+(i-1)+'(x),f'+(i-1)+'(x)) }');
  const huge=chain.concat('fn entry(a:Int,b:Int)->Int { return f12(a) }','return entry(0,0)').join('\n');
  same(huge);
  assert.equal(profilePure(huge).fuel.used,10000);
  assert.equal(profilePure(huge).fault.code,'Limit');
  native(huge,fast,null);
  check(pack(huge,[[0,0,limit],[1,0,limit],[max,0,overflow]]));
}
function study(divide) {
  const title=divide?'fixedDiv':'fixedMul';
  const source=fixture(title,3);
  const edges=[min,min+1,-2147484,-2147483,-46341,-1,0,1,2,46340,46341,2147483,2147484,max];
  const grid=edges.flatMap(a=>edges.map(b=>[a,b,oracle(a,b,divide,3)]));
  const extra=[pack(source,grid)];
  const sets=['regular','mixed'].map(kind=>{
    const rows=Array.from({length:256},(_,i)=>{
      const a=i*47837%80001-40000,b=i*19037%80001-39999;
      return kind==='mixed'&&i%4===0?grid[(i/4*83)%grid.length]:[a,b,oracle(a,b,divide,3)];
    });
    return {key:title+'-'+kind,data:pack(source,rows),sum:BigInt.asUintN(64,16384n*rows.reduce((v,r)=>v+BigInt(r[2]),0n))};
  });
  tool('cc',['-O2','-DLEAF_BATCH','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);
  holdouts(divide,title,edges);
  const names=mode==='baseline'?['Prior','C','Rust']:['Prior','Runelle','C','Rust'];
  for(const name of names) {
    if(name==='Prior') native(source,prior,null);
    else if(name==='Runelle') native(source,fast,[divide?1:2,1000]);
    else {
      if(name.startsWith('C')) tool('cc',['-O3','-DDIVIDE='+Number(divide),'-std=c11','-Wall','-Werror',
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib',...(divide?['--cfg','divide']:[]),'-O','-C','overflow-checks=yes','-C','panic=abort',
        join(__dirname,'control.rs'),'-o','main.o']);
      link();
    }
    for(const data of extra) check(data);
    for(const {data} of sets) check(data);
    console.error(name,grid.length+512,'verified',tool('objdump',['-dw','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if(!mode) return;
  let seed=mode!=='confirm'?0x25179:0x51991;
  if(!divide) console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for(const {data,sum,key} of sets) {
    let order;
    function batch(name) {
      const [checksum,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(checksum),sum);assert(+ns>0);
      return +ns/4194304;
    }
    for(const name of names) batch(name);
    for(let i=0;i<(mode!=='confirm'?6:12);i++) {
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
try {study(false);study(true);} finally {fs.rmSync(cwd,{recursive:true,force:true});}
