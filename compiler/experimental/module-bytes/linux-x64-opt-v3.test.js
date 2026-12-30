'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { profilePure } = require('../../../tools/profiler');
const mb = require('./index');
const { compileLinuxModuleBytesOptV3, magicSigned32 } = require('./linux-x64-opt-v3');
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
  FAULT_PROGRAMS,
} = require('./json-corpus');

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

function decodeNative(raw, remaining, type) {
  for (const [name, code] of Object.entries(FAULT_CODE)) {
    if (raw === code) return { ok: false, fault: name, raw, remaining: Number(remaining) };
  }
  return {
    ok: true,
    value: type === 'Bool' ? raw !== 0n : Number(raw),
    raw,
    remaining: Number(remaining),
  };
}

function buildHostObj(cwd) {
  const hostO = path.join(cwd, 'host.o');
  execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', '-x', 'c', '-', '-o', hostO], {
    input: `
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
typedef struct { int64_t result; uint64_t remaining; } obs;
extern obs runelle_bytes(uint32_t fuel, const uint8_t *frame);
int main(void) {
  uint32_t count = 0;
  if (fread(&count, 4, 1, stdin) != 1) return 2;
  uint8_t *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  for (uint32_t i = 0; i < count; i++) {
    uint32_t fuel = 0; uint8_t local[264];
    if (fread(&fuel, 4, 1, stdin) != 1) return 4;
    if (fread(local, 1, 264, stdin) != 264) return 5;
    mprotect(page, 4096, PROT_READ | PROT_WRITE);
    memcpy(page, local, 264);
    mprotect(page, 4096, PROT_READ);
    obs o = runelle_bytes(fuel, page);
    fwrite(&o, sizeof o, 1, stdout);
  }
  return 0;
}`,
  });
  return hostO;
}

function verifyOptV3Program(cwd, hostO, name, entry, libs, jobs, opts = {}, checkNoIdiv = false) {
  const v3 = compileLinuxModuleBytesOptV3(entry, libs, 'linux-x64', opts);
  mb.validateElf(v3.object, v3.text);

  const oPath = path.join(cwd, name + '.optv3.o');
  const probePath = path.join(cwd, name + '.optv3.probe');
  fs.writeFileSync(oPath, v3.object);
  const disasm = execFileSync('objdump', ['-d', '-M', 'intel', oPath], { encoding: 'utf8' });
  mb.assertReadOnlyR13(disasm);
  if (checkNoIdiv) {
    const codeEnd = v3.codeEnd ?? v3.text.length;
    const execDisasm = execFileSync('objdump', ['-d', '-M', 'intel', `--stop-address=${codeEnd}`, oPath], { encoding: 'utf8' });
    assert.equal(/\bidiv\b/.test(execDisasm), false, `${name}: expected zero executable idiv instructions (codeEnd=${codeEnd})`);
  }
  execFileSync('gcc', [hostO, oPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', probePath]);

  const req = Buffer.alloc(4 + jobs.length * 268);
  req.writeUInt32LE(jobs.length, 0);
  for (let i = 0; i < jobs.length; i++) {
    req.writeUInt32LE(jobs[i].fuel >>> 0, 4 + i * 268);
    Buffer.from(jobs[i].frame).copy(req, 8 + i * 268);
  }
  const out = execFileSync(probePath, [], { input: req, maxBuffer: 32 * 1024 * 1024 });
  const wasm = mb.bindWasmModuleBytes(entry, libs);

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const nat = decodeNative(out.readBigInt64LE(16 * i), out.readBigUInt64LE(16 * i + 8), v3.type);
    const w = wasm.executeFrame(job.frame, job.fuel);
    assert.deepEqual(nat, w, `${name} #${i} (${job.label}) opt-v3 vs wasm`);
    if (job.checkProfile !== false && job.fuel <= 10000) {
      const p = profilePure(entry, { sources: libs, input: job.bytes, maxFuel: job.fuel, maxTraceEvents: 0 });
      assert.equal(nat.remaining, p.fuel.remaining, `${name} #${i} (${job.label}) remaining fuel`);
      if (p.fault) {
        assert.equal(nat.ok, false, `${name} #${i} (${job.label}) expected fault ${p.fault.code}`);
        assert.equal(nat.fault, p.fault.code, `${name} #${i} (${job.label}) fault code`);
      } else {
        assert.equal(nat.ok, true, `${name} #${i} (${job.label}) expected value ${p.value}`);
        assert.equal(nat.value, p.value, `${name} #${i} (${job.label}) value`);
      }
    }
  }
  return { v3, disasm };
}

test('magicSigned32 matches Math.trunc across edge dividends and divisors', () => {
  const dividends = [
    -2147483648, -2147483647, -262145, -262144, -262143,
    -101, -100, -99, -19, -11, -10, -9, -3, -2, -1,
    0, 1, 2, 3, 9, 10, 11, 19, 99, 100, 101,
    262143, 262144, 262145, 2147483646, 2147483647,
  ];
  const divisors = [3, 5, 6, 7, 9, 10, 11, 12, 13, 19, 25, 65, 100, 262143, 262145, 1000000, 2147483647];
  for (const d of divisors) {
    const { unsignedM, s } = magicSigned32(d);
    for (const x of dividends) {
      const q = Number((BigInt(x) * BigInt(unsignedM)) >> BigInt(32 + s));
      const got = (q + (x >>> 31)) | 0;
      const want = Math.trunc(x / d) | 0;
      assert.equal(got, want, `magicSigned32(${d}) on ${x}`);
    }
  }
});

test('linux-x64-opt-v3 passes 1,723/1,723 exact 3-way parity with zero idiv on JSON and Parcel', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-optv3-parity-'));
  try {
    const hostO = buildHostObj(cwd);
    let totalObs = 0;

    const jsonJobs = [];
    for (const tc of JSON_CORPUS) {
      const frame = mb.encodeFrame(tc.bytes);
      const used = profilePure(STREAMING_JSON_ENTRY, { sources: [STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 }).fuel.used;
      for (const fuel of [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])]) {
        jsonJobs.push({ label: `${tc.name}@${fuel}`, bytes: tc.bytes, frame, fuel });
      }
    }
    // Check default opts AND noJT (both verify zero executable idiv!)
    verifyOptV3Program(cwd, hostO, 'json', STREAMING_JSON_ENTRY, [STDLIB_JSON], jsonJobs, {}, true);
    verifyOptV3Program(cwd, hostO, 'json-nojt', STREAMING_JSON_ENTRY, [STDLIB_JSON], jsonJobs, { jumpTables: false }, true);
    totalObs += jsonJobs.length;

    for (let idx = 0; idx < FAULT_PROGRAMS.length; idx++) {
      const fp = FAULT_PROGRAMS[idx];
      const frame = mb.encodeFrame(fp.input);
      const used = profilePure(fp.entry, { sources: fp.libs, input: fp.input, maxFuel: 10000, maxTraceEvents: 0 }).fuel.used;
      const jobs = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])].map(fuel => ({
        label: `${fp.name}@${fuel}`,
        bytes: fp.input,
        frame,
        fuel,
      }));
      verifyOptV3Program(cwd, hostO, 'fault' + idx, fp.entry, fp.libs, jobs, {});
      totalObs += jobs.length;
    }

    const parcelJobs = [];
    for (let n = 0; n <= 256; n++) {
      const b = new Uint8Array(n).fill(255);
      parcelJobs.push({ label: `len-${n}`, bytes: b, frame: mb.encodeFrame(b), fuel: 10000 });
    }
    const sample = Uint8Array.of(13, 34, 7);
    for (let i = 0; i < 3; i++) {
      for (let v = 0; v <= 255; v++) {
        const b = sample.slice();
        b[i] = v;
        parcelJobs.push({ label: `sub-${i}-${v}`, bytes: b, frame: mb.encodeFrame(b), fuel: 10000 });
      }
    }
    for (const fuel of [0, 5, 6, 7, 63, 64, 65, 10000, 10001]) {
      parcelJobs.push({ label: `sample@${fuel}`, bytes: sample, frame: mb.encodeFrame(sample), fuel });
      parcelJobs.push({ label: `empty@${fuel}`, bytes: new Uint8Array(0), frame: mb.encodeFrame(new Uint8Array(0)), fuel });
    }
    verifyOptV3Program(cwd, hostO, 'parcel', SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, parcelJobs, {}, true);
    totalObs += parcelJobs.length;

    assert.equal(totalObs, 1723, `expected 1723 3-way observations, got ${totalObs}`);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('linux-x64-opt-v3 exhaustive fuel sweep 0..250 on JSON, Parcel, and switch/hoist/short-circuit fixtures', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-optv3-sweep-'));
  try {
    const hostO = buildHostObj(cwd);

    // 1. JSON corpus representative docs across fuel 0..250 (default AND jumpTables: false)
    const sampleDocs = JSON_CORPUS.slice(0, 16);
    const jsonSweepJobs = [];
    for (const tc of sampleDocs) {
      const frame = mb.encodeFrame(tc.bytes);
      for (let fuel = 0; fuel <= 250; fuel++) {
        jsonSweepJobs.push({ label: `${tc.name}@${fuel}`, bytes: tc.bytes, frame, fuel, checkProfile: false });
      }
    }
    verifyOptV3Program(cwd, hostO, 'json-sweep', STREAMING_JSON_ENTRY, [STDLIB_JSON], jsonSweepJobs, {}, true);
    verifyOptV3Program(cwd, hostO, 'json-sweep-nojt', STREAMING_JSON_ENTRY, [STDLIB_JSON], jsonSweepJobs, { jumpTables: false }, true);

    // 2. Parcel across fuel 0..250 for len=0,1,2,3,4
    const parcelSweepJobs = [];
    for (const bytes of [new Uint8Array(0), Uint8Array.of(1), Uint8Array.of(1, 2), Uint8Array.of(13, 34, 7), Uint8Array.of(1, 2, 3, 4)]) {
      const frame = mb.encodeFrame(bytes);
      for (let fuel = 0; fuel <= 250; fuel++) {
        parcelSweepJobs.push({ label: `p-${bytes.length}@${fuel}`, bytes, frame, fuel, checkProfile: false });
      }
    }
    verifyOptV3Program(cwd, hostO, 'parcel-sweep', SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, parcelSweepJobs, {}, true);

    // 3. Custom dense-switch + nested short-circuit + exact-fuel-hoisting fixture
    const switchProg = `program input Bytes
fn is_special(b: Int) -> Bool {
  return if eq(b, 10) { true } else { if eq(b, 12) { true } else { if eq(b, 13) { true } else { eq(b, 15) } } }
}
fn dispatch(b: Int) -> Int {
  return if eq(b, 2) { 20 } else {
    if eq(b, 3) { add(30, 1) } else {
      if eq(b, 4) { add(add(40, 1), 1) } else {
        if eq(b, 5) { 50 } else {
          if eq(b, 6) { 60 } else {
            if is_special(b) { 99 } else { -1 }
          }
        }
      }
    }
  }
}
return if lt(length(input()), 1) { -2 } else { dispatch(byte(input(), 0)) }`;
    const swInputs = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 255].map(b => Uint8Array.of(b));
    swInputs.push(new Uint8Array(0));
    const swJobs = [];
    for (const inp of swInputs) {
      const frame = mb.encodeFrame(inp);
      for (let fuel = 0; fuel <= 120; fuel++) {
        swJobs.push({ label: `sw-${inp[0] ?? 'empty'}@${fuel}`, bytes: inp, frame, fuel, checkProfile: false });
      }
    }
    verifyOptV3Program(cwd, hostO, 'switch-sweep-jt', switchProg, [], swJobs, { jumpTables: true }, true);
    verifyOptV3Program(cwd, hostO, 'switch-sweep-nojt', switchProg, [], swJobs, { jumpTables: false }, true);
    verifyOptV3Program(cwd, hostO, 'switch-sweep-nohoist', switchProg, [], swJobs, { fuelHoist: false }, true);

    // 4. Nested bool-if with mixed fallible/infallible siblings & bounds
    const boundsProg = `program input Bytes
fn sum2(a: Int, b: Int) -> Int { return add(a, b) }
return if lt(length(input()), 2) { 0 } else { sum2(byte(input(), 0), byte(input(), 1)) }`;
    const bJobs = [];
    for (const inp of [new Uint8Array(0), Uint8Array.of(5), Uint8Array.of(5, 7), Uint8Array.of(255, 255)]) {
      const frame = mb.encodeFrame(inp);
      for (let fuel = 0; fuel <= 60; fuel++) {
        bJobs.push({ label: `bnd-${inp.length}@${fuel}`, bytes: inp, frame, fuel, checkProfile: false });
      }
    }
    verifyOptV3Program(cwd, hostO, 'bounds-sweep', boundsProg, [], bJobs, {}, true);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('linux-x64-opt-v3 signed div/mod, in-bounds, and compiler edge cases', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-optv3-edge-'));
  try {
    const hostO = buildHostObj(cwd);
    const dividends = [
      -2147483648, -2147483647, -262145, -262144, -262143,
      -19, -10, -9, -3, -2, -1, 0, 1, 2, 3, 9, 10, 19,
      262143, 262144, 262145, 2147483647,
    ];
    const buildSwitch = (lo, hi) => {
      if (lo === hi) return `${dividends[lo]}`;
      const mid = (lo + hi) >> 1;
      return `if lt(s, ${mid + 1}) { ${buildSwitch(lo, mid)} } else { ${buildSwitch(mid + 1, hi)} }`;
    };
    const makeDivProg = (d, mode = 'div') => {
      const body = mode === 'div'
        ? `div(x, ${d})`
        : mode === 'rem'
          ? `sub(x, mul(div(x, ${d}), ${d}))`
          : `if eq(sub(x, mul(div(x, ${d}), ${d})), 1) { 101 } else { 202 }`;
      return `program input Bytes
fn pick(s: Int) -> Int { return ${buildSwitch(0, dividends.length - 1)} }
fn calc(x: Int) -> Int { return ${body} }
return calc(pick(byte(input(), 0)))`;
    };
    const selJobs = dividends.map((_, i) => {
      const bytes = Uint8Array.of(i);
      return { label: `sel-${dividends[i]}`, bytes, frame: mb.encodeFrame(bytes), fuel: 10000 };
    });

    for (const d of [1, 2, 3, 5, 7, 10, 16, 262143, 262144, 262145]) {
      verifyOptV3Program(cwd, hostO, `sdiv-${d}`, makeDivProg(d, 'div'), [], selJobs, { inline: false }, true);
    }
    for (const d of [2, 4, 8, 10, 262144]) {
      verifyOptV3Program(cwd, hostO, `srem-${d}`, makeDivProg(d, 'rem'), [], selJobs, { inline: false }, true);
    }
    verifyOptV3Program(cwd, hostO, 'srem2-if', makeDivProg(2, 'remIf'), [], selJobs, { inline: false }, true);
    for (const d of [-1, 0, -2, -10]) {
      verifyOptV3Program(cwd, hostO, `sdiv-neg-${Math.abs(d)}`, makeDivProg(d, 'div'), [], selJobs, { inline: false }, false);
    }

    // Also test with inlineEntryFrame: false (trampoline mode)
    const parcelSample = Uint8Array.of(13, 34, 7);
    verifyOptV3Program(cwd, hostO, 'parcel-tramp', SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs,
      [{ label: 'sample', bytes: parcelSample, frame: mb.encodeFrame(parcelSample), fuel: 10000 }],
      { inlineEntryFrame: false }, true);

    // Additional edge cases including repeat(length(input), ...) in-bounds proof & high slots
    const edgeCases = [
      {
        name: 'repeat-len-inbounds',
        entry: 'program input Bytes fn step(s:Int,i:Int)->Int{return add(s,byte(input(),i))} return repeat(length(input()),0,step)',
        libs: [],
        inputs: [new Uint8Array(0), Uint8Array.of(1), Uint8Array.of(1, 2, 3, 255)],
      },
      {
        name: 'arg-reg-swap',
        entry: 'program input Bytes fn g(a:Int,b:Int)->Int{return sub(mul(a,100),b)} fn swap(a:Int,b:Int)->Int{return g(b,a)} return swap(byte(input(),0),byte(input(),1))',
        libs: [],
        inputs: [Uint8Array.of(3, 7), Uint8Array.of(255, 0)],
      },
      {
        name: 'seven-param-call',
        entry: 'program input Bytes fn f(a:Int,b:Int,c:Int,d:Int,e:Int,g:Int,h:Int)->Int{return add(add(add(a,b),add(c,d)),add(add(e,g),h))} return f(byte(input(),0),byte(input(),1),byte(input(),2),byte(input(),3),byte(input(),4),byte(input(),5),byte(input(),6))',
        libs: [],
        inputs: [Uint8Array.of(1, 2, 3, 4, 5, 6, 7), Uint8Array.of(255, 254, 253, 252, 251, 250, 249)],
      },
      {
        name: 'high-slots-disp32',
        entry: 'program input Bytes return ' + (() => {
          const leaves = Array.from({ length: 16 }, (_, i) =>
            i === 0 ? 'byte(input(), 0)' : i % 2 === 0 ? 'add(1, 2)' : 'length(input())'
          );
          const sumTree = arr => arr.length === 1 ? arr[0] : `add(${sumTree(arr.slice(0, arr.length >> 1))}, ${sumTree(arr.slice(arr.length >> 1))})`;
          return sumTree([...leaves, ...leaves.slice(1).map(() => 'add(2, 3)')]);
        })(),
        libs: [],
        inputs: [Uint8Array.of(5, 6, 7), Uint8Array.of(255)],
      },
      {
        name: 'in-range-and-rem2-eq1',
        entry: 'program input Bytes fn inr(b:Int,lo:Int,hi:Int)->Bool{return if lt(b,lo){false}else{not(lt(hi,b))}} fn odd(x:Int)->Bool{return eq(sub(x,mul(div(x,2),2)),1)} return if inr(byte(input(),0),10,20){if odd(sub(byte(input(),0),5)){1}else{2}}else{0}',
        libs: [],
        inputs: [Uint8Array.of(0), Uint8Array.of(9), Uint8Array.of(10), Uint8Array.of(11), Uint8Array.of(12), Uint8Array.of(20), Uint8Array.of(21)],
      },
    ];
    for (const ec of edgeCases) {
      const jobs = [];
      for (const inp of ec.inputs) {
        const frame = mb.encodeFrame(inp);
        const used = profilePure(ec.entry, { sources: ec.libs, input: inp, maxFuel: 10000, maxTraceEvents: 0 }).fuel.used;
        for (const fuel of [...new Set([0, Math.max(0, used - 1), used, 10000])]) {
          jobs.push({ label: `${ec.name}@${fuel}`, bytes: inp, frame, fuel });
        }
      }
      verifyOptV3Program(cwd, hostO, ec.name, ec.entry, ec.libs, jobs, {});
      if (ec.name === 'arg-reg-swap' || ec.name === 'seven-param-call') {
        verifyOptV3Program(cwd, hostO, ec.name + '-noinline', ec.entry, ec.libs, jobs, { inline: false });
      }
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
