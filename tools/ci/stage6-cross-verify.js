#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-6d Full Foundation + MT Runtime:
//   - runtime-stage6-vheap.c       (portable 64-shard MT C11 across Linux x64/ARM64, macOS ARM64, Win64 MSVC)
//   - runellec6-ssa.runelle        (Stage-6a/b compiler, < 200 KiB)
//   - runellec6-selfhost.runelle   (pure Stage-6c 3-stage self-hosted rc6_2.o === rc6_3.o, < 384 KiB)
//
// Emits and natively executes 5 workloads across all 4 targets:
//   - s6_smoke: i32/i64/u64/f32/f64 (incl. unary -x), const/rune, SROA Vec2,
//               block-param nested if-expr, 10-arg call (tests SysV >6, Win64 >4, ARM64 >8),
//               v2f64/v4f32 SIMD (SSE2/NEON), lexical service/provide LIFO restore,
//               64-bit generational vheap & region frame lifecycle.
//   - s6c_lang: enums/match/?, strings, tether/ptr_*, generics/traits/grant, closures, sret, escape/refinement.
//   - s6d_mt:   4 OS threads via r6_thread_spawn, concurrent 64-shard vheap alloc/free,
//               Atomic64 add/cas, Mutex, bounded MPMC Chan64, TLS service/provide & regions,
//               cross-shard r6_copy, r6_sleep_ms, 0 vheap leaks.
//   - s6_trap2: unhandled service dispatch -> deterministic exit 2.
//   - s6_trap3: checked i64 overflow -> deterministic exit 3.
//
// Usage:
//   node tools/ci/stage6-cross-verify.js [--target linux-x64|win64-coff|arm64-elf|arm64-macho] [--compile-only] [--json]
//   node tools/ci/stage6-cross-verify.js --emit-bundle <dir> [--target <t>] [--json]
//   node tools/ci/stage6-cross-verify.js --verify-bundle <dir> [--target <t>] [--compile-only] [--json]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { bootstrapStage4Compilers } = require('./stage4-cross-verify');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT6_C = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SH_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const RC6_SSA_MAX_BYTES = 204800; // < 200 KiB
const RC6_SH_MAX_BYTES = 393216;  // < 384 KiB

const VALID_TARGETS = ['linux-x64', 'win64-coff', 'arm64-elf', 'arm64-macho'];
const WORKLOADS = ['s6_smoke', 's6c_lang', 's6d_mt', 's6_io', 's6_trap2', 's6_trap3'];

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function f64ToBits(val) {
  const ab = new ArrayBuffer(8);
  new DataView(ab).setFloat64(0, val, true);
  return new DataView(ab).getBigUint64(0, true).toString();
}

function detectHostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'x64') return 'win64-coff';
  if (platform === 'darwin' && arch === 'arm64') return 'arm64-macho';
  if (platform === 'linux' && arch === 'arm64') return 'arm64-elf';
  return null;
}

function rc6TargetFlag(target) {
  return target === 'linux-x64' ? 'x64-elf' : target;
}

function objectNameFor(workload, target) {
  if (target === 'win64-coff') return `${workload}.obj`;
  if (target === 'arm64-macho') return `${workload}.macho.o`;
  if (target === 'arm64-elf') return `${workload}.arm64.o`;
  return `${workload}.o`;
}

const S6_SMOKE_SRC = `program
const OFFSET: i64 = 10
const PI_SCALE: f64 = 2.5

struct Vec2 { x: f64, y: f64 }

service Calc {
  fn apply(x: i64) -> i64
}

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_free(h: Handle) -> i64
extern fn r6_region_enter() -> u64
extern fn r6_region_exit(mark: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn add_impl(x: i64) -> i64 {
  geis x >= 0i64
  return x + OFFSET
}

fn mul_impl(x: i64) -> i64 {
  return x * 3i64
}

fn run_nested(x: i64) -> i64 {
  provide Calc { apply: add_impl } {
    let a: i64 = Calc::apply(x)
    provide Calc { apply: mul_impl } {
      let b: i64 = Calc::apply(x)
      geis b == x * 3i64
    }
    let c: i64 = Calc::apply(a)
    return c
  }
  return 0i64
}

fn early_ret(x: i64) -> i64 {
  provide Calc { apply: mul_impl } {
    return Calc::apply(x) + 1i64
  }
  return 0i64
}

fn classify(k: i64) -> i64 {
  let v: i64 = if k > 0i64 {
    if k > 5i64 { 100i64 + k } else { 42i64 }
  } else {
    if k == 0i64 { 0i64 } else { -7i64 }
  }
  return v
}

fn i32_math(a: i32, b: i32) -> i32 {
  return (a * b) % 10i32
}

fn i64_mod(a: i64, b: i64) -> i64 {
  return a % b
}

fn neg_f64(x: f64) -> f64 {
  return -x
}

fn neg_f32(x: f32) -> f32 {
  return -x
}

fn pick_vec(flag: Bool, a: Vec2, b: Vec2) -> Vec2 {
  let out: Vec2 = if flag {
    Vec2 { x: a.x * PI_SCALE, y: a.y + 1.0 }
  } else {
    Vec2 { x: b.x - 1.0, y: b.y * 2.0 }
  }
  return out
}

fn sum10(a: i64, b: i64, c: i64, d: i64, e: i64, f: i64, g: i64, h: i64, i: i64, j: i64) -> i64 {
  return a + b + c + d + e + f + g + h + i + j
}

fn main() -> i64 {
  r6_print_i64(classify(10i64))
  r6_print_i64(classify(3i64))
  r6_print_i64(classify(-4i64))
  r6_print_i64(i64(i32_math(7i32, 9i32)))
  r6_print_i64(i64_mod(100i64, 7i64))
  r6_print_u64(18446744073709551615u64 + 2u64)
  r6_print_u64(r6_f64_to_bits(neg_f64(3.5)))
  r6_print_u64(r6_f64_to_bits(f64_from_f32(neg_f32(2.25f32))))
  r6_print_i64(sum10(1i64, 2i64, 3i64, 4i64, 5i64, 6i64, 7i64, 8i64, 9i64, 10i64))

  let va: Vec2 = Vec2 { x: 4.0, y: 5.0 }
  let vb: Vec2 = Vec2 { x: 10.0, y: 3.0 }
  let v1: Vec2 = pick_vec(true, va, vb)
  let v2: Vec2 = pick_vec(false, va, vb)
  r6_print_u64(r6_f64_to_bits(v1.x + v1.y + v2.x + v2.y))

  let p: v2f64 = v2f64_make(3.0, 4.0)
  let q: v2f64 = v2f64_splat(2.0)
  r6_print_u64(r6_f64_to_bits(v2f64_hsum(v2f64_sqrt(p * q + q))))

  let x: v4f32 = v4f32_make(1.0f32, 2.0f32, 3.0f32, 4.0f32)
  let y: v4f32 = v4f32_splat(2.0f32)
  let z: v4f32 = x * y + v4f32_splat(1.0f32)
  r6_print_u64(r6_f64_to_bits(f64_from_f32(v4f32_hsum(z))))
  r6_print_u64(r6_f64_to_bits(f64_from_f32(v4f32_hsum(v4f32_sqrt(v4f32_make(4.0f32, 9.0f32, 16.0f32, 25.0f32))))))

  r6_print_i64(run_nested(5i64))
  provide Calc { apply: add_impl } {
    r6_print_i64(early_ret(4i64))
    r6_print_i64(Calc::apply(4i64))
  }

  let h: Handle = r6_alloc(64u64)
  r6_set64(h, 3u64, 1234567890123i64)
  r6_print_i64(r6_get64(h, 3u64))
  let m: u64 = r6_region_enter()
  r6_region_exit(m)
  r6_free(h)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;

const EXPECTED_STDOUT_LINES = [
  '110',
  '42',
  '-7',
  '3',
  '2',
  '1',
  f64ToBits(-3.5),
  f64ToBits(-2.25),
  '55',
  f64ToBits(31.0),
  f64ToBits(Math.sqrt(8.0) + Math.sqrt(10.0)),
  f64ToBits(24.0),
  f64ToBits(14.0),
  '25',
  '13',
  '14',
  '1234567890123',
  '0',
];

const S6_TRAP2_SRC = `program
service Calc {
  fn apply(x: i64) -> i64
}
fn main() -> i64 {
  return Calc::apply(1i64)
}
`;

const S6_TRAP3_SRC = `program
fn add_checked(a: i64, b: i64) -> i64 {
  return a + b
}
fn main() -> i64 {
  return add_checked(9223372036854775807i64, 1i64)
}
`;

const S6C_LANG_SRC = `program
enum Res { Ok(i64), Err(i64) }
struct Vec4 { x: f64, y: f64, z: f64, w: f64 }
struct Box<T> { val: T }
struct Alpha { v: i64 }
struct Beta { w: i64 }

trait Metric {
  fn score(self) -> i64
}
impl Metric for Alpha {
  fn score(self) -> i64 { return self.v + 10i64 }
}
grant Metric for Beta {
  fn score(self) -> i64 { return self.w * 10i64 }
}

fn id<T>(x: T) -> T { return x }
fn measure<T: Metric>(x: T) -> i64 { return x.score() }
fn div_res(a: i64, b: i64) -> Res {
  if b == 0i64 { return Res::Err(7i64) }
  return Res::Ok(a / b)
}
fn run_q(a: i64, b: i64) -> Res {
  let q: i64 = div_res(a, b)?
  return Res::Ok(q * 2i64)
}
fn add1(x: i64) -> i64 { return x + 1i64 }
fn apply_fp(f: fn(i64) -> i64, x: i64) -> i64 { return f(x) }
fn make_affine(m: i64, b: i64) -> Fn(i64) -> i64 {
  return |x: i64| -> i64 { x * m + b }
}
fn make_vec4(s: f64) -> Vec4 {
  return Vec4 { x: s, y: s + 1.0, z: s + 2.0, w: s + 3.0 }
}
fn escaped_sum() -> i64 {
  let buf: Handle = r6_alloc(64u64)
  let mut i: i64 = 0i64
  while i < 8i64 {
    r6_set64(buf, u64(i), i * 2i64)
    i = i + 1i64
  }
  let mut acc: i64 = 0i64
  let mut j: i64 = 0i64
  while j < 8i64 {
    acc = acc + r6_get64(buf, u64(j))
    j = j + 1i64
  }
  r6_free(buf)
  return acc
}

extern fn r6_str_concat(a: str, b: str) -> String
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_vheap_alloc_count() -> u64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let okv: i64 = match run_q(18i64, 3i64) { Res::Ok(v) => v, Res::Err(e) => -e }
  let errv: i64 = match run_q(18i64, 0i64) { Res::Ok(v) => v, Res::Err(e) => -e }
  r6_print_i64(okv)
  r6_print_i64(errv)

  let s1: str = "Run"
  let s2: String = "6c"
  let s3: str = r6_str_concat(s1, s2)
  r6_print_str(s3)
  r6_free(s1)
  r6_free(s2)
  r6_free(s3)

  let h: Handle = r6_alloc(16u64)
  tether h as p, n {
    ptr_set64(p, 0u64, n / 8u64, 55i64)
    r6_print_i64(ptr_get64(p, 0u64, n / 8u64))
  }
  r6_free(h)

  let bx: Box<i64> = Box<i64> { val: id(11i64) }
  r6_print_i64(bx.val)
  r6_print_i64(measure(Alpha { v: 5i64 }))
  r6_print_i64(measure(Beta { w: 4i64 }))

  r6_print_i64(apply_fp(add1, 41i64))
  let aff: Fn(i64) -> i64 = make_affine(3i64, 4i64)
  r6_print_i64(aff(10i64))

  let v: Vec4 = make_vec4(2.0)
  r6_print_u64(r6_f64_to_bits(v.x + v.y + v.z + v.w))

  let b0: u64 = r6_vheap_alloc_count()
  r6_print_i64(escaped_sum())
  let b1: u64 = r6_vheap_alloc_count()
  r6_print_u64(b1 - b0)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;

const EXPECTED_S6C_STDOUT_LINES = [
  '12',
  '-7',
  'Run6c',
  '55',
  '11',
  '15',
  '40',
  '42',
  '34',
  f64ToBits(14.0),
  '56',
  '0',
  '1', // aff (make_affine) holds 1 live 2-capture closure env handle
];

const S6D_MT_SRC = `program
service WorkerSvc {
  fn scale(x: i64) -> i64
}

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_copy(dst: Handle, dst_off: u64, src: Handle, src_off: u64, n: u64) -> i64
extern fn r6_region_enter() -> u64
extern fn r6_region_alloc_u64(bytes: u64) -> u64
extern fn r6_region_exit(mark: u64) -> i64
extern fn r6_root_set(h: Handle) -> i64
extern fn r6_root_get() -> Handle
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_thread_id() -> u64
extern fn r6_sleep_ms(ms: i64) -> i64
extern fn r6_yield() -> i64
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
extern fn r6_atomic_cas(h: Handle, expected: i64, desired: i64) -> i64
extern fn r6_atomic_load(h: Handle) -> i64
extern fn r6_atomic_free(h: Handle) -> i64
extern fn r6_mutex_new() -> Handle
extern fn r6_mutex_lock(h: Handle) -> i64
extern fn r6_mutex_unlock(h: Handle) -> i64
extern fn r6_mutex_free(h: Handle) -> i64
extern fn r6_chan_new(cap: i64) -> Handle
extern fn r6_chan_send(h: Handle, val: i64) -> i64
extern fn r6_chan_recv_ok(h: Handle, out_h: Handle) -> i64
extern fn r6_chan_close(h: Handle) -> i64
extern fn r6_chan_free(h: Handle) -> i64
extern fn r6_vheap_live_handles() -> u64
extern fn r6_vheap_live_bytes() -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64

fn scale_2(x: i64) -> i64 { return x * 2i64 }
fn scale_3(x: i64) -> i64 { return x * 3i64 }
fn scale_5(x: i64) -> i64 { return x * 5i64 }
fn scale_7(x: i64) -> i64 { return x * 7i64 }

fn run_worker_body(expected_mult: i64) -> i64 {
  let st: Handle = r6_root_get()
  let at_sum: Handle = Handle(u64(r6_get64(st, 0u64)))
  let at_cas: Handle = Handle(u64(r6_get64(st, 1u64)))
  let mtx: Handle = Handle(u64(r6_get64(st, 2u64)))
  let mbuf: Handle = Handle(u64(r6_get64(st, 3u64)))
  let src: Handle = Handle(u64(r6_get64(st, 5u64)))

  let mut acc: i64 = 0i64
  let mut i: i64 = 1i64
  while i <= 100i64 {
    let h: Handle = r6_alloc(32u64)
    r6_copy(h, 0u64, src, 0u64, 16u64)
    geis r6_get64(h, 0u64) == 1000i64 && r6_get64(h, 1u64) == 77i64
    let m: u64 = r6_region_enter()
    let p: u64 = r6_region_alloc_u64(32u64)
    let sv: i64 = WorkerSvc::scale(i)
    geis sv == i * expected_mult
    ptr_set64(p, 0u64, 4u64, sv)
    let got: i64 = ptr_get64(p, 0u64, 4u64)
    r6_region_exit(m)
    r6_free(h)
    acc = acc + got
    i = i + 1i64
  }
  r6_atomic_add(at_sum, acc)

  let mut k: i64 = 0i64
  while k < 50i64 {
    let mut swapped: i64 = 0i64
    while swapped == 0i64 {
      let cur: i64 = r6_atomic_load(at_cas)
      swapped = r6_atomic_cas(at_cas, cur, cur + 1i64)
    }
    r6_mutex_lock(mtx)
    r6_set64(mbuf, 0u64, r6_get64(mbuf, 0u64) + 1i64)
    r6_mutex_unlock(mtx)
    k = k + 1i64
  }
  r6_sleep_ms(1i64)
  r6_yield()
  return acc
}

fn worker_mt(id: i64) -> i64 {
  geis r6_thread_id() > 1u64
  if id == 0i64 { provide WorkerSvc { scale: scale_2 } { return run_worker_body(2i64) } }
  if id == 1i64 { provide WorkerSvc { scale: scale_3 } { return run_worker_body(3i64) } }
  if id == 2i64 { provide WorkerSvc { scale: scale_5 } { return run_worker_body(5i64) } }
  provide WorkerSvc { scale: scale_7 } { return run_worker_body(7i64) }
  return 0i64
}

fn chan_prod(pid: i64) -> i64 {
  let st: Handle = r6_root_get()
  let ch: Handle = Handle(u64(r6_get64(st, 4u64)))
  let mut i: i64 = 1i64
  while i <= 25i64 {
    let ok: i64 = r6_chan_send(ch, i)
    geis ok == 1i64
    i = i + 1i64
  }
  return pid
}

fn chan_cons(cid: i64) -> i64 {
  let st: Handle = r6_root_get()
  let ch: Handle = Handle(u64(r6_get64(st, 4u64)))
  let ch_cnt: Handle = Handle(u64(r6_get64(st, 6u64)))
  let ch_sum: Handle = Handle(u64(r6_get64(st, 7u64)))
  let out_h: Handle = r6_alloc(8u64)
  let mut lc: i64 = 0i64
  let mut ls: i64 = 0i64
  while r6_chan_recv_ok(ch, out_h) == 1i64 {
    lc = lc + 1i64
    ls = ls + r6_get64(out_h, 0u64)
  }
  r6_free(out_h)
  r6_atomic_add(ch_cnt, lc)
  r6_atomic_add(ch_sum, ls)
  return cid
}

fn main() -> i64 {
  geis r6_thread_id() == 1u64
  let st: Handle = r6_alloc(64u64)
  let at_sum: Handle = r6_atomic_new(0i64)
  let at_cas: Handle = r6_atomic_new(0i64)
  let mtx: Handle = r6_mutex_new()
  let mbuf: Handle = r6_alloc(8u64)
  let ch: Handle = r6_chan_new(4i64)
  let src: Handle = r6_alloc(16u64)
  r6_set64(src, 0u64, 1000i64)
  r6_set64(src, 1u64, 77i64)
  let ch_cnt: Handle = r6_atomic_new(0i64)
  let ch_sum: Handle = r6_atomic_new(0i64)

  r6_set64(st, 0u64, i64(u64(at_sum)))
  r6_set64(st, 1u64, i64(u64(at_cas)))
  r6_set64(st, 2u64, i64(u64(mtx)))
  r6_set64(st, 3u64, i64(u64(mbuf)))
  r6_set64(st, 4u64, i64(u64(ch)))
  r6_set64(st, 5u64, i64(u64(src)))
  r6_set64(st, 6u64, i64(u64(ch_cnt)))
  r6_set64(st, 7u64, i64(u64(ch_sum)))
  r6_root_set(st)

  let t4: Handle = r6_alloc(32u64)
  let mut i: i64 = 0i64
  while i < 4i64 {
    r6_set64(t4, u64(i), i64(u64(r6_thread_spawn(u64(worker_mt), i))))
    i = i + 1i64
  }
  i = 0i64
  while i < 4i64 {
    r6_thread_join(Handle(u64(r6_get64(t4, u64(i)))))
    i = i + 1i64
  }
  r6_free(t4)

  let p2: Handle = r6_alloc(16u64)
  let c2: Handle = r6_alloc(16u64)
  i = 0i64
  while i < 2i64 {
    r6_set64(c2, u64(i), i64(u64(r6_thread_spawn(u64(chan_cons), i))))
    r6_set64(p2, u64(i), i64(u64(r6_thread_spawn(u64(chan_prod), i))))
    i = i + 1i64
  }
  i = 0i64
  while i < 2i64 {
    r6_thread_join(Handle(u64(r6_get64(p2, u64(i)))))
    i = i + 1i64
  }
  r6_chan_close(ch)
  let post_close: i64 = r6_chan_send(ch, 1i64)
  i = 0i64
  while i < 2i64 {
    r6_thread_join(Handle(u64(r6_get64(c2, u64(i)))))
    i = i + 1i64
  }
  r6_free(c2)
  r6_free(p2)

  geis r6_atomic_cas(at_sum, 85850i64, 90000i64) == 1i64
  r6_print_i64(r6_atomic_load(at_sum))
  r6_print_i64(r6_atomic_load(at_cas))
  r6_print_i64(r6_get64(mbuf, 0u64))
  r6_print_i64(r6_atomic_load(ch_cnt))
  r6_print_i64(r6_atomic_load(ch_sum))
  r6_print_i64(post_close)

  r6_atomic_free(ch_sum)
  r6_atomic_free(ch_cnt)
  r6_free(src)
  r6_chan_free(ch)
  r6_free(mbuf)
  r6_mutex_free(mtx)
  r6_atomic_free(at_cas)
  r6_atomic_free(at_sum)
  r6_free(st)

  r6_print_u64(r6_vheap_live_handles())
  r6_print_u64(r6_vheap_live_bytes())
  return 0i64
}
`;

const EXPECTED_S6D_MT_STDOUT_LINES = [
  '90000',
  '200',
  '200',
  '50',
  '650',
  '0',
  '0',
  '0',
];

const EXPECTED_STDOUT_BY_WORKLOAD = {
  s6_smoke: EXPECTED_STDOUT_LINES,
  s6c_lang: EXPECTED_S6C_STDOUT_LINES,
  s6d_mt: EXPECTED_S6D_MT_STDOUT_LINES,
  s6_io: ['32'],
};

const WORKLOAD_SOURCES = {
  s6_smoke: S6_SMOKE_SRC,
  s6c_lang: S6C_LANG_SRC,
  s6d_mt: S6D_MT_SRC,
  s6_io: fs.readFileSync(path.join(REPO_ROOT, 'tests', 'stage6-io.runelle'), 'utf8'),
  s6_trap2: S6_TRAP2_SRC,
  s6_trap3: S6_TRAP3_SRC,
};

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let jsonOnly = false;
  let emitBundle = null;
  let verifyBundle = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') target = argv[++i];
    else if (a === '--compile-only') compileOnly = true;
    else if (a === '--json') jsonOnly = true;
    else if (a === '--emit-bundle') emitBundle = path.resolve(argv[++i]);
    else if (a === '--verify-bundle') verifyBundle = path.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (emitBundle && verifyBundle) {
    throw new Error('Cannot specify both --emit-bundle and --verify-bundle');
  }
  if (!emitBundle && !target) target = detectHostTarget() || 'linux-x64';
  if (target && !VALID_TARGETS.includes(target)) {
    throw new Error(`Unsupported target: ${target}`);
  }
  return { target, compileOnly, jsonOnly, emitBundle, verifyBundle };
}

function makePoisonEnv(dir) {
  const pdir = path.join(dir, 'poison');
  fs.mkdirSync(pdir, { recursive: true });
  for (const t of ['node', 'rustc', 'as']) {
    fs.writeFileSync(path.join(pdir, t), `#!/bin/sh\necho FORBIDDEN:${t} >&2\nexit 99\n`, { mode: 0o755 });
  }
  return { PATH: `${pdir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: dir };
}

function extractTextSection(target, buf) {
  if (target === 'arm64-elf') {
    const shoff = Number(buf.readBigUInt64LE(40));
    const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
    const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
    return buf.subarray(off, off + sz);
  }
  if (target === 'arm64-macho') {
    const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
    const off = buf.readUInt32LE(32 + 72 + 48);
    return buf.subarray(off, off + sz);
  }
  throw new Error(`extractTextSection unsupported for ${target}`);
}

function validateStage6Elf64(buf, arch) {
  const wantMachine = arch === 'arm64' ? 183 : 62;
  assert(Buffer.isBuffer(buf) && buf.length >= 64, 'ELF64 buffer too small');
  assert.equal(buf.readUInt32LE(0), 0x464c457f, 'bad ELF magic');
  assert.equal(buf[4], 2, 'expected ELFCLASS64');
  assert.equal(buf.readUInt16LE(16), 1, 'expected ET_REL');
  assert.equal(buf.readUInt16LE(18), wantMachine, `expected machine ${wantMachine}`);
  const shoff = Number(buf.readBigUInt64LE(40));
  const shent = buf.readUInt16LE(58);
  const shnum = buf.readUInt16LE(60);
  const shstrndx = buf.readUInt16LE(62);
  const readStr = (base, off) => {
    let e = base + off;
    while (e < buf.length && buf[e] !== 0) e++;
    return buf.toString('utf8', base + off, e);
  };
  const shstrBase = Number(buf.readBigUInt64LE(shoff + shstrndx * shent + 24));
  const secs = {};
  for (let i = 0; i < shnum; i++) {
    const p = shoff + i * shent;
    const name = readStr(shstrBase, buf.readUInt32LE(p));
    secs[name] = {
      idx: i,
      flags: buf.readBigUInt64LE(p + 8),
      offset: Number(buf.readBigUInt64LE(p + 24)),
      size: Number(buf.readBigUInt64LE(p + 32)),
    };
  }
  assert(secs['.text'] && secs['.text'].size > 0, 'missing .text');
  assert(secs['.symtab'] && secs['.strtab'], 'missing .symtab/.strtab');
  assert(secs['.note.GNU-stack'] && secs['.note.GNU-stack'].flags === 0n, '.note.GNU-stack must be RW');
  const syms = [];
  for (let i = 0; i < secs['.symtab'].size / 24; i++) {
    const p = secs['.symtab'].offset + i * 24;
    const nameOff = buf.readUInt32LE(p);
    syms.push({
      name: nameOff ? readStr(secs['.strtab'].offset, nameOff) : '',
      shndx: buf.readUInt16LE(p + 6),
      val: Number(buf.readBigUInt64LE(p + 8)),
    });
  }
  const entry = syms.find(s => s.name === 'runelle_stage6_entry');
  assert(entry && entry.shndx === secs['.text'].idx && entry.val === 0, 'missing runelle_stage6_entry at .text+0');
  if (secs['.rela.text']) {
    const allowed = wantMachine === 183 ? new Set([275, 277, 283]) : new Set([2, 4]);
    for (let i = 0; i < secs['.rela.text'].size / 24; i++) {
      const p = secs['.rela.text'].offset + i * 24;
      const rOff = Number(buf.readBigUInt64LE(p));
      const rType = buf.readUInt32LE(p + 8);
      const rSym = buf.readUInt32LE(p + 12);
      assert(rOff < secs['.text'].size, 'ELF reloc offset out of bounds');
      assert(rSym < syms.length, 'ELF reloc sym out of bounds');
      assert(allowed.has(rType), `unexpected ELF reloc type ${rType}`);
    }
  }
}

function validateStage6Coff(buf) {
  assert(Buffer.isBuffer(buf) && buf.length >= 64, 'COFF buffer too small');
  assert.equal(buf.readUInt16LE(0), 0x8664, 'expected IMAGE_FILE_MACHINE_AMD64 (0x8664)');
  const nsecs = buf.readUInt16LE(2);
  assert(nsecs === 1 || nsecs === 2, `unexpected COFF nsecs=${nsecs}`);
  assert.equal(buf.readUInt16LE(16), 0, 'expected SizeOfOptionalHeader == 0');
  const textName = buf.toString('ascii', 20, 28).replace(/\0+$/, '');
  assert.equal(textName, '.text');
  const relPtr = buf.readUInt32LE(20 + 24);
  const relCnt = buf.readUInt16LE(20 + 32);
  for (let i = 0; i < relCnt; i++) {
    assert.equal(buf.readUInt16LE(relPtr + i * 10 + 8), 4, 'COFF reloc must be IMAGE_REL_AMD64_REL32 (4)');
  }
  assert(buf.includes(Buffer.from('runelle_stage6_entry')), 'missing runelle_stage6_entry in COFF');
}

function validateStage6MachO(buf) {
  assert(Buffer.isBuffer(buf) && buf.length >= 32, 'Mach-O buffer too small');
  assert.equal(buf.readUInt32LE(0), 0xfeedfacf, 'expected MH_MAGIC_64');
  assert.equal(buf.readUInt32LE(4), 0x0100000c, 'expected CPU_TYPE_ARM64');
  assert.equal(buf.readUInt32LE(16), 4, 'expected 4 load commands');
  assert(buf.includes(Buffer.from('_runelle_stage6_entry')), 'missing _runelle_stage6_entry in Mach-O');
}

function validateTargetObj(target, objBuf, workload) {
  if (workload === 's6_io') {
    for (const sym of ['r6_random_bytes', 'r6_cwd', 'r6_udp_bind', 'r6_net_port', 'r6_net_close']) {
      assert(objBuf.includes(Buffer.from(sym)), 'missing native I/O symbol ' + sym);
    }
  }
  if (target === 'linux-x64') {
    validateStage6Elf64(objBuf, 'x64');
  } else if (target === 'arm64-elf') {
    validateStage6Elf64(objBuf, 'arm64');
  } else if (target === 'arm64-macho') {
    validateStage6MachO(objBuf);
    if (workload === 's6_smoke') {
      assert(objBuf.includes(Buffer.from('_r6_print_i64')), 'missing _r6_print_i64 in Mach-O');
      assert(objBuf.includes(Buffer.from('_r6_abort')), 'missing _r6_abort in Mach-O');
    } else if (workload === 's6d_mt') {
      assert(objBuf.includes(Buffer.from('_r6_thread_spawn')), 'missing _r6_thread_spawn in Mach-O');
      assert(objBuf.includes(Buffer.from('_r6_chan_recv_ok')), 'missing _r6_chan_recv_ok in Mach-O');
    }
  } else if (target === 'win64-coff') {
    validateStage6Coff(objBuf);
    if (workload === 's6_smoke') {
      assert(objBuf.includes(Buffer.from('r6_abort')), 'missing r6_abort in COFF');
    } else if (workload === 's6d_mt') {
      assert(objBuf.includes(Buffer.from('r6_thread_spawn')), 'missing r6_thread_spawn in COFF');
      assert(objBuf.includes(Buffer.from('r6_chan_recv_ok')), 'missing r6_chan_recv_ok in COFF');
    }
  }
}

function bootstrapRc6(tmp, cleanEnv, poisonEnv) {
  const bs = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64'], cleanEnv);
  const rc4Exe = bs['linux-x64'];
  const rt4Obj = path.join(tmp, 'rt4.o');
  const rt6Obj = path.join(tmp, 'rt6.o');
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4.c'), '-o', rt4Obj], { env: cleanEnv });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-ffunction-sections', '-fdata-sections', '-c', RT6_C, '-o', rt6Obj], { env: cleanEnv });

  const rc4optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4Exe : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = execFileSync(prev, [], { input: rc4optSrc, cwd: tmp, env: poisonEnv, maxBuffer: 64 << 20 });
    fs.writeFileSync(path.join(tmp, `rc4opt_${i}.o`), obj);
    execFileSync('cc', [rt4Obj, `rc4opt_${i}.o`, '-Wl,-z,noexecstack', '-o', `rc4opt_${i}`], { cwd: tmp, env: cleanEnv });
  }
  const rc4optExe = path.join(tmp, 'rc4opt_3');

  const ssaObj = path.join(tmp, 'runellec6-ssa.o');
  const ssaExe = path.join(tmp, 'runellec6-ssa');
  const ssaBuf = execFileSync(rc4optExe, [], { input: fs.readFileSync(RC6_SSA_SRC), cwd: tmp, env: poisonEnv, maxBuffer: 64 << 20 });
  fs.writeFileSync(ssaObj, ssaBuf);
  execFileSync('cc', [rt4Obj, ssaObj, '-Wl,-z,noexecstack', '-o', ssaExe], { cwd: tmp, env: cleanEnv });
  const ssaBytes = fs.statSync(ssaExe).size;
  assert.ok(ssaBytes < RC6_SSA_MAX_BYTES, `runellec6-ssa ${ssaBytes}B >= ${RC6_SSA_MAX_BYTES}B`);

  const rc6Objs = [];
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? ssaExe : path.join(tmp, `rc6_${i - 1}`);
    const objPath = path.join(tmp, `rc6_${i}.o`);
    const exePath = path.join(tmp, `rc6_${i}`);
    const r = spawnSync(prev, [RC6_SH_SRC, '-o', objPath], { cwd: tmp, env: poisonEnv });
    assert.equal(r.status, 0, `rc6_${i} compile failed: ${r.stderr.toString()}`);
    execFileSync('cc', [rt6Obj, objPath, '-Wl,--gc-sections,-u,r6_svc_push,-u,r6_svc_get,-u,r6_svc_pop', '-Wl,-z,noexecstack', '-o', exePath], { cwd: tmp, env: cleanEnv });
    rc6Objs.push(fs.readFileSync(objPath));
  }
  assert.ok(rc6Objs[1].equals(rc6Objs[2]), 'rc6_2.o !== rc6_3.o');
  const rc6Exe = path.join(tmp, 'rc6_3');
  const rc6Bytes = fs.statSync(rc6Exe).size;
  assert.ok(rc6Bytes < RC6_SH_MAX_BYTES, `rc6_3 ${rc6Bytes}B >= ${RC6_SH_MAX_BYTES}B`);
  return { rc6Exe, rt6Obj, ssaBytes, rc6Bytes, rc6FixedPointSha256: sha256(rc6Objs[2]) };
}

function emitTargets(targets, tmp, outDir) {
  const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmp };
  const poisonEnv = makePoisonEnv(tmp);
  const { rc6Exe, rt6Obj, ssaBytes, rc6Bytes, rc6FixedPointSha256 } = bootstrapRc6(tmp, cleanEnv, poisonEnv);

  if (outDir && process.env.RUNELLE_STAGE6_IO_TESTS === '1') {
    for (const name of ['stage6-pair.py', 'stage6-loopback.py']) {
      execFileSync('python3', [path.join(REPO_ROOT, 'tests', name), rc6Exe],
        { cwd: tmp, env: cleanEnv, timeout: 120000, stdio: ['ignore', 2, 2] });
    }
  }
  const srcPaths = {};
  for (const w of WORKLOADS) {
    const sp = path.join(tmp, `${w}.runelle`);
    fs.writeFileSync(sp, WORKLOAD_SOURCES[w]);
    srcPaths[w] = sp;
  }

  const rtBuf = fs.readFileSync(RT6_C);
  const manifest = {
    schema: 'runelle.stage6.cross-bundle.v1',
    runtimeSha256: sha256(rtBuf),
    runellec6SsaBytes: ssaBytes,
    rc6SelfhostBytes: rc6Bytes,
    rc6FixedPointSha256,
    expectedStdoutLines: EXPECTED_STDOUT_LINES,
    expectedStdoutByWorkload: EXPECTED_STDOUT_BY_WORKLOAD,
    expectedExitCodes: { s6_smoke: 0, s6c_lang: 0, s6d_mt: 0, s6_io: 0, s6_trap2: 2, s6_trap3: 3 },
    targets: {},
  };
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'runtime-stage6-vheap.c'), rtBuf);
  }

  const emitted = {};
  for (const target of targets) {
    const flag = rc6TargetFlag(target);
    manifest.targets[target] = { objects: {} };
    emitted[target] = {};
    for (const w of WORKLOADS) {
      const objName = objectNameFor(w, target);
      const relPath = path.join(target, objName);
      const objPath = outDir ? path.join(outDir, relPath) : path.join(tmp, `${target}-${objName}`);
      fs.mkdirSync(path.dirname(objPath), { recursive: true });
      const r = spawnSync(rc6Exe, [srcPaths[w], '--target', flag, '-o', objPath], { cwd: tmp, env: poisonEnv });
      assert.equal(r.status, 0, `${target}/${w} compile failed: ${r.stderr.toString()}`);
      const objBuf = fs.readFileSync(objPath);
      validateTargetObj(target, objBuf, w);
      manifest.targets[target].objects[w] = {
        path: relPath.split(path.sep).join('/'),
        sha256: sha256(objBuf),
        bytes: objBuf.length,
      };
      emitted[target][w] = { objPath, objBuf };
    }
    if (outDir && process.env.RUNELLE_DEBUG_PROOF === '1') {
      manifest.targets[target].debug = require('./stage6-debugger').emit(rc6Exe, flag, tmp, poisonEnv, path.join(outDir, target));
    }
  }

  if (emitted['arm64-elf'] && emitted['arm64-macho']) {
    const eText = extractTextSection('arm64-elf', emitted['arm64-elf'].s6_smoke.objBuf);
    const mText = extractTextSection('arm64-macho', emitted['arm64-macho'].s6_smoke.objBuf);
    assert.ok(eText.equals(mText), `arm64-elf vs arm64-macho s6_smoke .text mismatch (${eText.length}B vs ${mText.length}B)`);
    manifest.arm64SharedSmokeTextBytes = eText.length;

    const eTextC = extractTextSection('arm64-elf', emitted['arm64-elf'].s6c_lang.objBuf);
    const mTextC = extractTextSection('arm64-macho', emitted['arm64-macho'].s6c_lang.objBuf);
    assert.ok(eTextC.equals(mTextC), `arm64-elf vs arm64-macho s6c_lang .text mismatch (${eTextC.length}B vs ${mTextC.length}B)`);
    manifest.arm64SharedS6cTextBytes = eTextC.length;

    const eTextD = extractTextSection('arm64-elf', emitted['arm64-elf'].s6d_mt.objBuf);
    const mTextD = extractTextSection('arm64-macho', emitted['arm64-macho'].s6d_mt.objBuf);
    assert.ok(eTextD.equals(mTextD), `arm64-elf vs arm64-macho s6d_mt .text mismatch (${eTextD.length}B vs ${mTextD.length}B)`);
    manifest.arm64SharedS6dTextBytes = eTextD.length;
  }

  if (outDir) {
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  return { manifest, emitted, rt6Obj, cleanEnv };
}

function linkAndExecAll(target, rtC, objects, workDir, expectedByWorkload, expectedExitCodes) {
  if (target === 'win64-coff') {
    const rtCopy = path.join(workDir, 'runtime-stage6-vheap.c');
    fs.copyFileSync(rtC, rtCopy);
    const cRes = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage6-vheap.c', '/Foruntime-stage6-vheap.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (cRes.error || cRes.status !== 0) {
      throw new Error(`MSVC runtime compile failed: ${cRes.error || cRes.stderr || cRes.stdout}`);
    }
    const rtObj = path.join(workDir, 'runtime-stage6-vheap.obj');
    for (const w of WORKLOADS) {
      const exeName = `${w}.exe`;
      const lRes = spawnSync('cl.exe', [
        '/nologo', `/Fe${exeName}`, rtObj, objects[w], 'kernel32.lib', '/link', '/INCREMENTAL:NO',
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (lRes.error || lRes.status !== 0) {
        throw new Error(`MSVC link failed for ${w}: ${lRes.error || lRes.stderr || lRes.stdout}`);
      }
      const r = spawnSync(path.join(workDir, exeName), [], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
      assert.equal(r.status, expectedExitCodes[w], `win64 ${w} exited ${r.status} (stderr=${r.stderr})`);
      if (expectedByWorkload[w]) {
        const lines = r.stdout.replace(/\r\n/g, '\n').trim().split('\n');
        assert.deepEqual(lines, expectedByWorkload[w], `win64 ${w} stdout mismatch`);
      }
    }
    return;
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtObj = path.join(workDir, 'runtime-stage6-vheap.o');
  const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: workDir };
  execFileSync(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', rtC, '-o', rtObj], { env: cleanEnv });
  for (const w of WORKLOADS) {
    const exePath = path.join(workDir, w);
    const linkArgs = target === 'arm64-macho'
      ? [rtObj, objects[w], '-o', exePath]
      : [rtObj, objects[w], '-Wl,-z,noexecstack', '-o', exePath];
    execFileSync(cc, linkArgs, { env: cleanEnv });
    const r = spawnSync(exePath, [], { env: cleanEnv, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, expectedExitCodes[w], `${target} ${w} exited ${r.status} (stderr=${r.stderr})`);
    if (expectedByWorkload[w]) {
      const lines = r.stdout.replace(/\r\n/g, '\n').trim().split('\n');
      assert.deepEqual(lines, expectedByWorkload[w], `${target} ${w} stdout mismatch`);
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-cross-'));
  try {
    if (opts.emitBundle) {
      const targets = opts.target ? [opts.target] : VALID_TARGETS;
      const { manifest } = emitTargets(targets, tmp, opts.emitBundle);
      const result = { mode: 'emit-bundle', ok: true, emitDir: opts.emitBundle, targets, manifest };
      if (opts.jsonOnly) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(
          `[stage6-cross-verify] BUNDLE EMITTED targets=${targets.join(',')} ssa=${manifest.runellec6SsaBytes}B rc6=${manifest.rc6SelfhostBytes}B sha256=${manifest.rc6FixedPointSha256}`
        );
      }
      return;
    }

    if (opts.verifyBundle) {
      const manifest = JSON.parse(fs.readFileSync(path.join(opts.verifyBundle, 'manifest.json'), 'utf8'));
      assert.equal(manifest.schema, 'runelle.stage6.cross-bundle.v1', 'unexpected bundle schema');
      const entry = manifest.targets && manifest.targets[opts.target];
      assert.ok(entry, `bundle missing target ${opts.target}`);
      const rtC = path.join(opts.verifyBundle, 'runtime-stage6-vheap.c');
      assert.equal(sha256(fs.readFileSync(rtC)), manifest.runtimeSha256, 'runtime-stage6-vheap.c sha256 mismatch');
      const objects = {};
      for (const w of WORKLOADS) {
        const meta = entry.objects[w];
        assert.ok(meta, `bundle missing ${opts.target}/${w}`);
        const objPath = path.join(opts.verifyBundle, meta.path);
        const objBuf = fs.readFileSync(objPath);
        assert.equal(sha256(objBuf), meta.sha256, `${opts.target}/${w} sha256 mismatch`);
        validateTargetObj(opts.target, objBuf, w);
        objects[w] = objPath;
      }
      if (!opts.compileOnly) {
        const expMap = manifest.expectedStdoutByWorkload || { s6_smoke: manifest.expectedStdoutLines };
        linkAndExecAll(opts.target, rtC, objects, tmp, expMap, manifest.expectedExitCodes);
        if (process.env.RUNELLE_DEBUG_PROOF === '1') {
          assert.equal(detectHostTarget(), opts.target);
          require('./stage6-debugger').verify(opts.target, path.join(opts.verifyBundle, opts.target), tmp, entry.debug);
        }
      }
      const result = {
        target: opts.target,
        ok: true,
        mode: opts.compileOnly ? 'verify-bundle-compile-only' : 'verify-bundle-native-exec',
        workloads: WORKLOADS,
      };
      if (opts.jsonOnly) console.log(JSON.stringify(result, null, 2));
      else console.log(`[stage6-cross-verify] OK target=${result.target} mode=${result.mode}`);
      return;
    }

    const { emitted } = emitTargets([opts.target], tmp, null);
    const objects = {};
    for (const w of WORKLOADS) objects[w] = emitted[opts.target][w].objPath;
    if (opts.target === 'linux-x64' && !opts.compileOnly) {
      linkAndExecAll(opts.target, RT6_C, objects, tmp, EXPECTED_STDOUT_BY_WORKLOAD, { s6_smoke: 0, s6c_lang: 0, s6d_mt: 0, s6_io: 0, s6_trap2: 2, s6_trap3: 3 });
    }
    const result = { target: opts.target, ok: true, mode: opts.compileOnly ? 'compile-only' : 'native-exec' };
    if (opts.jsonOnly) console.log(JSON.stringify(result, null, 2));
    else console.log(`[stage6-cross-verify] OK target=${result.target} mode=${result.mode}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) main();
module.exports = { bootstrapRc6, makePoisonEnv, extractTextSection };
