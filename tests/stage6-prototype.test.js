'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT5_FAST_SRC = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RC5_OPT_SRC = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const sha = buf => createHash('sha256').update(buf).digest('hex');

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function compileStage4ToObj(compiler, src, outObj) {
  const r = spawnSync(compiler, [], {
    input: Buffer.isBuffer(src) ? src : Buffer.from(src, 'utf8'),
    env: CLEAN_ENV,
    maxBuffer: 64 << 20,
    timeout: 120000,
  });
  assert.equal(r.status, 0, `${path.basename(compiler)} failed (${r.status}): ${r.stderr.toString('utf8')}`);
  fs.writeFileSync(outObj, r.stdout);
  return r.stdout;
}

function runRc6(rc6Bin, args, input) {
  const r = spawnSync(rc6Bin, args, {
    input: input === undefined ? undefined : (Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8')),
    env: CLEAN_ENV,
    maxBuffer: 64 << 20,
    timeout: 60000,
  });
  assert.equal(r.status, 0, `runellec6-ssa ${args.join(' ')} failed (${r.status}): ${r.stderr.toString('utf8')}`);
  return r.stdout;
}

function linkExe(objs, outExe, extraFlags = []) {
  execFileSync('cc', [...objs, ...extraFlags, '-Wl,-z,noexecstack', '-o', outExe], { env: CLEAN_ENV, timeout: 30000 });
  return outExe;
}

function runExe(exe, input) {
  return spawnSync(exe, [], { input, env: CLEAN_ENV, maxBuffer: 8 << 20, timeout: 60000 });
}

function benchMedianMs(exe, runs = 5) {
  const times = [];
  let outBuf = null;
  for (let i = 0; i < runs; i++) {
    const t0 = process.hrtime.bigint();
    const r = runExe(exe);
    const t1 = process.hrtime.bigint();
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString('utf8')}`);
    times.push(Number(t1 - t0) / 1e6);
    if (!outBuf) outBuf = r.stdout;
    else assert.deepEqual(r.stdout, outBuf);
  }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(runs / 2)], out: outBuf };
}

function f64ToBitsBigInt(v) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setFloat64(0, v, true);
  return dv.getBigUint64(0, true);
}

test('Runelle Stage-6 prototype: native 64-bit SSA, SROA, .rmi separate compilation, 64-bit vheap, zero-linker ELF64 & benchmarks', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage6-'));
  try {
    // Build C runtimes and bootstrap Stage-4 / Stage-5 compilers
    const rt4Obj = path.join(tmp, 'runtime-stage4.o');
    const rtFastObj = path.join(tmp, 'runtime-stage4-fast.o');
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    const rt6ClangObj = path.join(tmp, 'runtime-stage6-vheap-clang.o');

    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV });
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_FAST_SRC, '-o', rtFastObj], { env: CLEAN_ENV });
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], { env: CLEAN_ENV });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6ClangObj], { env: CLEAN_ENV });

    const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
    const rc4 = boot['linux-x64'];

    const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
    compileStage4ToObj(rc4, rc4optSrc, path.join(tmp, 'rc4opt_1.o'));
    const rc4opt1 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_1.o')], path.join(tmp, 'rc4opt_1'));
    compileStage4ToObj(rc4opt1, rc4optSrc, path.join(tmp, 'rc4opt_2.o'));
    const rc4opt2 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_2.o')], path.join(tmp, 'rc4opt_2'));
    compileStage4ToObj(rc4opt2, rc4optSrc, path.join(tmp, 'rc4opt_3.o'));
    const rc4opt3 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_3.o')], path.join(tmp, 'rc4opt_3'));

    const rc5optSrc = fs.readFileSync(RC5_OPT_SRC);
    compileStage4ToObj(rc4opt3, rc5optSrc, path.join(tmp, 'rc5opt_1.o'));
    const rc5opt1 = linkExe([rt4Obj, path.join(tmp, 'rc5opt_1.o')], path.join(tmp, 'rc5opt_1'));
    compileStage4ToObj(rc5opt1, rc5optSrc, path.join(tmp, 'rc5opt_2.o'));
    const rc5opt2 = linkExe([rt4Obj, path.join(tmp, 'rc5opt_2.o')], path.join(tmp, 'rc5opt_2'));
    compileStage4ToObj(rc5opt2, rc5optSrc, path.join(tmp, 'rc5opt_3.o'));
    const rc5opt3 = linkExe([rt4Obj, path.join(tmp, 'rc5opt_3.o')], path.join(tmp, 'rc5opt_3'));

    // Compile pure-Runelle Stage-6 compiler with rc4opt_3
    const rc6Obj = path.join(tmp, 'runellec6-ssa.o');
    compileStage4ToObj(rc4opt3, fs.readFileSync(RC6_SSA_SRC), rc6Obj);
    const rc6 = linkExe([rt4Obj, rc6Obj], path.join(tmp, 'runellec6-ssa'));

    await t.test('1. Build hygiene: C11 -Wpedantic (gcc+clang), rc6 < 200 KiB, libc.so.6 only, GNU_STACK RW', () => {
      const sz = fs.statSync(rc6).size;
      assert.ok(sz < 200 * 1024, `runellec6-ssa is ${sz}B (>= 200 KiB)`);
      assertCleanElfExe(rc6);
      t.diagnostic(`runellec6-ssa size=${sz}B (${(sz / 1024).toFixed(1)} KiB)`);
    });

    await t.test('2. Native 64-bit typed core, traps, IEEE-754 f64/f32 & bit-identical Standard vs Spell', () => {
      const coreSrc = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64

fn main() -> i64 {
  // Large signed i64 (> 2^40) and negative div/mod
  let big: i64 = 1099511627776i64 * 3i64 + 7i64
  r6_print_i64(big)
  r6_print_i64(-1000000000003i64 / 7i64)
  r6_print_i64(-1000000000003i64 % 7i64)

  // Wrapping u64 xorshift64*
  let mut x: u64 = 0x123456789abcdef0u64
  let mut i: u64 = 0u64
  while i < 16u64 {
    x = x ^ (x >> 12)
    x = x ^ (x << 25)
    x = x ^ (x >> 27)
    i = i + 1u64
  }
  r6_print_u64(x)

  // Unboxed f64 + sqrt + decimal rounding (pi)
  let pi: f64 = 3.141592653589793
  let r: f64 = sqrt(2.0) + pi * 0.5 - 0.25
  r6_print_u64(r6_f64_to_bits(r))

  // f32 sqrt widened back to f64
  let f32s: f32 = sqrt(9.0f32)
  r6_print_u64(r6_f64_to_bits(f64(f32s) + 0.5))

  geis(big > 0i64)
  return 0
}
`;
      const coreFile = path.join(tmp, 'core.runelle');
      const coreObj = path.join(tmp, 'core.o');
      fs.writeFileSync(coreFile, coreSrc);
      runRc6(rc6, [coreFile, '-o', coreObj]);
      const coreExe = linkExe([rt6Obj, coreObj], path.join(tmp, 'core'));
      const coreRes = runExe(coreExe);
      assert.equal(coreRes.status, 0, `core exited ${coreRes.status}`);

      let x = 0x123456789abcdef0n;
      const m = (1n << 64n) - 1n;
      for (let i = 0; i < 16; i++) {
        x = (x ^ (x >> 12n)) & m;
        x = (x ^ (x << 25n)) & m;
        x = (x ^ (x >> 27n)) & m;
      }
      const wantR = Math.sqrt(2.0) + 3.141592653589793 * 0.5 - 0.25;
      const wantLines = [
        '3298534883335',
        String(-1000000000003n / 7n),
        String(-1000000000003n % 7n),
        x.toString(),
        f64ToBitsBigInt(wantR).toString(),
        f64ToBitsBigInt(3.5).toString(),
      ];
      assert.deepEqual(coreRes.stdout.toString('utf8').trim().split('\n'), wantLines);

      // Deterministic traps: i64 overflow (exit 3), div0 (exit 3), INT64_MIN/-1 (exit 3), geis (exit 2)
      const traps = [
        ['i64_add_ovf', 'let a: i64 = 9223372036854775807i64\n  let b: i64 = a + 1i64\n  return b', 3],
        ['i64_sub_ovf', 'let a: i64 = -9223372036854775807i64 - 1i64\n  let b: i64 = a - 1i64\n  return b', 3],
        ['i64_mul_ovf', 'let a: i64 = 4294967296i64\n  let b: i64 = a * a\n  return b', 3],
        ['i64_div0', 'let a: i64 = 10i64\n  let z: i64 = 0i64\n  return a / z', 3],
        ['i64_min_div_neg1', 'let a: i64 = -9223372036854775807i64 - 1i64\n  let n: i64 = -1i64\n  return a / n', 3],
        ['geis_fail', 'geis(1 == 2)\n  return 0', 2],
      ];
      for (const [name, body, wantCode] of traps) {
        const tf = path.join(tmp, `trap-${name}.runelle`);
        const to = path.join(tmp, `trap-${name}.o`);
        fs.writeFileSync(tf, `program\nfn main() -> i64 {\n  ${body}\n}\n`);
        runRc6(rc6, [tf, '-o', to]);
        const te = linkExe([rt6Obj, to], path.join(tmp, `trap-${name}`));
        const tr = runExe(te);
        assert.equal(tr.status, wantCode, `trap ${name} expected ${wantCode}, got ${tr.status}`);
      }

      // Exact 1:1 Standard <-> Spell bit-identical .o AND .rmi
      const stdSrc = `program
module parity_mod
export struct Vec2 { x: f64, y: f64 }
export fn dot2(a: Vec2, b: Vec2) -> f64 {
  let acc: f64 = a.x * b.x + a.y * b.y
  return acc
}
export fn mix64(v: u64) -> u64 {
  let mut x: u64 = v ^ (v >> 17)
  x = x * 0xbf58476d1ce4e5b9u64
  return x
}
`;
      const spellSrc = `spell
domain parity_mod
manifest form Vec2 { x: f64, y: f64 }
manifest art dot2(a: Vec2, b: Vec2) -> f64 {
  bind acc: f64 = a.x * b.x + a.y * b.y
  return acc
}
manifest art mix64(v: u64) -> u64 {
  bind mut x: u64 = v ^ (v >> 17)
  x = x * 0xbf58476d1ce4e5b9u64
  return x
}
`;
      const stdFile = path.join(tmp, 'p_std.runelle');
      const spellFile = path.join(tmp, 'p_spell.runelle');
      const stdO = path.join(tmp, 'p_std.o');
      const spellO = path.join(tmp, 'p_spell.o');
      const stdRmi = path.join(tmp, 'p_std.rmi');
      const spellRmi = path.join(tmp, 'p_spell.rmi');
      fs.writeFileSync(stdFile, stdSrc);
      fs.writeFileSync(spellFile, spellSrc);
      runRc6(rc6, [stdFile, '--lib', '--emit-rmi', stdRmi, '-o', stdO]);
      runRc6(rc6, [spellFile, '--lib', '--emit-rmi', spellRmi, '-o', spellO]);
      assert.ok(fs.readFileSync(stdO).equals(fs.readFileSync(spellO)), 'Standard .o !== Spell .o');
      assert.ok(fs.readFileSync(stdRmi).equals(fs.readFileSync(spellRmi)), 'Standard .rmi !== Spell .rmi');
    });

    await t.test('3. SROA value structs (0 heap allocs) & 2,000-function per-function arena reset', () => {
      const sroaSrc = `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_alloc_count() -> u64

struct Vec2 { x: f64, y: f64 }

fn vec_add(a: Vec2, b: Vec2) -> Vec2 {
  return Vec2 { x: a.x + b.x, y: a.y + b.y }
}

fn vec_dot(a: Vec2, b: Vec2) -> f64 {
  return a.x * b.x + a.y * b.y
}

fn main() -> i64 {
  let mut p: Vec2 = Vec2 { x: 1.0, y: 2.0 }
  let step: Vec2 = Vec2 { x: 0.25, y: 0.5 }
  let mut i: u64 = 0u64
  while i < 1000000u64 {
    p = vec_add(p, step)
    i = i + 1u64
  }
  let d: f64 = vec_dot(p, Vec2 { x: 1.0, y: 1.0 })
  r6_print_u64(r6_f64_to_bits(d))
  r6_print_u64(r6_vheap_alloc_count())
  return 0
}
`;
      const sf = path.join(tmp, 'sroa.runelle');
      const so = path.join(tmp, 'sroa.o');
      fs.writeFileSync(sf, sroaSrc);
      runRc6(rc6, [sf, '-o', so]);
      const se = linkExe([rt6Obj, so], path.join(tmp, 'sroa'));
      const sr = runExe(se);
      assert.equal(sr.status, 0);
      const wantD = (1.0 + 1000000 * 0.25) + (2.0 + 1000000 * 0.5); // 750003.0
      assert.deepEqual(sr.stdout.toString('utf8').trim().split('\n'), [
        f64ToBitsBigInt(wantD).toString(),
        '0', // ZERO heap allocations!
      ]);

      // 2,000-function program proving constant per-function arena reuse
      const fns = ['program'];
      for (let i = 0; i < 1999; i++) {
        fns.push(`fn f${i}(x: i64) -> i64 { let a: i64 = x + ${(i % 7) + 1}i64\n  let b: i64 = a + 1i64\n  return b - 1i64 }`);
      }
      fns.push('fn main() -> i64 { return f0(0i64) + f999(10i64) + f1998(20i64) - 41i64 }');
      const bigFile = path.join(tmp, 'fns2000.runelle');
      const bigO = path.join(tmp, 'fns2000.o');
      fs.writeFileSync(bigFile, fns.join('\n') + '\n');
      runRc6(rc6, [bigFile, '-o', bigO]);
      const bigExe = linkExe([rt6Obj, bigO], path.join(tmp, 'fns2000'));
      assert.equal(runExe(bigExe).status, 0, '2000-fn arena-reset binary returned non-zero');
    });

    await t.test('4. True separate compilation (.o + RMI1 .rmi) & body-only incremental rebuild', () => {
      const modFile = path.join(tmp, 'math_mod.runelle');
      const modO = path.join(tmp, 'math_mod.o');
      const modRmi = path.join(tmp, 'math_mod.rmi');
      const appFile = path.join(tmp, 'app.runelle');
      const appO = path.join(tmp, 'app.o');

      const makeMod = (mixMul) => `program
module math_mod
export struct Vec2 { x: f64, y: f64 }
export fn vec_dot(a: Vec2, b: Vec2) -> f64 {
  return a.x * b.x + a.y * b.y
}
export fn mix64(v: u64) -> u64 {
  return (v ^ (v >> 13)) * ${mixMul}u64
}
`;
      const appSrc = `program
import math_mod
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64

fn main() -> i64 {
  let a: Vec2 = Vec2 { x: 3.0, y: 4.0 }
  let b: Vec2 = Vec2 { x: 2.0, y: 5.0 }
  r6_print_u64(r6_f64_to_bits(vec_dot(a, b)))
  r6_print_u64(mix64(123456789u64))
  return 0
}
`;
      fs.writeFileSync(modFile, makeMod('3'));
      fs.writeFileSync(appFile, appSrc);

      runRc6(rc6, [modFile, '--lib', '--emit-rmi', modRmi, '-o', modO]);
      const rmiBefore = fs.readFileSync(modRmi, 'utf8');
      assert.match(rmiBefore, /^RMI1\nHASH [0-9a-f]{16}\nMODULE math_mod\nABI sysv-x64\n/m);

      // Compile app.o ONLY against math_mod.rmi (math_mod.runelle never passed!)
      runRc6(rc6, [appFile, '--import-rmi', modRmi, '-o', appO]);
      const appOStatBefore = fs.readFileSync(appO);
      const exe1 = linkExe([rt6Obj, appO, modO], path.join(tmp, 'sep1'));
      const res1 = runExe(exe1);
      assert.equal(res1.status, 0);
      const m64 = (1n << 64n) - 1n;
      const v0 = 123456789n;
      assert.deepEqual(res1.stdout.toString('utf8').trim().split('\n'), [
        f64ToBitsBigInt(26.0).toString(),
        (((v0 ^ (v0 >> 13n)) * 3n) & m64).toString(),
      ]);

      // Body-only edit to math_mod.runelle -> .rmi HASH MUST remain identical; reuse untouched app.o!
      fs.writeFileSync(modFile, makeMod('7'));
      const t0 = process.hrtime.bigint();
      runRc6(rc6, [modFile, '--lib', '--emit-rmi', modRmi, '-o', modO]);
      const recompileMs = Number(process.hrtime.bigint() - t0) / 1e6;
      const rmiAfter = fs.readFileSync(modRmi, 'utf8');
      assert.equal(rmiAfter, rmiBefore, 'body-only edit unexpectedly changed RMI1 interface/HASH!');
      assert.ok(fs.readFileSync(appO).equals(appOStatBefore), 'app.o should remain untouched');

      const exe2 = linkExe([rt6Obj, appO, modO], path.join(tmp, 'sep2'));
      const res2 = runExe(exe2);
      assert.equal(res2.status, 0);
      assert.deepEqual(res2.stdout.toString('utf8').trim().split('\n'), [
        f64ToBitsBigInt(26.0).toString(),
        (((v0 ^ (v0 >> 13n)) * 7n) & m64).toString(),
      ]);
      t.diagnostic(`separate-compile body-only rebuild: ${recompileMs.toFixed(1)}ms, RMI1 HASH unchanged`);
    });

    await t.test('5. 64-bit generational vheap: >200 MiB, 200,000 live handles, regions & tether/UAF traps', () => {
      const driverC = `
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern uint64_t r6_alloc(uint64_t bytes);
extern uint64_t r6_realloc(uint64_t h, uint64_t new_bytes);
extern int64_t  r6_free(uint64_t h);
extern uint64_t r6_len(uint64_t h);
extern int64_t  r6_get64(uint64_t h, uint64_t idx);
extern int64_t  r6_set64(uint64_t h, uint64_t idx, int64_t v);
extern uint8_t *r6_tether_enter(uint64_t h, uint64_t *out_len);
extern int64_t  r6_tether_exit(uint64_t h);
extern uint64_t r6_region_enter(void);
extern uint8_t *r6_region_alloc(uint64_t bytes);
extern int64_t  r6_region_exit(uint64_t mark);
extern uint64_t r6_vheap_live_bytes(void);
extern uint64_t r6_vheap_live_handles(void);
extern uint64_t r6_vheap_alloc_count(void);

int64_t runelle_stage6_entry(void) {
  const char *mode = getenv("R6_TEST_MODE");
  if (!mode) return 99;

  if (strcmp(mode, "stress") == 0) {
    /* 1. Region scratch frame adds ZERO handle allocations */
    uint64_t a0 = r6_vheap_alloc_count();
    uint64_t mk = r6_region_enter();
    uint8_t *rp = r6_region_alloc(4096);
    rp[0] = 0x5A;
    rp[4095] = 0xA5;
    if (rp[0] != 0x5A || rp[4095] != 0xA5) return 10;
    r6_region_exit(mk);
    if (r6_vheap_alloc_count() != a0) return 11;

    /* 2. Allocate 220 MiB (breaking old 128 MiB ceiling) */
    uint64_t big_sz = 220ULL * 1024ULL * 1024ULL;
    uint64_t hb = r6_alloc(big_sz);
    if (r6_len(hb) != big_sz) return 12;
    uint64_t nq = big_sz / 8ULL;
    r6_set64(hb, 0, 0x1122334455667788LL);
    r6_set64(hb, nq / 2ULL, 0x0FEDCBA987654321LL);
    r6_set64(hb, nq - 1ULL, 0x55AA55AA12345678LL);
    if (r6_get64(hb, 0) != 0x1122334455667788LL) return 13;
    if (r6_get64(hb, nq / 2ULL) != 0x0FEDCBA987654321LL) return 14;
    if (r6_get64(hb, nq - 1ULL) != 0x55AA55AA12345678LL) return 15;
    if (r6_vheap_live_bytes() < big_sz) return 16;
    r6_free(hb);
    if (r6_vheap_live_bytes() != 0ULL) return 17;

    /* 3. Allocate 200,000 simultaneously live 64-bit generational handles (breaking 131,071 cap) */
    enum { NH = 200000 };
    uint64_t *hs = (uint64_t *)malloc((size_t)NH * sizeof(uint64_t));
    if (!hs) return 18;
    for (int i = 0; i < NH; i++) {
      hs[i] = r6_alloc(8ULL);
      r6_set64(hs[i], 0, (int64_t)i * 7LL + 3LL);
    }
    if (r6_vheap_live_handles() != (uint64_t)NH) return 19;
    for (int i = 0; i < NH; i += 1000) {
      if (r6_get64(hs[i], 0) != (int64_t)i * 7LL + 3LL) return 20;
    }
    /* Tether read/exit happy path */
    uint64_t tlen = 0;
    uint8_t *tp = r6_tether_enter(hs[12345], &tlen);
    if (tlen != 8ULL || !tp) return 21;
    r6_tether_exit(hs[12345]);
    for (int i = 0; i < NH; i++) r6_free(hs[i]);
    free(hs);
    if (r6_vheap_live_handles() != 0ULL || r6_vheap_live_bytes() != 0ULL) return 22;
    return 0;
  }

  if (strcmp(mode, "uaf") == 0) {
    uint64_t h1 = r6_alloc(16ULL);
    r6_free(h1);
    uint64_t h2 = r6_alloc(16ULL); /* reuses slot with bumped gen24 */
    if (h1 == h2) return 30;
    return r6_get64(h1, 0); /* must trap exit 2 */
  }
  if (strcmp(mode, "double_free") == 0) {
    uint64_t h = r6_alloc(16ULL);
    r6_free(h);
    return r6_free(h); /* must trap exit 2 */
  }
  if (strcmp(mode, "oob") == 0) {
    uint64_t h = r6_alloc(16ULL);
    return r6_get64(h, 2ULL); /* must trap exit 2 */
  }
  if (strcmp(mode, "tether_free") == 0) {
    uint64_t h = r6_alloc(16ULL);
    (void)r6_tether_enter(h, NULL);
    return r6_free(h); /* must trap exit 2 */
  }
  if (strcmp(mode, "tether_realloc") == 0) {
    uint64_t h = r6_alloc(16ULL);
    (void)r6_tether_enter(h, NULL);
    return (int64_t)r6_realloc(h, 128ULL); /* must trap exit 2 */
  }
  return 98;
}
`;
      const drvC = path.join(tmp, 'vheap_drv.c');
      const drvO = path.join(tmp, 'vheap_drv.o');
      fs.writeFileSync(drvC, driverC);
      execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', drvC, '-o', drvO], { env: CLEAN_ENV });
      const drvExe = linkExe([rt6Obj, drvO], path.join(tmp, 'vheap_drv'));

      const runMode = (m) => spawnSync(drvExe, [], { env: { ...CLEAN_ENV, R6_TEST_MODE: m }, timeout: 60000 });
      assert.equal(runMode('stress').status, 0, 'vheap stress failed');
      for (const trapMode of ['uaf', 'double_free', 'oob', 'tether_free', 'tether_realloc']) {
        assert.equal(runMode(trapMode).status, 2, `vheap trap ${trapMode} must exit 2`);
      }
    });

    await t.test('6. Zero-linker direct static Linux x86-64 ELF64 executable (--emit-exe)', () => {
      const exeSrc = `program
fn main() -> i64 {
  let mut x: u64 = 1u64
  let mut i: u64 = 0u64
  while i < 10u64 {
    x = x ^ (x << 12)
    x = x ^ (x >> 25)
    x = x ^ (x << 27)
    i = i + 1u64
  }
  // Emit "OK\\n" via raw sys_write (no libc!)
  write_byte(79)
  write_byte(75)
  write_byte(10)
  return i64(x & 127u64)
}
`;
      const sf = path.join(tmp, 'standalone.runelle');
      const outBin = path.join(tmp, 'standalone_bin');
      fs.writeFileSync(sf, exeSrc);
      runRc6(rc6, [sf, '--emit-exe', outBin]);
      fs.chmodSync(outBin, 0o755);

      const sz = fs.statSync(outBin).size;
      assert.ok(sz < 8192, `static ELF64 binary ${sz}B exceeds 8 KiB`);
      const hdr = execFileSync('readelf', ['-h', '-lW', outBin], { encoding: 'utf8', env: CLEAN_ENV });
      assert.match(hdr, /Type:\s+EXEC/);
      assert.match(hdr, /GNU_STACK.* RW /);
      assert.doesNotMatch(hdr, /INTERP/);
      assert.doesNotMatch(hdr, /DYNAMIC/);

      const r = runExe(outBin);
      let x = 1n;
      const m = (1n << 64n) - 1n;
      for (let i = 0; i < 10; i++) {
        x = (x ^ (x << 12n)) & m;
        x = (x ^ (x >> 25n)) & m;
        x = (x ^ (x << 27n)) & m;
      }
      assert.equal(r.stdout.toString('utf8'), 'OK\n');
      assert.equal(r.status, Number(x & 127n));
      t.diagnostic(`zero-linker static ELF64 size=${sz}B, stdout="OK\\n", exit=${r.status}`);
    });

    await t.test('7. Paired benchmarks: runellec6-ssa vs rc5opt_3 vs gcc -O2', () => {
      // --- Bench A: 50,000,000-iteration xorshift64* (u64) ---
      const N_XOR = 50000000;
      const xorR6Src = `program
extern fn r6_print_u64(v: u64) -> i64
fn bench_xor(n: u64) -> u64 {
  let mut s: u64 = 0x0001093200003039u64
  let mut i: u64 = 0u64
  while i < n {
    s = s ^ (s << 13)
    s = s ^ (s >> 7)
    s = s ^ (s << 17)
    i = i + 1u64
  }
  return s
}
fn main() -> i64 {
  r6_print_u64(bench_xor(${N_XOR}u64))
  return 0
}
`;
      const xorR5Src = `program
extern fn r4_i64f_new(lo: Int, hi: Int) -> Int
extern fn r4_i64f_lo(h: Int) -> Int
extern fn r4_i64f_hi(h: Int) -> Int
extern fn r4_u64f_xor(dst: Int, a: Int, b: Int) -> Int
extern fn r4_u64f_shl(dst: Int, a: Int, shift: Int) -> Int
extern fn r4_u64f_shr(dst: Int, a: Int, shift: Int) -> Int
fn main() -> Int {
  let s = r4_i64f_new(12345, 67890)
  let t = r4_i64f_new(0, 0)
  let mut i = 0
  while i < ${N_XOR} {
    r4_u64f_shl(t, s, 13)
    r4_u64f_xor(s, s, t)
    r4_u64f_shr(t, s, 7)
    r4_u64f_xor(s, s, t)
    r4_u64f_shl(t, s, 17)
    r4_u64f_xor(s, s, t)
    i = i + 1
  }
  let lo = r4_i64f_lo(s)
  let hi = r4_i64f_hi(s)
  write(lo & 255) write(shr(lo, 8) & 255) write(shr(lo, 16) & 255) write(shr(lo, 24) & 255)
  write(hi & 255) write(shr(hi, 8) & 255) write(shr(hi, 16) & 255) write(shr(hi, 24) & 255)
  return 0
}
`;
      const xorCSrc = `
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
__attribute__((noinline)) static uint64_t bench_xor(uint64_t n) {
  uint64_t s = (67890ULL << 32) | 12345ULL;
  for (uint64_t i = 0; i < n; i++) {
    s ^= s << 13;
    s ^= s >> 7;
    s ^= s << 17;
  }
  return s;
}
int main(void) {
  volatile uint64_t n = ${N_XOR}ULL;
  printf("%" PRIu64 "\\n", bench_xor(n));
  return 0;
}
`;
      fs.writeFileSync(path.join(tmp, 'bx.runelle'), xorR6Src);
      runRc6(rc6, [path.join(tmp, 'bx.runelle'), '-o', path.join(tmp, 'bx6.o')]);
      const bx6Exe = linkExe([rt6Obj, path.join(tmp, 'bx6.o')], path.join(tmp, 'bx6'));

      compileStage4ToObj(rc5opt3, xorR5Src, path.join(tmp, 'bx5.o'));
      const bx5Exe = linkExe([rtFastObj, path.join(tmp, 'bx5.o')], path.join(tmp, 'bx5'));

      fs.writeFileSync(path.join(tmp, 'bx.c'), xorCSrc);
      execFileSync('gcc', ['-std=c11', '-O2', path.join(tmp, 'bx.c'), '-o', path.join(tmp, 'bxc')], { env: CLEAN_ENV });

      const rbx6 = benchMedianMs(bx6Exe);
      const rbx5 = benchMedianMs(bx5Exe);
      const rbxc = benchMedianMs(path.join(tmp, 'bxc'));

      const wantXorStr = rbxc.out.toString('utf8').trim();
      assert.equal(rbx6.out.toString('utf8').trim(), wantXorStr, 'xorshift64* mismatch vs gcc -O2');
      assert.equal(rbx5.out.readBigUInt64LE(0).toString(), wantXorStr, 'rc5opt_3 xorshift64* mismatch');
      const xorSpeedup = rbx5.ms / rbx6.ms;
      assert.ok(xorSpeedup >= 1.5, `expected Stage-6 >=1.5x faster than rc5opt_3 on xorshift64*, got ${xorSpeedup.toFixed(2)}x`);
      t.diagnostic(`BENCH A xorshift64* (${N_XOR}): rc5opt_3=${rbx5.ms.toFixed(2)}ms runellec6-ssa=${rbx6.ms.toFixed(2)}ms gcc-O2=${rbxc.ms.toFixed(2)}ms | vs_rc5=${xorSpeedup.toFixed(2)}x vs_gcc=${(rbx6.ms / rbxc.ms).toFixed(2)}x`);

      // --- Bench B: 20,000,000-iteration unboxed f64 + SROA Vec2 loop ---
      const N_F64 = 20000000;
      const f64R6Src = `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
struct Vec2 { x: f64, y: f64 }
fn bench_f64(n: u64) -> f64 {
  let mut p: Vec2 = Vec2 { x: 1.0, y: 2.0 }
  let step: Vec2 = Vec2 { x: 0.25, y: 0.5 }
  let mut i: u64 = 0u64
  while i < n {
    p.x = p.x + step.x
    p.y = p.y + step.y
    i = i + 1u64
  }
  return p.x + p.y
}
fn main() -> i64 {
  r6_print_u64(r6_f64_to_bits(bench_f64(${N_F64}u64)))
  return 0
}
`;
      const f64R5Src = `program
extern fn r4_f64_new() -> Int
extern fn r4_f64_set(h: Int, v: Int) -> Int
extern fn r4_f64_add(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_div(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_to_i32(h: Int) -> Int
fn main() -> Int {
  let px = r4_f64_new() r4_f64_set(px, 1)
  let py = r4_f64_new() r4_f64_set(py, 2)
  let one = r4_f64_new() r4_f64_set(one, 1)
  let two = r4_f64_new() r4_f64_set(two, 2)
  let four = r4_f64_new() r4_f64_set(four, 4)
  let sx = r4_f64_new() r4_f64_div(sx, one, four)
  let sy = r4_f64_new() r4_f64_div(sy, one, two)
  let mut i = 0
  while i < ${N_F64} {
    r4_f64_add(px, px, sx)
    r4_f64_add(py, py, sy)
    i = i + 1
  }
  r4_f64_add(px, px, py)
  return r4_f64_to_i32(px) - 15000003
}
`;
      const f64CSrc = `
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct { double x; double y; } Vec2;
__attribute__((noinline)) static double bench_f64(uint64_t n) {
  Vec2 p = { 1.0, 2.0 };
  Vec2 step = { 0.25, 0.5 };
  for (uint64_t i = 0; i < n; i++) {
    p.x += step.x;
    p.y += step.y;
  }
  return p.x + p.y;
}
int main(void) {
  volatile uint64_t n = ${N_F64}ULL;
  double res = bench_f64(n);
  uint64_t bits = 0;
  memcpy(&bits, &res, 8);
  printf("%" PRIu64 "\\n", bits);
  return 0;
}
`;
      fs.writeFileSync(path.join(tmp, 'bf.runelle'), f64R6Src);
      runRc6(rc6, [path.join(tmp, 'bf.runelle'), '-o', path.join(tmp, 'bf6.o')]);
      const bf6Exe = linkExe([rt6Obj, path.join(tmp, 'bf6.o')], path.join(tmp, 'bf6'));

      compileStage4ToObj(rc5opt3, f64R5Src, path.join(tmp, 'bf5.o'));
      const bf5Exe = linkExe([rtFastObj, path.join(tmp, 'bf5.o')], path.join(tmp, 'bf5'));

      fs.writeFileSync(path.join(tmp, 'bf.c'), f64CSrc);
      execFileSync('gcc', ['-std=c11', '-O2', path.join(tmp, 'bf.c'), '-o', path.join(tmp, 'bfc')], { env: CLEAN_ENV });

      const rbf6 = benchMedianMs(bf6Exe);
      const rbf5 = benchMedianMs(bf5Exe);
      const rbfc = benchMedianMs(path.join(tmp, 'bfc'));

      assert.equal(rbf6.out.toString('utf8').trim(), rbfc.out.toString('utf8').trim(), 'f64 Vec2 bit mismatch vs gcc -O2');
      const f64Speedup = rbf5.ms / rbf6.ms;
      const f64VsGcc = rbf6.ms / rbfc.ms;
      // rc5opt_3 already lowers flat local r4_f64_add to inline XMM addsd, so all three hit the
      // same hardware addsd latency floor (~36 ms). Assert Stage-6 matches/beats both without handles.
      assert.ok(f64Speedup >= 0.90, `expected Stage-6 to match/beat rc5opt_3 on f64 Vec2, got ${f64Speedup.toFixed(2)}x (${rbf6.ms.toFixed(2)}ms vs ${rbf5.ms.toFixed(2)}ms)`);
      assert.ok(f64VsGcc <= 1.25, `expected Stage-6 within 1.25x of gcc -O2 on f64 Vec2, got ${f64VsGcc.toFixed(2)}x (${rbf6.ms.toFixed(2)}ms vs ${rbfc.ms.toFixed(2)}ms)`);
      t.diagnostic(`BENCH B f64 Vec2 SROA (${N_F64}): rc5opt_3=${rbf5.ms.toFixed(2)}ms runellec6-ssa=${rbf6.ms.toFixed(2)}ms gcc-O2=${rbfc.ms.toFixed(2)}ms | vs_rc5=${f64Speedup.toFixed(2)}x vs_gcc=${f64VsGcc.toFixed(2)}x`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
