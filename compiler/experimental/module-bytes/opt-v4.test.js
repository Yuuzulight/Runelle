'use strict';

// Comprehensive correctness, edge-fuel, adversarial SROA, parallel-move cycle,
// dynamic/negative div/rem, range-check, fixed-point collapse, and pass-ablation
// verification suite for the v4 passes in linux-x64-opt-v3.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { profilePure } = require('../../../tools/profiler');
const mb = require('./index');
const { compileLinuxModuleBytesOptV3 } = require('./linux-x64-opt-v3');
const { WORKLOAD_SPECS } = require('./bench-stdlib/corpus');
const { STDLIB_JSON, STREAMING_JSON_ENTRY, JSON_CORPUS, SYNTHETIC_PARCEL } = require('./json-corpus');

const HOST_C = path.join(__dirname, 'bench-stdlib', 'host_bench.c');
const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

function makeRunner(cwd) {
  const hostO = path.join(cwd, 'host.o');
  execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', HOST_C, '-o', hostO]);
  let seq = 0;

  return function runNative(entry, libs, vectors, compileOpts = {}) {
    const profileOpt = compileOpts.profile ? { profile: compileOpts.profile } : undefined;
    const maxText = compileOpts.profile === 'extended' ? mb.MAX_TEXT_EXTENDED : mb.MAX_TEXT;
    const compiled = compileLinuxModuleBytesOptV3(entry, libs, 'linux-x64', compileOpts);
    mb.validateElf(compiled.object, compiled.text, maxText);

    const tag = 'p' + (++seq);
    const oPath = path.join(cwd, tag + '.o');
    const binPath = path.join(cwd, tag);
    fs.writeFileSync(oPath, compiled.object);
    const dis = execFileSync('objdump', ['-d', '-M', 'intel', oPath], { encoding: 'utf8' });
    mb.assertReadOnlyR13(dis);
    execFileSync('gcc', [hostO, oPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', binPath]);

    const jobs = vectors.map(v => {
      const fuel = v.fuel ?? 10000;
      const frame = mb.encodeFrame(v.bytes);
      let wantRaw, wantRem;
      if (fuel > 10000) {
        wantRaw = FAULT_CODE.Limit;
        wantRem = 0n;
      } else {
        const p = profilePure(entry, { sources: libs, input: v.bytes, maxFuel: fuel, maxTraceEvents: 0 });
        wantRaw = p.fault
          ? FAULT_CODE[p.fault.code]
          : BigInt(typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value);
        wantRem = BigInt(p.fuel.remaining);
      }
      return { name: v.name || 'vec', fuel, frame, wantRaw, wantRem };
    });

    const bp = path.join(cwd, tag + '.batch');
    const dp = path.join(cwd, tag + '.dump');
    const buf = Buffer.alloc(4 + jobs.length * 268);
    buf.writeUInt32LE(jobs.length, 0);
    for (let i = 0; i < jobs.length; i++) {
      const at = 4 + i * 268;
      buf.writeUInt32LE(jobs[i].fuel >>> 0, at);
      Buffer.from(jobs[i].frame).copy(buf, at + 4);
    }
    fs.writeFileSync(bp, buf);
    execFileSync(binPath, [bp, '1', dp]);
    const out = fs.readFileSync(dp);
    assert.equal(out.length, jobs.length * 16);
    for (let i = 0; i < jobs.length; i++) {
      const gotRaw = out.readBigInt64LE(i * 16);
      const gotRem = out.readBigUInt64LE(i * 16 + 8);
      assert.equal(gotRaw, jobs[i].wantRaw, `${jobs[i].name}@${jobs[i].fuel} raw mismatch`);
      assert.equal(gotRem, jobs[i].wantRem, `${jobs[i].name}@${jobs[i].fuel} rem mismatch`);
    }
    return { compiled, dis };
  };
}

function packI32s(...vals) {
  const b = Buffer.alloc(vals.length * 4);
  vals.forEach((v, i) => b.writeInt32LE(v | 0, i * 4));
  return b;
}

const I32_DECODER = `
fn hi32(b3:Int)->Int {
  return if lt(b3, 128) { mul(b3, 16777216) } else { mul(sub(b3, 256), 16777216) }
}
fn i32le(off:Int)->Int {
  return add(
    hi32(byte(input(), add(off, 3))),
    add(
      byte(input(), off),
      add(mul(byte(input(), add(off, 1)), 256), mul(byte(input(), add(off, 2)), 65536))
    )
  )
}
`;

test('opt-v4 adversarial SROA: parallel-move swap/3-cycle/6-field spill, multi-output if/call, and repeat(0/-1)', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-optv4-sroa-'));
  try {
    const runNative = makeRunner(cwd);

    // 1. 2-way swap cycle + 3-way rotation cycle + 6-field struct overflowing loop regs into stack spills!
    const cycleEntry = `program input Bytes
struct Pair(a:Int, b:Int)
struct S6(f0:Int, f1:Int, f2:Int, f3:Int, f4:Int, f5:Int)
${I32_DECODER}
fn swapStep(p:Pair, i:Int)->Pair {
  return if eq(p.a, 0) { p } else { Pair(p.b, p.a) }
}
fn rot6(s:S6, i:Int)->S6 {
  return if eq(s.f0, 99) { s } else { S6(s.f1, s.f2, s.f3, s.f4, s.f5, add(s.f0, i)) }
}
fn pickPair(flag:Int, a:Int, b:Int)->Pair {
  return if eq(flag, 0) { Pair(a, b) } else { Pair(b, a) }
}
fn run(mode:Int, n:Int, a:Int, b:Int)->Int {
  return if eq(mode, 0) {
    repeat(n, pickPair(0, a, b), swapStep).a
  } else {
    if eq(mode, 1) {
      repeat(n, S6(a, b, 3, 4, 5, 6), rot6).f2
    } else {
      add(pickPair(mode, a, b).a, mul(pickPair(mode, a, b).b, 10))
    }
  }
}
return run(i32le(0), i32le(4), i32le(8), i32le(12))`;

    const vectors = [
      { name: 'swap-0', bytes: packI32s(0, 0, 11, 22) },
      { name: 'swap-1', bytes: packI32s(0, 1, 11, 22) },
      { name: 'swap-5', bytes: packI32s(0, 5, 11, 22) },
      { name: 'swap-fixedpt', bytes: packI32s(0, 10, 0, 22) },
      { name: 'swap-fixedpt-tight-fuel', bytes: packI32s(0, 50, 0, 22), fuel: 150 },
      { name: 'swap-badneg', bytes: packI32s(0, -1, 11, 22) },
      { name: 'swap-badhigh', bytes: packI32s(0, 10001, 11, 22) },
      { name: 'rot6-0', bytes: packI32s(1, 0, 1, 2) },
      { name: 'rot6-1', bytes: packI32s(1, 1, 1, 2) },
      { name: 'rot6-7', bytes: packI32s(1, 7, 1, 2) },
      { name: 'rot6-fixedpt', bytes: packI32s(1, 15, 99, 2) },
      { name: 'rot6-fixedpt-tight', bytes: packI32s(1, 100, 99, 2), fuel: 220 },
      { name: 'multi-if-0', bytes: packI32s(2, 0, 7, 9) },
    ];
    runNative(cycleEntry, [], vectors, { profile: 'extended' });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('opt-v4 arithmetic edge cases: dynamic rem, negative const div, neg INT_MIN, imm8 cmp, rangeCheck', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-optv4-arith-'));
  try {
    const runNative = makeRunner(cwd);

    const arithEntry = `program input Bytes
${I32_DECODER}
fn dyn_rem(a:Int, b:Int)->Int { return sub(a, mul(div(a, b), b)) }
fn neg_divs(x:Int, k:Int)->Int {
  return if eq(k, 0) { div(x, -2) } else {
    if eq(k, 1) { div(x, -3) } else {
      if eq(k, 2) { div(x, -7) } else {
        if eq(k, 3) { div(x, -10) } else {
          if eq(k, 4) { div(x, -65521) } else {
            if eq(k, 5) { div(x, -1) } else {
              if eq(k, 6) { div(x, -2147483648) } else { sub(0, x) }
            }
          }
        }
      }
    }
  }
}
fn rng_and_cmp(x:Int)->Int {
  return if lt(x, -129) { -10 } else {
    if lt(x, 128) {
      if lt(x, 0) { -1 } else {
        if lt(100, x) { 2 } else { 1 }
      }
    } else {
      if lt(191, x) { 9 } else { 5 }
    }
  }
}
fn dispatch(op:Int, a:Int, b:Int)->Int {
  return if eq(op, 0) { dyn_rem(a, b) } else {
    if eq(op, 1) { neg_divs(a, b) } else { rng_and_cmp(a) }
  }
}
return dispatch(i32le(0), i32le(4), i32le(8))`;

    const INT_MIN = -2147483648;
    const INT_MAX = 2147483647;
    const vectors = [];

    // Dynamic rem edge values + competing Division/Overflow vs Limit fuel boundaries!
    const remPairs = [
      [INT_MIN, -1], [INT_MIN, 0], [INT_MIN, 1], [INT_MIN, 2], [INT_MIN, -2],
      [INT_MIN, 3], [INT_MIN, -3], [INT_MIN, INT_MAX], [INT_MIN, INT_MIN],
      [INT_MAX, -1], [INT_MAX, 0], [INT_MAX, INT_MIN], [-7, 3], [7, -3], [-7, -3], [0, -1],
    ];
    for (const [a, b] of remPairs) {
      const bytes = packI32s(0, a, b);
      const full = profilePure(arithEntry, { sources: [], input: bytes, maxFuel: 10000, maxTraceEvents: 0 });
      const u = full.fuel.used;
      for (const fuel of [...new Set([Math.max(0, u - 2), Math.max(0, u - 1), u, u + 1, 10000])]) {
        vectors.push({ name: `rem(${a},${b})`, bytes, fuel });
      }
    }

    // Negative constant divs & sub(0, x)
    const vals = [INT_MIN, INT_MIN + 1, -1000000, -11, -10, -7, -2, -1, 0, 1, 2, 7, 10, 1000000, INT_MAX];
    for (let k = 0; k <= 7; k++) {
      for (const x of vals) {
        vectors.push({ name: `negdiv(k=${k},x=${x})`, bytes: packI32s(1, x, k) });
      }
    }

    // imm8 cmp tightening & rangeCheck boundaries (with asymmetric fuel checks!)
    const cmpVals = [INT_MIN, -130, -129, -128, -127, -1, 0, 50, 100, 101, 127, 128, 129, 191, 192, INT_MAX];
    for (const x of cmpVals) {
      const bytes = packI32s(2, x, 0);
      const full = profilePure(arithEntry, { sources: [], input: bytes, maxFuel: 10000, maxTraceEvents: 0 });
      const u = full.fuel.used;
      for (const fuel of [...new Set([Math.max(0, u - 1), u, u + 1, 10000])]) {
        vectors.push({ name: `rng(${x})`, bytes, fuel });
      }
    }

    runNative(arithEntry, [], vectors, { profile: 'extended' });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('opt-v4 exhaustive edge-fuel parity across ALL 305 stdlib vectors + JSON + Parcel + individual pass ablation', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-optv4-edge-'));
  try {
    const runNative = makeRunner(cwd);

    // 1. Exhaustive edge-fuel cuts on ALL 305 vectors across csv, utf8, math
    for (const wlName of ['csv', 'utf8', 'math']) {
      const spec = WORKLOAD_SPECS[wlName];
      const vectors = [];
      for (const tc of spec.corpus) {
        const full = profilePure(spec.entry, { sources: spec.libs, input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
        const u = full.fuel.used;
        for (const fuel of [...new Set([0, Math.max(0, u - 1), u, Math.min(10000, u + 1), 10000, 10001])]) {
          vectors.push({ name: `${wlName}/${tc.name}`, bytes: tc.bytes, fuel });
        }
      }
      const { compiled, dis } = runNative(spec.entry, spec.libs, vectors, spec.profileOpts || {});
      // Verify static codegen gains on math (<= 3 idiv, >= 2 jump tables for dispatch & scaleFactor)
      if (wlName === 'math') {
        const idivs = dis.split('\n').filter(l => /\bidiv\b/.test(l)).length;
        const jtbls = dis.split('\n').filter(l => /\bjmp\s+rcx\b/.test(l)).length;
        assert(idivs <= 3, `math should have <= 3 idivs, got ${idivs}`);
        assert(jtbls >= 2, `math should have >= 2 jump tables (dispatch + scaleFactor), got ${jtbls}`);
        assert(compiled.text.length < 4500, `math .text should be compact (<4500B), got ${compiled.text.length}B`);
      }
    }

    // 2. JSON & Parcel full parity + edge-fuel
    const jsonVecs = [];
    for (const tc of JSON_CORPUS) {
      const full = profilePure(STREAMING_JSON_ENTRY, { sources: [STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
      const u = full.fuel.used;
      for (const fuel of [...new Set([0, Math.max(0, u - 1), u, 10000])]) {
        jsonVecs.push({ name: `json/${tc.name}`, bytes: tc.bytes, fuel });
      }
    }
    runNative(STREAMING_JSON_ENTRY, [STDLIB_JSON], jsonVecs);

    const parcelVecs = [];
    for (let i = 0; i < 32; i++) {
      parcelVecs.push({ name: 'parcel-' + i, bytes: Buffer.from([i & 3, (i * 29) & 255, (i * 71) & 255, (i * 113) & 255]) });
    }
    runNative(SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, parcelVecs);

    // 3. Individual v4 pass ablation parity verification (toggling each v4 pass opposite its default)
    const { DEFAULT_OPTS } = require('./linux-x64-opt-v3');
    const v4Flags = [
      'multiSroaOpt',
      'inlineSingleCallerRepeat',
      'remDynOpt',
      'divMagic',
      'cse',
      'fuelSink',
      'repeatCollapse',
      'loopOptV4',
      'jumpThread',
    ];
    for (const flag of v4Flags) {
      for (const wlName of ['csv', 'utf8', 'math']) {
        const spec = WORKLOAD_SPECS[wlName];
        const sample = spec.corpus.filter((_, idx) => idx % 5 === 0).map(tc => ({ name: `${flag}/${wlName}/${tc.name}`, bytes: tc.bytes }));
        runNative(spec.entry, spec.libs, sample, { ...(spec.profileOpts || {}), [flag]: !DEFAULT_OPTS[flag] });
      }
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('opt-v4 regression: isRem with const -1/0 preserves live edx across param-1, 5-field SROA loop, and divMagic:false', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-optv4-rem1-'));
  try {
    const runNative = makeRunner(cwd);
    const INT_MIN = -2147483648;
    const INT_MAX = 2147483647;

    // Repro 1: non-inlined function `boom(a, b)` where param 1 (`b`) lives in `edx`,
    // and body executes `rem(a, -1)` (fused into `div(isRem: true)` with const -1)
    // alongside a loop (so `boom` stays non-inlined and `b` stays in `edx`).
    // Also exercises `rem(a, 0)` and `rem(safe_pos, -1)` (`noDivOverflow: true`).
    const repro1 = `program input Bytes
${I32_DECODER}
fn rem(a:Int, b:Int)->Int { return sub(a, mul(div(a, b), b)) }
fn step(acc:Int, i:Int)->Int { return add(acc, 1) }
fn boom(a:Int, b:Int)->Int {
  return add(rem(a, -1), add(b, repeat(1, 0, step)))
}
fn boom_safe(a:Int, b:Int)->Int {
  return if lt(0, a) { add(rem(a, -1), add(b, repeat(1, 0, step))) } else { rem(a, 0) }
}
fn dispatch(mode:Int, a:Int, b:Int)->Int {
  return if eq(mode, 0) { boom(a, b) } else { boom_safe(a, b) }
}
return dispatch(i32le(0), i32le(4), i32le(8))`;

    const vecs1 = [];
    for (const [mode, a, b] of [
      [0, 17, 118],
      [0, 0, 999],
      [0, -1, -77],
      [0, INT_MAX, 42],
      [0, INT_MIN, 118], // must fault Overflow!
      [1, 55, 200],      // a > 0 -> noDivOverflow = true, b in edx preserved!
      [1, 0, 200],       // rem(0, 0) -> Division!
    ]) {
      const bytes = packI32s(mode, a, b);
      const full = profilePure(repro1, { sources: [], input: bytes, maxFuel: 10000, maxTraceEvents: 0 });
      const u = full.fuel.used;
      for (const fuel of [...new Set([Math.max(0, u - 2), Math.max(0, u - 1), u, u + 1, 10000])]) {
        vecs1.push({ name: `repro1(m=${mode},a=${a},b=${b})`, bytes, fuel });
      }
    }
    const r1Default = runNative(repro1, [], vecs1, { profile: 'extended' });
    assert.equal(r1Default.dis.split('\n').filter(l => /\bidiv\b/.test(l)).length, 0, 'rem(a, -1)/rem(a, 0) should emit 0 idiv');
    runNative(repro1, [], vecs1, { profile: 'extended', divMagic: false });
    runNative(repro1, [], vecs1, { profile: 'extended', remDynOpt: false });

    // Repro 2: 5-field SROA repeat loop where `s.f4` is allocated to `edx`
    // and the loop body calls `rem(s.f0, -1)`.
    const repro2 = `program input Bytes
struct S5(f0:Int, f1:Int, f2:Int, f3:Int, f4:Int)
${I32_DECODER}
fn rem(a:Int, b:Int)->Int { return sub(a, mul(div(a, b), b)) }
fn tick(s:S5, i:Int)->S5 {
  return S5(add(s.f0, 1), add(s.f1, rem(s.f0, -1)), add(s.f2, 2), add(s.f3, 3), add(s.f4, 5))
}
fn run(n:Int, a:Int, e:Int)->Int {
  return add(
    repeat(n, S5(a, 10, 20, 30, e), tick).f4,
    repeat(n, S5(a, 10, 20, 30, e), tick).f1
  )
}
return run(i32le(0), i32le(4), i32le(8))`;

    const vecs2 = [
      { name: 's5-n0', bytes: packI32s(0, 7, 100) },
      { name: 's5-n1', bytes: packI32s(1, 7, 100) },
      { name: 's5-n5', bytes: packI32s(5, -3, 1234) },
      { name: 's5-intmin', bytes: packI32s(2, INT_MIN, 1234) }, // tick 0 hits rem(INT_MIN, -1) -> Overflow!
    ];
    const r2Default = runNative(repro2, [], vecs2, { profile: 'extended' });
    assert.equal(r2Default.dis.split('\n').filter(l => /\bidiv\b/.test(l)).length, 0, '5-field loop with rem(s.f0, -1) should emit 0 idiv');
    runNative(repro2, [], vecs2, { profile: 'extended', divMagic: false });
    runNative(repro2, [], vecs2, { profile: 'extended', remDynOpt: false });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

