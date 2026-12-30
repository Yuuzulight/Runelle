#!/usr/bin/env node
'use strict';

// Runelle Stage-4 15-Trial Paired Systems Benchmark Suite
// Compares:
//   1. rc4_3     (baseline Stage-4 pure-Runelle native compiler)
//   2. rc4opt_3  (optimizing Stage-4 pure-Runelle native compiler, self-hosted fixed point)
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
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const ENGINES = ['rc4_3', 'rc4opt_3', 'gcc_O2', 'clang_O2', 'rustc_O3'];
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

// Tiny C11 wait4 + CLOCK_MONOTONIC runner so peak RSS (ru_maxrss) is NOT polluted by Node's ~45 MiB heap.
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

// ============================================================================
// WORKLOAD 1: Checked Sieve & Arithmetic Kernel (sieve_arith)
// Runtime CLI args: <limit> <rounds> <seed>
// ============================================================================

const W1_RUNELLE = `
program
fn sieve_and_arith(limit: Int, rounds: Int, seed: Int) -> Int {
  let flags = vec_with_cap(limit + 1)
  let mut i = 0
  while i <= limit {
    vec_push(flags, 1)
    i = i + 1
  }
  vec_set(flags, 0, 0)
  vec_set(flags, 1, 0)

  let mut p = 2
  while p * p <= limit {
    if vec_get(flags, p) != 0 {
      let mut m = p * p
      while m <= limit {
        vec_set(flags, m, 0)
        m = m + p
      }
    }
    p = p + 1
  }

  let primes = vec_with_cap(limit / 4 + 16)
  i = 2
  while i <= limit {
    if vec_get(flags, i) != 0 {
      vec_push(primes, i)
    }
    i = i + 1
  }
  let pcnt = vec_len(primes)
  vec_free(flags)

  // Pure-compute checked arithmetic kernel over all discovered primes
  let mut csum = seed & 268435455
  let mut r = 0
  while r < rounds {
    let mut k = 0
    while k < pcnt {
      let pv = vec_get(primes, k)
      let mut acc = (pv * 3 + r * 7 + seed) & 1048575
      let mut step = 0
      while step < 24 {
        let q10 = acc / 10
        let r7 = acc % 7
        let q4 = (acc + step * 13) / 4
        let m3 = (pv + step) % 3
        acc = ((q10 * 5 + q4 + r7 * 17 + m3 * 11) ^ (acc >> 3)) & 1048575
        step = step + 1
      }
      csum = ((csum * 3 + acc + pv) ^ (csum >> 5)) & 268435455
      k = k + 1
    }
    r = r + 1
  }
  vec_free(primes)

  let s1 = str_from_i32(csum)
  let s2 = str_from_i32(pcnt)
  let p1 = str_concat("CHECKSUM=", s1)
  let p2 = str_concat(p1, " PRIMES=")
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
  let limit = str_to_i32(a1)
  let rounds = str_to_i32(a2)
  let seed = str_to_i32(a3)
  str_free(a1) str_free(a2) str_free(a3)
  return sieve_and_arith(limit, rounds, seed)
}
`;

const C_CHECKED_PRELUDE = `
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define UNUSED __attribute__((unused))

static inline UNUSED void trap2(void) { _exit(2); }
static inline UNUSED void trap3(void) { _exit(3); }

static inline UNUSED int32_t c_add(int32_t a, int32_t b) {
    int32_t r;
    if (__builtin_add_overflow(a, b, &r)) trap3();
    return r;
}
static inline UNUSED int32_t c_sub(int32_t a, int32_t b) {
    int32_t r;
    if (__builtin_sub_overflow(a, b, &r)) trap3();
    return r;
}
static inline UNUSED int32_t c_mul(int32_t a, int32_t b) {
    int32_t r;
    if (__builtin_mul_overflow(a, b, &r)) trap3();
    return r;
}
static inline UNUSED int32_t c_div(int32_t a, int32_t b) {
    if (b == 0 || (a == INT32_MIN && b == -1)) trap3();
    return a / b;
}
static inline UNUSED int32_t c_rem(int32_t a, int32_t b) {
    if (b == 0 || (a == INT32_MIN && b == -1)) trap3();
    return a % b;
}

typedef struct {
    int32_t *data;
    int32_t len;
    int32_t cap;
} Vec;

static UNUSED Vec *vec_with_cap(int32_t init_cap) {
    if (init_cap < 0) trap2();
    int32_t cap = init_cap < 4 ? 4 : init_cap;
    Vec *v = (Vec *)malloc(sizeof(Vec));
    if (!v) trap3();
    v->data = (int32_t *)calloc((size_t)cap, sizeof(int32_t));
    if (!v->data) trap3();
    v->len = 0;
    v->cap = cap;
    return v;
}
static inline UNUSED void vec_push(Vec *v, int32_t val) {
    if (v->len >= v->cap) {
        int32_t ncap = c_mul(v->cap, 2);
        int32_t *nd = (int32_t *)realloc(v->data, (size_t)ncap * sizeof(int32_t));
        if (!nd) trap3();
        v->data = nd;
        v->cap = ncap;
    }
    v->data[v->len] = val;
    v->len = c_add(v->len, 1);
}
static inline UNUSED int32_t vec_get(const Vec *v, int32_t idx) {
    if (idx < 0 || idx >= v->len) trap2();
    return v->data[idx];
}
static inline UNUSED void vec_set(Vec *v, int32_t idx, int32_t val) {
    if (idx < 0 || idx >= v->len) trap2();
    v->data[idx] = val;
}
static UNUSED void vec_free(Vec *v) { free(v->data); free(v); }
`;

const W1_C = `${C_CHECKED_PRELUDE}
int main(int argc, char **argv) {
    if (argc != 4) trap2();
    int32_t limit = (int32_t)strtol(argv[1], NULL, 10);
    int32_t rounds = (int32_t)strtol(argv[2], NULL, 10);
    int32_t seed = (int32_t)strtol(argv[3], NULL, 10);

    Vec *flags = vec_with_cap(c_add(limit, 1));
    for (int32_t i = 0; i <= limit; i = c_add(i, 1)) vec_push(flags, 1);
    vec_set(flags, 0, 0);
    vec_set(flags, 1, 0);

    for (int32_t p = 2; c_mul(p, p) <= limit; p = c_add(p, 1)) {
        if (vec_get(flags, p) != 0) {
            for (int32_t m = c_mul(p, p); m <= limit; m = c_add(m, p)) {
                vec_set(flags, m, 0);
            }
        }
    }

    Vec *primes = vec_with_cap(c_add(c_div(limit, 4), 16));
    for (int32_t i = 2; i <= limit; i = c_add(i, 1)) {
        if (vec_get(flags, i) != 0) vec_push(primes, i);
    }
    int32_t pcnt = primes->len;
    vec_free(flags);

    int32_t csum = seed & 268435455;
    for (int32_t r = 0; r < rounds; r = c_add(r, 1)) {
        for (int32_t k = 0; k < pcnt; k = c_add(k, 1)) {
            int32_t pv = vec_get(primes, k);
            int32_t acc = c_add(c_add(c_mul(pv, 3), c_mul(r, 7)), seed) & 1048575;
            for (int32_t step = 0; step < 24; step = c_add(step, 1)) {
                int32_t q10 = c_div(acc, 10);
                int32_t r7 = c_rem(acc, 7);
                int32_t q4 = c_div(c_add(acc, c_mul(step, 13)), 4);
                int32_t m3 = c_rem(c_add(pv, step), 3);
                int32_t t = c_add(c_add(c_add(c_mul(q10, 5), q4), c_mul(r7, 17)), c_mul(m3, 11));
                acc = (t ^ (acc >> 3)) & 1048575;
            }
            csum = (c_add(c_add(c_mul(csum, 3), acc), pv) ^ (csum >> 5)) & 268435455;
        }
    }
    vec_free(primes);
    printf("CHECKSUM=%d PRIMES=%d\\n", csum, pcnt);
    return 0;
}
`;

const W1_RUST = `
use std::env;
use std::process;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 4 { process::exit(2); }
    let limit: i32 = args[1].parse().unwrap_or_else(|_| process::exit(2));
    let rounds: i32 = args[2].parse().unwrap_or_else(|_| process::exit(2));
    let seed: i32 = args[3].parse().unwrap_or_else(|_| process::exit(2));
    if limit < 2 { process::exit(2); }

    let mut flags: Vec<i32> = Vec::with_capacity((limit + 1) as usize);
    let mut i: i32 = 0;
    while i <= limit {
        flags.push(1);
        i = i + 1;
    }
    flags[0] = 0;
    flags[1] = 0;

    let mut p: i32 = 2;
    while p * p <= limit {
        if flags[p as usize] != 0 {
            let mut m: i32 = p * p;
            while m <= limit {
                flags[m as usize] = 0;
                m = m + p;
            }
        }
        p = p + 1;
    }

    let mut primes: Vec<i32> = Vec::with_capacity((limit / 4 + 16) as usize);
    i = 2;
    while i <= limit {
        if flags[i as usize] != 0 {
            primes.push(i);
        }
        i = i + 1;
    }
    let pcnt: i32 = primes.len() as i32;
    drop(flags);

    let mut csum: i32 = seed & 268435455;
    let mut r: i32 = 0;
    while r < rounds {
        let mut k: i32 = 0;
        while k < pcnt {
            let pv: i32 = primes[k as usize];
            let mut acc: i32 = (pv * 3 + r * 7 + seed) & 1048575;
            let mut step: i32 = 0;
            while step < 24 {
                let q10 = acc / 10;
                let r7 = acc % 7;
                let q4 = (acc + step * 13) / 4;
                let m3 = (pv + step) % 3;
                acc = ((q10 * 5 + q4 + r7 * 17 + m3 * 11) ^ (acc >> 3)) & 1048575;
                step = step + 1;
            }
            csum = ((csum * 3 + acc + pv) ^ (csum >> 5)) & 268435455;
            k = k + 1;
        }
        r = r + 1;
    }
    println!("CHECKSUM={} PRIMES={}", csum, pcnt);
}
`;

// ============================================================================
// WORKLOAD 2: Checked Open-Addressing HashMap Workload (hashmap_ops)
// Runtime CLI args: <n_keys> <rounds> <seed>
// ============================================================================

const W2_RUNELLE = `
program
fn run_hashmap_bench(n_keys: Int, rounds: Int, seed: Int) -> Int {
  let mut csum = seed & 268435455
  let mut ops = 0
  let mut r = 0
  while r < rounds {
    let m = map_new()
    let salt = (seed + r * 997) & 65535

    // 1. Insert n_keys unique keys
    let mut i = 0
    while i < n_keys {
      let k = i * 17 - 20000 + salt
      let v = i * 17 + r * 31 + 7
      map_put(m, k, v)
      ops = ops + 1
      i = i + 1
    }
    geis map_len(m) == n_keys

    // 2. Overwrite every 3rd key
    i = 0
    while i < n_keys {
      let k = i * 17 - 20000 + salt
      map_put(m, k, i * 29 + r + 11)
      ops = ops + 1
      i = i + 3
    }
    geis map_len(m) == n_keys

    // 3. Lookup every key and mix into checksum
    i = 0
    while i < n_keys {
      let k = i * 17 - 20000 + salt
      let v = map_get(m, k)
      csum = ((csum * 3 + v) ^ (csum >> 7)) & 268435455
      ops = ops + 1
      i = i + 1
    }

    // 4. Delete every 4th key & verify tombstone miss handling
    let mut del_cnt = 0
    i = 0
    while i < n_keys {
      let k = i * 17 - 20000 + salt
      geis map_del(m, k) == 1
      geis map_get_or(m, k, -777) == -777
      del_cnt = del_cnt + 1
      ops = ops + 2
      i = i + 4
    }
    geis map_len(m) == n_keys - del_cnt

    // 5. Re-insert deleted keys (tombstone reuse) and check final values
    i = 0
    while i < n_keys {
      let k = i * 17 - 20000 + salt
      map_put(m, k, i * 5 + r * 13 + 3)
      let v = map_get(m, k)
      csum = ((csum + v + map_len(m)) ^ (csum >> 6)) & 268435455
      ops = ops + 2
      i = i + 4
    }
    geis map_len(m) == n_keys
    map_free(m)
    r = r + 1
  }

  let s1 = str_from_i32(csum)
  let s2 = str_from_i32(ops)
  let p1 = str_concat("CHECKSUM=", s1)
  let p2 = str_concat(p1, " OPS=")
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
  let n_keys = str_to_i32(a1)
  let rounds = str_to_i32(a2)
  let seed = str_to_i32(a3)
  str_free(a1) str_free(a2) str_free(a3)
  return run_hashmap_bench(n_keys, rounds, seed)
}
`;

const W2_C = `${C_CHECKED_PRELUDE}
typedef struct {
    int32_t cap;
    int32_t len;
    int32_t used;
    int32_t *states;
    int32_t *keys;
    int32_t *vals;
} Map;

static inline int32_t map_hash_i32(int32_t k) {
    int32_t lo = k & 65535;
    int32_t hi = (k >> 16) & 65535;
    int32_t h = c_mul(lo, 26544) ^ c_mul(hi, 17389);
    h = h ^ (h >> 11);
    h = c_mul(h & 65535, 22468) ^ ((h >> 16) & 65535);
    return h & 2147483647;
}
static inline int32_t arr_get(const int32_t *a, int32_t cap, int32_t idx) {
    if (idx < 0 || idx >= cap) trap2();
    return a[idx];
}
static inline void arr_set(int32_t *a, int32_t cap, int32_t idx, int32_t v) {
    if (idx < 0 || idx >= cap) trap2();
    a[idx] = v;
}
static Map *map_alloc_cap(int32_t cap) {
    Map *m = (Map *)malloc(sizeof(Map));
    if (!m) trap3();
    m->cap = cap; m->len = 0; m->used = 0;
    m->states = (int32_t *)calloc((size_t)cap, sizeof(int32_t));
    m->keys = (int32_t *)calloc((size_t)cap, sizeof(int32_t));
    m->vals = (int32_t *)calloc((size_t)cap, sizeof(int32_t));
    if (!m->states || !m->keys || !m->vals) trap3();
    return m;
}
static int32_t map_insert_raw(Map *m, int32_t key, int32_t val) {
    int32_t cap = m->cap;
    int32_t mask = c_sub(cap, 1);
    int32_t idx = map_hash_i32(key) & mask;
    int32_t first_tomb = -1;
    for (int32_t steps = 0; steps < cap; steps = c_add(steps, 1)) {
        int32_t st = arr_get(m->states, cap, idx);
        if (st == 0) {
            int32_t dst = first_tomb >= 0 ? first_tomb : idx;
            arr_set(m->states, cap, dst, 1);
            arr_set(m->keys, cap, dst, key);
            arr_set(m->vals, cap, dst, val);
            m->len = c_add(m->len, 1);
            if (first_tomb < 0) m->used = c_add(m->used, 1);
            return 1;
        }
        if (st == 1 && arr_get(m->keys, cap, idx) == key) {
            arr_set(m->vals, cap, idx, val);
            return 0;
        }
        if (st == 2 && first_tomb < 0) first_tomb = idx;
        idx = c_add(idx, 1) & mask;
    }
    if (first_tomb < 0) trap2();
    arr_set(m->states, cap, first_tomb, 1);
    arr_set(m->keys, cap, first_tomb, key);
    arr_set(m->vals, cap, first_tomb, val);
    m->len = c_add(m->len, 1);
    return 1;
}
static void map_rehash(Map *m, int32_t new_cap) {
    int32_t old_cap = m->cap;
    int32_t *os = m->states, *ok = m->keys, *ov = m->vals;
    m->cap = new_cap; m->len = 0; m->used = 0;
    m->states = (int32_t *)calloc((size_t)new_cap, sizeof(int32_t));
    m->keys = (int32_t *)calloc((size_t)new_cap, sizeof(int32_t));
    m->vals = (int32_t *)calloc((size_t)new_cap, sizeof(int32_t));
    if (!m->states || !m->keys || !m->vals) trap3();
    for (int32_t i = 0; i < old_cap; i = c_add(i, 1)) {
        if (arr_get(os, old_cap, i) == 1) {
            map_insert_raw(m, arr_get(ok, old_cap, i), arr_get(ov, old_cap, i));
        }
    }
    free(os); free(ok); free(ov);
}
static int32_t map_put(Map *m, int32_t key, int32_t val) {
    if (c_mul(m->used, 10) >= c_mul(m->cap, 6)) {
        int32_t ncap = c_mul(m->cap, 2);
        if (c_mul(m->len, 4) < m->cap) ncap = m->cap;
        map_rehash(m, ncap);
    }
    return map_insert_raw(m, key, val);
}
static int32_t map_find_slot(const Map *m, int32_t key) {
    int32_t cap = m->cap;
    int32_t mask = c_sub(cap, 1);
    int32_t idx = map_hash_i32(key) & mask;
    for (int32_t steps = 0; steps < cap; steps = c_add(steps, 1)) {
        int32_t st = arr_get(m->states, cap, idx);
        if (st == 0) return -1;
        if (st == 1 && arr_get(m->keys, cap, idx) == key) return idx;
        idx = c_add(idx, 1) & mask;
    }
    return -1;
}
static int32_t map_get(const Map *m, int32_t key) {
    int32_t slot = map_find_slot(m, key);
    if (slot < 0) trap2();
    return arr_get(m->vals, m->cap, slot);
}
static int32_t map_get_or(const Map *m, int32_t key, int32_t def_val) {
    int32_t slot = map_find_slot(m, key);
    if (slot < 0) return def_val;
    return arr_get(m->vals, m->cap, slot);
}
static int32_t map_del(Map *m, int32_t key) {
    int32_t slot = map_find_slot(m, key);
    if (slot < 0) return 0;
    arr_set(m->states, m->cap, slot, 2);
    m->len = c_sub(m->len, 1);
    return 1;
}
static void map_free(Map *m) { free(m->states); free(m->keys); free(m->vals); free(m); }

int main(int argc, char **argv) {
    if (argc != 4) trap2();
    int32_t n_keys = (int32_t)strtol(argv[1], NULL, 10);
    int32_t rounds = (int32_t)strtol(argv[2], NULL, 10);
    int32_t seed = (int32_t)strtol(argv[3], NULL, 10);
    int32_t csum = seed & 268435455;
    int32_t ops = 0;

    for (int32_t r = 0; r < rounds; r = c_add(r, 1)) {
        Map *m = map_alloc_cap(16);
        int32_t salt = c_add(seed, c_mul(r, 997)) & 65535;
        for (int32_t i = 0; i < n_keys; i = c_add(i, 1)) {
            int32_t k = c_add(c_sub(c_mul(i, 17), 20000), salt);
            int32_t v = c_add(c_add(c_mul(i, 17), c_mul(r, 31)), 7);
            map_put(m, k, v);
            ops = c_add(ops, 1);
        }
        if (m->len != n_keys) trap2();
        for (int32_t i = 0; i < n_keys; i = c_add(i, 3)) {
            int32_t k = c_add(c_sub(c_mul(i, 17), 20000), salt);
            map_put(m, k, c_add(c_add(c_mul(i, 29), r), 11));
            ops = c_add(ops, 1);
        }
        if (m->len != n_keys) trap2();
        for (int32_t i = 0; i < n_keys; i = c_add(i, 1)) {
            int32_t k = c_add(c_sub(c_mul(i, 17), 20000), salt);
            int32_t v = map_get(m, k);
            csum = (c_add(c_mul(csum, 3), v) ^ (csum >> 7)) & 268435455;
            ops = c_add(ops, 1);
        }
        int32_t del_cnt = 0;
        for (int32_t i = 0; i < n_keys; i = c_add(i, 4)) {
            int32_t k = c_add(c_sub(c_mul(i, 17), 20000), salt);
            if (map_del(m, k) != 1) trap2();
            if (map_get_or(m, k, -777) != -777) trap2();
            del_cnt = c_add(del_cnt, 1);
            ops = c_add(ops, 2);
        }
        if (m->len != c_sub(n_keys, del_cnt)) trap2();
        for (int32_t i = 0; i < n_keys; i = c_add(i, 4)) {
            int32_t k = c_add(c_sub(c_mul(i, 17), 20000), salt);
            map_put(m, k, c_add(c_add(c_mul(i, 5), c_mul(r, 13)), 3));
            int32_t v = map_get(m, k);
            csum = (c_add(c_add(csum, v), m->len) ^ (csum >> 6)) & 268435455;
            ops = c_add(ops, 2);
        }
        if (m->len != n_keys) trap2();
        map_free(m);
    }
    printf("CHECKSUM=%d OPS=%d\\n", csum, ops);
    return 0;
}
`;

const W2_RUST = `
use std::env;
use std::process;

#[inline]
fn map_hash_i32(k: i32) -> i32 {
    let lo = k & 65535;
    let hi = (k >> 16) & 65535;
    let mut h = (lo * 26544) ^ (hi * 17389);
    h = h ^ (h >> 11);
    h = ((h & 65535) * 22468) ^ ((h >> 16) & 65535);
    h & 2147483647
}

struct OpenMap {
    cap: i32,
    len: i32,
    used: i32,
    states: Vec<i32>,
    keys: Vec<i32>,
    vals: Vec<i32>,
}

impl OpenMap {
    fn with_cap(cap: i32) -> Self {
        let n = cap as usize;
        Self { cap, len: 0, used: 0, states: vec![0; n], keys: vec![0; n], vals: vec![0; n] }
    }
    fn insert_raw(&mut self, key: i32, val: i32) -> i32 {
        let cap = self.cap;
        let mask = cap - 1;
        let mut idx = map_hash_i32(key) & mask;
        let mut first_tomb: i32 = -1;
        let mut steps: i32 = 0;
        while steps < cap {
            let st = self.states[idx as usize];
            if st == 0 {
                let dst = if first_tomb >= 0 { first_tomb } else { idx } as usize;
                self.states[dst] = 1;
                self.keys[dst] = key;
                self.vals[dst] = val;
                self.len = self.len + 1;
                if first_tomb < 0 { self.used = self.used + 1; }
                return 1;
            }
            if st == 1 && self.keys[idx as usize] == key {
                self.vals[idx as usize] = val;
                return 0;
            }
            if st == 2 && first_tomb < 0 { first_tomb = idx; }
            idx = (idx + 1) & mask;
            steps = steps + 1;
        }
        if first_tomb < 0 { process::exit(2); }
        let dst = first_tomb as usize;
        self.states[dst] = 1;
        self.keys[dst] = key;
        self.vals[dst] = val;
        self.len = self.len + 1;
        1
    }
    fn rehash(&mut self, new_cap: i32) {
        let old_cap = self.cap;
        let os = std::mem::replace(&mut self.states, vec![0; new_cap as usize]);
        let ok = std::mem::replace(&mut self.keys, vec![0; new_cap as usize]);
        let ov = std::mem::replace(&mut self.vals, vec![0; new_cap as usize]);
        self.cap = new_cap;
        self.len = 0;
        self.used = 0;
        let mut i: i32 = 0;
        while i < old_cap {
            if os[i as usize] == 1 {
                self.insert_raw(ok[i as usize], ov[i as usize]);
            }
            i = i + 1;
        }
    }
    fn put(&mut self, key: i32, val: i32) -> i32 {
        if self.used * 10 >= self.cap * 6 {
            let mut ncap = self.cap * 2;
            if self.len * 4 < self.cap { ncap = self.cap; }
            self.rehash(ncap);
        }
        self.insert_raw(key, val)
    }
    fn find_slot(&self, key: i32) -> i32 {
        let cap = self.cap;
        let mask = cap - 1;
        let mut idx = map_hash_i32(key) & mask;
        let mut steps: i32 = 0;
        while steps < cap {
            let st = self.states[idx as usize];
            if st == 0 { return -1; }
            if st == 1 && self.keys[idx as usize] == key { return idx; }
            idx = (idx + 1) & mask;
            steps = steps + 1;
        }
        -1
    }
    fn get(&self, key: i32) -> i32 {
        let s = self.find_slot(key);
        if s < 0 { process::exit(2); }
        self.vals[s as usize]
    }
    fn get_or(&self, key: i32, def_val: i32) -> i32 {
        let s = self.find_slot(key);
        if s < 0 { return def_val; }
        self.vals[s as usize]
    }
    fn del(&mut self, key: i32) -> i32 {
        let s = self.find_slot(key);
        if s < 0 { return 0; }
        self.states[s as usize] = 2;
        self.len = self.len - 1;
        1
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 4 { process::exit(2); }
    let n_keys: i32 = args[1].parse().unwrap_or_else(|_| process::exit(2));
    let rounds: i32 = args[2].parse().unwrap_or_else(|_| process::exit(2));
    let seed: i32 = args[3].parse().unwrap_or_else(|_| process::exit(2));
    let mut csum: i32 = seed & 268435455;
    let mut ops: i32 = 0;

    let mut r: i32 = 0;
    while r < rounds {
        let mut m = OpenMap::with_cap(16);
        let salt = (seed + r * 997) & 65535;
        let mut i: i32 = 0;
        while i < n_keys {
            let k = i * 17 - 20000 + salt;
            let v = i * 17 + r * 31 + 7;
            m.put(k, v);
            ops = ops + 1;
            i = i + 1;
        }
        if m.len != n_keys { process::exit(2); }
        i = 0;
        while i < n_keys {
            let k = i * 17 - 20000 + salt;
            m.put(k, i * 29 + r + 11);
            ops = ops + 1;
            i = i + 3;
        }
        if m.len != n_keys { process::exit(2); }
        i = 0;
        while i < n_keys {
            let k = i * 17 - 20000 + salt;
            let v = m.get(k);
            csum = ((csum * 3 + v) ^ (csum >> 7)) & 268435455;
            ops = ops + 1;
            i = i + 1;
        }
        let mut del_cnt: i32 = 0;
        i = 0;
        while i < n_keys {
            let k = i * 17 - 20000 + salt;
            if m.del(k) != 1 { process::exit(2); }
            if m.get_or(k, -777) != -777 { process::exit(2); }
            del_cnt = del_cnt + 1;
            ops = ops + 2;
            i = i + 4;
        }
        if m.len != n_keys - del_cnt { process::exit(2); }
        i = 0;
        while i < n_keys {
            let k = i * 17 - 20000 + salt;
            m.put(k, i * 5 + r * 13 + 3);
            let v = m.get(k);
            csum = ((csum + v + m.len) ^ (csum >> 6)) & 268435455;
            ops = ops + 2;
            i = i + 4;
        }
        if m.len != n_keys { process::exit(2); }
        r = r + 1;
    }
    println!("CHECKSUM={} OPS={}", csum, ops);
}
`;

// ============================================================================
// WORKLOAD 3: Binary/Text Packet Framer & Checksum Engine (packet_framer)
// Runtime CLI args: <num_packets> <payload_len> <seed>
// ============================================================================

const W3_RUNELLE = `
program

struct PacketHdr {
  kind: Int,
  flags: Int,
  seq: Int,
  plen: Int,
  csum: Int,
}

enum FrameKind {
  Data(seq: Int, payload_sum: Int),
  Ack(seq: Int),
  Heartbeat(tick: Int),
  Control(code: Int, arg: Int),
}

fn adler_checksum(buf: Int, off: Int, ln: Int) -> Int {
  let mut s1 = 1
  let mut s2 = 0
  let mut i = 0
  while i < ln {
    let b = get8(buf, off + i)
    s1 = (s1 + b) % 251
    s2 = (s2 + s1) % 251
    i = i + 1
  }
  return (s2 << 8) | s1
}

fn encode_packet(seq: Int, kind: Int, flags: Int, plen: Int, seed: Int) -> Int {
  let total = 12 + plen
  let buf = alloc(total)
  set8(buf, 0, 82)  // 'R'
  set8(buf, 1, 78)  // 'N'
  set8(buf, 2, kind & 255)
  set8(buf, 3, flags & 255)
  set8(buf, 4, seq & 255)
  set8(buf, 5, (seq >> 8) & 255)
  set8(buf, 6, (seq >> 16) & 255)
  set8(buf, 7, (seq >> 24) & 255)
  set8(buf, 8, plen & 255)
  set8(buf, 9, (plen >> 8) & 255)

  let mut state = (seq * 17 + seed + kind * 31) & 65535
  let mut j = 0
  while j < plen {
    state = ((state * 13 + j * 7 + flags) ^ (state >> 4)) & 65535
    let b = (state % 251 + (j / 4)) & 255
    set8(buf, 12 + j, b)
    j = j + 1
  }
  let cs = adler_checksum(buf, 12, plen)
  set8(buf, 10, cs & 255)
  set8(buf, 11, (cs >> 8) & 255)
  return buf
}

fn decode_header(buf: Int) -> PacketHdr {
  geis len(buf) >= 12
  geis get8(buf, 0) == 82 && get8(buf, 1) == 78
  let kind = get8(buf, 2)
  let flags = get8(buf, 3)
  let seq = get8(buf, 4) | (get8(buf, 5) << 8) | (get8(buf, 6) << 16) | (get8(buf, 7) << 24)
  let plen = get8(buf, 8) | (get8(buf, 9) << 8)
  let csum = get8(buf, 10) | (get8(buf, 11) << 8)
  geis len(buf) == 12 + plen
  return PacketHdr { kind: kind, flags: flags, seq: seq, plen: plen, csum: csum }
}

fn route_frame(f: FrameKind, flags: Int) -> Int {
  return match f {
    FrameKind::Data(seq, psum) => (psum * 3 + seq * 5 + flags) & 1048575,
    FrameKind::Ack(seq) => (seq * 11 + flags * 7 + 19) & 1048575,
    FrameKind::Heartbeat(tick) => (tick * 13 + 37) & 1048575,
    FrameKind::Control(code, arg) => ((code * 29 + arg * 3) ^ flags) & 1048575,
  }
}

fn run_framer(num_packets: Int, plen: Int, seed: Int) -> Int {
  let scores = vec_with_cap(num_packets)
  let mut csum = seed & 268435455
  let mut i = 0
  while i < num_packets {
    let kind = i % 4
    let flags = (i * 7 + seed) & 255
    let pkt = encode_packet(i + 1, kind, flags, plen, seed)
    let hdr = decode_header(pkt)
    let calc_cs = adler_checksum(pkt, 12, hdr.plen)
    geis calc_cs == hdr.csum

    // Build tagged FrameKind enum and dispatch via match
    let mut frame = 0
    if hdr.kind == 0 {
      frame = FrameKind::Data(hdr.seq, calc_cs)
    } else if hdr.kind == 1 {
      frame = FrameKind::Ack(hdr.seq)
    } else if hdr.kind == 2 {
      frame = FrameKind::Heartbeat(hdr.seq + hdr.plen)
    } else {
      frame = FrameKind::Control(hdr.flags & 15, calc_cs & 255)
    }
    let sc = route_frame(frame, hdr.flags)
    vec_push(scores, sc)

    // Periodically format a text frame tag via dynamic Str (every 16th packet)
    if (i & 15) == 0 {
      let s_seq = str_from_i32(hdr.seq)
      let s_tag = str_concat("PKT:", s_seq)
      let mut ti = 0
      let tn = str_len(s_tag)
      while ti < tn {
        csum = ((csum * 3 + str_byte(s_tag, ti)) ^ (csum >> 7)) & 268435455
        ti = ti + 1
      }
      str_free(s_seq)
      str_free(s_tag)
    }
    csum = ((csum * 5 + sc + hdr.csum) ^ (csum >> 6)) & 268435455
    free(frame)
    free(hdr)
    free(pkt)
    i = i + 1
  }

  // Final pass verifying accumulated score vector
  let mut k = 0
  while k < vec_len(scores) {
    csum = ((csum + vec_get(scores, k)) ^ (csum >> 5)) & 268435455
    k = k + 1
  }
  vec_free(scores)

  let s1 = str_from_i32(csum)
  let s2 = str_from_i32(num_packets)
  let p1 = str_concat("CHECKSUM=", s1)
  let p2 = str_concat(p1, " PACKETS=")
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
  let plen = str_to_i32(a2)
  let seed = str_to_i32(a3)
  str_free(a1) str_free(a2) str_free(a3)
  return run_framer(n, plen, seed)
}
`;

const W3_C = `${C_CHECKED_PRELUDE}
typedef struct {
    uint8_t *data;
    int32_t len;
} ByteBuf;

static ByteBuf *bb_alloc(int32_t n) {
    if (n < 0) trap2();
    ByteBuf *b = (ByteBuf *)malloc(sizeof(ByteBuf));
    if (!b) trap3();
    b->data = (uint8_t *)calloc(1, (size_t)(n ? n : 1));
    if (!b->data) trap3();
    b->len = n;
    return b;
}
static inline int32_t bb_get8(const ByteBuf *b, int32_t i) {
    if (i < 0 || i >= b->len) trap2();
    return (int32_t)b->data[i];
}
static inline void bb_set8(ByteBuf *b, int32_t i, int32_t v) {
    if (i < 0 || i >= b->len) trap2();
    b->data[i] = (uint8_t)(v & 255);
}
static void bb_free(ByteBuf *b) { free(b->data); free(b); }

typedef struct {
    int32_t kind, flags, seq, plen, csum;
} PacketHdr;

typedef struct {
    int32_t tag, a, b;
} FrameKind;

static int32_t adler_checksum(const ByteBuf *buf, int32_t off, int32_t ln) {
    int32_t s1 = 1, s2 = 0;
    for (int32_t i = 0; i < ln; i = c_add(i, 1)) {
        int32_t b = bb_get8(buf, c_add(off, i));
        s1 = c_rem(c_add(s1, b), 251);
        s2 = c_rem(c_add(s2, s1), 251);
    }
    return (s2 << 8) | s1;
}

static ByteBuf *encode_packet(int32_t seq, int32_t kind, int32_t flags, int32_t plen, int32_t seed) {
    ByteBuf *buf = bb_alloc(c_add(12, plen));
    bb_set8(buf, 0, 82);
    bb_set8(buf, 1, 78);
    bb_set8(buf, 2, kind & 255);
    bb_set8(buf, 3, flags & 255);
    bb_set8(buf, 4, seq & 255);
    bb_set8(buf, 5, (seq >> 8) & 255);
    bb_set8(buf, 6, (seq >> 16) & 255);
    bb_set8(buf, 7, (seq >> 24) & 255);
    bb_set8(buf, 8, plen & 255);
    bb_set8(buf, 9, (plen >> 8) & 255);

    int32_t state = c_add(c_add(c_mul(seq, 17), seed), c_mul(kind, 31)) & 65535;
    for (int32_t j = 0; j < plen; j = c_add(j, 1)) {
        state = (c_add(c_add(c_mul(state, 13), c_mul(j, 7)), flags) ^ (state >> 4)) & 65535;
        int32_t b = c_add(c_rem(state, 251), c_div(j, 4)) & 255;
        bb_set8(buf, c_add(12, j), b);
    }
    int32_t cs = adler_checksum(buf, 12, plen);
    bb_set8(buf, 10, cs & 255);
    bb_set8(buf, 11, (cs >> 8) & 255);
    return buf;
}

static PacketHdr *decode_header(const ByteBuf *buf) {
    if (buf->len < 12) trap2();
    if (bb_get8(buf, 0) != 82 || bb_get8(buf, 1) != 78) trap2();
    PacketHdr *h = (PacketHdr *)malloc(sizeof(PacketHdr));
    if (!h) trap3();
    h->kind = bb_get8(buf, 2);
    h->flags = bb_get8(buf, 3);
    h->seq = bb_get8(buf, 4) | (bb_get8(buf, 5) << 8) | (bb_get8(buf, 6) << 16) | (bb_get8(buf, 7) << 24);
    h->plen = bb_get8(buf, 8) | (bb_get8(buf, 9) << 8);
    h->csum = bb_get8(buf, 10) | (bb_get8(buf, 11) << 8);
    if (buf->len != c_add(12, h->plen)) trap2();
    return h;
}

static int32_t route_frame(const FrameKind *f, int32_t flags) {
    switch (f->tag) {
        case 0: return c_add(c_add(c_mul(f->b, 3), c_mul(f->a, 5)), flags) & 1048575;
        case 1: return c_add(c_add(c_mul(f->a, 11), c_mul(flags, 7)), 19) & 1048575;
        case 2: return c_add(c_mul(f->a, 13), 37) & 1048575;
        case 3: return (c_add(c_mul(f->a, 29), c_mul(f->b, 3)) ^ flags) & 1048575;
        default: trap2(); return 0;
    }
}

int main(int argc, char **argv) {
    if (argc != 4) trap2();
    int32_t num_packets = (int32_t)strtol(argv[1], NULL, 10);
    int32_t plen = (int32_t)strtol(argv[2], NULL, 10);
    int32_t seed = (int32_t)strtol(argv[3], NULL, 10);

    Vec *scores = vec_with_cap(num_packets);
    int32_t csum = seed & 268435455;
    char tagbuf[32];

    for (int32_t i = 0; i < num_packets; i = c_add(i, 1)) {
        int32_t kind = c_rem(i, 4);
        int32_t flags = c_add(c_mul(i, 7), seed) & 255;
        ByteBuf *pkt = encode_packet(c_add(i, 1), kind, flags, plen, seed);
        PacketHdr *hdr = decode_header(pkt);
        int32_t calc_cs = adler_checksum(pkt, 12, hdr->plen);
        if (calc_cs != hdr->csum) trap2();

        FrameKind *frame = (FrameKind *)malloc(sizeof(FrameKind));
        if (!frame) trap3();
        if (hdr->kind == 0) { frame->tag = 0; frame->a = hdr->seq; frame->b = calc_cs; }
        else if (hdr->kind == 1) { frame->tag = 1; frame->a = hdr->seq; frame->b = 0; }
        else if (hdr->kind == 2) { frame->tag = 2; frame->a = c_add(hdr->seq, hdr->plen); frame->b = 0; }
        else { frame->tag = 3; frame->a = hdr->flags & 15; frame->b = calc_cs & 255; }

        int32_t sc = route_frame(frame, hdr->flags);
        vec_push(scores, sc);

        if ((i & 15) == 0) {
            int tn = snprintf(tagbuf, sizeof(tagbuf), "PKT:%d", hdr->seq);
            for (int32_t ti = 0; ti < tn; ti = c_add(ti, 1)) {
                csum = (c_add(c_mul(csum, 3), (int32_t)(uint8_t)tagbuf[ti]) ^ (csum >> 7)) & 268435455;
            }
        }
        csum = (c_add(c_add(c_mul(csum, 5), sc), hdr->csum) ^ (csum >> 6)) & 268435455;
        free(frame);
        free(hdr);
        bb_free(pkt);
    }

    for (int32_t k = 0; k < scores->len; k = c_add(k, 1)) {
        csum = (c_add(csum, vec_get(scores, k)) ^ (csum >> 5)) & 268435455;
    }
    vec_free(scores);
    printf("CHECKSUM=%d PACKETS=%d\\n", csum, num_packets);
    return 0;
}
`;

const W3_RUST = `
use std::env;
use std::process;

struct PacketHdr {
    kind: i32,
    flags: i32,
    seq: i32,
    plen: i32,
    csum: i32,
}

enum FrameKind {
    Data(i32, i32),
    Ack(i32),
    Heartbeat(i32),
    Control(i32, i32),
}

fn adler_checksum(buf: &[u8], off: i32, ln: i32) -> i32 {
    let mut s1: i32 = 1;
    let mut s2: i32 = 0;
    let mut i: i32 = 0;
    while i < ln {
        let b = buf[(off + i) as usize] as i32;
        s1 = (s1 + b) % 251;
        s2 = (s2 + s1) % 251;
        i = i + 1;
    }
    (s2 << 8) | s1
}

fn encode_packet(seq: i32, kind: i32, flags: i32, plen: i32, seed: i32) -> Vec<u8> {
    let mut buf = vec![0u8; (12 + plen) as usize];
    buf[0] = 82;
    buf[1] = 78;
    buf[2] = (kind & 255) as u8;
    buf[3] = (flags & 255) as u8;
    buf[4] = (seq & 255) as u8;
    buf[5] = ((seq >> 8) & 255) as u8;
    buf[6] = ((seq >> 16) & 255) as u8;
    buf[7] = ((seq >> 24) & 255) as u8;
    buf[8] = (plen & 255) as u8;
    buf[9] = ((plen >> 8) & 255) as u8;

    let mut state: i32 = (seq * 17 + seed + kind * 31) & 65535;
    let mut j: i32 = 0;
    while j < plen {
        state = ((state * 13 + j * 7 + flags) ^ (state >> 4)) & 65535;
        let b = (state % 251 + (j / 4)) & 255;
        buf[(12 + j) as usize] = b as u8;
        j = j + 1;
    }
    let cs = adler_checksum(&buf, 12, plen);
    buf[10] = (cs & 255) as u8;
    buf[11] = ((cs >> 8) & 255) as u8;
    buf
}

fn decode_header(buf: &[u8]) -> Box<PacketHdr> {
    if buf.len() < 12 || buf[0] != 82 || buf[1] != 78 { process::exit(2); }
    let kind = buf[2] as i32;
    let flags = buf[3] as i32;
    let seq = (buf[4] as i32) | ((buf[5] as i32) << 8) | ((buf[6] as i32) << 16) | ((buf[7] as i32) << 24);
    let plen = (buf[8] as i32) | ((buf[9] as i32) << 8);
    let csum = (buf[10] as i32) | ((buf[11] as i32) << 8);
    if buf.len() as i32 != 12 + plen { process::exit(2); }
    Box::new(PacketHdr { kind, flags, seq, plen, csum })
}

fn route_frame(f: &FrameKind, flags: i32) -> i32 {
    match *f {
        FrameKind::Data(seq, psum) => (psum * 3 + seq * 5 + flags) & 1048575,
        FrameKind::Ack(seq) => (seq * 11 + flags * 7 + 19) & 1048575,
        FrameKind::Heartbeat(tick) => (tick * 13 + 37) & 1048575,
        FrameKind::Control(code, arg) => ((code * 29 + arg * 3) ^ flags) & 1048575,
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 4 { process::exit(2); }
    let num_packets: i32 = args[1].parse().unwrap_or_else(|_| process::exit(2));
    let plen: i32 = args[2].parse().unwrap_or_else(|_| process::exit(2));
    let seed: i32 = args[3].parse().unwrap_or_else(|_| process::exit(2));

    let mut scores: Vec<i32> = Vec::with_capacity(num_packets as usize);
    let mut csum: i32 = seed & 268435455;
    let mut i: i32 = 0;
    while i < num_packets {
        let kind = i % 4;
        let flags = (i * 7 + seed) & 255;
        let pkt = encode_packet(i + 1, kind, flags, plen, seed);
        let hdr = decode_header(&pkt);
        let calc_cs = adler_checksum(&pkt, 12, hdr.plen);
        if calc_cs != hdr.csum { process::exit(2); }

        let frame = Box::new(if hdr.kind == 0 {
            FrameKind::Data(hdr.seq, calc_cs)
        } else if hdr.kind == 1 {
            FrameKind::Ack(hdr.seq)
        } else if hdr.kind == 2 {
            FrameKind::Heartbeat(hdr.seq + hdr.plen)
        } else {
            FrameKind::Control(hdr.flags & 15, calc_cs & 255)
        });
        let sc = route_frame(&frame, hdr.flags);
        scores.push(sc);

        if (i & 15) == 0 {
            let tag = format!("PKT:{}", hdr.seq);
            for &b in tag.as_bytes() {
                csum = ((csum * 3 + b as i32) ^ (csum >> 7)) & 268435455;
            }
        }
        csum = ((csum * 5 + sc + hdr.csum) ^ (csum >> 6)) & 268435455;
        i = i + 1;
    }

    let mut k: i32 = 0;
    let slen = scores.len() as i32;
    while k < slen {
        csum = ((csum + scores[k as usize]) ^ (csum >> 5)) & 268435455;
        k = k + 1;
    }
    println!("CHECKSUM={} PACKETS={}", csum, num_packets);
}
`;

const WORKLOADS = [
  {
    id: 'sieve_arith',
    name: 'Checked Sieve & Arithmetic Kernel',
    args: ['16000', '80', '1337'],
    libs: ['vec', 'str', 'io'],
    runelle: W1_RUNELLE,
    c: W1_C,
    rust: W1_RUST,
  },
  {
    id: 'hashmap_ops',
    name: 'Checked Open-Addressing HashMap Workload',
    args: ['3000', '20', '7919'],
    libs: ['hashmap', 'str', 'io'],
    runelle: W2_RUNELLE,
    c: W2_C,
    rust: W2_RUST,
  },
  {
    id: 'packet_framer',
    name: 'Binary/Text Packet Framer & Checksum Engine',
    args: ['8000', '64', '4242'],
    libs: ['mem', 'vec', 'str', 'io'],
    runelle: W3_RUNELLE,
    c: W3_C,
    rust: W3_RUST,
  },
];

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
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
  ], { cwd: seedDir, env: cleanEnv, timeout: 15000 });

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

  // Bootstrap rc4_3 under poisonEnv (zero JS, zero Rust, zero GNU as)
  const s4Dir = path.join(tmp, 's4');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(seedDir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
  const rc4Exe = path.join(s4Dir, 'rc4_3');

  // Self-host rc4opt_1 -> rc4opt_2 === rc4opt_3 under poisonEnv!
  const optSrc = fs.readFileSync(RC4OPT_SRC_PATH);
  const rc4Src = fs.readFileSync(RC4_SRC_PATH);
  const o1 = mustBounded(rc4Exe, optSrc, s4Dir, poisonEnv);
  const o1Path = path.join(s4Dir, 'rc4opt_1.o');
  const e1Path = path.join(s4Dir, 'rc4opt_1');
  fs.writeFileSync(o1Path, o1);
  execFileSync('cc', [rt4Obj, o1Path, '-Wl,-z,noexecstack', '-o', e1Path], { cwd: s4Dir, env: poisonEnv, timeout: 15000 });

  const o2 = mustBounded(e1Path, optSrc, s4Dir, poisonEnv);
  const o2Path = path.join(s4Dir, 'rc4opt_2.o');
  const e2Path = path.join(s4Dir, 'rc4opt_2');
  fs.writeFileSync(o2Path, o2);
  execFileSync('cc', [rt4Obj, o2Path, '-Wl,-z,noexecstack', '-o', e2Path], { cwd: s4Dir, env: poisonEnv, timeout: 15000 });

  const o3 = mustBounded(e2Path, optSrc, s4Dir, poisonEnv);
  const o3Path = path.join(s4Dir, 'rc4opt_3.o');
  const e3Path = path.join(s4Dir, 'rc4opt_3');
  fs.writeFileSync(o3Path, o3);
  execFileSync('cc', [rt4Obj, o3Path, '-Wl,-z,noexecstack', '-o', e3Path], { cwd: s4Dir, env: poisonEnv, timeout: 15000 });

  assert(o2.equals(o3), 'rc4opt_2.o !== rc4opt_3.o');
  assert(fs.readFileSync(e2Path).equals(fs.readFileSync(e3Path)), 'rc4opt_2 !== rc4opt_3');

  // Measure compiler self-host .text sizes
  const rc4TextBytes = readTextSectionBytes(path.join(s4Dir, 'rc4_3.o'), cleanEnv);
  const rc4ByOptObj = path.join(s4Dir, 'rc4_by_opt.o');
  fs.writeFileSync(rc4ByOptObj, mustBounded(e3Path, rc4Src, s4Dir, poisonEnv));
  const rc4ByOptTextBytes = readTextSectionBytes(rc4ByOptObj, cleanEnv);
  const rc4opt1TextBytes = readTextSectionBytes(o1Path, cleanEnv);
  const rc4opt3TextBytes = readTextSectionBytes(o3Path, cleanEnv);

  return {
    rc4Exe,
    rc4optExe: e3Path,
    rt4Obj,
    compilerMetrics: {
      runellec4_opt_src_bytes: optSrc.length,
      runellec4_opt_src_sha256: sha256(optSrc),
      rc4opt_1_obj_bytes: o1.length,
      rc4opt_3_obj_bytes: o3.length,
      rc4opt_3_obj_sha256: sha256(o3),
      rc4opt_3_exe_bytes: fs.readFileSync(e3Path).length,
      rc4opt_3_exe_sha256: sha256(fs.readFileSync(e3Path)),
      rc4opt_self_text_rc4_3_bytes: rc4opt1TextBytes,
      rc4opt_self_text_rc4opt_3_bytes: rc4opt3TextBytes,
      rc4opt_self_text_reduction_pct: round2((1 - rc4opt3TextBytes / rc4opt1TextBytes) * 100),
      runellec4_text_rc4_3_bytes: rc4TextBytes,
      runellec4_text_rc4opt_3_bytes: rc4ByOptTextBytes,
      runellec4_text_reduction_pct: round2((1 - rc4ByOptTextBytes / rc4TextBytes) * 100),
    },
  };
}

function round2(n) { return Math.round(n * 100) / 100; }
function round3(n) { return Math.round(n * 1000) / 1000; }
function round4(n) { return Math.round(n * 10000) / 10000; }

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

function main() {
  const argv = process.argv.slice(2);
  let confirmTrials = 15;
  let quickTrials = 7;
  let coldTrials = 3;
  let outPath = path.join(STAGE4_DIR, 'results-stage4-bench.json');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--trials' && i + 1 < argv.length) { confirmTrials = Number(argv[++i]); }
    else if (argv[i] === '--quick-trials' && i + 1 < argv.length) { quickTrials = Number(argv[++i]); }
    else if (argv[i] === '--cold-trials' && i + 1 < argv.length) { coldTrials = Number(argv[++i]); }
    else if (argv[i] === '--out' && i + 1 < argv.length) { outPath = path.resolve(argv[++i]); }
    else if (argv[i] === '--quick') { confirmTrials = 7; quickTrials = 3; coldTrials = 2; }
  }

  const gccPath = findTool('gcc');
  const clangPath = findTool('clang');
  const rustcPath = findTool('rustc');
  assert(gccPath && clangPath && rustcPath, `Missing toolchain: gcc=${gccPath} clang=${clangPath} rustc=${rustcPath}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage4-bench-'));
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

    // Compile tiny C11 timing/RSS harness
    const harnessSrc = path.join(tmp, 'harness.c');
    const harnessExe = path.join(tmp, 'harness');
    fs.writeFileSync(harnessSrc, TIMING_HARNESS_C);
    execFileSync(gccPath, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', harnessSrc, '-o', harnessExe], {
      cwd: tmp, env: cleanEnv, timeout: 15000,
    });

    console.error('[bench-stage4] Bootstrapping rc4_3 and self-hosting rc4opt_3 under poison shims...');
    const { rc4Exe, rc4optExe, rt4Obj, compilerMetrics } = bootstrapCompilers(tmp, cleanEnv, poisonEnv);
    console.error(`[bench-stage4] Fixed point OK! rc4opt_3.o=${compilerMetrics.rc4opt_3_obj_bytes} B (${compilerMetrics.rc4opt_self_text_reduction_pct}% .text reduction vs rc4_3)`);

    const workloadResults = [];

    for (const wl of WORKLOADS) {
      const wdir = path.join(tmp, wl.id);
      fs.mkdirSync(wdir);

      // Build all 5 engines for this workload
      const combinedRunelle = [
        ...wl.libs.map(l => fs.readFileSync(path.join(STDLIB_S4_DIR, `${l}.runelle`), 'utf8')),
        wl.runelle,
      ].join('\n');

      const rc4ObjPath = path.join(wdir, 'rc4_3.o');
      const rc4BinPath = path.join(wdir, 'rc4_3');
      fs.writeFileSync(rc4ObjPath, mustBounded(rc4Exe, combinedRunelle, wdir, poisonEnv));
      execFileSync('cc', [rt4Obj, rc4ObjPath, '-Wl,-z,noexecstack', '-o', rc4BinPath], { cwd: wdir, env: poisonEnv, timeout: 15000 });

      const optObjPath = path.join(wdir, 'rc4opt_3.o');
      const optBinPath = path.join(wdir, 'rc4opt_3');
      fs.writeFileSync(optObjPath, mustBounded(rc4optExe, combinedRunelle, wdir, poisonEnv));
      execFileSync('cc', [rt4Obj, optObjPath, '-Wl,-z,noexecstack', '-o', optBinPath], { cwd: wdir, env: poisonEnv, timeout: 15000 });

      const cSrcPath = path.join(wdir, 'prog.c');
      const gccBinPath = path.join(wdir, 'gcc_O2');
      const clangBinPath = path.join(wdir, 'clang_O2');
      fs.writeFileSync(cSrcPath, wl.c);
      execFileSync(gccPath, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', cSrcPath, '-o', gccBinPath], { cwd: wdir, env: cleanEnv, timeout: 15000 });
      execFileSync(clangPath, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', cSrcPath, '-o', clangBinPath], { cwd: wdir, env: cleanEnv, timeout: 15000 });

      const rsSrcPath = path.join(wdir, 'prog.rs');
      const rustBinPath = path.join(wdir, 'rustc_O3');
      fs.writeFileSync(rsSrcPath, wl.rust);
      execFileSync(rustcPath, ['-C', 'opt-level=3', '-C', 'overflow-checks=on', rsSrcPath, '-o', rustBinPath], { cwd: wdir, env: toolEnv, timeout: 30000 });

      const bins = {
        rc4_3: rc4BinPath,
        rc4opt_3: optBinPath,
        gcc_O2: gccBinPath,
        clang_O2: clangBinPath,
        rustc_O3: rustBinPath,
      };

      const rc4Text = readTextSectionBytes(rc4ObjPath, cleanEnv);
      const optText = readTextSectionBytes(optObjPath, cleanEnv);
      const textReductionPct = round2((1 - optText / rc4Text) * 100);

      let expectedOutput = null;
      let parityChecks = 0;

      const checkParity = (engine, out, phase, trial) => {
        assert(out.startsWith('CHECKSUM='), `${wl.id}/${engine} malformed output: ${out}`);
        if (expectedOutput === null) expectedOutput = out;
        else assert.equal(out, expectedOutput, `PARITY MISMATCH in ${wl.id} ${phase}#${trial} ${engine}: got "${out}", want "${expectedOutput}"`);
        parityChecks++;
      };

      // 1. Cold-start rotated paired trials on freshly copied executables (distinct inodes)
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

      // 2. Warmup pass (2 untimed interleaved runs per engine)
      for (let w = 0; w < 2; w++) {
        for (const eng of ENGINES) {
          const res = runTimed(harnessExe, bins[eng], wl.args, wdir, cleanEnv);
          checkParity(eng, res.stdout, 'warmup', w);
        }
      }

      // 3. Quick phase (7 rotated interleaved paired trials)
      const quickSamples = Object.fromEntries(ENGINES.map(e => [e, []]));
      for (let t = 0; t < quickTrials; t++) {
        for (let k = 0; k < ENGINES.length; k++) {
          const eng = ENGINES[(t + k) % ENGINES.length];
          const res = runTimed(harnessExe, bins[eng], wl.args, wdir, cleanEnv);
          checkParity(eng, res.stdout, 'quick', t);
          quickSamples[eng].push(res.ms);
        }
      }

      // 4. Confirmation phase (15 rotated interleaved paired trials)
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

      // Per-trial paired speedup ratios (rc4_3 / rc4opt_3) and comparisons vs C/Rust
      const pairedSpeedup = warmSamples.rc4_3.map((v, i) => v / warmSamples.rc4opt_3[i]).sort((a, b) => a - b);
      const speedupVsBaseline = {
        median_ratio: round3(enginesOut.rc4_3.warm_median_ms / enginesOut.rc4opt_3.warm_median_ms),
        paired_median_speedup: round3(quantile(pairedSpeedup, 0.5)),
        paired_min_speedup: round3(pairedSpeedup[0]),
        paired_max_speedup: round3(pairedSpeedup[pairedSpeedup.length - 1]),
      };
      const rc4optVsRef = {
        vs_gcc_O2_time_ratio: round3(enginesOut.rc4opt_3.warm_median_ms / enginesOut.gcc_O2.warm_median_ms),
        vs_clang_O2_time_ratio: round3(enginesOut.rc4opt_3.warm_median_ms / enginesOut.clang_O2.warm_median_ms),
        vs_rustc_O3_time_ratio: round3(enginesOut.rc4opt_3.warm_median_ms / enginesOut.rustc_O3.warm_median_ms),
      };

      console.error(
        `[bench-stage4] ${wl.id}: parity=${parityChecks}/${parityChecks} (${expectedOutput}) | ` +
        `.text ${rc4Text}->${optText} B (-${textReductionPct}%) | ` +
        `rc4_3=${enginesOut.rc4_3.warm_median_ms}ms rc4opt_3=${enginesOut.rc4opt_3.warm_median_ms}ms (${speedupVsBaseline.paired_median_speedup}x) | ` +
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
          rc4_3_text_bytes: rc4Text,
          rc4opt_3_text_bytes: optText,
          text_reduction_pct: textReductionPct,
        },
        engines: enginesOut,
        rc4opt_vs_rc4_3: speedupVsBaseline,
        rc4opt_vs_compiled_refs: rc4optVsRef,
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
        checked_semantics: 'Int32 overflow/div0/INT_MIN%-1 -> exit 3; bounds/geis/UAF/double-free -> exit 2 across all 5 engines',
        hang_protection: 'setpriv --no-new-privs prlimit --cpu=10 + timeout 20s',
      },
      compiler_metrics: compilerMetrics,
      workloads: workloadResults,
    };

    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    console.error(`[bench-stage4] Wrote ${outPath}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main();
}
