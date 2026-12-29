'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { parse, parseScalar, run, MAX_BYTES } = require('./runelle/pure');
const { profilePure } = require('./tools/profiler');
const { lower } = require('./compiler/scalar');
const { emitPure } = require('./compiler/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');

const source = readFileSync('examples/mana/silent_pcm16_chunk.runelle','utf8');
const pcm = (...samples) => {
  const bytes = Buffer.alloc(samples.length * 2);
  samples.forEach((value,i) => bytes.writeInt16LE(value,i*2));
  return bytes;
};
const fails = (fn, code) => assert.throws(fn, e => e.detail?.code === code);

// Independent oracle for the *raw payload* slice of Mana's
// node-bot/ai/whisper-guards.js at 1073c9f455085d68dda9c6ab02a371c5208cfbaa.
// Container validation remains outside this fixture. Never reads real audio.
function reference(bytes) {
  if (!bytes.length || bytes.length % 2) return false;
  for (let i=0;i<bytes.length;i+=2)
    if (Math.abs(bytes.readInt16LE(i)) > 1) return false;
  return true;
}

test('PCM16 chunk fixture checks exact signed boundaries and malformed sizes', () => {
  assert.equal(MAX_BYTES,256);
  assert.equal(parse(source).root.type,'Bool');
  const cases = [
    [Buffer.alloc(0),false],
    [Buffer.alloc(1),false],
    [Buffer.alloc(3),false],
    [Buffer.alloc(255),false],
    [pcm(-1),true], [pcm(0),true], [pcm(1),true],
    [pcm(-32768),false], [pcm(-32767),false], [pcm(-256),false],
    [pcm(-255),false], [pcm(-129),false], [pcm(-128),false],
    [pcm(-3),false], [pcm(-2),false], [pcm(2),false],
    [pcm(3),false], [pcm(127),false], [pcm(128),false],
    [pcm(255),false], [pcm(256),false], [pcm(32767),false],
    [pcm(-1,1),true],
    [pcm(-1,0,1,-1),true],
  ];
  for (const [data,expected] of cases) {
    assert.equal(reference(data),expected,data.toString('hex'));
    assert.equal(run(source,data),expected,data.toString('hex'));
  }
});

test('bounded generated PCM chunks agree with Node signed LE oracle', () => {
  for (const count of [1,2,3,16,31,64,127,128]) {
    const silence = Array.from({length:count},(_,i)=>[-1,0,1][i%3]);
    assert.equal(run(source,pcm(...silence)),true);
    for (const i of new Set([0,Math.floor(count/2),count-1])) {
      for (const loud of [-32768,-2,2,32767]) {
        const changed = silence.slice();
        changed[i] = loud;
        const input = pcm(...changed);
        assert.equal(reference(input),false);
        assert.equal(run(source,input),reference(input),`count=${count} position=${i} sample=${loud}`);
      }
    }
  }
  // Deterministic non-silent mixtures; no random external data or recorded audio.
  let state = 0x3412ab;
  for (let i=0;i<64;i++) {
    const data = Buffer.alloc(2*(1+i*2));
    for (let off=0;off<data.length;off+=2) {
      state = (Math.imul(state,1664525)+1013904223)>>>0;
      data.writeInt16LE((state & 65535)-32768,off);
    }
    assert.equal(run(source,data),reference(data));
  }
});

test('fixture uses the supported input API and retains existing rejection behavior', () => {
  const backing = Buffer.concat([pcm(120),pcm(-1,0,1),pcm(-20)]);
  const sliced = backing.subarray(2,8);
  assert.equal(run(source,sliced),true);
  assert.equal(run(source,new Uint8Array(sliced.buffer,sliced.byteOffset,sliced.byteLength)),true);
  assert.equal(run(source,backing),false);
  fails(()=>run(source),'MissingInput');
  fails(()=>run(source,'silent'),'InputType');
  fails(()=>run(source,new Uint8Array(new SharedArrayBuffer(2))),'InputType');
  fails(()=>run(source,Buffer.alloc(257)),'InputLimit');
  fails(()=>run(source,Buffer.alloc(258)),'InputLimit');
  // Unsupported compiled/proof profiles must fail closed, even for small input.
  for (const runner of [parseScalar,lower,emitPure,verify,s=>replay(s,[])])
    fails(()=>runner(source),'UnsupportedBytes');
});

test('exact fuel and lazy byte-read behavior stay bounded', () => {
  const cases = [
    [Buffer.alloc(0),false,8,0],
    [Buffer.alloc(255),false,16,0],
    [pcm(0),true,52,2],
    [pcm(-1),true,54,2],
    [Buffer.alloc(256),true,4116,256],
    [Buffer.alloc(256,255),true,4372,256],
    [pcm(2,...Array(127).fill(0)),false,433,2],
    [pcm(...Array(127).fill(0),2),false,4116,256],
  ];
  for (const [input,expected,fuel,byteReads] of cases) {
    // profilePure mirrors the interpreter. Each evaluated expression is
    // one fuel; all 128 repeat steps remain charged even after non-silence.
    const options = { input, maxTraceEvents:0 };
    const report = profilePure(source,options);
    assert.equal(run(source,input),expected);
    assert.equal(report.status,'ok');
    assert.equal(report.value,expected);
    assert.equal(report.fuel.used,fuel);
    assert.equal(report.fuel.remaining,10000-fuel);
    assert.equal(report.opCounts.byte ?? 0,byteReads);
    const exact = profilePure(source,{...options,maxFuel:fuel});
    assert.equal(exact.value,expected);
    assert.equal(exact.fuel.remaining,0);
    const short = profilePure(source,{...options,maxFuel:fuel-1});
    assert.equal(short.status,'fault');
    assert.equal(short.fault.code,'Limit');
    assert.equal(short.fuel.remaining,0);
  }
});
