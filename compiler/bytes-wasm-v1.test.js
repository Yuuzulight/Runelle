'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, parseScalar } = require('../runelle/pure');
const { emitPure } = require('./pure');
const { lower } = require('./scalar');
const { emitPackedWasmBytesV1, preparePackedWasmBytesV1, decodePackedWasmBytesV1 } = require('./bytes-wasm-v1');

const malformed = -(1n << 63n);
const faults = { Overflow:2147483648n, Division:2147483649n, Limit:2147483650n,
  Bounds:2147483651n, MissingInput:2147483652n, InputLimit:2147483653n };
const empty = new Uint8Array();
const one = Uint8Array.of(255);
const max = Uint8Array.from({length:256},(_,i)=>i);
const program = expr => 'program input Bytes return ' + expr;
const length = program('length(input())');
const zeros = () => new Array(64).fill(0);
function rejects(action,code) { assert.throws(action,e => e.detail?.code === code); }

test('Packed Wasm Bytes V1 host framing, strict result and preserved gates', () => {
  const storage = Uint8Array.of(11,0,127,128,255,255,9);
  const view = storage.subarray(1,6);
  Object.defineProperty(view,'length',{get(){ throw Error('untrusted length'); }});
  view[Symbol.iterator] = () => { throw Error('untrusted iterator'); };
  const result = preparePackedWasmBytesV1(length,view);
  const independent = Buffer.alloc(256);
  independent.set([0,127,128,255,255]);
  const expected = [5,...Array.from({length:64},(_,i)=>independent.readInt32LE(i*4))];
  assert.deepEqual(result.args,expected);
  assert.equal(result.args.length,65);
  assert.ok(result.args[1] < 0); // high bit of first packed word
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.args));
  storage[1] = 255;
  assert.deepEqual(result.args,expected);
  assert.deepEqual(preparePackedWasmBytesV1(length,empty).args,[0,...zeros()]);
  assert.equal(preparePackedWasmBytesV1(length,max).args[64], Buffer.from(max).readInt32LE(252));
  assert.equal(preparePackedWasmBytesV1(length,max).args[0],256);
  rejects(() => preparePackedWasmBytesV1(length),'MissingInput');
  rejects(() => preparePackedWasmBytesV1(length,'abc'),'InputType');
  rejects(() => preparePackedWasmBytesV1(length,new Uint8Array(257)),'InputLimit');
  rejects(() => preparePackedWasmBytesV1(length,new Uint8Array(new SharedArrayBuffer(1))),'InputType');
  const detached = new Uint8Array(1);
  structuredClone(detached.buffer,{transfer:[detached.buffer]});
  rejects(() => preparePackedWasmBytesV1(length,detached),'InputType');
  rejects(() => preparePackedWasmBytesV1(program('length(0)'),undefined),'Type');

  assert.throws(() => decodePackedWasmBytesV1(malformed,'Int'),/Invalid packed Bytes V1 payload/);
  assert.throws(() => decodePackedWasmBytesV1(3n,'Bool'),/Invalid Bytes V1 result/);
  assert.throws(() => decodePackedWasmBytesV1(1,'Int'),/Invalid Bytes V1 result/);
  assert.equal(decodePackedWasmBytesV1(-2147483648n,'Int'),-2147483648);
  assert.equal(decodePackedWasmBytesV1(1n,'Bool'),true);
  for (const [code,raw] of Object.entries(faults)) rejects(() => decodePackedWasmBytesV1(raw,'Int'),code);
  for (const target of [parseScalar,emitPure,lower]) rejects(() => target(length),'UnsupportedBytes');
  rejects(() => emitPackedWasmBytesV1('program input Bytes fn read(b:Bytes)->Int{return byte(b,0)} return 0'),'UnsupportedBytesProfile');
  rejects(() => emitPackedWasmBytesV1('program input Bytes struct R(x:Int) return 0'),'UnsupportedData');
  assert.deepEqual(emitPackedWasmBytesV1(length),emitPackedWasmBytesV1(length));
  assert.doesNotMatch(result.rust,/\bunsafe\b/);
});

// A synthetic source-shaped bounded PCM16 kernel, as in Bytes V1 qualification.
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

// The dynamic fuel kernel uses 7 visits before the repeat callbacks.
// Length1 => count9993, exactly 10,000 fuel; length2 => count9994, Limit.
const fuel = 'program input Bytes fn f(x:Int,i:Int)->Int{return x}' +
  ' return repeat(add(9992,length(input())),length(input()),f)';
const repeatZero = 'program input Bytes fn f(x:Int,i:Int)->Int{return x} return repeat(0,byte(input(),0),f)';
const firstFault = program('if eq(length(input()),0) { byte(input(),div(1,0)) } else { byte(input(),length(input())) }');
const last = program('if eq(length(input()),0) {42} else {byte(input(),sub(length(input()),1))}');
const cases = [
  [length, [[empty,0],[one,1],[max,256],[Uint8Array.of(0,127,128,255,255),5],[empty,0]]],
  [last, [[empty,42],[one,255],[Uint8Array.of(1,2,3,128),128],[Uint8Array.of(1,2,3,4,5),5],[max,255],[empty,42]]],
  [firstFault, [[empty,'Division'],[one,'Bounds'],[empty,'Division']]],
  [repeatZero, [[empty,'Bounds'],[one,255],[Uint8Array.of(0),0],[empty,'Bounds'],[one,255]]],
  [fuel, [[one,1],[Uint8Array.of(1,2),'Limit'],[empty,0],[one,1]]],
  [pcm, [[empty,false],[one,false],[Uint8Array.of(255,255),true],
    [Uint8Array.of(254,255),false],[Uint8Array.of(0,128),false],
    [Uint8Array.of(255,127),false],[new Uint8Array(256).fill(255),true],
    [Uint8Array.of(0,0,1,0,2,0),false],[Uint8Array.of(1,0),true]]],
];

test('Packed Wasm Bytes V1 independent literal interpreter witnesses', () => {
  for (const [source,inputs] of cases)
    for (const [input,expected] of inputs) {
      if (typeof expected === 'string') rejects(() => run(source,input),expected);
      else assert.equal(run(source,input),expected);
    }
});

test('Packed Wasm Bytes V1 actual compiled module and fresh same-instance execution', t => {
  const tool = spawnSync('rustc',['--version'],{encoding:'utf8',timeout:10000,windowsHide:true});
  if (tool.error?.code === 'ENOENT' && process.env.CI !== 'true')
    return t.skip('Rust toolchain unavailable (mandatory on CI)');
  assert.equal(tool.error,undefined);
  assert.equal(tool.status,0,tool.stderr);
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'runelle-packed-bytes-'));
  let total = 0, malformedCases = 0;
  try {
    for (const [source,inputs] of cases) {
      const artifact = emitPackedWasmBytesV1(source);
      fs.writeFileSync(path.join(dir,'pure.rs'),artifact.rust);
      const build = spawnSync('rustc',['--edition=2021','-Dwarnings','--target=wasm32-unknown-unknown',
        '--crate-type=cdylib','-Cpanic=abort','-Clink-arg=--threads=1','-o','pure.wasm','pure.rs'],
        {cwd:dir,encoding:'utf8',timeout:30000,maxBuffer:1024*1024,windowsHide:true});
      assert.equal(build.error,undefined);
      assert.equal(build.status,0,build.stderr);
      const mod = new WebAssembly.Module(fs.readFileSync(path.join(dir,'pure.wasm')));
      assert.deepEqual(WebAssembly.Module.imports(mod),[]);
      assert.deepEqual(WebAssembly.Module.exports(mod).filter(e=>e.kind==='function').map(e=>e.name),
        ['execute_bytes_packed_v1']);
      const runPacked = new WebAssembly.Instance(mod).exports.execute_bytes_packed_v1;
      assert.equal(runPacked.length,65);
      // Raw protocol controls are intentionally separate from typed host inputs.
      const bad = [[-2,...zeros()],[257,...zeros()],[-1,1,...zeros().slice(1)],
        [0,1,...zeros().slice(1)],[1,256,...zeros().slice(1)],
        [255,...zeros().slice(0,63),0x01000000]];
      for (const args of bad) {
        assert.equal(runPacked(...args),malformed);
        assert.throws(() => decodePackedWasmBytesV1(runPacked(...args),artifact.resultType),/Invalid packed Bytes V1 payload/);
        malformedCases++;
      }
      assert.equal(runPacked(-1,...zeros()),faults.MissingInput);
      rejects(() => decodePackedWasmBytesV1(runPacked(-1,...zeros()),artifact.resultType),'MissingInput');
      for (const [input,expected] of inputs) {
        const p = preparePackedWasmBytesV1(source,input);
        const raw = runPacked(...p.args);
        if (typeof expected === 'string') {
          assert.equal(raw,faults[expected]);
          rejects(() => decodePackedWasmBytesV1(raw,p.resultType),expected);
        } else assert.equal(decodePackedWasmBytesV1(raw,p.resultType),expected);
        total++;
      }
    }
    console.log('Packed Bytes V1 actual Wasm parity:',total,'input cases;',
      malformedCases,'malformed frames;',cases.length,'import-free modules;',tool.stdout.trim());
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
