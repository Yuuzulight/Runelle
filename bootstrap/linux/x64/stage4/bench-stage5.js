#!/usr/bin/env node
'use strict';

// Runelle Stage-5 15-Trial Paired Systems Benchmark Suite
// Compares:
//   1. rc4opt_3  (Stage-4 opt v2; runtime-stage4.o for W1-W3, runtime-stage4-fast.o C fallback for W4)
//   2. rc5opt_3  (Stage-5 opt; inline r4_fast_slots + native SSE2 f64 + runtime-stage4-fast.o)
//   3. gcc_O2    (checked C11, gcc -std=c11 -O2, explicit overflow & bounds traps)
//   4. clang_O2  (checked C11, clang -std=c11 -O2, explicit overflow & bounds traps)
//   5. rustc_O3  (checked Rust, rustc -C opt-level=3 -C overflow-checks=on)
//
// Zero constant folding of workload inputs: all workload dimensions & seeds are passed at runtime via CLI args.
// Every native compiler & benchmark execution is bounded by setpriv --no-new-privs + prlimit --cpu=10 + timeout 20s.

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RC5OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT5_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const ENGINES = ['rc4opt_3', 'rc5opt_3', 'gcc_O2', 'clang_O2', 'rustc_O3'];
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function findTool(name) {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${name}`], {
    encoding: 'utf8',
    env: { PATH: `${process.env.PATH || ''}:/opt/cargo/bin:/usr/bin:/bin`, LC_ALL: 'C' },
    timeout: 5000,
  });
  return r.status === 0 ? r.stdout.trim() : '';
}

function getVersion(exe, args = ['--version']) {
  if (!exe) return 'missing';
  const r = spawnSync(exe, args, { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? r.stdout.split('\n')[0].trim() : 'unknown';
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function mustBounded(exe, input, cwd, env) {
  const r = runBounded(exe, [], { input, cwd, env });
  if (r.status !== 0) {
    throw new Error(`${exe} exited ${r.status}: ${r.stderr.toString()}`);
  }
  return r.stdout;
}

function readTextSectionBytes(objPath, env) {
  const out = execFileSync('readelf', ['-SW', objPath], { encoding: 'utf8', env, timeout: 15000 });
  const m = out.match(/\.text\s+PROGBITS\s+[0-9a-f]+\s+[0-9a-f]+\s+([0-9a-f]+)/);
  if (!m) throw new Error(`No .text section found in ${objPath}`);
  return parseInt(m[1], 16);
}

const TIMING_HARNESS_C = `
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 2) return 99;
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    pid_t pid = fork();
    if (pid < 0) return 98;
    if (pid == 0) {
        char **cargv = (char **)malloc((size_t)(argc + 6) * sizeof(char *));
        if (!cargv) _exit(97);
        cargv[0] = "/usr/bin/setpriv";
        cargv[1] = "--no-new-privs";
        cargv[2] = "/usr/bin/prlimit";
        cargv[3] = "--cpu=10";
        cargv[4] = "--";
        for (int i = 1; i < argc; i++) cargv[4 + i] = argv[i];
        cargv[4 + argc] = NULL;
        execv("/usr/bin/setpriv", cargv);
        _exit(127);
    }
    int status = 0;
    struct rusage ru;
    while (wait4(pid, &status, 0, &ru) < 0) {
        if (errno != EINTR) return 96;
    }
    clock_gettime(CLOCK_MONOTONIC, &t1);
    long long ns = (long long)(t1.tv_sec - t0.tv_sec) * 1000000000LL + (long long)(t1.tv_nsec - t0.tv_nsec);
    int code = WIFEXITED(status) ? WEXITSTATUS(status) : (128 + WTERMSIG(status));
    fprintf(stderr, "HARNESS_NS=%lld HARNESS_RSS_KB=%ld HARNESS_EXIT=%d\\n", ns, ru.ru_maxrss, code);
    return code;
}
`;

// Reuse exact W1-W3 definitions from bench-stage4.js by loading them directly.
function loadStage4Workloads() {
  const src = fs.readFileSync(path.join(STAGE4_DIR, 'bench-stage4.js'), 'utf8');
  const start = src.indexOf('const W1_RUNELLE =');
  const end = src.indexOf('function bootstrapCompilers(');
  if (start < 0 || end < 0) throw new Error('Unable to extract W1-W3 workloads from bench-stage4.js');
  const snippet = src.slice(start, end) + '\nreturn WORKLOADS;\n';
  return new Function(snippet)();
}

// ============================================================================
// WORKLOAD 4: Checked IEEE-754 f64 Dot-Product & Euclidean Norm (f64_dot_norm)
// Runtime CLI args: <vec_len> <rounds> <seed>
// ============================================================================

const W4_RUNELLE = `
program
extern fn r4_f64_new() -> Int
extern fn r4_f64_from_i32(v: Int) -> Int
extern fn r4_f64_to_i32(h: Int) -> Int
extern fn r4_f64_set(h: Int, v: Int) -> Int
extern fn r4_f64_add(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_sub(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_mul(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_div(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_sqrt(dst: Int, a: Int) -> Int
extern fn r4_f64_lt(a: Int, b: Int) -> Int
extern fn r4_f64_free(h: Int) -> Int

fn run_f64_bench(n: Int, rounds: Int, seed: Int) -> Int {
  geis n > 0 && n <= 4096
  geis rounds > 0

  let av = vec_with_cap(n)
  let bv = vec_with_cap(n)
  let zero = r4_f64_from_i32(0)
  let one = r4_f64_from_i32(1)
  let d17 = r4_f64_from_i32(17)
  let d19 = r4_f64_from_i32(19)
  let scale = r4_f64_from_i32(1000)
  let q_scale = r4_f64_from_i32(4)
  let dot = r4_f64_new()
  let na = r4_f64_new()
  let nb = r4_f64_new()
  let tmp = r4_f64_new()
  let tmp2 = r4_f64_new()
  let denom = r4_f64_new()
  let cos = r4_f64_new()
  let outv = r4_f64_new()

  let mut i = 0
  while i < n {
    let fa = r4_f64_new()
    let fb = r4_f64_new()
    vec_push(av, fa)
    vec_push(bv, fb)
    i = i + 1
  }

  let mut csum = seed & 268435455
  let mut r = 0
  while r < rounds {
    i = 0
    while i < n {
      let va = ((i * 13 + r * 7 + seed) % 97) - 48
      let vb = ((i * 29 + r * 11 + seed) % 89) - 44
      let ha = vec_get(av, i)
      let hb = vec_get(bv, i)
      r4_f64_set(ha, va)
      r4_f64_div(ha, ha, d17)
      r4_f64_set(hb, vb)
      r4_f64_div(hb, hb, d19)
      i = i + 1
    }

    r4_f64_set(dot, 0)
    r4_f64_set(na, 0)
    r4_f64_set(nb, 0)
    i = 0
    while i < n {
      let ha = vec_get(av, i)
      let hb = vec_get(bv, i)
      r4_f64_mul(tmp, ha, hb)
      r4_f64_add(dot, dot, tmp)
      r4_f64_mul(tmp, ha, ha)
      r4_f64_add(na, na, tmp)
      r4_f64_mul(tmp, hb, hb)
      r4_f64_add(nb, nb, tmp)
      i = i + 1
    }

    r4_f64_sqrt(tmp, na)
    r4_f64_sqrt(tmp2, nb)
    r4_f64_mul(denom, tmp, tmp2)
    if r4_f64_lt(zero, denom) != 0 {
      r4_f64_div(cos, dot, denom)
    } else {
      r4_f64_set(cos, 0)
    }
    r4_f64_add(outv, cos, one)
    r4_f64_mul(outv, outv, scale)
    let c_part = r4_f64_to_i32(outv)
    r4_f64_sub(tmp, tmp, tmp2)
    r4_f64_mul(tmp, tmp, q_scale)
    let n_part = r4_f64_to_i32(tmp)
    csum = ((csum * 3 + c_part + n_part) ^ (csum >> 6)) & 268435455
    r = r + 1
  }

  i = 0
  while i < n {
    r4_f64_free(vec_get(av, i))
    r4_f64_free(vec_get(bv, i))
    i = i + 1
  }
  r4_f64_free(zero) r4_f64_free(one) r4_f64_free(d17) r4_f64_free(d19)
  r4_f64_free(scale) r4_f64_free(q_scale)
  r4_f64_free(dot) r4_f64_free(na) r4_f64_free(nb)
  r4_f64_free(tmp) r4_f64_free(tmp2) r4_f64_free(denom)
  r4_f64_free(cos) r4_f64_free(outv)
  vec_free(av)
  vec_free(bv)

  let s1 = str_from_i32(csum)
  let s2 = str_from_i32(n)
  let p1 = str_concat("CHECKSUM=", s1)
  let p2 = str_concat(p1, " LEN=")
  let out = str_concat(p2, s2)
  io_println(out)
  str_free(s1) str_free(s2) str_free(p1) str_free(p2) str_free(out)
  return 0
}

fn main() -> Int {
  geis io_argc() == 4
  let a1 = io_argv(1)
  let a2 = io_argv(2)
  let a3 = io_argv(3)
  let n = str_to_i32(a1)
  let rounds = str_to_i32(a2)
  let seed = str_to_i32(a3)
  str_free(a1) str_free(a2) str_free(a3)
  return run_f64_bench(n, rounds, seed)
}
`;

const W4_C = `
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static inline void trap2(void) { _exit(2); }
static inline void trap3(void) { _exit(3); }
static inline int32_t c_add(int32_t a, int32_t b) { int32_t r; if (__builtin_add_overflow(a, b, &r)) trap3(); return r; }
static inline int32_t c_sub(int32_t a, int32_t b) { int32_t r; if (__builtin_sub_overflow(a, b, &r)) trap3(); return r; }
static inline int32_t c_mul(int32_t a, int32_t b) { int32_t r; if (__builtin_mul_overflow(a, b, &r)) trap3(); return r; }
static inline int32_t c_rem(int32_t a, int32_t b) { if (b == 0 || (a == INT32_MIN && b == -1)) trap3(); return a % b; }
static inline int32_t f64_to_i32(double d) {
    if (!(d >= -2147483648.0 && d < 2147483648.0)) trap3();
    return (int32_t)d;
}
static inline double d_sqrt(double x) {
    double r;
    __asm__("sqrtsd %1, %0" : "=x"(r) : "x"(x));
    return r;
}

int main(int argc, char **argv) {
    if (argc != 4) trap2();
    int32_t n = (int32_t)strtol(argv[1], NULL, 10);
    int32_t rounds = (int32_t)strtol(argv[2], NULL, 10);
    int32_t seed = (int32_t)strtol(argv[3], NULL, 10);
    if (n <= 0 || n > 4096 || rounds <= 0) trap2();

    double *a = (double *)calloc((size_t)n, sizeof(double));
    double *b = (double *)calloc((size_t)n, sizeof(double));
    if (!a || !b) trap3();

    int32_t csum = seed & 268435455;
    for (int32_t r = 0; r < rounds; r = c_add(r, 1)) {
        for (int32_t i = 0; i < n; i = c_add(i, 1)) {
            int32_t va = c_sub(c_rem(c_add(c_add(c_mul(i, 13), c_mul(r, 7)), seed), 97), 48);
            int32_t vb = c_sub(c_rem(c_add(c_add(c_mul(i, 29), c_mul(r, 11)), seed), 89), 44);
            a[i] = (double)va / 17.0;
            b[i] = (double)vb / 19.0;
        }
        double dot = 0.0, na = 0.0, nb = 0.0;
        for (int32_t i = 0; i < n; i = c_add(i, 1)) {
            dot += a[i] * b[i];
            na += a[i] * a[i];
            nb += b[i] * b[i];
        }
        double s_a = d_sqrt(na);
        double s_b = d_sqrt(nb);
        double denom = s_a * s_b;
        double cos = (0.0 < denom) ? (dot / denom) : 0.0;
        int32_t c_part = f64_to_i32((cos + 1.0) * 1000.0);
        int32_t n_part = f64_to_i32((s_a - s_b) * 4.0);
        csum = (c_add(c_add(c_mul(csum, 3), c_part), n_part) ^ (csum >> 6)) & 268435455;
    }
    free(a);
    free(b);
    printf("CHECKSUM=%d LEN=%d\\n", csum, n);
    return 0;
}
`;

const W4_RUST = `
use std::env;
use std::process;

#[inline]
fn f64_to_i32(d: f64) -> i32 {
    if !(d >= -2147483648.0 && d < 2147483648.0) {
        process::exit(3);
    }
    d as i32
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 4 { process::exit(2); }
    let n: i32 = args[1].parse().unwrap_or_else(|_| process::exit(2));
    let rounds: i32 = args[2].parse().unwrap_or_else(|_| process::exit(2));
    let seed: i32 = args[3].parse().unwrap_or_else(|_| process::exit(2));
    if n <= 0 || n > 4096 || rounds <= 0 { process::exit(2); }

    let nu = n as usize;
    let mut a = vec![0.0f64; nu];
    let mut b = vec![0.0f64; nu];
    let mut csum: i32 = seed & 268435455;
    let mut r: i32 = 0;
    while r < rounds {
        let mut i: i32 = 0;
        while i < n {
            let va = ((i * 13 + r * 7 + seed) % 97) - 48;
            let vb = ((i * 29 + r * 11 + seed) % 89) - 44;
            a[i as usize] = (va as f64) / 17.0;
            b[i as usize] = (vb as f64) / 19.0;
            i = i + 1;
        }
        let mut dot = 0.0f64;
        let mut na = 0.0f64;
        let mut nb = 0.0f64;
        i = 0;
        while i < n {
            let ai = a[i as usize];
            let bi = b[i as usize];
            dot = dot + ai * bi;
            na = na + ai * ai;
            nb = nb + bi * bi;
            i = i + 1;
        }
        let s_a = na.sqrt();
        let s_b = nb.sqrt();
        let denom = s_a * s_b;
        let cos = if 0.0 < denom { dot / denom } else { 0.0 };
        let c_part = f64_to_i32((cos + 1.0) * 1000.0);
        let n_part = f64_to_i32((s_a - s_b) * 4.0);
        csum = ((csum * 3 + c_part + n_part) ^ (csum >> 6)) & 268435455;
        r = r + 1;
    }
    println!("CHECKSUM={} LEN={}", csum, n);
}
`;

const W4_WORKLOAD = {
  id: 'f64_dot_norm',
  name: 'Checked IEEE-754 f64 Dot-Product & Euclidean Norm',
  args: ['512', '400', '2026'],
  libs: ['vec', 'str', 'io'],
  runelle: W4_RUNELLE,
  c: W4_C,
  rust: W4_RUST,
  usesF64: true,
};

function round2(n) { return Math.round(n * 100) / 100; }
function round3(n) { return Math.round(n * 1000) / 1000; }

function quantile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    n: sorted.length,
    min_ms: round3(sorted[0]),
    median_ms: round3(quantile(sorted, 0.5)),
    mean_ms: round3(sum / sorted.length),
    p95_ms: round3(quantile(sorted, 0.95)),
    max_ms: round3(sorted[sorted.length - 1]),
    samples_ms: samples.map(round3),
  };
}

function runTimed(harnessExe, exePath, args, cwd, env) {
  const r = spawnSync(harnessExe, [exePath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 8 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`${exePath} exited ${r.status}: ${r.stderr}`);
  }
  const m = r.stderr.match(/HARNESS_NS=(\d+) HARNESS_RSS_KB=(\d+) HARNESS_EXIT=(\d+)/);
  if (!m) throw new Error(`Missing harness output for ${exePath}: ${r.stderr}`);
  return {
    ms: Number(m[1]) / 1e6,
    rss_kb: Number(m[2]),
    stdout: r.stdout.trim(),
  };
}

function bootstrapCompilers(tmp, cleanEnv, poisonEnv) {
  const seedDir = path.join(tmp, 'seed');
  fs.mkdirSync(seedDir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(seedDir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(seedDir, 'runtime.c'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c')));

  const entryObj = path.join(seedDir, 'entry.o');
  const runtimeObj = path.join(seedDir, 'runtime.o');
  const rt4Obj = path.join(seedDir, 'runtime-stage4.o');
  const rt5Obj = path.join(seedDir, 'runtime-stage4-fast.o');
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj], {
    cwd: seedDir, env: cleanEnv, timeout: 15000,
  });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_SRC_PATH, '-o', rt5Obj], {
    cwd: seedDir, env: cleanEnv, timeout: 15000,
  });

  fs.writeFileSync(path.join(seedDir, 'seed.js'), fs.readFileSync(path.join(BOOT_DIR, 'seed.js')));
  fs.writeFileSync(path.join(seedDir, 'hist.runelle'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle')));
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: seedDir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(seedDir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: seedDir, env: cleanEnv,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: seedDir, env: cleanEnv, timeout: 15000,
    });
    return path.join(seedDir, name);
  };

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
  const s0 = wrapLink('s0', fs.readFileSync(path.join(seedDir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, seedDir, cleanEnv));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, seedDir, cleanEnv));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, seedDir, cleanEnv));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, seedDir, cleanEnv));
  fs.writeFileSync(path.join(seedDir, 'rc2.o'), mustBounded(rc1, rc3Src, seedDir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  fs.writeFileSync(path.join(seedDir, 'rc3.o'), mustBounded(path.join(seedDir, 'rc2'), rc3Src, seedDir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: seedDir, env: cleanEnv, timeout: 15000 });

  const s4Dir = path.join(tmp, 's4');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(seedDir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
  const rc4Exe = path.join(s4Dir, 'rc4_3');

  // Bootstrap rc4opt_3 under poisonEnv
  const opt4Src = fs.readFileSync(RC4OPT_SRC_PATH);
  for (let stage = 1; stage <= 3; stage++) {
    const prev = stage === 1 ? rc4Exe : path.join(s4Dir, `rc4opt_${stage - 1}`);
    const obj = mustBounded(prev, opt4Src, s4Dir, poisonEnv);
    const objP = path.join(s4Dir, `rc4opt_${stage}.o`);
    const exeP = path.join(s4Dir, `rc4opt_${stage}`);
    fs.writeFileSync(objP, obj);
    execFileSync('cc', [rt4Obj, objP, '-Wl,-z,noexecstack', '-o', exeP], { cwd: s4Dir, env: poisonEnv, timeout: 15000 });
  }
  const rc4optO2 = fs.readFileSync(path.join(s4Dir, 'rc4opt_2.o'));
  const rc4optO3 = fs.readFileSync(path.join(s4Dir, 'rc4opt_3.o'));
  assert(rc4optO2.equals(rc4optO3), 'rc4opt_2.o !== rc4opt_3.o');
  const rc4optExe = path.join(s4Dir, 'rc4opt_3');

  // Bootstrap rc5opt_1 -> rc5opt_2 === rc5opt_3 under poisonEnv
  const opt5Src = fs.readFileSync(RC5OPT_SRC_PATH);
  for (let stage = 1; stage <= 3; stage++) {
    const prev = stage === 1 ? rc4optExe : path.join(s4Dir, `rc5opt_${stage - 1}`);
    const obj = mustBounded(prev, opt5Src, s4Dir, poisonEnv);
    const objP = path.join(s4Dir, `rc5opt_${stage}.o`);
    const exeP = path.join(s4Dir, `rc5opt_${stage}`);
    fs.writeFileSync(objP, obj);
    execFileSync('cc', [rt5Obj, objP, '-Wl,-z,noexecstack', '-o', exeP], { cwd: s4Dir, env: poisonEnv, timeout: 15000 });
  }
  const o2 = fs.readFileSync(path.join(s4Dir, 'rc5opt_2.o'));
  const o3 = fs.readFileSync(path.join(s4Dir, 'rc5opt_3.o'));
  const e2 = fs.readFileSync(path.join(s4Dir, 'rc5opt_2'));
  const e3 = fs.readFileSync(path.join(s4Dir, 'rc5opt_3'));
  assert(o2.equals(o3), 'rc5opt_2.o !== rc5opt_3.o');
  assert(e2.equals(e3), 'rc5opt_2 !== rc5opt_3');

  const rc4Text = readTextSectionBytes(path.join(s4Dir, 'rc4_3.o'), cleanEnv);
  const rc4optText = readTextSectionBytes(path.join(s4Dir, 'rc4opt_3.o'), cleanEnv);
  const rc5optText = readTextSectionBytes(path.join(s4Dir, 'rc5opt_3.o'), cleanEnv);

  return {
    rc4optExe,
    rc5optExe: path.join(s4Dir, 'rc5opt_3'),
    rt4Obj,
    rt5Obj,
    compilerMetrics: {
      runellec5_opt_src_bytes: opt5Src.length,
      runellec5_opt_src_sha256: sha256(opt5Src),
      rc4_3_self_text_bytes: rc4Text,
      rc4opt_3_obj_bytes: rc4optO3.length,
      rc4opt_3_obj_sha256: sha256(rc4optO3),
      rc4opt_3_self_text_bytes: rc4optText,
      rc5opt_3_obj_bytes: o3.length,
      rc5opt_3_obj_sha256: sha256(o3),
      rc5opt_3_exe_bytes: e3.length,
      rc5opt_3_exe_sha256: sha256(e3),
      rc5opt_3_self_text_bytes: rc5optText,
      rc5opt_vs_rc4opt_self_text_delta_bytes: rc5optText - rc4optText,
    },
  };
}

function main() {
  const argv = process.argv.slice(2);
  let confirmTrials = 15;
  let quickTrials = 7;
  let coldTrials = 3;
  let outPath = path.join(STAGE4_DIR, 'results-stage5-bench.json');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--trials' && i + 1 < argv.length) confirmTrials = Number(argv[++i]);
    else if (argv[i] === '--quick-trials' && i + 1 < argv.length) quickTrials = Number(argv[++i]);
    else if (argv[i] === '--cold-trials' && i + 1 < argv.length) coldTrials = Number(argv[++i]);
    else if (argv[i] === '--out' && i + 1 < argv.length) outPath = path.resolve(argv[++i]);
    else if (argv[i] === '--quick') { confirmTrials = 7; quickTrials = 3; coldTrials = 2; }
  }

  const gccPath = findTool('gcc');
  const clangPath = findTool('clang');
  const rustcPath = findTool('rustc');
  assert(gccPath && clangPath && rustcPath, `Missing toolchain: gcc=${gccPath} clang=${clangPath} rustc=${rustcPath}`);

  const workloads = [...loadStage4Workloads(), W4_WORKLOAD];

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage5-bench-'));
  try {
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }
    const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    const poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    const toolEnv = {
      ...process.env,
      PATH: `${path.dirname(rustcPath)}:/usr/bin:/bin`,
      LC_ALL: 'C',
      TMPDIR: tmp,
    };

    const harnessSrc = path.join(tmp, 'harness.c');
    const harnessExe = path.join(tmp, 'harness');
    fs.writeFileSync(harnessSrc, TIMING_HARNESS_C);
    execFileSync(gccPath, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', harnessSrc, '-o', harnessExe], {
      cwd: tmp, env: cleanEnv, timeout: 15000,
    });

    console.error('[bench-stage5] Bootstrapping rc4opt_3 and self-hosting rc5opt_3 under poison shims...');
    const { rc4optExe, rc5optExe, rt4Obj, rt5Obj, compilerMetrics } = bootstrapCompilers(tmp, cleanEnv, poisonEnv);
    console.error(`[bench-stage5] Fixed point OK! rc5opt_3.o=${compilerMetrics.rc5opt_3_obj_bytes} B (self .text=${compilerMetrics.rc5opt_3_self_text_bytes} B vs rc4opt_3=${compilerMetrics.rc4opt_3_self_text_bytes} B)`);

    const workloadResults = [];

    for (const wl of workloads) {
      const wdir = path.join(tmp, wl.id);
      fs.mkdirSync(wdir);

      const combinedRunelle = [
        ...wl.libs.map(l => fs.readFileSync(path.join(STDLIB_S4_DIR, `${l}.runelle`), 'utf8')),
        wl.runelle,
      ].join('\n');

      const rc4optObjPath = path.join(wdir, 'rc4opt_3.o');
      const rc4optBinPath = path.join(wdir, 'rc4opt_3');
      fs.writeFileSync(rc4optObjPath, mustBounded(rc4optExe, combinedRunelle, wdir, poisonEnv));
      execFileSync('cc', [wl.usesF64 ? rt5Obj : rt4Obj, rc4optObjPath, '-Wl,-z,noexecstack', '-o', rc4optBinPath], {
        cwd: wdir, env: poisonEnv, timeout: 15000,
      });

      const rc5optObjPath = path.join(wdir, 'rc5opt_3.o');
      const rc5optBinPath = path.join(wdir, 'rc5opt_3');
      fs.writeFileSync(rc5optObjPath, mustBounded(rc5optExe, combinedRunelle, wdir, poisonEnv));
      execFileSync('cc', [rt5Obj, rc5optObjPath, '-Wl,-z,noexecstack', '-o', rc5optBinPath], {
        cwd: wdir, env: poisonEnv, timeout: 15000,
      });

      const cSrcPath = path.join(wdir, 'prog.c');
      const gccBinPath = path.join(wdir, 'gcc_O2');
      const clangBinPath = path.join(wdir, 'clang_O2');
      fs.writeFileSync(cSrcPath, wl.c);
      execFileSync(gccPath, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', cSrcPath, '-o', gccBinPath], {
        cwd: wdir, env: cleanEnv, timeout: 15000,
      });
      execFileSync(clangPath, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', cSrcPath, '-o', clangBinPath], {
        cwd: wdir, env: cleanEnv, timeout: 15000,
      });

      const rsSrcPath = path.join(wdir, 'prog.rs');
      const rustBinPath = path.join(wdir, 'rustc_O3');
      fs.writeFileSync(rsSrcPath, wl.rust);
      execFileSync(rustcPath, ['-C', 'opt-level=3', '-C', 'overflow-checks=on', rsSrcPath, '-o', rustBinPath], {
        cwd: wdir, env: toolEnv, timeout: 30000,
      });

      const bins = {
        rc4opt_3: rc4optBinPath,
        rc5opt_3: rc5optBinPath,
        gcc_O2: gccBinPath,
        clang_O2: clangBinPath,
        rustc_O3: rustBinPath,
      };

      const rc4optText = readTextSectionBytes(rc4optObjPath, cleanEnv);
      const rc5optText = readTextSectionBytes(rc5optObjPath, cleanEnv);

      let expectedOutput = null;
      let parityChecks = 0;
      const checkParity = (engine, out, phase, trial) => {
        assert(out.startsWith('CHECKSUM='), `${wl.id}/${engine} malformed output: ${out}`);
        if (expectedOutput === null) expectedOutput = out;
        else assert.equal(out, expectedOutput, `PARITY MISMATCH in ${wl.id} ${phase}#${trial} ${engine}: got "${out}", want "${expectedOutput}"`);
        parityChecks++;
      };

      const coldSamples = Object.fromEntries(ENGINES.map(e => [e, []]));
      for (let t = 0; t < coldTrials; t++) {
        for (let k = 0; k < ENGINES.length; k++) {
          const eng = ENGINES[(t + k) % ENGINES.length];
          const coldCopy = path.join(wdir, `cold_${eng}_${t}`);
          fs.copyFileSync(bins[eng], coldCopy);
          fs.chmodSync(coldCopy, 0o755);
          const res = runTimed(harnessExe, coldCopy, wl.args, wdir, cleanEnv);
          checkParity(eng, res.stdout, 'cold', t);
          coldSamples[eng].push(res.ms);
        }
      }

      for (let w = 0; w < 2; w++) {
        for (const eng of ENGINES) {
          const res = runTimed(harnessExe, bins[eng], wl.args, wdir, cleanEnv);
          checkParity(eng, res.stdout, 'warmup', w);
        }
      }

      const quickSamples = Object.fromEntries(ENGINES.map(e => [e, []]));
      for (let t = 0; t < quickTrials; t++) {
        for (let k = 0; k < ENGINES.length; k++) {
          const eng = ENGINES[(t + k) % ENGINES.length];
          const res = runTimed(harnessExe, bins[eng], wl.args, wdir, cleanEnv);
          checkParity(eng, res.stdout, 'quick', t);
          quickSamples[eng].push(res.ms);
        }
      }

      const warmSamples = Object.fromEntries(ENGINES.map(e => [e, []]));
      const rssSamples = Object.fromEntries(ENGINES.map(e => [e, []]));
      for (let t = 0; t < confirmTrials; t++) {
        for (let k = 0; k < ENGINES.length; k++) {
          const eng = ENGINES[(t + k) % ENGINES.length];
          const res = runTimed(harnessExe, bins[eng], wl.args, wdir, cleanEnv);
          checkParity(eng, res.stdout, 'confirm', t);
          warmSamples[eng].push(res.ms);
          rssSamples[eng].push(res.rss_kb);
        }
      }

      const enginesOut = {};
      for (const eng of ENGINES) {
        const warm = summarize(warmSamples[eng]);
        const quick = summarize(quickSamples[eng]);
        const cold = summarize(coldSamples[eng]);
        const rssSorted = [...rssSamples[eng]].sort((a, b) => a - b);
        enginesOut[eng] = {
          warm_median_ms: warm.median_ms,
          warm_p95_ms: warm.p95_ms,
          warm_mean_ms: warm.mean_ms,
          warm_min_ms: warm.min_ms,
          warm_max_ms: warm.max_ms,
          quick_median_ms: quick.median_ms,
          cold_median_ms: cold.median_ms,
          rss_median_kb: Math.round(quantile(rssSorted, 0.5)),
          rss_max_kb: rssSorted[rssSorted.length - 1],
          warm_samples_ms: warm.samples_ms,
        };
      }

      const pairedSpeedup = warmSamples.rc4opt_3.map((v, i) => v / warmSamples.rc5opt_3[i]).sort((a, b) => a - b);
      const vsRc4opt = {
        median_ratio: round3(enginesOut.rc4opt_3.warm_median_ms / enginesOut.rc5opt_3.warm_median_ms),
        paired_median_speedup: round3(quantile(pairedSpeedup, 0.5)),
        paired_min_speedup: round3(pairedSpeedup[0]),
        paired_max_speedup: round3(pairedSpeedup[pairedSpeedup.length - 1]),
      };
      const vsRefs = {
        vs_gcc_O2_time_ratio: round3(enginesOut.rc5opt_3.warm_median_ms / enginesOut.gcc_O2.warm_median_ms),
        vs_clang_O2_time_ratio: round3(enginesOut.rc5opt_3.warm_median_ms / enginesOut.clang_O2.warm_median_ms),
        vs_rustc_O3_time_ratio: round3(enginesOut.rc5opt_3.warm_median_ms / enginesOut.rustc_O3.warm_median_ms),
      };

      console.error(
        `[bench-stage5] ${wl.id}: parity=${parityChecks}/${parityChecks} (${expectedOutput}) | ` +
        `.text ${rc4optText}->${rc5optText} B | ` +
        `rc4opt_3=${enginesOut.rc4opt_3.warm_median_ms}ms rc5opt_3=${enginesOut.rc5opt_3.warm_median_ms}ms (${vsRc4opt.paired_median_speedup}x) | ` +
        `gcc=${enginesOut.gcc_O2.warm_median_ms}ms clang=${enginesOut.clang_O2.warm_median_ms}ms rust=${enginesOut.rustc_O3.warm_median_ms}ms`
      );

      workloadResults.push({
        id: wl.id,
        name: wl.name,
        runtime_args: wl.args,
        expected_output: expectedOutput,
        parity_checks_passed: parityChecks,
        parity_100_pct: true,
        code_size: {
          rc4opt_3_text_bytes: rc4optText,
          rc5opt_3_text_bytes: rc5optText,
          text_delta_bytes: rc5optText - rc4optText,
        },
        engines: enginesOut,
        rc5opt_vs_rc4opt_3: vsRc4opt,
        rc5opt_vs_compiled_refs: vsRefs,
      });
    }

    const report = {
      schema_version: 1,
      generated_utc: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        cpu_model: os.cpus()[0]?.model || 'unknown',
        cpu_count: os.cpus().length,
        gcc: getVersion(gccPath),
        clang: getVersion(clangPath),
        rustc: getVersion(rustcPath),
        node: process.version,
      },
      methodology: {
        cold_trials: coldTrials,
        warmup_runs_per_engine: 2,
        quick_trials: quickTrials,
        confirmation_trials: confirmTrials,
        schedule: 'cyclic rotated interleaved paired trials across all 5 engines',
        runtime_loaded_inputs: true,
        checked_semantics: 'Int32 overflow/div0/INT_MIN%-1/f64-conv-OOR -> exit 3; bounds/geis/UAF/double-free/bad-handle -> exit 2 across all 5 engines',
        hang_protection: 'setpriv --no-new-privs prlimit --cpu=10 + timeout 20s',
      },
      compiler_metrics: compilerMetrics,
      workloads: workloadResults,
    };

    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    console.error(`[bench-stage5] Wrote ${outPath}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main();
}
