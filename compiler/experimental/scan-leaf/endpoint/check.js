'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {execFileSync}=require('node:child_process');
const {run}=require('../../../../runelle/pure');
const {profilePure}=require('../../../../tools/profiler');
const {compileRegisters:compile}=require('../registers');
const {validate,validateLinked}=require('../validate');
const reference=require('../reference');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const {source,lexer}=require('./source');
const carry=process.argv[2]==='carry';
const classes=carry||process.argv[2]==='classes';
const sequence=classes||process.argv[2]==='sequence';
const mode=process.argv[sequence?3:2];
assert(process.argv.length<=(sequence?4:3)&&[undefined,'pilot','confirm'].includes(mode));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const cwd=fs.mkdtempSync('/tmp/scan-compare-');
const names=classes?['Prior','Runelle','C','Rust','CTable','RustTable']:sequence?['Prior','Runelle','C','Rust']:['Runelle','C','Rust'];
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},timeout:30000});
}
function build() {
  const local=name=>resolve(__dirname,name);
  const flags=['-O3','-std=c11','-Wall','-Wextra','-Werror','-c'];
  tool('cc',[...flags,local('../compare/bench.c'),'-o','host.o']);
  tool('cc',[...flags,local('../compare/snapshot.c'),'-o','snapshot.o']);
  tool('cc',[...flags,local('control.c'),'-o','C.o']);
  tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
    local('control.rs'),'-o','Rust.a']);
  if(classes) {
    tool('cc',[...flags,local('../byteclass/table.c'),'-o','CTable.o']);
    tool('rustc',['--crate-type=staticlib','-O','-C','overflow-checks=yes','-C','panic=abort',
      local('../byteclass/table.rs'),'-o','RustTable.a']);
  }
  tool('as',['--64','-o','probe.o',local('../probe.s')]);
  tool('as',['--64','-o','staged.o',local('../compare/staged.s')]);
  const {object,ops,regs}=compile(source,'linux-x64');
  assert.equal(sha(object),'5cd77d7b9b0092ba94d93c7d06f8a7b93b9b0f10612009508ca22010295f5d65');
  tool('as',['--64','-o','ref.o'],reference(ops,regs));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code);
  const prev=require('../copy').compileCopy(source,'linux-x64');
  assert.deepEqual(ops,prev.ops);
  assert(require('../registers/proof')(ops,regs));
  fs.writeFileSync(join(cwd,sequence?'Prior.o':'Runelle.o'),object);
  let candidate,prior=code;
  if(sequence) {
    const base=require('../leaf').compile(source,'linux-x64');
    const last=require('../fuel').compileFuel(source,'linux-x64');
    assert.equal(require('../fuel/proof')(base.ops,last.ops),23);
    if(!last.object.equals(prev.object)) assert(require('../copy/proof')(last.ops,prev.ops));
    const next=require('../sequence').compileSequence(source,'linux-x64');
    const verify=require('../sequence/proof');
    assert.equal(verify(ops,next.ops,regs),19);
    assert.deepEqual(next.regs,regs);
    for(const key of ['reserve','visits','read','charge','label','jmp']) {
      const bad=structuredClone(next.ops);
      const start=bad.findIndex(o=>o[0]==='reserve');
      const at=bad.findIndex((o,i)=>i>=start&&o[0]===key);
      bad[at][1]=key==='reserve'?18:999;
      assert.equal(verify(ops,bad,regs),false);
    }
    assert.equal(sha(next.object),'564521e2567a9d529fbbdd30043a3288ea29567432a5edfa0ebcd53024db8218');
    tool('as',['--64','-o','seq.o'],reference(next.ops,regs));
    assert.match(tool('readelf',['-r','seq.o']).toString(),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','seq.o','seq.bin']);
    candidate=fs.readFileSync(join(cwd,'seq.bin'));
    validate(next.object,candidate);
    fs.writeFileSync(join(cwd,classes?'Prior.o':'Runelle.o'),next.object);
    if(classes) {
      prior=candidate;
      const updated=require('../byteclass').compileClass(source,'linux-x64');
      assert.deepEqual(regs,updated.regs);
      const proof=require('../byteclass/proof');
      assert(proof(next.ops,updated.ops,regs));
      assert.equal(sha(updated.object),'eb572e6d85e939a4dd3256d147b4fdea2e5ff4dae54e8ea35740e7969375a580');
      const lookup=updated.ops.findIndex(o=>o[0]==='lookup');
      assert.deepEqual(updated.ops[lookup][1],Array.from({length:256},(_,c)=>
        (c>=97?22:18)+Number(/[A-Za-z]/.test(String.fromCharCode(c)))));
      for(const bit of [1,2]) {
        const bad=structuredClone(updated.ops);
        bad[lookup][1][bit*55]^=bit;
        assert.equal(proof(next.ops,bad,regs),false);
      }
      const badGuard=structuredClone(updated.ops);
      badGuard.findLast(o=>o[0]==='reserve')[1]--;
      assert.equal(proof(next.ops,badGuard,regs),false);
      // A newly observable deleted store invalidates the rewrite even if
      // the table and the two continuations agree with each other.
      const slot=next.ops[lookup][1];
      assert.equal(next.ops[lookup][0],'store');
      const observe=(ops,i)=>[...ops.slice(0,i),['load',slot],...ops.slice(i)];
      assert.equal(proof(observe(next.ops,lookup+2+next.ops.length-updated.ops.length),
        observe(updated.ops,lookup+2),regs),false);
      assert.equal(proof(next.ops,updated.ops,new Map(regs).set(0,11)),false);
      tool('as',['--64','-o','class.o'],reference(updated.ops,regs));
      assert.match(tool('readelf',['-r','class.o']).toString(),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','class.o','class.bin']);
      candidate=fs.readFileSync(join(cwd,'class.bin'));
      validate(updated.object,candidate);
      fs.writeFileSync(join(cwd,carry?'Prior.o':'Runelle.o'),updated.object);
      if(carry) {
        prior=candidate;
        const fused=require('../carry').compileCarry(source,'linux-x64');
        const verifyCarry=require('../carry/proof');
        assert.deepEqual(regs,fused.regs);
        assert(verifyCarry(updated.ops,fused.ops,regs));
        assert.equal(sha(fused.object),'eabe562ef64540dea733a22e36e067583be7db926dddb32197ea49b5773c242e');
        const at=fused.ops.findIndex(o=>o[0]==='branch');
        assert.equal(fused.ops.filter(o=>o[0]==='branch').length,2);
        for(const [offset,index,value] of [[0,4,'lt'],[0,3,'slow'],[0,2,12],[-1,1,3],[-2,1,18]]) {
          const bad=structuredClone(fused.ops);
          bad[at+offset][index]=value;
          assert.equal(verifyCarry(updated.ops,bad,regs),false);
        }
        const insert=(ops,i,op)=>[...ops.slice(0,i),op,...ops.slice(i)];
        for(const op of [['store',0],['load',updated.ops[at+1][1]]]) {
          assert.equal(verifyCarry(insert(updated.ops,at+5,op),insert(fused.ops,at+1,op),regs),false);
        }
        tool('as',['--64','-o','carry.o'],reference(fused.ops,regs));
        assert.match(tool('readelf',['-r','carry.o']).toString(),/There are no relocations/);
        tool('objcopy',['-O','binary','-j','.text','carry.o','carry.bin']);
        candidate=fs.readFileSync(join(cwd,'carry.bin'));
        validate(fused.object,candidate);
        fs.writeFileSync(join(cwd,'Runelle.o'),fused.object);
      }
    }
  }
  for(const name of names) {
    tool('cc',['host.o','snapshot.o','probe.o','staged.o',name+(name.startsWith('Rust')?'.a':'.o'),
      '-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    if(name==='Runelle') validateLinked(cwd,tool,candidate??code);
    if(name==='Prior') validateLinked(cwd,tool,prior);

    const asm=tool('objdump',['-dw','--disassemble=read256','main']).toString();
    assert(asm.includes('<read256>:'));
    console.error(name,asm);
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
}
function random(seed) {
  return n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);};
}
function sets() {
  const rng=random(3562);
  return ['mixed','digits','suffix'].map(key=>{
    const views=Array.from({length:256},()=>{
      const n=101+rng(156);
      const digits=key==='digits'?n:key==='suffix'?1+rng(4):1+rng(n);
      const end=key==='mixed'?digits+rng(n-digits+1):n;
      return Buffer.from(Array.from({length:n},(_,j)=>j<digits?48+rng(10):
        j<end?(rng(2)?65:97)+rng(26):j===end?46:rng(256)));
    });
    return {key,views};
  });
}
function verify(views) {
  const rows=[],want=[];
  for(const input of views) {
    const row=Buffer.alloc(260);row.writeUInt32LE(input.length);row.set(input,4);
    const value=run(source,input);
    assert(input[0]>=48&&input[0]<=57);
    const token=input.toString('latin1').match(/^[0-9]+[A-Za-z]*/)[0];
    assert.equal(value,token.length);
    // For n > 100 the original lexer admits one token on the page.
    if(input.length>100) assert.equal(run(lexer,input),value===input.length?0:value);
    const p=profilePure(source,{input,maxTraceEvents:0});
    // Independent prefix lengths and per-path costs, including inactive visits.
    const d=token.match(/^[0-9]+/)[0].length;
    const lower=token.replace(/[^a-z]/g,'').length;
    const digits=5*input.length+14*d+(d===input.length?0:input[d]<48?10:12);
    const suffix=5*input.length+16*(value-d)+2*lower+
      (value===input.length?0:input[value]<97?14:16);
    assert.equal(p.fuel.used,9+digits+suffix);
    assert.equal(p.value,value);assert.deepEqual(input,row.subarray(4,4+input.length));
    rows.push(row);want.push([value,p.fuel.used]);
  }
  const data=Buffer.concat(rows);
  const digest=(a,b)=>BigInt(a)*4294967291n+BigInt(b);
  const checksum=f=>BigInt.asUintN(64,256n*views.reduce((acc,v,i)=>acc+f(v,i),0n));
  const sum=checksum((_,i)=>digest(...want[i]));
  const abi=checksum(v=>digest(v.length,v[0]??0));
  for(const length of [257,258,65535,2147483648,4294967295]) {
    const bad=Buffer.alloc(260,255);bad.writeUInt32LE(length);
    rows.push(bad);want.push([2147483651,0]);
  }
  for(const name of names) {
    const exe='./'+name;
    assert.throws(()=>tool(exe,['verify'],Buffer.alloc(259)),e=>e.status===4);
    const out=tool(exe,['verify'],Buffer.concat(rows));
    assert.equal(out.length,16*rows.length);
    want.forEach(([v,f],i)=>{
      assert.equal(out.readBigInt64LE(i*16),BigInt(v));
      assert.equal(out.readBigUInt64LE(i*16+8),BigInt(f));
    });
  }
  console.error(views.length,'valid + 5 malformed per implementation',sha(data));
  return {data,sum,abi};
}
function study() {
  if(sequence) console.error(tool(process.execPath,[join(__dirname,'../qualify.js'),carry?'carry':classes?'classes':'sequence']).toString());
  build();
  const original=[];
  for(let n=1;n<=256;n++) original.push(Buffer.alloc(n,48+n%10));
  for(let c=0;c<256;c++) original.push(Buffer.from([48,c,65,57]),Buffer.from([49,97,c,122]));
  verify(original);
  const inputs=sets().map(({key,views})=>({key,...verify(views)}));
  if(!mode) return;
  const rng=random(mode==='pilot'?13337:572623);
  console.log('shape,round,name,changing_ns,staged_ns,abi_ns,snapshot_ns,startup_ns,checksum');
  for(const {key,data,sum,abi} of inputs) {
    function batch(name) {
      const [got,setup,...times]=tool('./'+name,['batch'],data).toString().trim().split(' ');
      assert.equal(BigInt(got),sum);assert.equal(BigInt(setup),abi);
      assert(times.length===4&&times.every(n=>+n>0));
      return times.map(n=>+n/65536);
    }
    for(const name of names) batch(name);
    const orders=[];
    for(let i=0;i<(mode==='pilot'?1:2);i++) {
      if(sequence) {
        for(let pair=0;pair<3;pair++) {
          const order=names.slice();
          for(let j=names.length-1;j>0;j--) {
            const k=rng(j+1);
            [order[k],order[j]]=[order[j],order[k]];
          }
          orders.push(order,order.slice().reverse());
        }
        continue;
      }
      const block=names.flatMap(a=>names.filter(b=>b!==a).map(b=>[a,b,names.find(c=>c!==a&&c!==b)]));
      while(block.length) orders.push(block.splice(rng(block.length),1)[0]);
    }
    for(const [round,order] of orders.entries()) for(const name of order) {
      const start=process.hrtime.bigint();
      const ready=tool('./'+name,[]);
      const time=process.hrtime.bigint()-start;
      assert.equal(ready.toString(),'ready\n');
      const times=batch(name);
      console.log([key,round,name,...times,time,sum].join(','));
    }
  }
}
try {study();} finally {fs.rmSync(cwd,{recursive:true,force:true});}
