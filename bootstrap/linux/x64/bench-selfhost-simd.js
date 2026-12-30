'use strict';

// 15-trial paired interleaved benchmark comparing 100% self-hosted Runelle
// AVX2 SIMD (runellec-simd.runelle compiled by stage3 / runellec3 under
// PATH=/usr/bin:/bin with ZERO Node/Rust/LLVM/GCC/GNU-as -> runelle-simd.o)
// against checked C11 (gcc -O2, gcc -O3 -march=native, clang -O2,
// clang -O3 -march=native) and checked Rust (rustc -O3 overflow-checks=on).

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BOOT = path.join(REPO_ROOT, 'bootstrap');
const SIMD_SRC_PATH = path.join(__dirname, 'runellec-simd.runelle');
const RUNELLEC_SRC_PATH = path.join(__dirname, 'runellec.runelle');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const PINNED_STAGE3_SHA = '3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf';

const sha = b => createHash('sha256').update(b).digest('hex');

const WORKLOADS = [
  { id: 'add_4096',   kernel: 'add',  n: 4096,  reps: 12000 },
  { id: 'add_16384',  kernel: 'add',  n: 16384, reps: 3000 },
  { id: 'sum_4096',   kernel: 'sum',  n: 4096,  reps: 16000 },
  { id: 'sum_16384',  kernel: 'sum',  n: 16384, reps: 4000 },
  { id: 'dot_4096',   kernel: 'dot',  n: 4096,  reps: 12000 },
  { id: 'dot_16384',  kernel: 'dot',  n: 16384, reps: 3000 },
  { id: 'json_4096',  kernel: 'json', n: 4096,  reps: 20000 },
  { id: 'json_16384', kernel: 'json', n: 16384, reps: 5000 },
];

const IMPLS = [
  'runelle-selfhost-avx2',
  'gcc-O2',
  'gcc-O3-native',
  'clang-O2',
  'clang-O3-native',
  'rust-O3-checked',
];

const HOST_SIMD_BENCH_C = String.raw`
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>

typedef struct {
    int64_t value;
    uint64_t fuel;
} RunelleResult;

#ifdef USE_RUNELLE_AVX2
extern RunelleResult checked_add_i32_avx2(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult checked_sum_i32_avx2(const int32_t *a, uint64_t n, uint64_t fuel);
extern RunelleResult checked_dot_i32_avx2(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult bytes_scan_json_avx2(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel);
#define FN_ADD  checked_add_i32_avx2
#define FN_SUM  checked_sum_i32_avx2
#define FN_DOT  checked_dot_i32_avx2
#define FN_JSON bytes_scan_json_avx2
#else
extern RunelleResult checked_add_i32_comp(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult checked_sum_i32_comp(const int32_t *a, uint64_t n, uint64_t fuel);
extern RunelleResult checked_dot_i32_comp(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult bytes_scan_json_comp(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel);
#define FN_ADD  checked_add_i32_comp
#define FN_SUM  checked_sum_i32_comp
#define FN_DOT  checked_dot_i32_comp
#define FN_JSON bytes_scan_json_comp
#endif

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static uint64_t fnv1a_i32(const int32_t *buf, uint64_t n) {
    uint64_t h = 14695981039346656037ULL;
    const uint8_t *p = (const uint8_t *)buf;
    size_t len = (size_t)n * 4;
    for (size_t i = 0; i < len; i++) {
        h ^= p[i];
        h *= 1099511628211ULL;
    }
    return h;
}

static uint64_t rng_state = 0x123456789abcdef1ULL;
static uint32_t xorshift32(void) {
    uint64_t x = rng_state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    rng_state = x;
    return (uint32_t)(x >> 16);
}

static volatile int64_t sink_v = 0;
static volatile uint64_t sink_f = 0;

static void *aligned_alloc64(size_t size) {
    void *p = NULL;
    size_t padded = (size + 63) & ~(size_t)63;
    if (posix_memalign(&p, 64, padded ? padded : 64) != 0) {
        fprintf(stderr, "posix_memalign failed\n");
        exit(2);
    }
    memset(p, 0, padded ? padded : 64);
    return p;
}

int main(int argc, char **argv) {
    if (argc != 4) {
        fprintf(stderr, "usage: %s <add|sum|dot|json> <n> <reps>\n", argv[0]);
        return 2;
    }
    const char *kind = argv[1];
    uint64_t n = strtoull(argv[2], NULL, 10);
    uint64_t reps = strtoull(argv[3], NULL, 10);
    uint64_t fuel = n + 1024;
    uint64_t warmup = reps / 10;
    if (warmup < 10) warmup = 10;
    if (warmup > 500) warmup = 500;

    RunelleResult r = { 0, 0 };
    uint64_t bytes_per_call = 0;
    uint64_t out_hash = 0;
    uint64_t t0 = 0, t1 = 0;

    if (strcmp(kind, "add") == 0) {
        int32_t *a = (int32_t *)aligned_alloc64(n * 4);
        int32_t *b = (int32_t *)aligned_alloc64(n * 4);
        int32_t *o = (int32_t *)aligned_alloc64(n * 4);
        for (uint64_t i = 0; i < n; i++) {
            a[i] = (int32_t)((xorshift32() % 200001) - 100000);
            b[i] = (int32_t)((xorshift32() % 200001) - 100000);
        }
        bytes_per_call = n * 12;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_ADD(o, a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_ADD(o, a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = fnv1a_i32(o, n);
        free(a); free(b); free(o);
    } else if (strcmp(kind, "sum") == 0) {
        int32_t *a = (int32_t *)aligned_alloc64(n * 4);
        for (uint64_t i = 0; i < n; i++) {
            a[i] = (int32_t)((xorshift32() % 100001) - 50000);
        }
        bytes_per_call = n * 4;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_SUM(a, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_SUM(a, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = (uint64_t)r.value;
        free(a);
    } else if (strcmp(kind, "dot") == 0) {
        int32_t *a = (int32_t *)aligned_alloc64(n * 4);
        int32_t *b = (int32_t *)aligned_alloc64(n * 4);
        for (uint64_t i = 0; i < n; i++) {
            a[i] = (int32_t)((xorshift32() % 601) - 300);
            b[i] = (int32_t)((xorshift32() % 601) - 300);
        }
        bytes_per_call = n * 8;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_DOT(a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_DOT(a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = (uint64_t)r.value;
        free(a); free(b);
    } else if (strcmp(kind, "json") == 0) {
        uint8_t *s = (uint8_t *)aligned_alloc64(n);
        for (uint64_t i = 0; i < n; i++) {
            uint8_t c = (uint8_t)(' ' + (xorshift32() % 95));
            if (c == '"' || c == '\\') c = 'a';
            s[i] = c;
        }
        if (n >= 5) s[n - 5] = '"';
        uint64_t stop_bytes = (n >= 5) ? (n - 4) : n;
        bytes_per_call = stop_bytes;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_JSON(s, n, 0, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_JSON(s, n, 0, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = (uint64_t)r.value;
        free(s);
    } else {
        fprintf(stderr, "unknown kind: %s\n", kind);
        return 2;
    }

    struct rusage ru;
    getrusage(RUSAGE_SELF, &ru);
    printf("{\"kernel\":\"%s\",\"n\":%llu,\"reps\":%llu,\"elapsed_ns\":%llu,"
           "\"bytes_total\":%llu,\"value\":%lld,\"fuel\":%llu,"
           "\"out_hash\":\"%016llx\",\"rss_kb\":%ld}\n",
           kind,
           (unsigned long long)n,
           (unsigned long long)reps,
           (unsigned long long)(t1 - t0),
           (unsigned long long)(bytes_per_call * reps),
           (long long)r.value,
           (unsigned long long)r.fuel,
           (unsigned long long)out_hash,
           ru.ru_maxrss);
    return 0;
}
`;

const COMPETITORS_C = String.raw`
#include <stdint.h>

typedef struct {
    int64_t value;
    uint64_t fuel;
} RunelleResult;

static const int64_t FAULT_OVERFLOW = 2147483648LL;
static const int64_t FAULT_LIMIT    = 2147483650LL;
static const int64_t FAULT_BOUNDS   = 2147483651LL;

RunelleResult checked_add_i32_comp(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel) {
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!out || !a || !b) return (RunelleResult){ FAULT_BOUNDS, fuel };
    for (uint64_t i = 0; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        int32_t s;
        if (__builtin_add_overflow(a[i], b[i], &s)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        out[i] = s;
    }
    return (RunelleResult){ 0, fuel };
}

RunelleResult checked_sum_i32_comp(const int32_t *a, uint64_t n, uint64_t fuel) {
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!a) return (RunelleResult){ FAULT_BOUNDS, fuel };
    int32_t acc = 0;
    for (uint64_t i = 0; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        int32_t s;
        if (__builtin_add_overflow(acc, a[i], &s)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        acc = s;
    }
    return (RunelleResult){ (int64_t)acc, fuel };
}

RunelleResult checked_dot_i32_comp(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel) {
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!a || !b) return (RunelleResult){ FAULT_BOUNDS, fuel };
    int32_t acc = 0;
    for (uint64_t i = 0; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        int32_t p, s;
        if (__builtin_mul_overflow(a[i], b[i], &p)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        if (__builtin_add_overflow(acc, p, &s)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        acc = s;
    }
    return (RunelleResult){ (int64_t)acc, fuel };
}

RunelleResult bytes_scan_json_comp(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel) {
    if (start > n) return (RunelleResult){ FAULT_BOUNDS, fuel };
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!buf) return (RunelleResult){ FAULT_BOUNDS, fuel };
    for (uint64_t i = start; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        uint8_t c = buf[i];
        if (c == '"' || c == '\\' || c < 0x20 || c >= 0x80) {
            return (RunelleResult){ (int64_t)i, fuel };
        }
    }
    return (RunelleResult){ (int64_t)n, fuel };
}
`;

const COMPETITORS_RS = String.raw`
#![crate_type = "staticlib"]

#[repr(C)]
#[derive(Copy, Clone)]
pub struct RunelleResult {
    pub value: i64,
    pub fuel: u64,
}

const FAULT_OVERFLOW: i64 = 2147483648;
const FAULT_LIMIT: i64 = 2147483650;
const FAULT_BOUNDS: i64 = 2147483651;

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checked_add_i32_comp(
    out: *mut i32,
    a: *const i32,
    b: *const i32,
    n: u64,
    mut fuel: u64,
) -> RunelleResult {
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if out.is_null() || a.is_null() || b.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let len = n as usize;
    let sa = unsafe { core::slice::from_raw_parts(a, len) };
    let sb = unsafe { core::slice::from_raw_parts(b, len) };
    let so = unsafe { core::slice::from_raw_parts_mut(out, len) };
    for i in 0..len {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        match sa[i].checked_add(sb[i]) {
            Some(s) => so[i] = s,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        }
    }
    RunelleResult { value: 0, fuel }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checked_sum_i32_comp(
    a: *const i32,
    n: u64,
    mut fuel: u64,
) -> RunelleResult {
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if a.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let sa = unsafe { core::slice::from_raw_parts(a, n as usize) };
    let mut acc: i32 = 0;
    for &x in sa {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        match acc.checked_add(x) {
            Some(s) => acc = s,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        }
    }
    RunelleResult { value: acc as i64, fuel }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checked_dot_i32_comp(
    a: *const i32,
    b: *const i32,
    n: u64,
    mut fuel: u64,
) -> RunelleResult {
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if a.is_null() || b.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let len = n as usize;
    let sa = unsafe { core::slice::from_raw_parts(a, len) };
    let sb = unsafe { core::slice::from_raw_parts(b, len) };
    let mut acc: i32 = 0;
    for i in 0..len {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        let p = match sa[i].checked_mul(sb[i]) {
            Some(v) => v,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        };
        acc = match acc.checked_add(p) {
            Some(v) => v,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        };
    }
    RunelleResult { value: acc as i64, fuel }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn bytes_scan_json_comp(
    buf: *const u8,
    n: u64,
    start: u64,
    mut fuel: u64,
) -> RunelleResult {
    if start > n {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if buf.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let sb = unsafe { core::slice::from_raw_parts(buf, n as usize) };
    for i in (start as usize)..(n as usize) {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        let c = sb[i];
        if c == b'"' || c == b'\\' || c < 0x20 || c >= 0x80 {
            return RunelleResult { value: i as i64, fuel };
        }
    }
    RunelleResult { value: n as i64, fuel }
}
`;

function stats(values) {
  const s = [...values].sort((a, b) => a - b);
  const pick = p => {
    const idx = (s.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return s[lo] + (s[hi] - s[lo]) * (idx - lo);
  };
  return {
    median: pick(0.5),
    p25: pick(0.25),
    p75: pick(0.75),
    p95: pick(0.95),
    min: s[0],
    max: s[s.length - 1],
  };
}

function runLimited(exe, input, cwd) {
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit',
    '--core=0', '--as=67108864', '--stack=2097152', '--cpu=5', '--fsize=262144', '--nofile=16',
    '--', exe,
  ], {
    cwd,
    env: { ...CLEAN_ENV, TMPDIR: cwd },
    input,
    timeout: 15000,
    maxBuffer: 16 << 20,
  });
  if (r.error) throw r.error;
  assert.equal(r.stderr.length, 0, r.stderr.toString());
  assert.equal(r.status, 0, `${exe} exited ${r.status}`);
  return r.stdout;
}

function cmdClean(cwd, bin, args, input) {
  return execFileSync(bin, args, {
    cwd,
    env: { ...CLEAN_ENV, TMPDIR: cwd },
    input,
    timeout: 15000,
    maxBuffer: 16 << 20,
  });
}

function buildSelfHostedSimdObject(buildDir) {
  const entrySrc = fs.readFileSync(path.join(BOOT, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'runtime.c'));
  const histSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'compiler-f8228236.runelle'));
  const snapSrc = fs.readFileSync(path.join(BOOT, 'compiler.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT, 'seed.js'));
  const rcSrc = fs.readFileSync(RUNELLEC_SRC_PATH);
  const simdSrc = fs.readFileSync(SIMD_SRC_PATH);

  fs.writeFileSync(path.join(buildDir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(buildDir, 'runtime.c'), runtimeSrc);
  cmdClean(buildDir, 'cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', 'entry.o',
  ]);
  cmdClean(buildDir, 'cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o']);
  const runtimeObj = path.join(buildDir, 'runtime.o');
  const entryObj = path.join(buildDir, 'entry.o');

  fs.writeFileSync(path.join(buildDir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(buildDir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: buildDir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(buildDir, `${name}.raw`), raw);
    cmdClean(buildDir, 'as', ['--64', '-o', `${name}.o`],
      `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`);
    cmdClean(buildDir, 'cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name]);
    return path.join(buildDir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(buildDir, 'seed.bin')));
  const hist = wrapLink('hist', runLimited(s0, histSrc, buildDir));
  const s1 = wrapLink('s1', runLimited(hist, snapSrc, buildDir));
  const s3Raw = runLimited(s1, snapSrc, buildDir);
  assert.equal(sha(s3Raw), PINNED_STAGE3_SHA, 'stage3 #219 pin mismatch');
  const stage3 = wrapLink('stage3', s3Raw);

  // Compile runellec-simd.runelle with stage3 (#219) AND with runellec2 (zero GNU as!).
  const simdRaw = runLimited(stage3, simdSrc, buildDir);
  const rcSimdS3 = wrapLink('rc_simd_s3', simdRaw);

  const rc1 = wrapLink('rc1', runLimited(stage3, rcSrc, buildDir));
  fs.writeFileSync(path.join(buildDir, 'rc2.o'), runLimited(rc1, rcSrc, buildDir));
  cmdClean(buildDir, 'cc', [runtimeObj, entryObj, 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2']);
  const rcSimdObj = runLimited(path.join(buildDir, 'rc2'), simdSrc, buildDir);
  fs.writeFileSync(path.join(buildDir, 'rc_simd.o'), rcSimdObj);
  cmdClean(buildDir, 'cc', [runtimeObj, entryObj, 'rc_simd.o', '-Wl,-z,noexecstack', '-o', 'rc_simd']);
  const rcSimd = path.join(buildDir, 'rc_simd');

  const objS3 = runLimited(rcSimdS3, Buffer.alloc(0), buildDir);
  const objRc = runLimited(rcSimd, Buffer.alloc(0), buildDir);
  assert(objS3.equals(objRc), 'stage3-compiled and runellec-compiled rc_simd outputs diverged');

  const runelleObjPath = path.join(buildDir, 'runelle-simd.o');
  fs.writeFileSync(runelleObjPath, objRc);

  // Parse ELF64 .text size & symbol table from readelf for exact reporting.
  const textSize = Number(objRc.readBigUInt64LE(64 + 64 + 32));
  const symbols = [
    { name: 'checked_add_i32_avx2', offset: Number(objRc.readBigUInt64LE(384 + 24 + 8)), size: Number(objRc.readBigUInt64LE(384 + 24 + 16)) },
    { name: 'checked_sum_i32_avx2', offset: Number(objRc.readBigUInt64LE(384 + 48 + 8)), size: Number(objRc.readBigUInt64LE(384 + 48 + 16)) },
    { name: 'checked_dot_i32_avx2', offset: Number(objRc.readBigUInt64LE(384 + 72 + 8)), size: Number(objRc.readBigUInt64LE(384 + 72 + 16)) },
    { name: 'bytes_scan_json_avx2', offset: Number(objRc.readBigUInt64LE(384 + 96 + 8)), size: Number(objRc.readBigUInt64LE(384 + 96 + 16)) },
  ];

  return {
    runelleObjPath,
    artifacts: {
      sourceBytes: simdSrc.length,
      sourceSha256: sha(simdSrc),
      stage3RawBytes: simdRaw.length,
      stage3RawSha256: sha(simdRaw),
      runellecObjBytes: rcSimdObj.length,
      runellecObjSha256: sha(rcSimdObj),
      simdElfBytes: objRc.length,
      simdElfSha256: sha(objRc),
      textBytes: textSize,
      symbols,
    },
  };
}

function buildBinaries(buildDir) {
  const hostSrc = path.join(buildDir, 'host_simd_bench.c');
  const compCSrc = path.join(buildDir, 'competitors.c');
  const compRsSrc = path.join(buildDir, 'competitors.rs');
  fs.writeFileSync(hostSrc, HOST_SIMD_BENCH_C);
  fs.writeFileSync(compCSrc, COMPETITORS_C);
  fs.writeFileSync(compRsSrc, COMPETITORS_RS);

  const { runelleObjPath, artifacts } = buildSelfHostedSimdObject(buildDir);

  const bins = {};
  const runelleBin = path.join(buildDir, 'bench_runelle_selfhost_avx2');
  cmdClean(buildDir, 'gcc', ['-O2', '-DUSE_RUNELLE_AVX2', hostSrc, runelleObjPath, '-Wl,-z,noexecstack', '-o', runelleBin]);
  bins['runelle-selfhost-avx2'] = runelleBin;

  const cConfigs = [
    ['gcc-O2', 'gcc', ['-O2']],
    ['gcc-O3-native', 'gcc', ['-O3', '-march=native']],
    ['clang-O2', 'clang', ['-O2']],
    ['clang-O3-native', 'clang', ['-O3', '-march=native']],
  ];
  for (const [id, cc, flags] of cConfigs) {
    const obj = path.join(buildDir, `${id}.o`);
    const bin = path.join(buildDir, `bench_${id}`);
    cmdClean(buildDir, cc, [...flags, '-c', compCSrc, '-o', obj]);
    cmdClean(buildDir, 'gcc', ['-O2', hostSrc, obj, '-Wl,-z,noexecstack', '-o', bin]);
    bins[id] = bin;
  }

  const rsLib = path.join(buildDir, 'librunelle_comp.a');
  const rsBin = path.join(buildDir, 'bench_rust_O3_checked');
  execFileSync('rustc', ['--edition=2024', '-C', 'opt-level=3', '-C', 'overflow-checks=on', compRsSrc, '-o', rsLib], { cwd: buildDir, stdio: 'inherit' });
  cmdClean(buildDir, 'gcc', ['-O2', hostSrc, rsLib, '-lpthread', '-ldl', '-lm', '-Wl,-z,noexecstack', '-o', rsBin]);
  bins['rust-O3-checked'] = rsBin;

  return { bins, artifacts };
}

function getEnvInfo() {
  const cpuModel = fs.readFileSync('/proc/cpuinfo', 'utf8').match(/^model name\s*:\s*(.+)$/m)?.[1] || os.cpus()[0]?.model || 'unknown';
  const gcc = execFileSync('gcc', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  const clang = execFileSync('clang', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  const rustc = execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim();
  const node = process.version;
  return { cpuModel, kernel: os.release(), arch: `${process.platform}-${process.arch}`, gcc, clang, rustc, node };
}

function runSuite(trials, outFile) {
  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-selfhost-simd-bench-'));
  try {
    const env = getEnvInfo();
    const { bins, artifacts } = buildBinaries(buildDir);
    const raw = {};
    const summary = {};
    for (const w of WORKLOADS) {
      raw[w.id] = Object.fromEntries(IMPLS.map(id => [id, []]));
    }

    // Rotated interleaved paired trials eliminate thermal/drift ordering bias.
    let parityChecks = 0;
    for (let t = 0; t < trials; t++) {
      for (let wi = 0; wi < WORKLOADS.length; wi++) {
        const w = WORKLOADS[wi];
        const rot = (t + wi) % IMPLS.length;
        const order = IMPLS.slice(rot).concat(IMPLS.slice(0, rot));
        let ref = null;
        for (const id of order) {
          const out = execFileSync(bins[id], [w.kernel, String(w.n), String(w.reps)], { encoding: 'utf8', env: CLEAN_ENV }).trim();
          const rec = JSON.parse(out);
          if (!ref) {
            ref = rec;
          } else if (rec.value !== ref.value || rec.fuel !== ref.fuel || rec.out_hash !== ref.out_hash) {
            throw new Error(
              `PARITY MISMATCH on ${w.id} trial ${t} ${id}: ` +
              `got (${rec.value}, ${rec.fuel}, ${rec.out_hash}) vs ref (${ref.value}, ${ref.fuel}, ${ref.out_hash})`
            );
          }
          parityChecks++;
          const gbps = rec.bytes_total / rec.elapsed_ns;
          raw[w.id][id].push({
            elapsed_ns: rec.elapsed_ns,
            gbps,
            rss_kb: rec.rss_kb,
            value: rec.value,
            fuel: rec.fuel,
            out_hash: rec.out_hash,
          });
        }
      }
      process.stdout.write(`trial ${t + 1}/${trials} ok\n`);
    }

    for (const w of WORKLOADS) {
      const implStats = {};
      for (const id of IMPLS) {
        const ns = stats(raw[w.id][id].map(r => r.elapsed_ns));
        const gbps = stats(raw[w.id][id].map(r => r.gbps));
        const rss = stats(raw[w.id][id].map(r => r.rss_kb));
        implStats[id] = {
          elapsed_ms_median: ns.median / 1e6,
          elapsed_ms_p25: ns.p25 / 1e6,
          elapsed_ms_p75: ns.p75 / 1e6,
          elapsed_ms_p95: ns.p95 / 1e6,
          elapsed_ms_min: ns.min / 1e6,
          elapsed_ms_max: ns.max / 1e6,
          gbps_median: gbps.median,
          rss_kb_median: rss.median,
        };
      }
      const runelleMed = implStats['runelle-selfhost-avx2'].elapsed_ms_median;
      const speedupsVsRunelle = {};
      for (const id of IMPLS) {
        if (id === 'runelle-selfhost-avx2') continue;
        speedupsVsRunelle[id] = implStats[id].elapsed_ms_median / runelleMed;
      }
      summary[w.id] = {
        kernel: w.kernel,
        n: w.n,
        reps: w.reps,
        value: raw[w.id]['runelle-selfhost-avx2'][0].value,
        out_hash: raw[w.id]['runelle-selfhost-avx2'][0].out_hash,
        impls: implStats,
        runelle_speedup_over: speedupsVsRunelle,
      };
    }

    const report = {
      timestamp: new Date().toISOString(),
      trials,
      parityChecks,
      env,
      artifacts,
      impls: IMPLS,
      workloads: WORKLOADS,
      summary,
      raw,
    };

    fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
    console.log(`\nSaved ${outFile} (${trials} trials, ${parityChecks} parity checks, 0 mismatches)\n`);
    printTable(report);
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
}

function printTable(report) {
  console.log('| Workload | Self-Hosted Runelle AVX2 | gcc -O2 | gcc -O3 -march=native | clang -O2 | clang -O3 -march=native | rustc -O3 checked |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const w of report.workloads) {
    const s = report.summary[w.id];
    const r = s.impls['runelle-selfhost-avx2'];
    const cells = [
      `\`${w.id}\``,
      `${r.gbps_median.toFixed(2)} GB/s (${r.elapsed_ms_median.toFixed(2)} ms)`,
    ];
    for (const id of IMPLS.slice(1)) {
      const c = s.impls[id];
      const sp = s.runelle_speedup_over[id];
      cells.push(`${c.gbps_median.toFixed(2)} GB/s (${sp.toFixed(2)}x)`);
    }
    console.log(`| ${cells.join(' | ')} |`);
  }
}

const args = process.argv.slice(2);
let trials = 15;
let outFile = path.join(__dirname, 'results-selfhost-simd.json');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--trials' && args[i + 1]) {
    trials = Number(args[++i]);
  } else if (args[i] === '--out' && args[i + 1]) {
    outFile = path.resolve(args[++i]);
  } else if (/^\d+$/.test(args[i])) {
    trials = Number(args[i]);
  } else {
    throw new Error(`usage: node bench-selfhost-simd.js [--trials N] [--out path]`);
  }
}
if (!Number.isInteger(trials) || trials < 1) {
  throw new Error(`invalid trial count: ${trials}`);
}
runSuite(trials, outFile);
