'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const RT_GUI_C = path.join(STAGE4_DIR, 'runtime-stage4-gui.c');
const BINDGEN_SRC = path.join(STAGE4_DIR, 'runelle-bindgen.runelle');
const OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const GUI_VERIFY_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-gui-cross-verify.js');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
const { EXPECTED_EXPORTS, ALLOWED_R4_IMPORTS } = require(GUI_VERIFY_JS);

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C', RUNELLE_HEADLESS: '1' };

function runBounded(exe, args = [], opts = {}) {
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=15', '--', exe, ...args,
  ], {
    cwd: opts.cwd,
    env: opts.env || CLEAN_ENV,
    input: opts.input,
    maxBuffer: 32 << 20,
    timeout: 25000,
  });
  if (r.error) throw r.error;
  return r;
}

function assertCleanElf(exePath) {
  const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exePath} must have GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `expected NEEDED [libc.so.6] only in ${exePath}, got ${JSON.stringify(needed)}`);
}

test('Stage-4 GUI/Audio runtime: strict C11, 21 exports, libc-only, 320x240 hash/PPM/WAV, traps & 4-target bundles', { skip: SKIP, timeout: 180000 }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-gui-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Strict C11 compile under both gcc and clang + exact 21 exports & allowed r4_* imports.
  for (const cc of ['gcc', 'clang']) {
    const obj = path.join(tmpDir, `rt-gui-${cc}.o`);
    execFileSync(cc, [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
      '-Wshadow', '-Wconversion', '-Wsign-conversion', '-Wstrict-prototypes', '-Wpedantic',
      '-c', RT_GUI_C, '-o', obj,
    ], { env: CLEAN_ENV, timeout: 20000 });
    const defOut = execFileSync('nm', ['--defined-only', '-g', obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
    const exported = defOut
      .split('\n')
      .map(l => l.trim().split(/\s+/))
      .filter(p => p.length >= 3 && (p[1] === 'T' || p[1] === 'D' || p[1] === 'B' || p[1] === 'R'))
      .map(p => p[2])
      .sort();
    assert.deepEqual(exported, EXPECTED_EXPORTS, `${cc}: exported symbol set mismatch`);

    const undefOut = execFileSync('nm', ['-u', obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
    const r4Imports = undefOut
      .split('\n')
      .map(l => l.trim().split(/\s+/).pop() || '')
      .filter(s => s.startsWith('r4_') || s.startsWith('runelle_'));
    for (const sym of r4Imports) {
      assert.ok(ALLOWED_R4_IMPORTS.has(sym), `${cc}: unexpected r4 import: ${sym}`);
    }
  }

  // 2. Direct linux-x64 verification (320x240 render, exact hash, PPM/WAV, 10 exit-2 traps).
  const directJson = path.join(tmpDir, 'direct.json');
  execFileSync(process.execPath, [GUI_VERIFY_JS, '--target', 'linux-x64', '--json', '--out', directJson], {
    stdio: 'pipe', timeout: 60000,
  });
  const direct = JSON.parse(fs.readFileSync(directJson, 'utf8'));
  assert.equal(direct.workloads.length, 11);
  assert.equal(typeof direct.frameHash, 'number');
  assert.deepEqual(direct.extraCompilersChecked, ['gcc', 'clang']);

  // 3. Emit cross-OS bundle for all 4 targets and verify linux-x64 natively + others compile-only.
  const bundleDir = path.join(tmpDir, 'bundle');
  execFileSync(process.execPath, [GUI_VERIFY_JS, '--emit-bundle', bundleDir], {
    stdio: 'pipe', timeout: 120000,
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.targets).sort(), ['arm64-elf', 'arm64-macho', 'linux-x64', 'win64-coff']);

  const verifyJson = path.join(tmpDir, 'verify-linux.json');
  execFileSync(process.execPath, [GUI_VERIFY_JS, '--verify-bundle', bundleDir, '--target', 'linux-x64', '--json', '--out', verifyJson], {
    stdio: 'pipe', timeout: 60000,
  });
  const verified = JSON.parse(fs.readFileSync(verifyJson, 'utf8'));
  assert.equal(verified.frameHash, direct.frameHash, 'bundle linux-x64 frameHash must match direct run');
  assert.equal(verified.workloads.length, 11);

  for (const target of ['win64-coff', 'arm64-macho', 'arm64-elf']) {
    const out = execFileSync(process.execPath, [GUI_VERIFY_JS, '--verify-bundle', bundleDir, '--target', target, '--compile-only'], {
      encoding: 'utf8', timeout: 30000,
    });
    assert.match(out, /STAGE4-GUI-CROSS-VERIFY PASS: mode=verify-bundle-compile-only/);
  }
});

test('runelle-bindgen: pure Stage-4 rc4_3/rc4opt_2 parity, Standard+Spell bindings, safe C shim & live C<->Runelle calls + traps', { skip: SKIP, timeout: 180000 }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-bindgen-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Bootstrap rc4_3 and rc4opt_2, then compile runelle-bindgen natively with both.
  bootstrapStage4Compilers(tmpDir, ['linux-x64']);
  const rc4_3 = path.join(tmpDir, 'rc4', 'rc4_3');
  const rt4Obj = path.join(tmpDir, 'rc4', 'runtime-stage4.o');

  const optSrc = fs.readFileSync(OPT_SRC);
  const opt1Res = runBounded(rc4_3, [], { input: optSrc });
  assert.equal(opt1Res.status, 0, 'rc4opt_1 compile failed');
  const opt1Obj = path.join(tmpDir, 'rc4opt_1.o');
  const opt1Exe = path.join(tmpDir, 'rc4opt_1');
  fs.writeFileSync(opt1Obj, opt1Res.stdout);
  execFileSync('cc', [rt4Obj, opt1Obj, '-Wl,-z,noexecstack', '-o', opt1Exe], { env: CLEAN_ENV, timeout: 20000 });

  const opt2Res = runBounded(opt1Exe, [], { input: optSrc });
  assert.equal(opt2Res.status, 0, 'rc4opt_2 compile failed');
  const opt2Obj = path.join(tmpDir, 'rc4opt_2.o');
  const opt2Exe = path.join(tmpDir, 'rc4opt_2');
  fs.writeFileSync(opt2Obj, opt2Res.stdout);
  execFileSync('cc', [rt4Obj, opt2Obj, '-Wl,-z,noexecstack', '-o', opt2Exe], { env: CLEAN_ENV, timeout: 20000 });

  const bgSrc = fs.readFileSync(BINDGEN_SRC);
  const bgExes = {};
  for (const [name, comp] of [['rc4_3', rc4_3], ['rc4opt_2', opt2Exe]]) {
    const res = runBounded(comp, [], { input: bgSrc });
    assert.equal(res.status, 0, `runelle-bindgen failed to compile with ${name}`);
    const obj = path.join(tmpDir, `runelle-bindgen-${name}.o`);
    const exe = path.join(tmpDir, `runelle-bindgen-${name}`);
    fs.writeFileSync(obj, res.stdout);
    execFileSync('cc', [rt4Obj, obj, '-Wl,-z,noexecstack', '-o', exe], { env: CLEAN_ENV, timeout: 20000 });
    assertCleanElf(exe);
    bgExes[name] = exe;
  }

  // 2. Write a realistic multi-feature C header and matching C11 library.
  const hdrText = `/* Multi-feature C library header for runelle-bindgen verification */
#ifndef DEMO_LIB_H
#define DEMO_LIB_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

// Integer constants & preprocessor edge cases
#define DEMO_MAGIC 42 // answer
#define DEMO_MASK 0xFFU
#define DEMO_NEG (-7)
#define DEMO_FLAG_A (1 << 5)
#define DEMO_FLAG_B (DEMO_FLAG_A | 0x04)
#define DEMO_MAX(a, b) ((a) > (b) ? (a) : (b))
#define DEMO_BANNER "ignored-str"

#if 0
int32_t demo_disabled_fn(int32_t x);
#endif

typedef uint32_t demo_u32;

typedef enum {
  DEMO_OK = 0,
  DEMO_ERR_BAD = -1,
  DEMO_ERR_IO = 2
} DemoStatus;

/* Complete all-scalar struct */
typedef struct {
  int32_t x;
  int32_t y;
} DemoVec2;

/* Opaque handle */
typedef struct DemoCtx DemoCtx;

/* Non-scalar struct */
typedef struct DemoHeader {
  uint8_t tag[4];
  int32_t len;
} DemoHeader;

static inline int32_t demo_inline_inc(int32_t v) { return v + 1; }

__attribute__((visibility("default")))
int32_t demo_add_u32(
  demo_u32 a,
  unsigned int b
);

int32_t demo_kw_params(int put, int get);
int32_t demo_str_len_upper(const char *src, char *dst, size_t cap);
const char *demo_greeting(void);
uint32_t demo_xor_bytes(const void *src, uint8_t *dst, size_t n);
int32_t demo_vec2_dot(const DemoVec2 *a, const DemoVec2 *b);
void demo_vec2_scale(DemoVec2 *out, int32_t factor);

DemoCtx *demo_ctx_create(int32_t seed);
int32_t demo_ctx_add(DemoCtx *ctx, int32_t delta);
void demo_ctx_destroy(DemoCtx *ctx);

/* Unsupported declarations skipped cleanly with comments */
int32_t demo_varargs(const char *fmt, ...);
void demo_set_cb(void (*cb)(int32_t));
int32_t demo_too_many(int a, int b, int c, int d, int e, int f, int g, int h, int i);

#ifdef __cplusplus
}
#endif

#endif /* DEMO_LIB_H */
`;

  const implText = `#include "demo_lib.h"
#include <stdlib.h>

struct DemoCtx {
    int32_t acc;
};

int32_t demo_add_u32(demo_u32 a, unsigned int b) {
    return (int32_t)(a + b);
}

int32_t demo_kw_params(int put, int get) {
    return put + get;
}

int32_t demo_str_len_upper(const char *src, char *dst, size_t cap) {
    size_t i = 0;
    while (src[i] != '\\0' && i + 1U < cap) {
        unsigned char c = (unsigned char)src[i];
        if (c >= 'a' && c <= 'z') c = (unsigned char)(c - 32U);
        dst[i] = (char)c;
        i++;
    }
    if (cap > 0U) dst[i] = '\\0';
    return (int32_t)i;
}

const char *demo_greeting(void) {
    return "Runelle-C-Bridge";
}

uint32_t demo_xor_bytes(const void *src, uint8_t *dst, size_t n) {
    const uint8_t *s = (const uint8_t *)src;
    uint32_t sum = 0U;
    for (size_t i = 0; i < n; i++) {
        uint8_t v = (uint8_t)(s[i] ^ 0x5AU);
        dst[i] = v;
        sum += (uint32_t)v;
    }
    return sum;
}

int32_t demo_vec2_dot(const DemoVec2 *a, const DemoVec2 *b) {
    return a->x * b->x + a->y * b->y;
}

void demo_vec2_scale(DemoVec2 *out, int32_t factor) {
    out->x *= factor;
    out->y *= factor;
}

DemoCtx *demo_ctx_create(int32_t seed) {
    DemoCtx *c = (DemoCtx *)malloc(sizeof(DemoCtx));
    if (!c) return NULL;
    c->acc = seed;
    return c;
}

int32_t demo_ctx_add(DemoCtx *ctx, int32_t delta) {
    ctx->acc += delta;
    return ctx->acc;
}

void demo_ctx_destroy(DemoCtx *ctx) {
    free(ctx);
}
`;

  const hdrPath = path.join(tmpDir, 'demo_lib.h');
  const implPath = path.join(tmpDir, 'demo_lib.c');
  fs.writeFileSync(hdrPath, hdrText);
  fs.writeFileSync(implPath, implText);

  // 3. Run both rc4_3-built and rc4opt_2-built runelle-bindgen under minimal PATH (zero Node/Python).
  const stdA = path.join(tmpDir, 'demo_std_a.runelle');
  const stdB = path.join(tmpDir, 'demo_std_b.runelle');
  const splA = path.join(tmpDir, 'demo_spl_a.runelle');
  const splB = path.join(tmpDir, 'demo_spl_b.runelle');
  const shimA = path.join(tmpDir, 'demo_shim_a.c');
  const shimB = path.join(tmpDir, 'demo_shim_b.c');

  for (const [exe, stdOut, splOut, shimOut] of [
    [bgExes.rc4_3, stdA, splA, shimA],
    [bgExes.rc4opt_2, stdB, splB, shimB],
  ]) {
    let r = runBounded(exe, ['--dialect', 'standard', '--module', 'demo_lib', '--emit-c-shim', shimOut, '-o', stdOut, hdrPath]);
    assert.equal(r.status, 0, `standard bindgen failed: ${r.stderr.toString()}`);
    r = runBounded(exe, ['--dialect', 'spell', '--module', 'demo_lib', '-o', splOut, hdrPath]);
    assert.equal(r.status, 0, `spell bindgen failed: ${r.stderr.toString()}`);
  }

  assert.equal(fs.readFileSync(stdA, 'utf8'), fs.readFileSync(stdB, 'utf8'), 'rc4_3 vs rc4opt_2 standard output mismatch');
  assert.equal(fs.readFileSync(splA, 'utf8'), fs.readFileSync(splB, 'utf8'), 'rc4_3 vs rc4opt_2 spell output mismatch');
  assert.equal(fs.readFileSync(shimA, 'utf8'), fs.readFileSync(shimB, 'utf8'), 'rc4_3 vs rc4opt_2 C shim mismatch');

  // Verify stdin mode works identically with --include.
  const stdinRes = runBounded(bgExes.rc4_3, ['--dialect', 'standard', '--module', 'demo_lib', '--include', 'demo_lib.h', '-'], { input: hdrText });
  assert.equal(stdinRes.status, 0);
  assert.equal(stdinRes.stdout.toString('utf8'), fs.readFileSync(stdA, 'utf8'), 'stdin mode must match file mode');

  const stdText = fs.readFileSync(stdA, 'utf8');
  const splText = fs.readFileSync(splA, 'utf8');
  assert.match(stdText, /module demo_lib/);
  assert.match(stdText, /extern fn r4_bind_demo_add_u32/);
  assert.match(stdText, /export struct DemoVec2/);
  assert.match(stdText, /SKIPPED demo_varargs \(variadic\)/);
  assert.match(stdText, /SKIPPED demo_set_cb \(fn-pointer-param\)/);
  assert.match(stdText, /SKIPPED demo_too_many \(gt-8-params\)/);
  assert.doesNotMatch(stdText, /demo_disabled_fn/);
  assert.doesNotMatch(stdText, /demo_inline_inc/);
  assert.match(splText, /domain demo_lib/);
  assert.match(splText, /extern art r4_bind_demo_add_u32/);
  assert.match(splText, /grant rune DEMO_MAGIC: Int = 42/);
  assert.match(splText, /grant form DemoVec2/);
  assert.match(splText, /grant art demo_ctx_create/);

  // 4. Compile generated C shim + real C library under strict gcc AND clang.
  const shimObj = path.join(tmpDir, 'demo_shim.o');
  const libObj = path.join(tmpDir, 'demo_lib.o');
  for (const cc of ['gcc', 'clang']) {
    execFileSync(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-I', tmpDir, '-c', shimA, '-o', shimObj], { env: CLEAN_ENV, timeout: 20000 });
    execFileSync(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-I', tmpDir, '-c', implPath, '-o', libObj], { env: CLEAN_ENV, timeout: 20000 });
  }

  // 5. Link & run live Standard AND Spell consumers calling every bound feature.
  const memLib = fs.readFileSync(path.join(REPO_ROOT, 'stdlib', 'stage4', 'mem.runelle'), 'utf8');
  const strLib = fs.readFileSync(path.join(REPO_ROOT, 'stdlib', 'stage4', 'str.runelle'), 'utf8');
  const ioLib = fs.readFileSync(path.join(REPO_ROOT, 'stdlib', 'stage4', 'io.runelle'), 'utf8');

  const stdConsumer = `${memLib}\n${strLib}\n${ioLib}\n${stdText}\n
program
fn main() -> Int {
  geis DEMO_MAGIC == 42
  geis DEMO_MASK == 255
  geis DEMO_NEG == -7
  geis DEMO_FLAG_A == 32
  geis DEMO_FLAG_B == 36
  geis DEMO_OK == 0
  geis DEMO_ERR_BAD == -1
  geis DEMO_ERR_IO == 2

  geis demo_add_u32(100, 23) == 123
  geis demo_kw_params(11, 7) == 18

  let dst = alloc(32)
  let ulen = demo_str_len_upper("Hello, Runelle!", dst, 32)
  geis ulen == 15
  let upper = str_slice(dst, 0, ulen)
  geis str_eq(upper, "HELLO, RUNELLE!") == 1
  free(upper)
  free(dst)

  let greet = demo_greeting()
  geis str_eq(greet, "Runelle-C-Bridge") == 1
  free(greet)

  let src_b = "ABCDE"
  let dst_b = alloc(5)
  let sum = demo_xor_bytes(src_b, dst_b, 5)
  geis sum == ((65 ^ 90) + (66 ^ 90) + (67 ^ 90) + (68 ^ 90) + (69 ^ 90))
  geis get8(dst_b, 0) == (65 ^ 90)
  geis get8(dst_b, 4) == (69 ^ 90)
  free(dst_b)

  let a = DemoVec2 { x: 3, y: 4 }
  let b = DemoVec2 { x: 10, y: 20 }
  geis demo_vec2_dot(a, b) == 110
  demo_vec2_scale(a, 5)
  geis a.x == 15 && a.y == 20
  free(a)
  free(b)

  let ctx = demo_ctx_create(100)
  geis ctx > 0
  geis demo_ctx_add(ctx, 23) == 123
  geis demo_ctx_add(ctx, -3) == 120
  geis demo_ctx_destroy(ctx) == 0

  io_print("BINDGEN_STD_OK\\n")
  return 0
}
`;

  const splConsumer = `${memLib}\n${strLib}\n${ioLib}\n${splText}\n
system
art main() -> Int {
  geis DEMO_MAGIC == 42
  geis DEMO_FLAG_B == 36
  geis demo_add_u32(50, 7) == 57
  bind v = DemoVec2 { x: 2, y: 9 }
  demo_vec2_scale(v, 3)
  geis v.x == 6 && v.y == 27
  free(v)
  bind g = demo_greeting()
  geis str_eq(g, "Runelle-C-Bridge") == 1
  free(g)
  bind ctx = demo_ctx_create(10)
  geis demo_ctx_add(ctx, 32) == 42
  geis demo_ctx_destroy(ctx) == 0
  io_print("BINDGEN_SPELL_OK\\n")
  return 0
}
`;

  for (const [label, src, wantOut] of [
    ['std', stdConsumer, 'BINDGEN_STD_OK\n'],
    ['spell', splConsumer, 'BINDGEN_SPELL_OK\n'],
  ]) {
    const cRes = runBounded(rc4_3, [], { input: src });
    assert.equal(cRes.status, 0, `${label} consumer compile failed`);
    const obj = path.join(tmpDir, `consumer-${label}.o`);
    const exe = path.join(tmpDir, `consumer-${label}`);
    fs.writeFileSync(obj, cRes.stdout);
    execFileSync('cc', [rt4Obj, libObj, shimObj, obj, '-Wl,-z,noexecstack', '-o', exe], { env: CLEAN_ENV, timeout: 20000 });
    assertCleanElf(exe);
    const run = runBounded(exe, []);
    assert.equal(run.status, 0, `${label} consumer run exit=${run.status}`);
    assert.equal(run.stdout.toString('utf8'), wantOut);
  }

  // 6. Safety trap checks through generated C shim (all must exit 2).
  const traps = [
    ['opaque_uaf', `let c = demo_ctx_create(1)\ndemo_ctx_destroy(c)\ndemo_ctx_add(c, 1)`],
    ['opaque_double_destroy', `let c = demo_ctx_create(1)\ndemo_ctx_destroy(c)\ndemo_ctx_destroy(c)`],
    ['cstr_embedded_nul', `let s = alloc(4)\nset8(s, 0, 65)\nset8(s, 1, 0)\nlet d = alloc(8)\ndemo_str_len_upper(s, d, 8)`],
    ['negative_size_t', `let d = alloc(8)\ndemo_str_len_upper("hi", d, -1)`],
    ['struct_wrong_len', `let bad = alloc(4)\ndemo_vec2_scale(bad, 2)`],
  ];
  for (const [name, body] of traps) {
    const src = `${memLib}\n${stdText}\nprogram\nfn main() -> Int {\n${body}\nreturn 0\n}\n`;
    const cRes = runBounded(rc4_3, [], { input: src });
    assert.equal(cRes.status, 0, `trap ${name} compile failed`);
    const obj = path.join(tmpDir, `trap-${name}.o`);
    const exe = path.join(tmpDir, `trap-${name}`);
    fs.writeFileSync(obj, cRes.stdout);
    execFileSync('cc', [rt4Obj, libObj, shimObj, obj, '-Wl,-z,noexecstack', '-o', exe], { env: CLEAN_ENV, timeout: 20000 });
    const run = runBounded(exe, []);
    assert.equal(run.status, 2, `trap ${name}: got exit=${run.status}, want 2`);
  }
});
