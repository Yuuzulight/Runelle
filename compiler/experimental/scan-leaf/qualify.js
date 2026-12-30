'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {run}=require('../../../runelle/pure');
const {profilePure}=require('../../../tools/profiler');
const {compilePairRemainder}=require('../linux-x64');
const {compile}=require('./leaf');
const {validate,validateLinked}=require('./validate');
const reference=require('./reference');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const source=fs.readFileSync(join(__dirname,'../../../scan.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(sha(source),'aa356f52d1186c221d343b444d410c3d9496eea3bbbed9893625977c7feb91bc');
const bounds=process.argv[2]==='bounds';
const carry=bounds||process.argv[2]==='carry';
const classes=carry||process.argv[2]==='classes';
const sequence=classes||process.argv[2]==='sequence';
const registers=sequence||process.argv[2]==='registers';
const copy=registers||process.argv[2]==='copy';
const fuel=copy||process.argv[2]==='fuel';
assert.equal(process.argv.length,fuel?3:2);
const {compileFuel}=require('./fuel');
const prove=require('./fuel/proof');
const target='linux-x64';
assert.equal(process.platform+'-'+process.arch,target);
const cwd=fs.mkdtempSync('/tmp/runelle-scan-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,env:{PATH:process.env.PATH,LC_ALL:'C'},timeout:10000});
}
function build(s) {
  const api=fuel?compileFuel:compile;
  let {object,ops}=api(s,target);
  assert.deepEqual(api(s,target),{object,ops});
  if(fuel) {
    const old=compile(s,target);
    if(ops.some(o=>o[0]==='reserve')) {
      const maximum=prove(old.ops,ops);
      if(s===source) {
        assert.equal(maximum,24);
        for(const key of ['reserve','visits','read','charge']) {
          const bad=structuredClone(ops);
          const at=bad.findLastIndex(o=>o[0]===key);
          bad[at]=key==='reserve'?[key,23]:key==='visits'?[key,42]:['imm',123];
          assert.throws(()=>prove(old.ops,bad),assert.AssertionError);
        }
      }
    } else assert.deepEqual(old,{object,ops});
  }
  if(s===source) assert.equal(sha(object),fuel?'f49403cd682eaf7267a38886af94764bc9b591fb6dd4f16ec6c19b8ccdba5e10':'3d80710b2599fb85bd27ef4696debe252fe2c8cda773b2b571a96148bf0d1ad9');
  if(copy) {
    const next=require('./copy').compileCopy;
    const result=next(s,target);
    assert.deepEqual(result,next(s,target));
    const check=require('./copy/proof');
    if(!result.object.equals(object)) assert(check(ops,result.ops));
    if(s===source) {
      assert.equal(sha(result.object),'6e0475fa6e2002f2a63649da1a2c0a66888c1cc36414495603cf22c29814d4cd');
      for(const [key,replacement] of [['load',['load',3068]],['add',['sub',124]],['read',['imm',0]],
        ['visits',['visits',99]],['false',['false','fast4']],['charge',['imm',1]]]) {
        const bad=structuredClone(result.ops);
        const start=bad.findIndex(o=>o[0]==='reserve');
        bad[bad.findIndex((o,i)=>i>start&&o[0]===key)]=replacement;
        assert.equal(check(ops,bad),false);
      }
    }
    ({object,ops}=result);
  }
  let regs;
  if(registers) {
    const next=require('./registers').compileRegisters;
    const result=next(s,target);
    assert.deepEqual(result,next(s,target));
    assert.deepEqual(result.ops,ops);
    regs=result.regs;
    const verify=require('./registers/proof');
    if(regs) assert(verify(ops,regs));
    else assert.deepEqual(result.object,object);
    object=result.object;
    if(s===source) {
      assert.equal(sha(object),'2b41fb049dd8ff39d0b4db825b1ede546f075e40c957d8e528721a1e8583d9f3');
      assert.equal(verify(ops,new Map([...regs].map(([k])=>[k,1]))),false);
      for(const r of [0,2,3,4,5,12,13,14,15,16])
        assert.equal(verify(ops,new Map(regs).set(0,r)),false);
    }
  }
  if(sequence) {
    const next=require('./sequence').compileSequence;
    const result=next(s,target);
    assert.deepEqual(next(s,target),result);
    assert.deepEqual(regs,result.regs);
    if(s===source||result.object.equals(object)) assert.deepEqual(result,{ops,regs,object});
    else assert(require('./sequence/proof')(ops,result.ops,regs));
    ({ops,object}=result);
  }
  if(classes) {
    const next=require('./byteclass').compileClass;
    const result=next(s,target);
    assert.deepEqual(next(s,target),result);
    assert.deepEqual(regs,result.regs);
    if(result.object.equals(object)) assert.deepEqual(result.ops,ops);
    else assert(require('./byteclass/proof')(ops,result.ops,regs));
    ({ops,object}=result);
  }
  if(carry) {
    const next=require('./carry').compileCarry;
    const result=next(s,target);
    assert.deepEqual(next(s,target),result);
    assert.deepEqual(regs,result.regs);
    if(result.object.equals(object)) assert.deepEqual(result.ops,ops);
    else assert(require('./carry/proof')(ops,result.ops,regs));
    ({ops,object}=result);
  }
  if(bounds) {
    const next=require('./bounds').compileBounds;
    const result=next(s,target);
    assert.deepEqual(next(s,target),result);
    assert.deepEqual(regs,result.regs);
    if(result.object.equals(object)) assert.deepEqual(result.ops,ops);
    else assert(require('./bounds/proof')(ops,result.ops,regs));
    ({ops,object}=result);
  }
  tool('as',['--64','-o','ref.o'],reference(ops,regs));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=fs.readFileSync(join(cwd,'ref.bin'));
  validate(object,code);
  for(const i of [18,196,414,471,480,object.length-1]) {
    const bad=Buffer.from(object);bad[i]^=1;
    assert.throws(()=>validate(bad,code),assert.AssertionError);
  }
  fs.writeFileSync(join(cwd,'leaf.o'),object);
  tool('cc',['host.o','probe.o','leaf.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
  validateLinked(cwd,tool,code);
  const bad=Buffer.from(code);bad[0]^=1;
  assert.throws(()=>validateLinked(cwd,tool,bad),assert.AssertionError);
}
const faults={Overflow:2147483648,Limit:2147483649,Bounds:2147483650,InputLimit:2147483651};
function snapshot(view) {
  const proto=Object.getPrototypeOf(Uint8Array.prototype);
  const get=k=>Object.getOwnPropertyDescriptor(proto,k).get.call(view);
  const types=require('node:util').types;
  if(view===undefined) throw Error('MissingInput');
  if(!types.isUint8Array(view)||types.isSharedArrayBuffer(get('buffer'))) throw Error('InputType');
  const n=get('length');
  if(n>256) throw Error('InputLimit');
  const out=Buffer.alloc(260);
  out.writeUInt32LE(n);
  try {out.subarray(4).set(view);} catch {throw Error('InputType');}
  return out;
}
function scanner(v) {
  let n=0;
  while(n<v.length&&v[n]>=48&&v[n]<=57) n++;
  // Root + initialization, growing steps, first failed digit test,
  // remaining no-read steps, then classification and selected arm.
  const tail=v.length-n;
  const used=8+24*n+(tail?(v[n]<48?16:18)+6*(tail-1):0)+(!v.length?7:n?14:18);
  return [v.length===0?0:n||-1,used];
}
let total=0;
function qualify(s,views) {
  build(s);
  if(s===source) assert.throws(()=>tool('./main',[],Buffer.alloc(259)),e=>e.status===4);
  const rows=[],want=[];
  for(const input of views) {
    const data=snapshot(input);
    let value;
    try {value=run(s,input);} catch(e) {value=faults[e.detail?.code];assert.notEqual(value,undefined);}
    const p=profilePure(s,{input,maxTraceEvents:0});
    assert.equal(p.fault?faults[p.fault.code]:p.value,value);
    const expected=[value,p.fuel.used];
    if(s===source) assert.deepEqual(expected,scanner(input));
    assert.deepEqual(snapshot(input),data);
    rows.push(data);want.push(expected);
  }
  for(const size of [257,4294967295]) {
    const bad=Buffer.alloc(260,255);bad.writeUInt32LE(size);
    rows.push(bad);want.push([faults.InputLimit,0]);
  }
  const result=tool('./main',[],Buffer.concat(rows));
  assert.equal(result.length,16*rows.length);
  want.forEach((w,i)=>assert.deepEqual([Number(result.readBigInt64LE(i*16)),Number(result.readBigUInt64LE(i*16+8))],w,s+' row '+i));
  total+=views.length;
}
function study() {
  for(const target of ['win32-x64','linux-arm64','darwin-arm64',undefined])
    assert.throws(()=>compile(source,target),/Unsupported target/);
  assert.throws(()=>compilePairRemainder(source,target),e=>e.detail.code==='UnsupportedBytes');
  for(const s of ['program return 42','program input Bytes return div(1,1)',
      'program input Bytes fn f()->Int{return div(1,1)} return 0',
      'program input Bytes return if true { 1 } else { div(1,1) }',
      'program input Bytes struct A(x:Int) return 1',
      'program input Bytes enum E(A:Int) return 1',
      'program input Bytes fn f(a:Int,b:Int,c:Int)->Int{return a} return 1'])
    assert.throws(()=>compile(s,target),/Unsupported byte leaf/);
  for(const [v,code] of [[undefined,'MissingInput'],['1','InputType'],[new Uint8Array(new SharedArrayBuffer(1)),'InputType'],[Buffer.alloc(257),'InputLimit']]) {
    assert.throws(()=>run(source,v),e=>e.detail?.code===code);
    assert.throws(()=>snapshot(v),new RegExp(code));
  }
  const original=Buffer.from('9');
  const saved=snapshot(original);
  original[0]=0;
  assert.equal(saved[4],57);
  const detached=new Uint8Array(1);
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  assert.throws(()=>snapshot(detached),/InputType/);
  assert.throws(()=>run(source,detached),e=>e.detail.code==='InputType');
  tool('as',['--64','-o','probe.o',join(__dirname,'probe.s')]);
  tool('cc',['-O2','-std=c11','-Wall','-Werror','-c',join(__dirname,'host.c'),'-o','host.o']);
  const views=[];
  for(let n=0;n<=256;n++) views.push(Buffer.alloc(n,48+n%10));
  for(let i=0;i<256;i++) {
    const bytes=Buffer.alloc(258,57);bytes[1+i]=i%2?255:47;
    views.push(bytes.subarray(1,257),Buffer.from([i,48,57]));
  }
  qualify(source,views);
  console.log(total,'unchanged scanner rows verified');
  const cases=[Buffer.alloc(0),Buffer.from([0]),Buffer.from([255]),Buffer.from('12345+6'),Buffer.alloc(256,255)];
  const fixtures=[
    'return length(input())','return byte(input(),0)','return byte(input(),-1)',
    'return byte(input(),sub(length(input()),1))','return byte(input(),length(input()))',
    'return byte(input(),add(2147483647,1))','return add(byte(input(),256),mul(2147483647,2))',
    'return if eq(length(input()),0) { 42 } else { byte(input(),0) }',
    'fn f(x:Int,i:Int)->Int{return x} return repeat(9996,length(input()),f)',
    'fn f(x:Int,i:Int)->Int{return x} return repeat(9997,length(input()),f)',
    'fn f(x:Int,i:Int)->Int{return x} return byte(input(),repeat(9995,0,f))',
    'fn f(x:Int,i:Int)->Int{return x} return byte(input(),repeat(9996,0,f))',
    'fn f(x:Int,i:Int)->Int{return x} return repeat(-1,byte(input(),0),f)',
    'fn f(x:Int,i:Int)->Int{return add(x,byte(input(),i))} return repeat(length(input()),0,f)',
    'struct P(a:Int,b:Int) fn swap(x:P,i:Int)->P{return P(x.b,x.a)} return repeat(length(input()),P(1,2),swap).a',
    'struct P(a:Int,b:Int) enum E(X:P,Y) return match(E.X(P(6,7))) { Y() -> byte(input(),256), X(t) -> mul(t.a,t.b) }'
  ];
  for(const f of fixtures) qualify('program input Bytes '+f,cases);
  if(fuel) {
    // Initial identity repeat consumes k visits, then the outer repeat
    // starts with 10000 - (5+k) left (outer repeat, count, inner and args).
    const exprs=[
      ['add(x,1)',3],['add(2147483647,1)',3],['byte(input(),i)',3],
      ['if eq(i,0) { x } else { add(x,1) }',7],
      ['if eq(length(input()),0) { byte(input(),i) } else { add(x,1) }',8],
      ['add(byte(input(),i),add(2147483647,1))',7]
    ];
    for(const [expr,bound] of exprs) for(const left of [0,1,bound-1,bound,bound+1]) {
      const s='program input Bytes fn id(x:Int,i:Int)->Int{return x} '+
        'fn step(x:Int,i:Int)->Int{return '+expr+'} return repeat(1,repeat('+(9995-left)+',0,id),step)';
      assert.equal(prove(compile(s,target).ops,compileFuel(s,target).ops),bound);
      qualify(s,cases);
    }
    // Fuel exhausted at different points in a multi-iteration body.
    qualify('program input Bytes fn f(x:Int,i:Int)->Int{return add(x,1)} return repeat(3333,0,f)',cases);
    // Holdout wrapper leaves the scanner's original functions and root
    // expression intact. Charge 1+3+k at the wrapper and 8 to the step.
    const root=source.lastIndexOf('return match');
    for(const left of [23,24,25,37,38,39]) {
      const wrapped=source.slice(0,root)+'fn idle(x:Int,i:Int)->Int{return x} '+
        'fn wrapped(dummy:Int)->Int{'+source.slice(root)+'} return wrapped(repeat('+(9988-left)+',0,idle))';
      assert.equal(prove(compile(wrapped,target).ops,compileFuel(wrapped,target).ops),24);
      qualify(wrapped,[Buffer.from('7'),Buffer.from('/'),Buffer.from(':'),Buffer.from('71'),Buffer.alloc(0)]);
    }
    console.log('37 additional fuel programs checked');
  }
  if(copy) {
    const prefix='program input Bytes struct P(a:Int,b:Int) fn step(x:P,i:Int)->P{return ';
    for(const body of ['P(x.b,x.a)','P(x.b,x.b)','P(x.a,x.a)','P(x.a,add(x.a,x.b))',
      'if eq(i,1) { P(x.b,x.a) } else { P(x.a,sub(x.b,i)) }',
      'if eq(i,0) { P(x.b,x.a) } else { P(add(x.b,i),byte(input(),i)) }',
      'P(add(x.a,2147483647),byte(input(),256))']) {
      const s=prefix+body+'} fn result(t:P)->Int{return sub(t.a,t.b)} return result(repeat(length(input()),P(7,2),step))';
      qualify(s,cases);
    }
    console.log('7 additional copy programs checked');
  }
  if(registers) {
    // Keep more operands alive than available registers. Exercise spills,
    // branches, signed predicates, multiplication and a nested back edge.
    const prefix='program input Bytes ';
    const deep=prefix+'return '+'add(length(input()),'.repeat(12)+'1'+')'.repeat(12);
    const compiled=require('./registers').compileRegisters(deep,target);
    assert(compiled.regs&&compiled.ops.some(([op,k])=>op==='load'&&!compiled.regs.has(k)));
    for(const s of [deep,prefix+'return mul(sub(length(input()),128),2147483647)',
      prefix+'fn f(x:Int,i:Int)->Int{return if lt(x,0) { add(x,i) } else { sub(x,2) }} return repeat(length(input()),-7,f)',
      prefix+'fn a(x:Int,i:Int)->Int{return sub(x,i)} fn b(y:Int,j:Int)->Int{return repeat(j,y,a)} return repeat(length(input()),17,b)'])
      qualify(s,cases);
    for(const t of ['win32-x64','linux-arm64',undefined])
      assert.throws(()=>require('./registers').compileRegisters(source,t),/Unsupported target/);
    console.log('4 additional register programs checked');
  }
  let extra=0;
  if(sequence) {
    const next=require('./sequence').compileSequence;
    const endpoint=require('./endpoint/source').source;
    for(const t of ['win32-x64','linux-arm64',undefined])
      assert.throws(()=>next(endpoint,t),/Unsupported target/);
    const check=(s,maximum,views)=>{
      const plan=next(s,target);
      assert.equal(plan.ops.find(o=>o[0]==='reserve'&&o[2]==='firstSlow')?.[1],maximum);
      qualify(s,views);extra++;
    };
    // 4 wrapper visits plus k identity visits and 9 endpoint visits.
    // Cross both step boundaries, the pass handoff and exact completion.
    const cut=endpoint.lastIndexOf('return endpoint');
    for(const left of [0,18,19,20,23,24,25,40,41,42,58,59,60,63,64,65]) {
      const s=endpoint.slice(0,cut)+'fn id(x:Int,i:Int)->Int{return x} '+
        'fn wrap(dummy:Int)->Int{'+endpoint.slice(cut)+'} return wrap(repeat('+(9987-left)+',0,id))';
      check(s,19,['1','1a','1A','1!','12','1a!'].map(x=>Buffer.from(x)));
    }
    // Seven visits before these two passes, plus k identity visits.
    for(const expr of ['add(byte(input(),i),add(2147483647,1))',
                       'if eq(i,0) { x } else { add(x,1) }']) {
      for(const left of [4,5,6,7,8,9,10]) {
        const s='program input Bytes fn id(x:Int,i:Int)->Int{return x} '+
          'fn one(x:Int,i:Int)->Int{return '+expr+'} fn two(x:Int,i:Int)->Int{return byte(input(),256)} '+
          'return repeat(1,repeat(1,repeat('+(9993-left)+',0,id),one),two)';
        check(s,7,cases);
      }
    }
    console.log(extra,'additional sequence programs checked');
  }
  if(classes) {
    const next=require('./byteclass').compileClass;
    for(const t of ['win32-x64','linux-arm64',undefined])
      assert.throws(()=>next(source,t),/Unsupported target/);
    const views=Array.from({length:256},(_,c)=>Buffer.from([c]));
    for(const [arg,eligible] of [['c',true],['add(c,1)',false],['length(input())',false],['byte(input(),1)',false]]) {
      const s='program input Bytes fn pred(c:Int)->Bool{return if lt(c,10) { false } else { if eq('+arg+
        ',40) { true } else { lt(c,98) } }} fn step(x:Int,i:Int)->Int{return if pred(byte(input(),i)) '+
        '{ add(x,1) } else { x }} return repeat(length(input()),0,step)';
      const plan=next(s,target);
      assert.equal(plan.ops.some(o=>o[0]==='lookup'),eligible,arg);
      if(!eligible) assert.deepEqual(plan,require('./sequence').compileSequence(s,target));
      qualify(s,views);extra++;
    }
  }
  if(carry) {
    const next=require('./carry').compileCarry;
    for(const t of ['win32-x64','linux-arm64',undefined])
      assert.throws(()=>next(source,t),/Unsupported target/);
    const views=Array.from({length:257},(_,i)=>Buffer.alloc(i));
    for(const [condition,seed,eligible] of [['lt(x,i)',-2,true],['lt(i,x)',2147483647,true],
        ['eq(i,x)',0,true],['lt(add(x,1),i)',2147483647,false]]) {
      const s='program input Bytes fn step(x:Int,i:Int)->Int{return if '+condition+
        ' {add(x,2)} else {sub(x,3)}} return repeat(length(input()),'+seed+',step)';
      const plan=next(s,target);
      assert.equal(plan.ops.some(o=>o[0]==='branch'),eligible);
      if(!eligible) assert.deepEqual(plan,require('./byteclass').compileClass(s,target));
      qualify(s,views);extra++;
    }
  }
  if(bounds) {
    const next=require('./bounds').compileBounds;
    const word=require('./words/source').source;
    for(const t of ['win32-x64','linux-arm64','darwin-arm64',undefined])
      assert.throws(()=>next(word,t),/Unsupported target/);
    assert.throws(()=>next(word,target,{}),/Unsupported target/);
    const check=(s,eligible,inputs)=>{
      const p=next(s,target);
      assert.equal(p.ops.some(o=>o[0]==='boundedRead'),eligible,s);
      if(!eligible) assert.deepEqual(p,require('./carry').compileCarry(s,target));
      qualify(s,inputs);extra++;
    };
    const all=Array.from({length:257},(_,n)=>Buffer.alloc(n,255));
    for(const [expr,count,eligible] of [
      ['byte(input(),i)','length(input())',true],
      ['add(byte(input(),i),x)','length(input())',true],
      ['byte(input(),i)','256',false],
      ['byte(input(),x)','length(input())',false],
      ['byte(input(),add(i,1))','length(input())',false],
      ['byte(input(),-1)','length(input())',false],
      ['byte(input(),i)','add(length(input()),1)',false]]) {
      check('program input Bytes fn f(x:Int,i:Int)->Int{return '+expr+
        '} return repeat('+count+',0,f)',eligible,all);
    }
    // Wrapper, identity repeat and arguments cost 4+k. Then 7 to the first step.
    const cut=word.lastIndexOf('return endpoint');
    for(const left of [0,4,8,9,10,20,21,22,23,24,25,26,27,28,29,30,49,50,51,57,58,59]) {
      const s=word.slice(0,cut)+'fn id(x:Int,i:Int)->Int{return x} fn wrap(z:Int)->Int{'+
        word.slice(cut)+'} return wrap(repeat('+(9989-left)+',0,id))';
      check(s,true,['','0','A','a','_','!','@','[','00','A0','0!'].map(v=>Buffer.from(v)));
    }
  }
  console.log(total,'total rows,',2*(1+fixtures.length+(fuel?37:0)+(copy?7:0)+(registers?4:0)+extra),'malformed native lengths verified');
}
try {study();} finally {fs.rmSync(cwd,{recursive:true,force:true});}
