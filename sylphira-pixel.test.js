'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { run, runResult, runEnumResult, parse, parseScalar, MAX_BYTES } = require('./runelle/pure');
const { profilePure } = require('./tools/profiler');
const { lower } = require('./compiler/scalar');
const { emitPure } = require('./compiler/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');

const source = readFileSync('examples/sylphira/premultiplied_bgra.runelle','utf8');
const result = input => runEnumResult(source,input,'PixelResult');
const fails = (fn,code) => assert.throws(fn,e => e.detail?.code === code);
const raw = (out) => {
  assert.equal(out.tag,'Converted');
  const {b,g,r,a} = out.value;
  return [b,g,r,a];
};
// Independent integer oracle using BigInt (Runelle uses checked Int32).
// The formula and channel order are pinned Sylphira's sprite.rs:91–98.
const premultiply = (c,a) => Number((BigInt(c)*BigInt(a)+127n)/255n);
function oracle([r,g,b,a]) {
  return [premultiply(b,a),premultiply(g,a),premultiply(r,a),a];
}

test('straight-alpha input converts to exact premultiplied BGRA, with alpha passthrough', () => {
  for (const [rgba,bgra] of [
    [[0,0,0,0],[0,0,0,0]],
    [[255,128,1,0],[0,0,0,0]],
    [[255,128,1,255],[1,128,255,255]],
    [[1,128,255,128],[128,64,1,128]],
    [[127,128,255,1],[1,1,0,1]],
    [[128,127,254,254],[253,127,127,254]],
    [[255,255,255,255],[255,255,255,255]],
  ]) {
    assert.deepEqual(oracle(rgba),bgra);
    assert.deepEqual(raw(result(Buffer.from(rgba))),bgra);
  }
  // Each channel is distinct; permute known boundary and midpoint values
  // and all relevant alpha thresholds to detect wrong channel order.
  const edges = [0,1,2,126,127,128,129,253,254,255];
  for (const a of edges)
    for (let i=0;i<edges.length;i++) {
      const rgba = [edges[i],edges[(i+3)%edges.length],edges[(i+7)%edges.length],a];
      assert.deepEqual(raw(result(Buffer.from(rgba))),oracle(rgba));
    }
  let state = 0x573248a1;
  for (let i=0;i<128;i++) {
    const rgba = Array.from({length:4},() => {
      state = (Math.imul(state,1664525)+1013904223)>>>0;
      return state>>>24;
    });
    assert.deepEqual(raw(result(Buffer.from(rgba))),oracle(rgba));
  }
});

test('all 65,536 distinct channel/alpha pairs through dynamic RGBA input', () => {
  // Three independently converted channels share one alpha. Batching
  // three adjacent channel values per pixel covers every pair without
  // tripling the interpreter invocations; final partial triplet repeats
  // only valid channel 255. This is not three exhaustive per-position sets.
  let covered = 0;
  let pixels = 0;
  for (let a=0;a<256;a++) {
    for (let c=0;c<256;c+=3) {
      const rgba = [c,Math.min(255,c+1),Math.min(255,c+2),a];
      const actual = raw(result(Buffer.from(rgba)));
      assert.deepEqual(actual,oracle(rgba));
      assert.ok(actual.every(v=>Number.isInteger(v)&&v>=0&&v<=255));
      covered += Math.min(3,256-c);
      pixels++;
    }
  }
  assert.equal(covered,65536);
  assert.equal(pixels,22016);
});

test('length and input contracts reject invalid payloads without truncation or aggregate escape', () => {
  assert.equal(MAX_BYTES,256);
  for (const n of [0,1,2,3,5,127,255,256]) {
    const out=result(Buffer.alloc(n,255));
    assert.equal(out.tag,'InvalidLength');
    assert.equal(Object.hasOwn(out,'value'),false);
    assert.ok(Object.isFrozen(out));
    assert.equal(Object.getPrototypeOf(out),null);
  }
  const backing=Buffer.from([231,1,128,255,128,42]);
  const view=backing.subarray(1,5);
  const out=result(view);
  assert.deepEqual(raw(out),[128,64,1,128]);
  assert.ok(Object.isFrozen(out) && Object.isFrozen(out.value));
  assert.equal(Object.getPrototypeOf(out),null);
  assert.equal(Object.getPrototypeOf(out.value),null);
  assert.equal(Object.getOwnPropertyDescriptor(out.value,'r').writable,false);
  backing.fill(0);
  assert.deepEqual(raw(out),[128,64,1,128]);
  assert.deepEqual(raw(result(new Uint8Array([255,1,128,255]))),[128,1,255,255]);
  fails(()=>result(undefined),'MissingInput');
  fails(()=>result('RGBA'),'InputType');
  fails(()=>result(new Uint8Array(new SharedArrayBuffer(4))),'InputType');
  fails(()=>result(Buffer.alloc(257)),'InputLimit');
  fails(()=>runEnumResult(source,Buffer.alloc(4),'Wrong'),'ResultType');
  fails(()=>runResult(source,Buffer.alloc(4),'PixelResult'),'UnsupportedResult');
});

const root='return convert(input())\n';
assert.ok(source.endsWith(root));
const scalar=source.slice(0,-root.length)+
  'return match(convert(input())) { InvalidLength()->-1, Converted(p)->p.b }\n';
const padded=n=>source.slice(0,-root.length)+
  'fn keep(x:PixelResult,i:Int)->PixelResult {return x}\n'+
  'return repeat('+n+',convert(input()),keep)\n';

test('exact aggregate fuel, lazy length check, and scalar-only backend rejection', () => {
  const input=Buffer.from([1,128,255,128]);
  const invalid=Buffer.alloc(5);
  // The profiler accepts scalar roots only. This read-only diagnostic
  // projection evaluates convert() once, then adds 3 nodes on success
  // (match, field, parameter) or 2 on invalid length (match, -1 literal).
  for (const [bytes,value,fuel,reads,remaining] of [
    [input,128,56,4,9945],
    [invalid,-1,10,0,9990],
  ]) {
    const options={input:bytes,maxTraceEvents:0};
    const p=profilePure(scalar,options);
    assert.equal(run(scalar,bytes),value);
    assert.equal(p.value,value);
    assert.equal(p.fuel.used,fuel);
    assert.equal(p.opCounts.byte??0,reads);
    assert.equal(profilePure(scalar,{...options,maxFuel:fuel}).fuel.remaining,0);
    assert.equal(profilePure(scalar,{...options,maxFuel:fuel-1}).fault.code,'Limit');
    // Exercise the real detached aggregate API at exactly 10,000 shared
    // fuel units: repeat adds 2 nodes, then one parameter read per step.
    assert.deepEqual(runEnumResult(padded(remaining),bytes,'PixelResult'),result(bytes));
    fails(()=>runEnumResult(padded(remaining+1),bytes,'PixelResult'),'Limit');
  }
  // Aggregate roots require the explicit detached API; they do not acquire
  // a scalar/compiled ABI. The scalar projection still rejects Bytes.
  fails(()=>run(source,input),'ScalarRoot');
  for(const runner of [parse,parseScalar,lower,emitPure,verify,s=>replay(s,[])])
    fails(()=>runner(source),'ScalarRoot');
  for(const runner of [parseScalar,lower,emitPure,verify,s=>replay(s,[])])
    fails(()=>runner(scalar),'UnsupportedBytes');
});
