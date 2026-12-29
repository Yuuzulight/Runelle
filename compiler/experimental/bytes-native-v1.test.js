'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const {validate,linked,malformed,pcmInputs,pcmOracle} = require('./bytes-native-checks');
const {run} = require('../../runelle/pure');
const {model,lower} = require('./bytes-ir-v1');
const {encodeFrame,executeWire} = require('./bytes-frame-v1');
const {compile,identify,compileExpression} = require('./bytes-native-v1');

// Independent symbolic programs, selected by fixture name only.
const tick = 'cmp edx,10000; jae limit; inc edx; ';
const read = 'test eax,eax; js bounds; cmp eax,[rdi+4]; jge bounds; '+
  'movzx eax,BYTE PTR [rdi+rax+8]; inc r8d; ';
const programs = new Map([
  ['length',tick.repeat(2)+'mov eax,[rdi+4]'],
  ['lazy',tick.repeat(2)+'mov eax,1; '+tick.repeat(2)+'mov eax,[rdi+4]'],
  ['indirect',tick.repeat(5)+'mov eax,0; '+read+read],
  ['ordered',tick.repeat(6)+'mov eax,0; '+read+tick+'mov eax,0; jmp division'],
  ['division',tick.repeat(4)+'mov eax,1; '+tick+'mov eax,0; jmp division'],
]);
for (const i of [-2147483648,-1,0,1,255,256,2147483647])
  programs.set(String(i),tick.repeat(3)+'mov eax,'+i+'; '+read);
for (const n of [9995,9996])
  programs.set('repeat'+n,tick.repeat(4)+'mov eax,'+n+'; mov ecx,eax; '+
    tick+'mov eax,0; step: '+tick+'dec ecx; jne step; '+read);
function assembly(id) {
  return `.intel_syntax noprefix
.text
xor edx,edx
xor r8d,r8d
${programs.get(id)}
done: shl r8,32
or rdx,r8
ret
bounds: mov eax,2147483651
jmp done
division: mov eax,2147483649
jmp done
limit: mov eax,2147483650
jmp done
`;
}
function outcome(f) {
  try { return f(); }
  catch (e) {
    if (!['Overflow','Limit','MissingInput','Bounds','Division'].includes(e.detail?.code)) throw e;
    return e.detail.code;
  }
}
test('shape and exact fixture identity are independent gates',()=>{
  assert.throws(()=>identify('length','[]'),e=>e.detail?.code==='InvalidBytesIR');
  assert.throws(()=>identify('length',compile('0').wire),/Unexpected fixture/);
  assert.throws(()=>identify('0',lower('program input Bytes return byte(input(),2)')),/Unexpected fixture/);
  const {identifyPCM} = require('./pcm16-native-v1');
  assert.throws(()=>identifyPCM('[]'),e=>e.detail?.code==='InvalidBytesIR');
  const {source} = compile('pcm16');
  assert.throws(()=>identifyPCM(lower(source.replace('lt(x,2)','lt(x,3)'))),/Unexpected PCM IR/);
  for (const id of ['2','constructor',Buffer.alloc(264),null])
    assert.throws(()=>compile(id),/Unexpected fixture/);
});

// Different source shapes use one compiler and one independent AST printer.
// The optional pair gives fuel and completed reads on a language fault.
const prefix = 'program input Bytes ';
const pair = 'fn first(a:Int,b:Int)->Int{return a} ';
const expressions = [
  ['fn last(n:Int)->Int{return if eq(n,0) {-1} else {byte(input(),sub(n,1))}} '+
    'return last(length(input()))'],
  ['fn delta(a:Int,b:Int)->Int{return sub(a,b)} '+
    'fn scale(n:Int)->Int{return mul(delta(byte(input(),0),n),3)} '+
    'return if lt(0,length(input())) {scale(length(input()))} else {-2147483648}'],
  ['return lt(byte(input(),byte(input(),0)),128)',b=>[6,b.length ? 1 : 0]],
  [pair+'return first(byte(input(),0),add(2147483647,1))',b=>b.length ? [7,1] : [4,0]],
  [pair+'return first(add(2147483647,1),byte(input(),0))',()=>[4,0]],
  ['return sub(-2147483648,length(input()))',()=>[4,0]],
  ...[-5,1,16777216].map(k=>['return mul(byte(input(),0),'+k+')',
    b=>b.length ? [5,1] : [4,0]]),
].map(([body,fault])=>({source:prefix+body,fault}));

const literals = ['add','sub','mul','div'].flatMap(op=>
  [-2147483648,-129,-128,0,127,128,2147483647].map(n=>({
    source:prefix+'return '+op+'(length(input()),'+n+')',fault:()=>[4,0]
  })));

const divisions = [
  ...[[7,3],[-7,3],[7,-3],[-7,-3],[-1,2],[0,-1],[-2147483648,1],
    [-2147483648,-1],[-2147483648,0],[-2147483648,-2147483648],
    [2147483647,-2147483648],[2147483647,-1]]
    .map(([a,b])=>['return div('+a+','+b+')',()=>[3,0]]),
  ['fn dead()->Int{return div(1,2)} return 1'],
  ['return if true {1} else {div(1,0)}'],
  ['return div(length(input()),2)'],
  ['fn q(a:Int,b:Int)->Int{return div(a,b)} return q(-2147483648,sub(length(input()),1))',
    ()=>[9,0]],
  ['return div(byte(input(),0),0)',b=>b.length ? [5,1] : [4,0]],
  ['return div(add(2147483647,1),div(1,0))',()=>[4,0]],
  ['return div(div(1,0),byte(input(),0))',()=>[4,0]],
  ['return div(-2147483648,byte(input(),256))',()=>[5,0]],
  ['return if eq(length(input()),0) {0} else {div(-7,byte(input(),0))}',()=>[10,1]],
  ['return byte(input(),div(length(input()),2))',()=>[6,0]],
  ['return add(div(17,-3),div(-19,4))'],
].map(([body,fault])=>({source:prefix+body,fault}));

const sum = 'fn step(a:Int,i:Int)->Int{return add(a,byte(input(),i))} ';
const repeats = [
  ...[-2147483648,-1,0,1,2,9997,9998,10000,10001,2147483647].map(n=>
    [pair+'return repeat('+n+',-7,first)',()=>[n<0 || n>10000 ? 3 : 10000,0]]),
  [sum+'return repeat(length(input()),0,step)'],
  [sum+'return repeat(add(length(input()),1),0,step)',b=>[6+5*(b.length+1),b.length]],
  [pair+'return repeat(sub(length(input()),1),42,first)',()=>[6,0]],
  [pair+'return repeat(mul(length(input()),100),42,first)',()=>[6,0]],
  ['fn read(a:Int,i:Int)->Int{return byte(input(),0)} return repeat(4000,0,read)',
    b=>b.length ? [10000,3332] : [6,0]],
  [pair+'return repeat(div(1,0),byte(input(),256),first)',()=>[4,0]],
  [pair+'return repeat(-1,div(1,0),first)',()=>[5,0]],
  [pair+'return repeat(10001,byte(input(),256),first)',()=>[5,0]],
  ['fn up(a:Int,i:Int)->Int{return add(a,1)} return repeat(2,2147483646,up)',()=>[9,0]],
  ['fn down(a:Int,i:Int)->Int{return sub(a,1)} return repeat(1,-2147483648,down)',()=>[6,0]],
  ['fn q(a:Int,i:Int)->Int{return div(a,i)} return repeat(10000,7,q)',()=>[6,0]],
  ['fn q(a:Int,i:Int)->Int{return div(a,i)} return repeat(0,7,q)'],
  ['fn inc(a:Int,i:Int)->Int{return add(a,i)} '+
    'fn nest(a:Int,i:Int)->Int{return repeat(i,a,inc)} return repeat(5,1,nest)'],
  // A seed repeat must finish before allocating outer registers.
  ['fn plus(a:Int,i:Int)->Int{return add(a,i)} '+
    'return repeat(4,repeat(3,2,plus),plus)'],
  ['fn q(a:Int,i:Int)->Int{return add(div(a,2),i)} return repeat(5,256,q)'],
  ['fn plus(a:Int,i:Int)->Int{return add(a,i)} '+
    'fn nested(a:Int,i:Int)->Int{return add(repeat(2,a,plus),i)} '+
    'return repeat(4,0,nested)'],
  // End the budget exactly at, or inside, a grouped right operand.
  ...[9993,9994].flatMap(n=>['byte(input(),0)','add(2147483647,1)','lt(1,2)']
    .map(rhs=>[pair+(rhs.startsWith('lt') ? 'return if eq(repeat('+(n-2)+',0,first),0) {'+rhs+'} else {false}' :
      'return add(repeat('+n+',0,first),'+rhs+')'),()=>[10000,0]])),
  ...[9993,9994].map(n=>[pair+'return add(repeat('+n+',0,first),div(1,0))',()=>[10000,0]]),
].map(([body,fault])=>({source:prefix+body,fault}));

const reusablePCM = [{source:fs.readFileSync(join(__dirname,'silent-pcm16-v1.runelle'),'utf8')}];

function expressionInputs() {
  return [undefined,Buffer.alloc(0),Buffer.from([0]),Buffer.from([1]),
    Buffer.from([1,127]),Buffer.from([1,128]),Buffer.from([2,0,255]),
    Buffer.from([128,1]),Buffer.alloc(255,255),Buffer.alloc(256,255),
    Buffer.from(Array.from({length:256},(_,i)=>255-i))];
}

test('expression subset rejects invalid IR, unsupported dead code and excess expansion',()=>{
  const {expressionText} = require('./pcm16-native-v1');
  assert.throws(()=>expressionText('[]'),e=>e.detail?.code==='InvalidBytesIR');
  const malformedStep = JSON.parse(lower(prefix+pair+'return repeat(2,0,first)'));
  malformedStep[1][0][0][1]='Bool';
  assert.throws(()=>expressionText(JSON.stringify(malformedStep)),e=>e.detail?.code==='InvalidBytesIR');
  assert.throws(()=>compileExpression('program return 1'),e=>e.detail?.code==='UnsupportedBytes');
  for (const body of ['fn dead()->Bool{return not(true)} return 1',
    'return if true {true} else {not(false)}','return not(false)',
    'fn flip(a:Bool,i:Int)->Bool{return not(a)} return repeat(0,true,flip)'])
    assert.throws(()=>compileExpression(prefix+body),/Unsupported Bytes operation/);
  const doubling = Array.from({length:13},(_,i)=>'fn f'+i+'()->Int{return '+
    (i?'add(f'+(i-1)+'(),f'+(i-1)+'())':'0')+'} ').join('');
  assert.throws(()=>compileExpression(prefix+doubling+'return f12()'),/Bytes text limit/);
  const params = Array.from({length:12},(_,i)=>'x'+i+':Int').join(',');
  const args = '('+Array(12).fill('0').join(',')+')';
  const wide = Array.from({length:4},(_,i)=>'fn f'+i+'('+params+')->Int{return '+
    (i?'f'+(i-1)+args:'0')+'} ').join('');
  assert.throws(()=>compileExpression(prefix+wide+'return f3'+args),/Invalid Bytes spill/);
  // A fresh source outside the execution set still lowers structurally.
  const src=prefix+'return add(7,length(input()))';
  assert.deepEqual(compileExpression(src).object,compileExpression(src.replace('7',' 7 ')).object);
  assert.notDeepEqual(compileExpression(src).object,compileExpression(src.replace('7','8')).object);
});

const suites = [
  ['closed native Bytes fixtures',[...programs.keys()]],
  ['native #83 PCM16',['pcm16']],
  ['native expression subset',expressions],
  ['literal operands',literals],
  ['native expression division',divisions],
  ['native expression repeat',repeats],
  ['reusable #83 PCM16',reusablePCM],
];

const {createHash}=require('node:crypto');
function record(hash,code) {
  const size=Buffer.alloc(4);
  size.writeUInt32LE(code.length);
  hash.update(size).update(code);
}
function checkHost({platform,arch}) {
  if (platform!=='linux'||arch!=='x64') throw Error('Bytes native execution requires Linux x64');
}

function checkObject(object,code) {
  validate(object,code);
  for (const at of [0,18,136,152,196,232,413,414,432,479,480,object.length-1]) {
    const bad = Buffer.from(object);
    bad[at]^=1;
    assert.throws(()=>validate(bad,code),assert.AssertionError);
  }
  assert.throws(()=>validate(Buffer.concat([object,Buffer.alloc(1)]),code),assert.AssertionError);
}

function runNative(t,ids,host=process) {
  checkHost(host);
  checkHost(process);
  const hash=createHash('sha256');
  const pcm = ids[0]==='pcm16' || ids===reusablePCM;
  const general = typeof ids[0]==='object';
  assert.equal(process.argv.length,2);
  const cwd = fs.mkdtempSync('/tmp/runelle-extract-');
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  function tool(file,args,input,status=0) {
    const r = spawnSync(file,args,{cwd,input,timeout:5000,maxBuffer:262144,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
    if (r.error) throw r.error;
    assert.equal(r.status,status,file+' '+r.stderr);
    return r.stdout;
  }
  tool('cc',['-std=c11','-Wall','-Werror','-O2','-c',join(__dirname,'bytes-native-host.c'),'-o','host.o']);
  let calls=0, missing=0, rejected=0;
  for (const id of ids) {
    const {source,wire,object} = general ? compileExpression(id.source) : compile(id);
    if (ids===reusablePCM) {
      const pinned = compile('pcm16');
      assert.equal(source,pinned.source);
      assert.equal(wire,pinned.wire);
      assert(!object.equals(pinned.object),'expected independent general lowering');
    }
    tool('as',['--64','-o','ref.o'],general ? require('./bytes-expression-reference').reference(source) :
      pcm ? require('./pcm16-reference-v1') : assembly(id));
    assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code = fs.readFileSync(join(cwd,'ref.bin'));
    record(hash,code);
    checkObject(object,code);
    fs.writeFileSync(join(cwd,'main.o'),object);
    tool('cc',['host.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    const exe = fs.readFileSync(join(cwd,'main'));
    const symbols = String(tool('readelf',['-Ws','main']));
    const sections = String(tool('readelf',['-WS','main']));
    const offset = linked(exe,symbols,sections,code);
    const changed = Buffer.from(exe);
    changed[offset+code.length-1]^=1;
    assert.throws(()=>linked(changed,symbols,sections,code),assert.AssertionError);

    for (const frame of malformed()) {
      assert.throws(()=>executeWire(wire,frame),e=>e.detail?.code==='InvalidBytesFrame');
      assert.equal(tool('./main',[],frame,2).length,0);
      rejected++;
    }
    const inputs = pcm ? pcmInputs() : general ? expressionInputs() : [undefined,Buffer.from([0]),Buffer.from([1,128]),Buffer.from([1,255]),
      Buffer.from([1,0]),Buffer.from([1,128])];
    if (!general && !pcm) for (let n=0;n<=256;n++) inputs.push(Buffer.from(Array.from({length:n},(_,i)=>(255-i)&255)));
    for (const input of inputs) {
      const frame = encodeFrame(input);
      const expected = outcome(()=>run(source,input));
      const ir = outcome(()=>model(wire,input));
      assert.deepEqual(outcome(()=>executeWire(wire,frame)),ir);
      assert.equal(ir.value ?? ir,expected);
      if (pcm) assert.deepEqual(ir,pcmOracle(input));
      const out = tool('./main',[],frame);
      assert.equal(out.length,16);
      const word = Number(out.readBigInt64LE());
      const value = word>=0x80000000 ?
        ['Overflow','Division','Limit','Bounds','MissingInput'][word-0x80000000] : word;
      assert.equal(value,typeof expected==='boolean' ? Number(expected) : expected,source);
      // The IR throws without counters. Count the visited prefix on fault.
      let fuel=0, reads=0;
      if (typeof ir!=='string') {
        ({fuel,byteReads:reads}=ir);
      } else if (input!==undefined) {
        if (general) {
          [fuel,reads]=id.fault(input);
        } else {
          fuel = id.startsWith('repeat') ? 10000 :
            id==='ordered' ? (input.length ? 7 : 6) :
            ['division','indirect'].includes(id) ? 5 : 3;
          reads = ['ordered','indirect'].includes(id) && input.length ? 1 : 0;
        }
      }
      assert.equal(out.readUInt32LE(8),fuel);
      assert.equal(out.readUInt32LE(12),reads);
      if (input===undefined) missing++; else calls++;
    }
  }
  t.diagnostic(JSON.stringify({fixtures:ids.length,calls,missing,rejected}));
  return hash.digest('hex');
}


// GNU as 2.44 references from the independent assembly paths above.
// Hash each ordered sequence of (uint32 LE size, .text bytes). Linux
// reassembles and rechecks these digests as well as every linked symbol.
// Foreign hosts check ELF output and refusal only. No toolchain fallback.
const referenceHashes = [
  'a44ef59c38c41b3ba9b63ac2903bbf0dcdfb86b0c09b11e5c757cabf9aa5a1a7',
  'f2ab9aa36e1d07443adaa40272f504f89c7146d7eade7a94a8e856ac0b82f83b',
  '217abf73f50e9e713842b1c5a0ecd18a751b630d30a370a30d8eade1f4a69884',
  'ac789aa46ccc28354cb7da0f59152aa6fa6dd3e71a94beb7ed343bdd39129f52',
  'ecfb73a21941e0d4890e9592bce839d14ee535a346b6cd225e0dc37ec43bb903',
  '281eecfa9c0600c4402ee1f08a299f2d8e8b32c4dc4d3b328ae7f54cb86e8d6c',
  '7c2865816ebae1a9188a90bd2c914e23b6a2522823cfa198139e9d4d7376db82',
];

test('Bytes native entry rejects foreign hosts before setup',()=>{
  assert.equal(suites.length,referenceHashes.length);
  for (const [platform,arch] of [['win32','x64'],['darwin','arm64'],['darwin','x64'],
    ['linux','arm64'],['linux','ia32'],['freebsd','x64']])
    assert.throws(()=>runNative(null,[],{platform,arch}),/requires Linux x64/);
});

for (const [index,[name,ids]] of suites.entries()) {
  test('static Linux x64 ELF only / '+name,t=>{
    const hash=createHash('sha256');
    for (const id of ids) {
      const build=()=>typeof id==='object' ? compileExpression(id.source) : compile(id);
      const first=build(), second=build();
      assert.deepEqual(first,second);
      const text=second.object.subarray(480);
      record(hash,text);
      checkObject(first.object,text);
      for (const bad of malformed())
        assert.throws(()=>executeWire(first.wire,bad),e=>e.detail?.code==='InvalidBytesFrame');
    }
    assert.equal(hash.digest('hex'),referenceHashes[index]);
    t.diagnostic(ids.length+' deterministic Linux x64 objects checked without execution');
  });
  if (process.platform==='linux' && process.arch==='x64') {
    test(name,t=>assert.equal(runNative(t,ids),referenceHashes[index]));
  } else {
    test('native execution refused on this host / '+name,t=>{
      assert.throws(()=>runNative(t,ids),/requires Linux x64/);
      t.diagnostic('No native qualification on '+process.platform+' '+process.arch);
    });
  }
}
