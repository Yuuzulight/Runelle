'use strict';
// Trusted fixtures and numeric test records only, no external executable input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {compilePairHelpers:prior,compilePairRange:fast,compilePairCopies}=require('../linux-x64');
const {validate,validateLinked}=require('../validate');

const {profilePure}=require('../../../tools/profiler');
const {run}=require('../../../runelle/pure');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const range=process.argv[2]==='range';
const mode=process.argv[range?3:2];
const api=range?fast:prior;
assert((range?[undefined,'pilot','confirm']:[undefined,'baseline']).includes(mode)&&process.argv.length<=(range?4:3));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const pins={'signed': '864b082c127ce29f6e78fd84c4297060a29fdd2d2229dc2675699d96d8ccf906',
  'decimal': '813671b72b85994cc454810d4e8751cd820d88de61771249d093ca578783ddbb',
  'ascii': '4efee914a1c52af4f813ababc5722fe42ea2825e3903c7e25f55be0350fc6c4e',
  'bounds': '534820e0e0e014cb8c0500c6daacf7b84d06659d44f2253b2bcaaf5fdc1f3cd9',
  'scalar': '10da2f6dbbd9fe84d9e6526d83047912ceef56615564260db0c50eb411b2eb07'};
const libs={};
for(const [name,digest] of Object.entries(pins)) {
  libs[name]=fs.readFileSync(join(__dirname,'../../../stdlib/'+name+'.runelle'),'utf8').replaceAll('\r\n','\n');
  assert.equal(sha(libs[name]),digest);
}
function fixture() {
  const declarations=[];
  for(const [key,names] of Object.entries({bounds:['inRange','validIndex'],scalar:['absolute','remainder'],
    signed:['advance','decimalWidth','shift','signAt','at','decimalByte']})) {
    for(const name of names) {
      const start=libs[key].indexOf('fn '+name+'(');
      assert(start>0);
      declarations.push(libs[key].slice(start).split(/\n(?=(?:export )?fn |$)/)[0].trim());
    }
  }
  return ['program',libs.signed.split('\n').find(x=>x.startsWith('struct Width(')),...declarations,
    'return decimalByte(0,0)',''].join('\n');
}
const min=-2147483648,max=2147483647,overflow=max+1,division=max+2,limit=max+3;
const cwd=fs.mkdtempSync('/tmp/runelle-width-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},
    timeout:15000,maxBuffer:262144});
}
function link() {
  tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
}
function native(s,compile=api) {
  const {object,ops,regs,bound}=compile(s,'linux-x64');
  assert.deepEqual(compile(s,'linux-x64').object,object);
  if(compile===fast) {
    const old=prior(s,'linux-x64');
    if(bound<=10000) assert.deepEqual(ops,old.ops.filter(([op])=>op!=='charge'));
    else assert.deepEqual(object,old.object);
    console.error('bound',bound);
  }
  console.error('text',object.length-480,sha(object),'charges',ops.filter(o=>o[0]==='charge').length);
  tool('as',['--64','-o','ref.o'],require('../scan-leaf/reference')(ops,regs,true));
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
const call=(s,a,b)=>s.replace(/\(0,0\)\n$/, '('+a+','+b+')\n');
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
function holdouts() {
  const src=n=>`program
fn step(x:Int,i:Int)->Int { return x }
fn helper(a:Int,b:Int,n:Int)->Int { return repeat(n,div(a,b),step) }
fn entry(x:Int,y:Int)->Int { return helper(x,y,${n}) }
return entry(0,0)
`;
  for(const n of [-1,9987,9988,9989]) {
    const s=src(n);
    assert.throws(()=>compilePairCopies(s,'linux-x64'));
    native(s);
    if(n>=0) assert.equal(profilePure(call(s,9,2)).fuel.used,Math.min(10000,12+n));
    check(pack(s,[[9,2,n<0||n>9988?limit:4],[1,0,division],[min,-1,overflow]]));
  }
  for(const bad of [src(1).replace('entry(0,0)','helper(0,0,0)'),
    src(1).replace('program','program input Bytes'),src(1).replace('n:Int','n:Bool')])
    assert.throws(()=>api(bad,'linux-x64'));
}
function study() {
  const source=fixture(),title='decimalByte';
  assert.throws(()=>compilePairCopies(source,'linux-x64'));
  assert.throws(()=>api(source,'linux-arm64'));
  assert.throws(()=>api(call(source,1,0),'linux-x64'));
  assert.throws(()=>api(source.replace('program','program fn spare()->Int { return 0 }'),'linux-x64'));
  const row=(x,i)=>[x,i,String(x).charCodeAt(i)||-1];
  const grid=[min,min+1,-1000000000,-100,-10,-1,0,1,9,10,99,100,999999999,1000000000,max].flatMap(
    x=>[min,-1,...Array.from({length:13},(_,i)=>i),max].map(i=>row(x,i)));
  for(const [a,b,want] of grid) {
    assert.equal(run('program import signed.decimalByte return decimalByte('+a+','+b+')',undefined,Object.values(libs)),want);
  }
  const extra=[pack(source,grid)];
  const sets=['valid','mixed'].map(kind=>{
    let state=31337;
    const next=()=>state=(Math.imul(1664525,state)+1013904223)>>>0;
    const rows=Array.from({length:256},(_,i)=>{
      const x=next()|0,index=next()>>>8;
      return kind==='mixed'&&i%2===0?grid[index%grid.length]:row(x,index%String(x).length);
    });
    const costs=rows.map(([a,b])=>profilePure(call(source,a,b)).fuel.used);
    console.error(kind,Math.min(...costs),Math.max(...costs),rows.filter(r=>r[2]===-1).length,'outside');
    return {key:title+'-'+kind,data:pack(source,rows),sum:BigInt.asUintN(64,256n*rows.reduce((v,r)=>v+BigInt(r[2]),0n))};
  });
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'../pair-host.c'),'-o','host.o']);
  tool('as',['--64','-o','probe.o',join(__dirname,'../pair-probe.s')]);

  holdouts();
  if(range) {
    require('./range/check')({source,fast,prior,grid,call,profilePure,native,pack,check});
    assert.equal(sha(prior(source,'linux-x64').object),'36418a235dcb0c483fdb39ce5ca30eca30e32bec0dd1a5bcc68c02a8e0096091');
  }
  const names=range?['Prior','Runelle','C','Rust']:['Runelle','C','Rust'];
  for(const name of names) {
    if(name==='Prior') native(source,prior);
    else if(name==='Runelle') native(source);
    else {
      if(name.startsWith('C')) tool('cc',['-O3','-std=c11','-Wall','-Werror',
        '-c',join(__dirname,'control.c'),'-o','main.o']);
      else tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
        join(__dirname,'control.rs'),'-o','main.o']);
      link();
    }
    for(const data of extra) check(data);
    for(const {data} of sets) check(data);
    console.error(name,grid.length+512,'verified',tool('objdump',['-dw','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if(!mode) return;
  let seed=mode==='confirm'?0x51991:0x25179;
  console.log('shape,round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  for(const {data,sum,key} of sets) {
    let order;
    function batch(name) {
      const [checksum,ns]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(checksum),sum);assert(+ns>0);
      return +ns/65536;
    }
    for(const name of names) batch(name);
    for(let i=0;i<(mode==='confirm'?12:6);i++) {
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
