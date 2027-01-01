#!/usr/bin/env node
'use strict';

// Runelle 2.0 (Stage-6) Native Benchmark Suite
//
// Compares Runelle 2.0 Stage-6 (`rc6_3`) vs C (`gcc -O2`) vs Node.js across
// 5 compute and systems kernels:
//   1. simd_f32_dot         - v4f32 SIMD vs C -O2 vs JS Float32Array
//   2. simd_f64_axpy        - v2f64 SIMD + tether vs C -O2 vs JS Float64Array
//   3. sret_vec3_transform  - multi-field sret struct ABI vs C -O2 vs JS objects
//   4. region_scratch_loop  - escape-to-region scratch allocs vs C malloc vs JS typed array
//   5. tether_byte_scan     - tether + ptr_get8 FNV-1a hashing vs C -O2 vs JS Buffer
//
// Also records per-kernel rc6_3 compile latency (ms), stripped native binary
// size (bytes), and ELF NEEDED verification (`libc.so.6` only).
//
// Usage:
//   node tools/bench/stage6-bench.mjs [--quick] [--trials N] [--json <path>]

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT6_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function parseArgs(argv) {
  const opts = {
    quick: false,
    trials: null,
    warmup: 1,
    jsonPath: null,
    rc6Path: process.env.RUNELLE_RC6 || null,
    rt6ObjPath: process.env.RUNELLE_RT6_OBJ || null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--quick') {
      opts.quick = true;
    } else if (a === '--trials') {
      opts.trials = Number(argv[++i]);
    } else if (a === '--warmup') {
      opts.warmup = Number(argv[++i]);
    } else if (a === '--json') {
      opts.jsonPath = path.resolve(argv[++i]);
    } else if (a === '--rc6') {
      opts.rc6Path = path.resolve(argv[++i]);
    } else if (a === '--rt6-obj') {
      opts.rt6ObjPath = path.resolve(argv[++i]);
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node tools/bench/stage6-bench.mjs [--quick] [--trials N] [--warmup N] [--json <path>] [--rc6 <bin>] [--rt6-obj <obj>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  if (opts.trials === null) {
    opts.trials = opts.quick ? 3 : 5;
  }
  if (!Number.isInteger(opts.trials) || opts.trials < 1) {
    throw new Error(`Invalid --trials value: ${opts.trials}`);
  }
  return opts;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round3(n) {
  return Number(n.toFixed(3));
}

function bitsToF64(bitsStr) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setBigUint64(0, BigInt(bitsStr), true);
  return dv.getFloat64(0, true);
}

function resolveToolchain(opts, workDir) {
  let rc6 = opts.rc6Path;
  if (!rc6 && fs.existsSync('/tmp/rc6_shared/rc6_3')) {
    rc6 = '/tmp/rc6_shared/rc6_3';
  }
  if (!rc6 || !fs.existsSync(rc6)) {
    throw new Error(
      'rc6_3 compiler binary not found. Provide --rc6 <path>, set RUNELLE_RC6, or stage /tmp/rc6_shared/rc6_3.'
    );
  }

  let rt6Obj = opts.rt6ObjPath;
  if (!rt6Obj && fs.existsSync('/tmp/rc6_shared/runtime-stage6-vheap.o')) {
    rt6Obj = '/tmp/rc6_shared/runtime-stage6-vheap.o';
  }
  if (!rt6Obj || !fs.existsSync(rt6Obj)) {
    rt6Obj = path.join(workDir, 'runtime-stage6-vheap.o');
    execFileSync(
      'gcc',
      ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_SRC, '-o', rt6Obj],
      { env: CLEAN_ENV, timeout: 30000 }
    );
  }
  return { rc6, rt6Obj };
}

function inspectElfHygiene(exePath, workDir) {
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn
    .split('\n')
    .filter((l) => l.includes('(NEEDED)'))
    .map((l) => {
      const m = l.match(/\[([^\]]+)\]/);
      return m ? m[1] : l.trim();
    });
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const gnuStackRw = /GNU_STACK.* RW /.test(ph);

  const strippedPath = path.join(workDir, `${path.basename(exePath)}.stripped`);
  fs.copyFileSync(exePath, strippedPath);
  execFileSync('strip', ['--strip-all', strippedPath], { env: CLEAN_ENV, timeout: 15000 });
  const strippedBytes = fs.statSync(strippedPath).size;
  const unstrippedBytes = fs.statSync(exePath).size;

  return {
    needed,
    libcOnly: needed.length === 1 && needed[0] === 'libc.so.6',
    gnuStackRw,
    unstrippedBytes,
    strippedBytes,
  };
}

// ============================================================================
// Benchmark Kernel Definitions (Runelle 2.0 Stage-6, C -O2, Node.js)
// ============================================================================

const PARSE_ARG_RUNELLE = `
fn parse_arg_i64(idx: i64, def: i64) -> i64 {
  if r6_argc() <= idx {
    return def
  }
  let h: Handle = r6_argv(idx)
  let mut acc: i64 = 0i64
  tether h as p, n {
    let mut i: u64 = 0u64
    while i < n {
      let c: i64 = ptr_get8(p, i, n)
      if c >= 48i64 && c <= 57i64 {
        acc = acc * 10i64 + (c - 48i64)
      }
      i = i + 1u64
    }
  }
  r6_free(h)
  return acc
}
`;

function buildWorkloads(quick) {
  return [
    // ------------------------------------------------------------------------
    // 1. simd_f32_dot: 4-wide v4f32 SIMD vs C -O2 vs JS Float32Array
    // ------------------------------------------------------------------------
    {
      name: 'simd_f32_dot',
      description: '4-wide f32 vector recurrence & dot reduction (v4f32 SIMD vs C -O2 vs JS Float32Array)',
      iters: quick ? 1500000 : 20000000,
      checkMode: 'rel_f64',
      relTol: 1e-4,
      runelleSrc: `program
extern fn r6_argc() -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_clock_ns() -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_live_handles() -> u64
${PARSE_ARG_RUNELLE}
fn bench_v4f32_dot(n: i64) -> f32 {
  let mut a: v4f32 = v4f32_make(0.25f32, 0.50f32, 0.75f32, 1.00f32)
  let mut b: v4f32 = v4f32_make(1.00f32, 0.75f32, 0.50f32, 0.25f32)
  let mut acc: v4f32 = v4f32_splat(0.0f32)
  let da: v4f32 = v4f32_splat(0.99999f32)
  let db: v4f32 = v4f32_splat(0.99998f32)
  let sa: v4f32 = v4f32_make(0.00001f32, 0.00002f32, 0.00003f32, 0.00004f32)
  let sb: v4f32 = v4f32_make(0.00004f32, 0.00003f32, 0.00002f32, 0.00001f32)
  let mut i: i64 = 0i64
  while i < n {
    acc = acc + a * b
    a = a * da + sa
    b = b * db + sb
    i = i + 1i64
  }
  return v4f32_hsum(acc)
}

fn main() -> i64 {
  let n: i64 = parse_arg_i64(1i64, 1500000i64)
  let t0: u64 = r6_clock_ns()
  let res: f32 = bench_v4f32_dot(n)
  let t1: u64 = r6_clock_ns()
  r6_print_u64(r6_f64_to_bits(f64_from_f32(res)))
  r6_print_u64(t1 - t0)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`,
      cSrc: `#define _POSIX_C_SOURCE 200809L
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

__attribute__((noinline))
static float bench_f32_dot(int64_t n) {
  float a[4] = {0.25f, 0.50f, 0.75f, 1.00f};
  float b[4] = {1.00f, 0.75f, 0.50f, 0.25f};
  float acc[4] = {0.0f, 0.0f, 0.0f, 0.0f};
  const float da = 0.99999f;
  const float db = 0.99998f;
  const float sa[4] = {0.00001f, 0.00002f, 0.00003f, 0.00004f};
  const float sb[4] = {0.00004f, 0.00003f, 0.00002f, 0.00001f};
  for (int64_t i = 0; i < n; i++) {
    for (int k = 0; k < 4; k++) {
      acc[k] = acc[k] + a[k] * b[k];
      a[k] = a[k] * da + sa[k];
      b[k] = b[k] * db + sb[k];
    }
  }
  return (acc[0] + acc[2]) + (acc[1] + acc[3]);
}

int main(int argc, char **argv) {
  int64_t n = argc > 1 ? atoll(argv[1]) : 1500000LL;
  uint64_t t0 = now_ns();
  float res = bench_f32_dot(n);
  uint64_t t1 = now_ns();
  double d = (double)res;
  uint64_t bits = 0;
  memcpy(&bits, &d, 8);
  printf("%" PRIu64 "\\n%" PRIu64 "\\n", bits, t1 - t0);
  return 0;
}
`,
      runJs(n) {
        const a = new Float32Array([0.25, 0.5, 0.75, 1.0]);
        const b = new Float32Array([1.0, 0.75, 0.5, 0.25]);
        const acc = new Float32Array(4);
        const da = Math.fround(0.99999);
        const db = Math.fround(0.99998);
        const sa = new Float32Array([0.00001, 0.00002, 0.00003, 0.00004]);
        const sb = new Float32Array([0.00004, 0.00003, 0.00002, 0.00001]);
        const t0 = process.hrtime.bigint();
        for (let i = 0; i < n; i++) {
          for (let k = 0; k < 4; k++) {
            acc[k] = acc[k] + Math.fround(a[k] * b[k]);
            a[k] = Math.fround(a[k] * da) + sa[k];
            b[k] = Math.fround(b[k] * db) + sb[k];
          }
        }
        const res = Math.fround(Math.fround(acc[0] + acc[2]) + Math.fround(acc[1] + acc[3]));
        const t1 = process.hrtime.bigint();
        return { value: res, elapsedNs: Number(t1 - t0) };
      },
    },

    // ------------------------------------------------------------------------
    // 2. simd_f64_axpy: 2-wide v2f64 SIMD vs C -O2 vs JS Float64Array
    // ------------------------------------------------------------------------
    {
      name: 'simd_f64_axpy',
      description: '2-wide f64 vector AXPY recurrence (v2f64 SIMD vs C -O2 vs JS Float64Array)',
      iters: quick ? 1500000 : 20000000,
      checkMode: 'rel_f64',
      relTol: 1e-6,
      runelleSrc: `program
extern fn r6_argc() -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_clock_ns() -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_live_handles() -> u64
${PARSE_ARG_RUNELLE}
fn axpy_v2f64_leaf(px: u64, py: u64, n: u64, steps: i64) -> f64 {
  let mut vx: v2f64 = v2f64_make(ptr_getf64(px, 0u64, n), ptr_getf64(px, 1u64, n))
  let mut vy: v2f64 = v2f64_make(ptr_getf64(py, 0u64, n), ptr_getf64(py, 1u64, n))
  let alpha: v2f64 = v2f64_splat(0.5)
  let beta: v2f64 = v2f64_splat(0.999999)
  let gamma: v2f64 = v2f64_make(0.0000015, 0.0000025)
  let mut i: i64 = 0i64
  while i < steps {
    vy = alpha * vx + vy
    vx = beta * vx + gamma
    i = i + 1i64
  }
  ptr_setf64(py, 0u64, n, v2f64_lo(vy))
  ptr_setf64(py, 1u64, n, v2f64_hi(vy))
  return v2f64_hsum(vy)
}

fn main() -> i64 {
  let steps: i64 = parse_arg_i64(1i64, 1500000i64)
  let hx: Handle = r6_alloc(16u64)
  let hy: Handle = r6_alloc(16u64)
  tether hx as px, nx {
    tether hy as py, ny {
      let n: u64 = nx / 8u64
      geis n == ny / 8u64
      ptr_setf64(px, 0u64, n, 1.25)
      ptr_setf64(px, 1u64, n, 2.75)
      ptr_setf64(py, 0u64, n, 0.5)
      ptr_setf64(py, 1u64, n, 0.75)
      let t0: u64 = r6_clock_ns()
      let res: f64 = axpy_v2f64_leaf(px, py, n, steps)
      let t1: u64 = r6_clock_ns()
      r6_print_u64(r6_f64_to_bits(res))
      r6_print_u64(t1 - t0)
    }
  }
  r6_free(hx)
  r6_free(hy)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`,
      cSrc: `#define _POSIX_C_SOURCE 200809L
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

__attribute__((noinline))
static double bench_axpy_c(double *restrict x, double *restrict y, int64_t steps) {
  double vx0 = x[0], vx1 = x[1];
  double vy0 = y[0], vy1 = y[1];
  const double alpha = 0.5;
  const double beta = 0.999999;
  const double g0 = 0.0000015, g1 = 0.0000025;
  for (int64_t i = 0; i < steps; i++) {
    vy0 = alpha * vx0 + vy0;
    vy1 = alpha * vx1 + vy1;
    vx0 = beta * vx0 + g0;
    vx1 = beta * vx1 + g1;
  }
  y[0] = vy0;
  y[1] = vy1;
  return vy0 + vy1;
}

int main(int argc, char **argv) {
  int64_t steps = argc > 1 ? atoll(argv[1]) : 1500000LL;
  double x[2] = {1.25, 2.75};
  double y[2] = {0.5, 0.75};
  uint64_t t0 = now_ns();
  double res = bench_axpy_c(x, y, steps);
  uint64_t t1 = now_ns();
  uint64_t bits = 0;
  memcpy(&bits, &res, 8);
  printf("%" PRIu64 "\\n%" PRIu64 "\\n", bits, t1 - t0);
  return 0;
}
`,
      runJs(steps) {
        const x = new Float64Array([1.25, 2.75]);
        const y = new Float64Array([0.5, 0.75]);
        const alpha = 0.5;
        const beta = 0.999999;
        const g = new Float64Array([0.0000015, 0.0000025]);
        const t0 = process.hrtime.bigint();
        for (let i = 0; i < steps; i++) {
          y[0] = alpha * x[0] + y[0];
          y[1] = alpha * x[1] + y[1];
          x[0] = beta * x[0] + g[0];
          x[1] = beta * x[1] + g[1];
        }
        const sum = y[0] + y[1];
        const t1 = process.hrtime.bigint();
        return { value: sum, elapsedNs: Number(t1 - t0) };
      },
    },

    // ------------------------------------------------------------------------
    // 3. sret_vec3_transform: 3-field sret struct return ABI vs C -O2 vs JS objects
    // ------------------------------------------------------------------------
    {
      name: 'sret_vec3_transform',
      description: '3-field Vec3 value-struct transform loop (sret ABI vs C -O2 vs JS objects)',
      iters: quick ? 600000 : 8000000,
      checkMode: 'rel_f64',
      relTol: 1e-5,
      runelleSrc: `program
struct Vec3 {
  x: f64,
  y: f64,
  z: f64,
}

extern fn r6_argc() -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_clock_ns() -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_live_handles() -> u64
${PARSE_ARG_RUNELLE}
export fn step_vec3(v: Vec3, c: f64, s: f64, dz: f64) -> Vec3 {
  let nx: f64 = v.x * c - v.y * s
  let ny: f64 = v.x * s + v.y * c
  let nz: f64 = v.z * 0.999999 + dz
  return Vec3 { x: nx, y: ny, z: nz }
}

fn main() -> i64 {
  let n: i64 = parse_arg_i64(1i64, 600000i64)
  let mut v: Vec3 = Vec3 { x: 1.0, y: 0.5, z: 0.25 }
  let c: f64 = 0.9999995
  let s: f64 = 0.001
  let dz: f64 = 0.0001
  let t0: u64 = r6_clock_ns()
  let mut i: i64 = 0i64
  while i < n {
    v = step_vec3(v, c, s, dz)
    i = i + 1i64
  }
  let t1: u64 = r6_clock_ns()
  r6_print_u64(r6_f64_to_bits(v.x + v.y + v.z))
  r6_print_u64(t1 - t0)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`,
      cSrc: `#define _POSIX_C_SOURCE 200809L
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

typedef struct {
  double x;
  double y;
  double z;
} Vec3;

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

__attribute__((noinline))
static Vec3 step_vec3(Vec3 v, double c, double s, double dz) {
  Vec3 out;
  out.x = v.x * c - v.y * s;
  out.y = v.x * s + v.y * c;
  out.z = v.z * 0.999999 + dz;
  return out;
}

int main(int argc, char **argv) {
  int64_t n = argc > 1 ? atoll(argv[1]) : 600000LL;
  Vec3 v = {1.0, 0.5, 0.25};
  const double c = 0.9999995;
  const double s = 0.001;
  const double dz = 0.0001;
  uint64_t t0 = now_ns();
  for (int64_t i = 0; i < n; i++) {
    v = step_vec3(v, c, s, dz);
  }
  uint64_t t1 = now_ns();
  double sum = v.x + v.y + v.z;
  uint64_t bits = 0;
  memcpy(&bits, &sum, 8);
  printf("%" PRIu64 "\\n%" PRIu64 "\\n", bits, t1 - t0);
  return 0;
}
`,
      runJs(n) {
        function stepVec3(v, c, s, dz) {
          return {
            x: v.x * c - v.y * s,
            y: v.x * s + v.y * c,
            z: v.z * 0.999999 + dz,
          };
        }
        let v = { x: 1.0, y: 0.5, z: 0.25 };
        const c = 0.9999995;
        const s = 0.001;
        const dz = 0.0001;
        const t0 = process.hrtime.bigint();
        for (let i = 0; i < n; i++) {
          v = stepVec3(v, c, s, dz);
        }
        const t1 = process.hrtime.bigint();
        return { value: v.x + v.y + v.z, elapsedNs: Number(t1 - t0) };
      },
    },

    // ------------------------------------------------------------------------
    // 4. region_scratch_loop: escape-to-region scratch allocs vs C malloc vs JS
    // ------------------------------------------------------------------------
    {
      name: 'region_scratch_loop',
      description: 'Per-iteration 256B scratch buffer alloc/fill/reduce (escape-to-region vs C malloc vs JS)',
      iters: quick ? 80000 : 1000000,
      checkMode: 'exact_i64',
      runelleSrc: `program
extern fn r6_argc() -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_region_enter() -> u64
extern fn r6_region_alloc_u64(bytes: u64) -> u64
extern fn r6_region_exit(mark: u64) -> i64
extern fn r6_vheap_alloc_count() -> u64
extern fn r6_vheap_live_handles() -> u64
extern fn r6_clock_ns() -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
${PARSE_ARG_RUNELLE}
// opt_escape_to_region() lowers this 256B scratch buffer to region frames (0 vheap allocs!)
export fn scratch_step(seed: i64) -> i64 {
  let buf: Handle = r6_alloc(256u64)
  let base: u64 = u64(seed & 1023i64)
  let mut i: u64 = 0u64
  while i < 32u64 {
    r6_set64(buf, i, i64((base + i * 7u64) ^ (i * 13u64)))
    i = i + 1u64
  }
  let mut acc: i64 = 0i64
  let mut j: u64 = 0u64
  while j < 32u64 {
    acc = acc + r6_get64(buf, j)
    j = j + 1u64
  }
  r6_free(buf)
  return acc
}

fn main() -> i64 {
  let n: i64 = parse_arg_i64(1i64, 80000i64)
  let before: u64 = r6_vheap_alloc_count()
  let t0: u64 = r6_clock_ns()
  let outer_mark: u64 = r6_region_enter()
  let _slab_pin: u64 = r6_region_alloc_u64(8u64)
  let mut total: i64 = 0i64
  let mut k: i64 = 0i64
  while k < n {
    total = total + scratch_step(k)
    k = k + 1i64
  }
  r6_region_exit(outer_mark)
  let t1: u64 = r6_clock_ns()
  let after: u64 = r6_vheap_alloc_count()
  geis (after - before) == 0u64
  r6_print_i64(total)
  r6_print_u64(t1 - t0)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`,
      cSrc: `#define _POSIX_C_SOURCE 200809L
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static volatile size_t g_scratch_sz = 256;

__attribute__((noinline))
static int64_t scratch_step_c(int64_t seed) {
  int64_t *buf = (int64_t *)malloc(g_scratch_sz);
  int64_t base = seed & 1023LL;
  for (int64_t i = 0; i < 32; i++) {
    buf[i] = (base + i * 7LL) ^ (i * 13LL);
  }
  int64_t acc = 0;
  for (int64_t j = 0; j < 32; j++) {
    acc += buf[j];
  }
  free(buf);
  return acc;
}

int main(int argc, char **argv) {
  int64_t n = argc > 1 ? atoll(argv[1]) : 80000LL;
  uint64_t t0 = now_ns();
  int64_t total = 0;
  for (int64_t k = 0; k < n; k++) {
    total += scratch_step_c(k);
  }
  uint64_t t1 = now_ns();
  printf("%" PRId64 "\\n%" PRIu64 "\\n", total, t1 - t0);
  return 0;
}
`,
      runJs(n) {
        function scratchStep(seed) {
          const buf = new Int32Array(32);
          const base = seed & 1023;
          for (let i = 0; i < 32; i++) {
            buf[i] = (base + i * 7) ^ (i * 13);
          }
          let acc = 0;
          for (let j = 0; j < 32; j++) {
            acc += buf[j];
          }
          return acc;
        }
        const t0 = process.hrtime.bigint();
        let total = 0;
        for (let k = 0; k < n; k++) {
          total += scratchStep(k);
        }
        const t1 = process.hrtime.bigint();
        return { value: String(total), elapsedNs: Number(t1 - t0) };
      },
    },

    // ------------------------------------------------------------------------
    // 5. tether_byte_scan: tether + ptr_get8 FNV-1a hashing vs C -O2 vs JS Buffer
    // ------------------------------------------------------------------------
    {
      name: 'tether_byte_scan',
      description: '64 KiB FNV-1a 64-bit byte scan (tether + ptr_get8 vs C -O2 vs JS Buffer)',
      iters: quick ? 40 : 600,
      checkMode: 'exact_u64',
      runelleSrc: `program
extern fn r6_argc() -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_clock_ns() -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64
${PARSE_ARG_RUNELLE}
fn fnv1a_leaf(p: u64, n: u64, reps: i64) -> u64 {
  let mut h: u64 = 14695981039346656037u64
  let prime: u64 = 1099511628211u64
  let mut r: i64 = 0i64
  while r < reps {
    let mut i: u64 = 0u64
    while i < n {
      h = (h ^ u64(ptr_get8(p, i, n))) * prime
      i = i + 1u64
    }
    r = r + 1i64
  }
  return h
}

export fn fnv1a_scan(buf: Handle, reps: i64) -> u64 {
  let mut h: u64 = 0u64
  tether buf as p, n {
    h = fnv1a_leaf(p, n, reps)
  }
  return h
}

fn main() -> i64 {
  let reps: i64 = parse_arg_i64(1i64, 40i64)
  let bytes: u64 = 65536u64
  let buf: Handle = r6_alloc(bytes)
  tether buf as p, n {
    let mut i: u64 = 0u64
    while i < n {
      ptr_set8(p, i, n, i64((i * 31u64 + 17u64) & 255u64))
      i = i + 1u64
    }
  }
  let t0: u64 = r6_clock_ns()
  let digest: u64 = fnv1a_scan(buf, reps)
  let t1: u64 = r6_clock_ns()
  r6_free(buf)
  r6_print_u64(digest)
  r6_print_u64(t1 - t0)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`,
      cSrc: `#define _POSIX_C_SOURCE 200809L
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

__attribute__((noinline))
static uint64_t fnv1a_scan_c(const uint8_t *buf, size_t n, int64_t reps) {
  uint64_t h = 14695981039346656037ULL;
  const uint64_t prime = 1099511628211ULL;
  for (int64_t r = 0; r < reps; r++) {
    for (size_t i = 0; i < n; i++) {
      h = (h ^ (uint64_t)buf[i]) * prime;
    }
  }
  return h;
}

int main(int argc, char **argv) {
  int64_t reps = argc > 1 ? atoll(argv[1]) : 40LL;
  size_t n = 65536;
  uint8_t *buf = (uint8_t *)malloc(n);
  for (size_t i = 0; i < n; i++) {
    buf[i] = (uint8_t)((i * 31U + 17U) & 255U);
  }
  uint64_t t0 = now_ns();
  uint64_t digest = fnv1a_scan_c(buf, n, reps);
  uint64_t t1 = now_ns();
  free(buf);
  printf("%" PRIu64 "\\n%" PRIu64 "\\n", digest, t1 - t0);
  return 0;
}
`,
      runJs(reps) {
        const n = 65536;
        const buf = Buffer.allocUnsafe(n);
        for (let i = 0; i < n; i++) {
          buf[i] = (i * 31 + 17) & 255;
        }
        const prime = 1099511628211n;
        const mask = (1n << 64n) - 1n;
        const t0 = process.hrtime.bigint();
        let h = 14695981039346656037n;
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < n; i++) {
            h = ((h ^ BigInt(buf[i])) * prime) & mask;
          }
        }
        const t1 = process.hrtime.bigint();
        return { value: h.toString(), elapsedNs: Number(t1 - t0) };
      },
    },
  ];
}

function runNativeTimed(exePath, iterArg, trials, warmup) {
  const runOnce = () => {
    const r = spawnSync(exePath, [String(iterArg)], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
    if (r.status !== 0) {
      throw new Error(`${exePath} exited ${r.status}: ${r.stderr || ''}`);
    }
    const lines = r.stdout.trim().split(/\r?\n/);
    if (lines.length < 2) {
      throw new Error(`Unexpected output from ${exePath}: ${JSON.stringify(r.stdout)}`);
    }
    return { rawChecksum: lines[0].trim(), elapsedNs: Number(lines[1].trim()) };
  };

  for (let i = 0; i < warmup; i++) runOnce();
  let checksum = null;
  const timesMs = [];
  for (let i = 0; i < trials; i++) {
    const out = runOnce();
    if (checksum === null) checksum = out.rawChecksum;
    else if (checksum !== out.rawChecksum) {
      throw new Error(`Non-deterministic checksum from ${exePath}: ${checksum} vs ${out.rawChecksum}`);
    }
    timesMs.push(out.elapsedNs / 1e6);
  }
  return {
    rawChecksum: checksum,
    medianMs: round3(median(timesMs)),
    minMs: round3(Math.min(...timesMs)),
    maxMs: round3(Math.max(...timesMs)),
  };
}

function runJsTimed(fn, iterArg, trials, warmup) {
  for (let i = 0; i < warmup; i++) fn(iterArg);
  let value = null;
  const timesMs = [];
  for (let i = 0; i < trials; i++) {
    const out = fn(iterArg);
    if (value === null) value = out.value;
    timesMs.push(out.elapsedNs / 1e6);
  }
  return {
    value,
    medianMs: round3(median(timesMs)),
    minMs: round3(Math.min(...timesMs)),
    maxMs: round3(Math.max(...timesMs)),
  };
}

function verifyCorrectness(wl, r6Out, cOut, jsOut) {
  if (wl.checkMode === 'rel_f64') {
    const rv = bitsToF64(r6Out.rawChecksum);
    const cv = bitsToF64(cOut.rawChecksum);
    const jv = Number(jsOut.value);
    const denom = Math.max(1e-12, Math.abs(cv));
    const errRC = Math.abs(rv - cv) / denom;
    const errRJ = Math.abs(rv - jv) / Math.max(1e-12, Math.abs(jv));
    const ok = Number.isFinite(rv) && errRC <= wl.relTol && errRJ <= wl.relTol;
    return {
      ok,
      runelleVal: Number(rv.toPrecision(10)),
      cVal: Number(cv.toPrecision(10)),
      jsVal: Number(jv.toPrecision(10)),
      relErrVsC: Number(errRC.toExponential(3)),
    };
  }
  const rv = r6Out.rawChecksum;
  const cv = cOut.rawChecksum;
  const jv = String(jsOut.value);
  return {
    ok: rv === cv && rv === jv,
    runelleVal: rv,
    cVal: cv,
    jsVal: jv,
  };
}

function printMarkdownTable(report) {
  console.log(`\nRunelle 2.0 Stage-6 Native Benchmark Suite (${report.mode}, ${report.trials} trials, ${report.platform})`);
  console.log(`Compiler: ${path.basename(report.toolchain.rc6)} | C: ${report.toolchain.gccVersion} | Node: ${report.toolchain.nodeVersion}\n`);
  console.log('| Workload | Runelle 2.0 (ms) | C `gcc -O2` (ms) | Node.js (ms) | vs C | vs Node.js | `rc6_3` Compile (ms) | Stripped Bin (B) | NEEDED | Check |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const w of report.workloads) {
    const vsC = w.ratios.cOverRunelle >= 1
      ? `${w.ratios.cOverRunelle.toFixed(2)}x faster`
      : `${w.ratios.runelleOverC.toFixed(2)}x of C`;
    const vsJs = `${w.ratios.nodeOverRunelle.toFixed(2)}x`;
    const neededStr = w.hygiene.libcOnly ? 'libc.so.6' : w.hygiene.needed.join(',');
    console.log(
      `| \`${w.name}\` | ${w.runelle.medianMs.toFixed(3)} | ${w.c.medianMs.toFixed(3)} | ${w.node.medianMs.toFixed(3)} | ${vsC} | ${vsJs} | ${w.compileMs.toFixed(2)} | ${w.hygiene.strippedBytes} | ${neededStr} | ${w.correctness.ok ? 'PASS' : 'FAIL'} |`
    );
  }
  console.log('');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-bench-'));
  try {
    const { rc6, rt6Obj } = resolveToolchain(opts, workDir);
    const gccVer = execFileSync('gcc', ['--version'], { encoding: 'utf8', env: CLEAN_ENV }).split('\n')[0].trim();
    const workloads = buildWorkloads(opts.quick);
    const results = [];

    for (const wl of workloads) {
      const r6SrcPath = path.join(workDir, `${wl.name}.runelle`);
      const r6ObjPath = path.join(workDir, `${wl.name}.o`);
      const r6ExePath = path.join(workDir, `${wl.name}_r6`);
      fs.writeFileSync(r6SrcPath, wl.runelleSrc);

      const ct0 = process.hrtime.bigint();
      const cr = spawnSync(rc6, [r6SrcPath, '-o', r6ObjPath], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
      const ct1 = process.hrtime.bigint();
      if (cr.status !== 0) {
        throw new Error(`rc6_3 failed on ${wl.name}: ${cr.stderr || cr.stdout}`);
      }
      const compileMs = round3(Number(ct1 - ct0) / 1e6);

      execFileSync('gcc', ['-no-pie', r6ObjPath, rt6Obj, '-Wl,-z,noexecstack', '-o', r6ExePath], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      const hygiene = inspectElfHygiene(r6ExePath, workDir);
      if (!hygiene.libcOnly || !hygiene.gnuStackRw) {
        throw new Error(`ELF hygiene failed for ${wl.name}: ${JSON.stringify(hygiene)}`);
      }

      const cSrcPath = path.join(workDir, `${wl.name}.c`);
      const cExePath = path.join(workDir, `${wl.name}_c`);
      fs.writeFileSync(cSrcPath, wl.cSrc);
      execFileSync('gcc', ['-std=c11', '-O2', cSrcPath, '-o', cExePath], { env: CLEAN_ENV, timeout: 30000 });

      const r6Out = runNativeTimed(r6ExePath, wl.iters, opts.trials, opts.warmup);
      const cOut = runNativeTimed(cExePath, wl.iters, opts.trials, opts.warmup);
      const jsOut = runJsTimed(wl.runJs, wl.iters, opts.trials, opts.warmup);
      const correctness = verifyCorrectness(wl, r6Out, cOut, jsOut);
      if (!correctness.ok) {
        throw new Error(`Correctness mismatch on ${wl.name}: ${JSON.stringify(correctness)}`);
      }

      const safeR6 = Math.max(0.001, r6Out.medianMs);
      const safeC = Math.max(0.001, cOut.medianMs);
      results.push({
        name: wl.name,
        description: wl.description,
        iterations: wl.iters,
        compileMs,
        hygiene,
        runelle: { medianMs: r6Out.medianMs, minMs: r6Out.minMs, maxMs: r6Out.maxMs },
        c: { medianMs: cOut.medianMs, minMs: cOut.minMs, maxMs: cOut.maxMs },
        node: { medianMs: jsOut.medianMs, minMs: jsOut.minMs, maxMs: jsOut.maxMs },
        ratios: {
          runelleOverC: round3(safeR6 / safeC),
          cOverRunelle: round3(safeC / safeR6),
          nodeOverRunelle: round3(jsOut.medianMs / safeR6),
        },
        correctness,
      });
    }

    const report = {
      schema: 'runelle.stage6-bench.v1',
      timestamp: new Date().toISOString(),
      mode: opts.quick ? 'quick' : 'full',
      platform: `${process.platform}-${process.arch}`,
      trials: opts.trials,
      warmup: opts.warmup,
      toolchain: {
        rc6: path.basename(rc6),
        gccVersion: gccVer,
        nodeVersion: process.version,
      },
      workloads: results,
    };

    printMarkdownTable(report);

    if (opts.jsonPath) {
      fs.mkdirSync(path.dirname(opts.jsonPath), { recursive: true });
      fs.writeFileSync(opts.jsonPath, JSON.stringify(report, null, 2) + '\n');
      console.log(`Wrote benchmark JSON to ${opts.jsonPath}`);
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
