'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, parseScalar } = require('../runelle/pure');
const { verify } = require('../runelle/verify');
const { replay } = require('../runelle/replay');
const { emitPure } = require('./pure');
const { lower } = require('./scalar');
const { native } = require('./native');
const { emitPureBytesV1, prepareBytesScalarV1, decodeBytesScalarV1 } = require('./bytes-v1');

const program = expr => 'program input Bytes return ' + expr;
const length = program('length(input())');
const empty = new Uint8Array();
const one = Uint8Array.of(255);
const faults = { Overflow:2147483648n, Division:2147483649n, Limit:2147483650n,
  Bounds:2147483651n, MissingInput:2147483652n, InputLimit:2147483653n };

function rejects(action, code) {
  assert.throws(action,e => e.detail?.code === code);
}

test('Bytes V1 host snapshot, result protocol and existing rejection gates', () => {
  const storage = Uint8Array.of(9,1,255,7);
  const view = storage.subarray(1,3);
  Object.defineProperty(view,'length',{get(){ throw Error('untrusted length'); }});
  view[Symbol.iterator] = () => { throw Error('untrusted iterator'); };
  const prepared = prepareBytesScalarV1(length,view);
  assert.deepEqual(prepared.bytes,[1,255]);
  assert.ok(Object.isFrozen(prepared.bytes));
  storage[1] = 99;
  assert.deepEqual(prepared.bytes,[1,255]);
  assert.equal(prepareBytesScalarV1(length,Buffer.from([0])).bytes[0],0);
  assert.equal(prepareBytesScalarV1(length,new Uint8Array(256)).bytes.length,256);
  assert.equal(prepareBytesScalarV1(length,empty).bytes.length,0);
  rejects(() => prepareBytesScalarV1(length), 'MissingInput');
  rejects(() => prepareBytesScalarV1(length,'abc'), 'InputType');
  rejects(() => prepareBytesScalarV1(length,new Uint8Array(new SharedArrayBuffer(1))), 'InputType');
  rejects(() => prepareBytesScalarV1(length,new Uint8Array(257)), 'InputLimit');
  const detached = new Uint8Array(1);
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  rejects(() => prepareBytesScalarV1(length,detached), 'InputType');
  rejects(() => prepareBytesScalarV1(program('length(0)'),undefined), 'Type');

  assert.equal(decodeBytesScalarV1(-2147483648n,'Int'),-2147483648);
  assert.equal(decodeBytesScalarV1(2147483647n,'Int'),2147483647);
  assert.equal(decodeBytesScalarV1(0n,'Bool'),false);
  assert.equal(decodeBytesScalarV1(1n,'Bool'),true);
  for (const [code,raw] of Object.entries(faults))
    rejects(() => decodeBytesScalarV1(raw,'Int'),code);
  for (const [raw,type] of [[1,'Int'],[2n,'Bool'],[-1n,'Bool'],[2147483654n,'Int'],
      [-2147483649n,'Int'],[0n,'Bytes'],[9223372036854775808n,'Int']])
    assert.throws(() => decodeBytesScalarV1(raw,type),/Invalid Bytes V1 result/);

  const evidence = verify('program fn f(x:Int)->Int ensures true {return x} return 0');
  for (const source of [length,program('if false { byte(input(),0) } else { 42 }')]) {
    for (const target of [parseScalar,emitPure,lower,native,verify])
      rejects(() => target(source),'UnsupportedBytes');
    rejects(() => replay(source,evidence),'UnsupportedBytes');
  }
  for (const source of [
    'program input Bytes fn f(b:Bytes)->Int{return length(b)} return 0',
    'program input Bytes fn f()->Bytes{return input()} return 0',
    program('length(if true {input()} else {input()})'),
    'program input Bytes fn f(x:Int)->Int requires true {return x} return 0',
    'system input Bytes art f(x:Int)->Int geis true {return x} return 0',
    'program input Bytes fn last(b:Bytes)->Int{return byte(b,0)} return if false {last(input())} else {0}',
  ]) rejects(() => emitPureBytesV1(source),'UnsupportedBytesProfile');
  rejects(() => emitPureBytesV1('program return 0'),'UnsupportedBytes');
  rejects(() => emitPureBytesV1('program input Bytes const n:Int = 1; return n'),'UnsupportedConstants');
  rejects(() => emitPureBytesV1('program input Bytes strings return 0'),'UnsupportedStrings');
  rejects(() => emitPureBytesV1('program input Bytes struct A(x:Int) return 0'),'UnsupportedData');
  rejects(() => emitPureBytesV1('program input Bytes import a.b return 0'),'UnsupportedModules');
  rejects(() => emitPureBytesV1(program('byte(input(),true)')),'Type');
});

// Derived from Mana's source-shaped bounded scalar PCM16 fixture in draft
// #83, which is NOT in this branch. It is a synthetic validation workload,
// not an integration with Mana or a timing claim.
const pcm = `program input Bytes
fn decode(lo:Int,hi:Int)->Int {
  return if lt(hi,128) {add(lo,mul(hi,256))}
    else {sub(add(lo,mul(hi,256)),65536)}
}
fn nearZero(x:Int)->Bool {
  return if lt(x,-1) {false} else {lt(x,2)}
}
fn step(ok:Bool,i:Int)->Bool {
  return if ok {
    nearZero(decode(byte(input(),mul(i,2)),byte(input(),add(mul(i,2),1))))
  } else {false}
}
fn silent_pcm16_chunk(n:Int)->Bool {
  return if eq(n,0) {false} else {
    if eq(mul(div(n,2),2),n) {repeat(div(n,2),true,step)} else {false}
  }
}
return silent_pcm16_chunk(length(input()))`;

const fuel = n => 'program input Bytes fn f(x:Int,i:Int)->Int{return x} return repeat(' +
  n + ',length(input()),f)';
const repeat = expr => 'program input Bytes fn step(acc:Int,i:Int)->Int{return add(acc,byte(input(),i))} return ' + expr;
const cases = [
  [length,[[empty,0],[one,1],[new Uint8Array(256),256],[undefined,'MissingInput'],
    [new Uint8Array(257),'InputLimit'],[empty,0]]],
  [program('byte(input(),0)'),[[one,255],[empty,'Bounds'],[Uint8Array.of(0),0],[one,255]]],
  [program('byte(input(),-1)'),[[one,'Bounds']]],
  [program('byte(input(),2147483647)'),[[one,'Bounds']]],
  [program('byte(input(),255)'),[[Uint8Array.from({length:256},(_,i)=>i),255],[one,'Bounds']]],
  [program('if false { byte(input(),0) } else { 42 }'),[[empty,42]]],
  [program('byte(input(),div(1,0))'),[[empty,'Division']]],
  [program('add(byte(input(),0),div(1,0))'),[[empty,'Bounds']]],
  [program('add(div(1,0),byte(input(),0))'),[[empty,'Division']]],
  ['program input Bytes fn f(a:Int,b:Int)->Int{return 0} return f(byte(input(),0),div(1,0))',[[empty,'Bounds']]],
  ['program input Bytes fn f(a:Int,b:Int)->Int{return 0} return f(div(1,0),byte(input(),0))',[[empty,'Division']]],
  [program('add(byte(input(),0),2147483647)'),[[one,'Overflow'],[Uint8Array.of(0),2147483647]]],
  [program('div(-2147483648,sub(byte(input(),0),1))'),[[Uint8Array.of(0),'Overflow'],[Uint8Array.of(1),'Division']]],
  [fuel(9996),[[empty,0],[one,1]]],
  [fuel(9997),[[empty,'Limit']]],
  [repeat('repeat(-1,byte(input(),0),step)'),[[empty,'Bounds'],[one,'Limit']]],
  [repeat('repeat(0,byte(input(),0),step)'),[[empty,'Bounds'],[one,255]]],
  [program('eq(byte(input(),0),255)'),[[one,true],[Uint8Array.of(0),false],[empty,'Bounds']]],
  [repeat('repeat(length(input()),0,step)'),[[empty,0],[Uint8Array.of(1,255,2),258],[one,255],
      [new Uint8Array(256).fill(255),65280]]],
  ['system input Bytes art read()->Int{return byte(input(),0)} return invoke read()',[[one,255],[empty,'Bounds']]],
  [pcm,[[empty,false],[one,false],[Uint8Array.of(1,0),true],[Uint8Array.of(255,255),true],
      [Uint8Array.of(254,255),false],[Uint8Array.of(0,128),false],[Uint8Array.of(255,127),false],
      [new Uint8Array(256).fill(255),true],[Uint8Array.of(2,0,0,0),false],
      [Uint8Array.of(0,0,1,0,2,0),false],[Uint8Array.of(1,0),true]]],
];

test('Bytes V1 deterministic source and independent literal expectations', () => {
  for (const [source,inputs] of cases) {
    const a = emitPureBytesV1(source);
    assert.deepEqual(a,emitPureBytesV1(source));
    assert.doesNotMatch(a.rust,/\bunsafe\b|extern "C"|#\[no_mangle\]/);
    for (const [input,expected] of inputs) {
      if (typeof expected === 'string') rejects(() => run(source,input),expected);
      else assert.equal(run(source,input),expected);
    }
  }
});

test('Bytes V1 compiles and executes real Rust with fresh snapshots and fuel', t => {
  const tool = spawnSync('rustc',['--version'],{encoding:'utf8',timeout:10000,windowsHide:true});
  if (tool.error?.code === 'ENOENT' && process.env.CI !== 'true')
    return t.skip('Rust toolchain unavailable (mandatory on CI)');
  assert.equal(tool.error,undefined);
  assert.equal(tool.status,0,tool.stderr);
  const staged = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'runelle-bytes-v1-'));
  try {
    const lines = [], calls = [], checks = [];
    for (const [id,[source,inputs]] of cases.entries()) {
      const artifact = emitPureBytesV1(source);
      lines.push('mod p' + id + ' {\n' + artifact.rust + '\n}');
      for (const [input,expected] of inputs) {
        // These are trusted synthetic fixture literals, not text from source or user IO.
        const arg = input === undefined ? 'None' : 'Some(&[' + [...input].map(x=>x+'u8').join(',') + '])';
        calls.push('println!("{}",p' + id + '::execute_bytes_v1(' + arg + '));');
        checks.push({ expected, type:artifact.resultType });
      }
    }
    lines.push('fn main(){ ' + calls.join('\n') + ' }');
    fs.writeFileSync(path.join(staged,'test.rs'),lines.join('\n'));
    const exe = path.join(staged,process.platform === 'win32' ? 'test.exe' : 'test');
    const build = spawnSync('rustc',['--edition=2021','-Dwarnings','test.rs','-o',exe],
      {cwd:staged,encoding:'utf8',timeout:30000,maxBuffer:1024*1024,windowsHide:true});
    assert.equal(build.error,undefined);
    assert.equal(build.status,0,build.stderr);
    const actual = spawnSync(exe,[],{cwd:staged,encoding:'utf8',timeout:10000,
      maxBuffer:1024*1024,windowsHide:true});
    assert.equal(actual.error,undefined);
    assert.equal(actual.status,0,actual.stderr);
    assert.equal(actual.stderr,'');
    const values = actual.stdout.trim().split(/\r?\n/);
    assert.equal(values.length,checks.length);
    for (const [i,{expected,type}] of checks.entries()) {
      assert.match(values[i],/^-?\d+$/);
      const raw = BigInt(values[i]);
      if (typeof expected === 'string') {
        assert.equal(raw,faults[expected]);
        rejects(() => decodeBytesScalarV1(raw,type),expected);
      } else assert.equal(decodeBytesScalarV1(raw,type),expected);
    }
    console.log('Bytes V1 actual Rust parity:', checks.length, 'cases;', tool.stdout.trim());
  } finally {
    fs.rmSync(staged,{recursive:true,force:true});
  }
});
