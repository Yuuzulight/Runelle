'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const STDLIB_S6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const WAVE3_STDLIB_MODULES = [
  'mem', 'str', 'vec', 'hashmap', 'math',
  'hash', 'utf8', 'json', 'path', 'args',
  'sync', 'thread', 'io', 'csv',
];

const EXPECTED_S6D_RT_EXPORTS = [
  'r6_copy', 'r6_eprint_str', 'r6_env', 'r6_file_exists', 'r6_mkdir',
  'r6_file_mtime_ns', 'r6_sleep_ms', 'r6_spawn_wait',
  'r6_thread_spawn', 'r6_thread_join', 'r6_thread_id', 'r6_cpu_count', 'r6_yield',
  'r6_atomic_new', 'r6_atomic_free', 'r6_atomic_load', 'r6_atomic_store',
  'r6_atomic_add', 'r6_atomic_cas',
  'r6_mutex_new', 'r6_mutex_lock', 'r6_mutex_unlock', 'r6_mutex_free',
  'r6_chan_new', 'r6_chan_send', 'r6_chan_recv', 'r6_chan_recv_ok',
  'r6_chan_close', 'r6_chan_free',
];

function mustRunRc6(compiler, args) {
  const res = spawnSync(compiler, args, { env: CLEAN_ENV, timeout: 60000 });
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString() : ''}`
  );
  return res;
}

function getNeededLibs(exePath) {
  const out = execFileSync('readelf', ['-d', exePath], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
  const libs = [];
  for (const line of out.split('\n')) {
    const m = /\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/.exec(line);
    if (m) libs.push(m[1]);
  }
  return libs;
}

function assertElfHygiene(exePath) {
  const needed = getNeededLibs(exePath);
  assert.deepEqual(needed, ['libc.so.6'], `${path.basename(exePath)} NEEDED must be [libc.so.6] only, got ${JSON.stringify(needed)}`);
  const phdrs = execFileSync('readelf', ['-lW', exePath], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
  const stackLine = phdrs.split('\n').find(l => l.includes('GNU_STACK'));
  assert.ok(stackLine, `${path.basename(exePath)} missing GNU_STACK header`);
  assert.ok(/\sRW\s/.test(stackLine) && !/\sRWE\s/.test(stackLine), `${path.basename(exePath)} GNU_STACK must be RW: ${stackLine}`);
}

function f64ToBits(val) {
  const ab = new ArrayBuffer(8);
  new DataView(ab).setFloat64(0, val, true);
  return new DataView(ab).getBigUint64(0, true).toString();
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
  throw new Error(`Unsupported target ${target}`);
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, opts = {}) {
  const { extraObjs = [], extraFlags = [], args = [], env = CLEAN_ENV, timeout = 30000 } = opts;
  const sp = path.join(tmp, `${name}.runelle`);
  const op = path.join(tmp, `${name}.o`);
  const ep = path.join(tmp, name);
  fs.writeFileSync(sp, src);
  mustRunRc6(rc6, [sp, ...extraFlags, '-o', op]);
  execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', op, ...extraObjs, rt6Obj, '-o', ep], { env: CLEAN_ENV, timeout: 30000 });
  const res = spawnSync(ep, args, { env, encoding: 'utf8', timeout });
  return { res, objPath: op, exePath: ep };
}

function getDefinedTextSymbols(objPath) {
  const out = execFileSync('nm', ['--defined-only', '-g', objPath], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
  return out
    .split('\n')
    .map(l => l.trim().split(/\s+/))
    .filter(p => p.length >= 3 && p[1] === 'T')
    .map(p => p[2])
    .sort();
}

test('Runelle Stage-6d MT 64-shard runtime, sync primitives, TLS isolation & 14-module stdlib/stage6 suite', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage6d-'));
  try {
    const rt4Obj = path.join(tmp, 'runtime-stage4.o');
    const rt6GccObj = path.join(tmp, 'runtime-stage6-vheap.gcc.o');
    const rt6ClangObj = path.join(tmp, 'runtime-stage6-vheap.clang.o');

    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6GccObj], { env: CLEAN_ENV, timeout: 30000 });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6ClangObj], { env: CLEAN_ENV, timeout: 30000 });

    let rc6 = process.env.RUNELLE_RC6 && fs.existsSync(process.env.RUNELLE_RC6) ? process.env.RUNELLE_RC6 : null;
    if (!rc6) {
      execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
      const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
      const rc4 = boot['linux-x64'];
      const c4 = (c, src, out) => {
        const r = spawnSync(c, [], { input: src, env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
        assert.equal(r.status, 0, `Stage-4 compile failed: ${r.stderr ? r.stderr.toString() : r.status}`);
        fs.writeFileSync(out, r.stdout);
      };
      const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
      for (let i = 1; i <= 3; i++) {
        const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
        c4(prev, rc4optSrc, path.join(tmp, `rc4opt_${i}.o`));
        execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', path.join(tmp, `rc4opt_${i}.o`), rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
      }
      c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), path.join(tmp, 's0.o'));
      const s0 = path.join(tmp, 's0');
      execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

      for (let i = 1; i <= 3; i++) {
        const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
        const o = path.join(tmp, `rc6_${i}.o`);
        mustRunRc6(prev, [RC6_SELFHOST_SRC, '-o', o]);
        execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', o, rt6GccObj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
      }
      assert.ok(fs.readFileSync(path.join(tmp, 'rc6_2.o')).equals(fs.readFileSync(path.join(tmp, 'rc6_3.o'))), 'rc6_2.o !== rc6_3.o');
      rc6 = path.join(tmp, 'rc6_3');
    }

    await t.test('1. C11 strict compile (gcc & clang), Stage-6d exports & libc.so.6-only NEEDED hygiene', () => {
      const gccSyms = getDefinedTextSymbols(rt6GccObj);
      const clangSyms = getDefinedTextSymbols(rt6ClangObj);
      assert.deepEqual(gccSyms, clangSyms, 'gcc and clang runtime exports must match identically');
      for (const sym of EXPECTED_S6D_RT_EXPORTS) {
        assert.ok(gccSyms.includes(sym), `missing Stage-6d runtime export: ${sym}`);
      }
      assertElfHygiene(rc6);
      for (const mod of WAVE3_STDLIB_MODULES) {
        const src = fs.readFileSync(path.join(STDLIB_S6_DIR, `${mod}.runelle`), 'utf8');
        assert.equal(/\br4_[a-zA-Z0-9_]+/.test(src), false, `stdlib/stage6/${mod}.runelle must not reference r4_*`);
      }
    });

    await t.test('2. 8-thread concurrent 64-shard vheap stress (5,000 handles/thread + tethers + r6_copy + 0 leaks)', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_copy(dst: Handle, dst_off: u64, src: Handle, src_off: u64, n: u64) -> i64
extern fn r6_root_set(h: Handle) -> i64
extern fn r6_root_get() -> Handle
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_thread_id() -> u64
extern fn r6_vheap_live_handles() -> u64
extern fn r6_vheap_live_bytes() -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64

fn vheap_worker(worker_idx: i64) -> i64 {
  let tid: u64 = r6_thread_id()
  geis tid > 1u64
  let shared_src: Handle = r6_root_get()
  let mut acc: i64 = 0i64
  let mut i: i64 = 0i64
  while i < 5000i64 {
    let h: Handle = r6_alloc(32u64)
    let v: i64 = worker_idx * 10000i64 + i
    tether h as p, n {
      ptr_set64(p, 0u64, n / 8u64, v)
      ptr_set64(p, 1u64, n / 8u64, v + 7i64)
      let a: i64 = ptr_get64(p, 0u64, n / 8u64)
      let b: i64 = ptr_get64(p, 1u64, n / 8u64)
      geis b - a == 7i64
      acc = acc + a
    }
    if (i % 500i64) == 0i64 {
      r6_copy(h, 16u64, shared_src, 0u64, 16u64)
      geis r6_get64(h, 2u64) == 111222333i64
      geis r6_get64(h, 3u64) == 444555666i64
    }
    r6_free(h)
    i = i + 1i64
  }
  return acc
}

fn main() -> i64 {
  let shared_src: Handle = r6_alloc(16u64)
  r6_set64(shared_src, 0u64, 111222333i64)
  r6_set64(shared_src, 1u64, 444555666i64)
  r6_root_set(shared_src)

  let ths: Handle = r6_alloc(64u64)
  let mut w: i64 = 0i64
  while w < 8i64 {
    let th: Handle = r6_thread_spawn(u64(vheap_worker), w)
    r6_set64(ths, u64(w), i64(u64(th)))
    w = w + 1i64
  }
  let mut total: i64 = 0i64
  let mut j: i64 = 0i64
  while j < 8i64 {
    let th: Handle = Handle(u64(r6_get64(ths, u64(j))))
    total = total + r6_thread_join(th)
    j = j + 1i64
  }
  r6_free(ths)
  r6_free(shared_src)

  r6_print_i64(total)
  r6_print_u64(r6_vheap_live_handles())
  r6_print_u64(r6_vheap_live_bytes())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6GccObj, tmp, 's6d_vheap_stress', src);
      assert.equal(res.status, 0, `vheap stress failed (${res.status}): ${res.stderr}`);
      assertElfHygiene(exePath);
      // Sum over w=0..7, i=0..4999 of (w*10000 + i):
      // = 5000 * 10000 * (0+1+...+7) + 8 * (4999*5000/2) = 5000*10000*28 + 8*12497500 = 1400000000 + 99980000 = 1499980000
      const lines = res.stdout.trim().split('\n');
      assert.deepEqual(lines, ['1499980000', '0', '0']);
    });

    await t.test('3. Thread-local region & lexical service/provide isolation across 4 concurrent threads', () => {
      const src = `program
service Scale {
  fn factor(x: i64) -> i64
}

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_region_enter() -> u64
extern fn r6_region_alloc_u64(bytes: u64) -> u64
extern fn r6_region_exit(mark: u64) -> i64
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_yield() -> i64
extern fn r6_vheap_live_handles() -> u64
extern fn r6_vheap_live_bytes() -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64

fn scale_2(x: i64) -> i64 { return x * 2i64 }
fn scale_3(x: i64) -> i64 { return x * 3i64 }
fn scale_5(x: i64) -> i64 { return x * 5i64 }
fn scale_7(x: i64) -> i64 { return x * 7i64 }
fn scale_neg(x: i64) -> i64 { return -x }

fn run_loop(expected_mult: i64) -> i64 {
  let mut sum: i64 = 0i64
  let mut i: i64 = 1i64
  while i <= 400i64 {
    let m: u64 = r6_region_enter()
    let p: u64 = r6_region_alloc_u64(64u64)
    let v: i64 = Scale::factor(i)
    geis v == i * expected_mult
    ptr_set64(p, 0u64, 8u64, v)
    ptr_set64(p, 7u64, 8u64, v + 13i64)
    if (i % 16i64) == 0i64 {
      r6_yield()
      provide Scale { factor: scale_neg } {
        geis Scale::factor(i) == -i
      }
      geis Scale::factor(i) == i * expected_mult
    }
    let got0: i64 = ptr_get64(p, 0u64, 8u64)
    let got7: i64 = ptr_get64(p, 7u64, 8u64)
    geis got0 == v && got7 == v + 13i64
    r6_region_exit(m)
    sum = sum + got0
    i = i + 1i64
  }
  return sum
}

fn tls_worker(id: i64) -> i64 {
  if id == 0i64 {
    provide Scale { factor: scale_2 } { return run_loop(2i64) }
  }
  if id == 1i64 {
    provide Scale { factor: scale_3 } { return run_loop(3i64) }
  }
  if id == 2i64 {
    provide Scale { factor: scale_5 } { return run_loop(5i64) }
  }
  provide Scale { factor: scale_7 } { return run_loop(7i64) }
  return 0i64
}

fn main() -> i64 {
  // Install a distinct handler on the main thread too and verify it stays intact
  provide Scale { factor: scale_neg } {
    let ths: Handle = r6_alloc(32u64)
    let mut i: i64 = 0i64
    while i < 4i64 {
      r6_set64(ths, u64(i), i64(u64(r6_thread_spawn(u64(tls_worker), i))))
      i = i + 1i64
    }
    let mut j: i64 = 0i64
    while j < 4i64 {
      let r: i64 = r6_thread_join(Handle(u64(r6_get64(ths, u64(j)))))
      r6_print_i64(r)
      j = j + 1i64
    }
    r6_free(ths)
    r6_print_i64(Scale::factor(99i64))
  }
  r6_print_u64(r6_vheap_live_handles())
  r6_print_u64(r6_vheap_live_bytes())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6GccObj, tmp, 's6d_tls_isolation', src);
      assert.equal(res.status, 0, `TLS isolation test failed (${res.status}): ${res.stderr}`);
      assertElfHygiene(exePath);
      // Sum(1..400) = 80200; *2=160400, *3=240600, *5=401000, *7=561400
      const lines = res.stdout.trim().split('\n');
      assert.deepEqual(lines, ['160400', '240600', '401000', '561400', '-99', '0', '0']);
    });

    await t.test('4. Sync primitives (Atomic64, Mutex, 4P/4C Chan64) + deterministic exit 2 / exit 3 traps', () => {
      const syncSrc = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_root_set(h: Handle) -> i64
extern fn r6_root_get() -> Handle
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_yield() -> i64
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_free(h: Handle) -> i64
extern fn r6_atomic_load(h: Handle) -> i64
extern fn r6_atomic_store(h: Handle, v: i64) -> i64
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
extern fn r6_atomic_cas(h: Handle, expected: i64, desired: i64) -> i64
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

// Shared state in root handle (8 x i64 slots):
//   0: atomic_sum_h
//   1: atomic_cas_h
//   2: mutex_h
//   3: mutex_buf_h
//   4: chan_h
//   5: chan_recv_cnt_h
//   6: chan_recv_sum_h

fn atomic_mutex_worker(id: i64) -> i64 {
  let st: Handle = r6_root_get()
  let a_add: Handle = Handle(u64(r6_get64(st, 0u64)))
  let a_cas: Handle = Handle(u64(r6_get64(st, 1u64)))
  let mtx: Handle = Handle(u64(r6_get64(st, 2u64)))
  let mbuf: Handle = Handle(u64(r6_get64(st, 3u64)))

  let mut i: i64 = 0i64
  while i < 500i64 {
    r6_atomic_add(a_add, 1i64)
    let mut swapped: i64 = 0i64
    while swapped == 0i64 {
      let cur: i64 = r6_atomic_load(a_cas)
      swapped = r6_atomic_cas(a_cas, cur, cur + 1i64)
    }
    r6_mutex_lock(mtx)
    let prev: i64 = r6_get64(mbuf, 0u64)
    if (i % 64i64) == 0i64 { r6_yield() }
    r6_set64(mbuf, 0u64, prev + 1i64)
    r6_mutex_unlock(mtx)
    i = i + 1i64
  }
  return id
}

fn chan_producer(pid: i64) -> i64 {
  let st: Handle = r6_root_get()
  let ch: Handle = Handle(u64(r6_get64(st, 4u64)))
  let mut i: i64 = 1i64
  while i <= 500i64 {
    let ok: i64 = r6_chan_send(ch, i)
    geis ok == 1i64
    i = i + 1i64
  }
  return pid
}

fn chan_consumer(cid: i64) -> i64 {
  let st: Handle = r6_root_get()
  let ch: Handle = Handle(u64(r6_get64(st, 4u64)))
  let cnt_a: Handle = Handle(u64(r6_get64(st, 5u64)))
  let sum_a: Handle = Handle(u64(r6_get64(st, 6u64)))
  let out_h: Handle = r6_alloc(8u64)
  let mut local_cnt: i64 = 0i64
  let mut local_sum: i64 = 0i64
  while r6_chan_recv_ok(ch, out_h) == 1i64 {
    local_cnt = local_cnt + 1i64
    local_sum = local_sum + r6_get64(out_h, 0u64)
  }
  r6_free(out_h)
  r6_atomic_add(cnt_a, local_cnt)
  r6_atomic_add(sum_a, local_sum)
  return cid
}

fn main() -> i64 {
  let st: Handle = r6_alloc(64u64)
  let a_add: Handle = r6_atomic_new(10i64)
  geis r6_atomic_load(a_add) == 10i64
  r6_atomic_store(a_add, 0i64)
  let a_cas: Handle = r6_atomic_new(0i64)
  let mtx: Handle = r6_mutex_new()
  let mbuf: Handle = r6_alloc(8u64)
  let ch: Handle = r6_chan_new(16i64)
  let cnt_a: Handle = r6_atomic_new(0i64)
  let sum_a: Handle = r6_atomic_new(0i64)

  r6_set64(st, 0u64, i64(u64(a_add)))
  r6_set64(st, 1u64, i64(u64(a_cas)))
  r6_set64(st, 2u64, i64(u64(mtx)))
  r6_set64(st, 3u64, i64(u64(mbuf)))
  r6_set64(st, 4u64, i64(u64(ch)))
  r6_set64(st, 5u64, i64(u64(cnt_a)))
  r6_set64(st, 6u64, i64(u64(sum_a)))
  r6_root_set(st)

  // Phase A: 8 threads Atomic64 add/cas + Mutex
  let t8: Handle = r6_alloc(64u64)
  let mut i: i64 = 0i64
  while i < 8i64 {
    r6_set64(t8, u64(i), i64(u64(r6_thread_spawn(u64(atomic_mutex_worker), i))))
    i = i + 1i64
  }
  i = 0i64
  while i < 8i64 {
    r6_thread_join(Handle(u64(r6_get64(t8, u64(i)))))
    i = i + 1i64
  }
  r6_free(t8)

  // Phase B: 4 producers / 4 consumers MPMC bounded channel (cap 16) + close semantics
  let prods: Handle = r6_alloc(32u64)
  let cons: Handle = r6_alloc(32u64)
  i = 0i64
  while i < 4i64 {
    r6_set64(cons, u64(i), i64(u64(r6_thread_spawn(u64(chan_consumer), i))))
    r6_set64(prods, u64(i), i64(u64(r6_thread_spawn(u64(chan_producer), i))))
    i = i + 1i64
  }
  i = 0i64
  while i < 4i64 {
    r6_thread_join(Handle(u64(r6_get64(prods, u64(i)))))
    i = i + 1i64
  }
  r6_chan_close(ch)
  let post_close_send: i64 = r6_chan_send(ch, 999i64)
  i = 0i64
  while i < 4i64 {
    r6_thread_join(Handle(u64(r6_get64(cons, u64(i)))))
    i = i + 1i64
  }
  r6_free(cons)
  r6_free(prods)

  r6_print_i64(r6_atomic_load(a_add))
  r6_print_i64(r6_atomic_load(a_cas))
  r6_print_i64(r6_get64(mbuf, 0u64))
  r6_print_i64(r6_atomic_load(cnt_a))
  r6_print_i64(r6_atomic_load(sum_a))
  r6_print_i64(post_close_send)

  r6_atomic_free(a_add)
  r6_atomic_free(a_cas)
  r6_mutex_free(mtx)
  r6_free(mbuf)
  r6_chan_free(ch)
  r6_atomic_free(cnt_a)
  r6_atomic_free(sum_a)
  r6_free(st)

  r6_print_u64(r6_vheap_live_handles())
  r6_print_u64(r6_vheap_live_bytes())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6GccObj, tmp, 's6d_sync_mpmc', syncSrc);
      assert.equal(res.status, 0, `sync MPMC test failed (${res.status}): ${res.stderr}`);
      assertElfHygiene(exePath);
      const lines = res.stdout.trim().split('\n');
      assert.deepEqual(lines, ['4000', '4000', '4000', '2000', '501000', '0', '0', '0']);

      // Trap 1: Atomic64 signed i64 overflow -> exit 3
      const ovfSrc = `program
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
fn main() -> i64 {
  let a: Handle = r6_atomic_new(9223372036854775807i64)
  return r6_atomic_add(a, 1i64)
}
`;
      const ovf = compileAndRun(rc6, rt6GccObj, tmp, 's6d_trap_atomic_ovf', ovfSrc);
      assert.equal(ovf.res.status, 3, `expected exit 3 for atomic overflow, got ${ovf.res.status}`);

      // Trap 2: Mutex self re-lock -> exit 2
      const relockSrc = `program
extern fn r6_mutex_new() -> Handle
extern fn r6_mutex_lock(h: Handle) -> i64
fn main() -> i64 {
  let m: Handle = r6_mutex_new()
  r6_mutex_lock(m)
  r6_mutex_lock(m)
  return 0i64
}
`;
      const relock = compileAndRun(rc6, rt6GccObj, tmp, 's6d_trap_mutex_relock', relockSrc);
      assert.equal(relock.res.status, 2, `expected exit 2 for mutex re-lock, got ${relock.res.status}`);

      // Trap 3: Mutex foreign unlock -> exit 2
      const foreignSrc = `program
extern fn r6_mutex_new() -> Handle
extern fn r6_mutex_lock(h: Handle) -> i64
extern fn r6_mutex_unlock(h: Handle) -> i64
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
fn bad_unlocker(raw_m: i64) -> i64 {
  r6_mutex_unlock(Handle(u64(raw_m)))
  return 0i64
}
fn main() -> i64 {
  let m: Handle = r6_mutex_new()
  r6_mutex_lock(m)
  let th: Handle = r6_thread_spawn(u64(bad_unlocker), i64(u64(m)))
  r6_thread_join(th)
  return 0i64
}
`;
      const foreign = compileAndRun(rc6, rt6GccObj, tmp, 's6d_trap_mutex_foreign', foreignSrc);
      assert.equal(foreign.res.status, 2, `expected exit 2 for foreign mutex unlock, got ${foreign.res.status}`);

      // Trap 4: Chan64 recv on closed+empty channel -> exit 2
      const closedRecvSrc = `program
extern fn r6_chan_new(cap: i64) -> Handle
extern fn r6_chan_close(h: Handle) -> i64
extern fn r6_chan_recv(h: Handle) -> i64
fn main() -> i64 {
  let c: Handle = r6_chan_new(4i64)
  r6_chan_close(c)
  return r6_chan_recv(c)
}
`;
      const closedRecv = compileAndRun(rc6, rt6GccObj, tmp, 's6d_trap_chan_closed', closedRecvSrc);
      assert.equal(closedRecv.res.status, 2, `expected exit 2 for closed empty chan recv, got ${closedRecv.res.status}`);
    });

    await t.test('5. Full 14-module stdlib/stage6 suite (--lib --emit-rmi, unified native link, exact assertions & 0 leaks)', () => {
      const modDir = path.join(tmp, 'stdlib_mods');
      fs.mkdirSync(modDir, { recursive: true });
      const importFlags = [];
      const modObjs = [];

      for (const mod of WAVE3_STDLIB_MODULES) {
        const srcPath = path.join(STDLIB_S6_DIR, `${mod}.runelle`);
        const rmiPath = path.join(modDir, `${mod}.rmi`);
        const objPath = path.join(modDir, `${mod}.o`);
        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objPath]);
        const rmi = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmi, /^RMI1\nHASH [0-9a-f]{16}\nMODULE s6_/m, `invalid RMI header for ${mod}:\n${rmi}`);
        importFlags.push('--import-rmi', rmiPath);
        modObjs.push(objPath);
      }

      const ioSandboxDir = path.join(tmp, 'io_sandbox');
      const ioFilePath = path.join(ioSandboxDir, 'hello.txt');

      const appSrc = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_setf32(h: Handle, idx: u64, v: f32) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64
extern fn r6_vheap_live_bytes() -> u64

fn par_square(i: i64) -> i64 {
  return (i + 1i64) * (i + 1i64)
}

fn wg_worker(raw_wg: i64) -> i64 {
  let wg: WaitGroup = WaitGroup { h: Handle(u64(raw_wg)) }
  sleep_ms(1i64)
  wg_done(wg)
  return 7i64
}

fn main() -> i64 {
  // 1) mem
  let m1: Handle = r6_alloc(6u64)
  r6_set8(m1, 0u64, 65i64)
  r6_set8(m1, 1u64, 66i64)
  r6_set8(m1, 2u64, 67i64)
  r6_set8(m1, 3u64, 68i64)
  r6_set8(m1, 4u64, 69i64)
  r6_set8(m1, 5u64, 70i64)
  let m2: Handle = mem_clone(m1)
  let m_eq: i64 = mem_eq(m1, m2)
  let m_find: i64 = mem_find_byte(m1, 68i64)
  let m_sl: Handle = mem_slice(m1, 2u64, 3u64)
  r6_print_i64(m_eq)
  r6_print_i64(m_find)
  r6_print_str(m_sl)
  mem_zero(m2)
  r6_print_i64(r6_get8(m2, 3u64))
  r6_free(m1)
  r6_free(m2)
  r6_free(m_sl)

  // 2) str
  let s_raw: str = "  Runelle-2.0  "
  let s_trim: String = str_trim_ascii(s_raw)
  let s_pre: str = "Runelle"
  let s_suf: str = "2.0"
  let s_mid: str = "elle"
  let s_sub: String = str_substr(s_trim, 0u64, 7u64)
  let s_cat: String = str_concat(s_sub, s_suf)
  let s_num: str = "-9876543210"
  let parsed: i64 = str_parse_i64(s_num)
  let formatted: String = str_from_i64(parsed)
  r6_print_u64(str_len(s_trim))
  r6_print_i64(str_starts_with(s_trim, s_pre))
  r6_print_i64(str_ends_with(s_trim, s_suf))
  r6_print_i64(str_contains(s_trim, s_mid))
  r6_print_i64(str_find_byte(s_trim, 45i64))
  r6_print_str(s_cat)
  r6_print_i64(parsed)
  r6_print_i64(str_eq(formatted, s_num))
  r6_free(s_raw)
  r6_free(s_trim)
  r6_free(s_pre)
  r6_free(s_suf)
  r6_free(s_mid)
  r6_free(s_sub)
  r6_free(s_cat)
  r6_free(s_num)
  r6_free(formatted)

  // 3) vec (Vec64 + VecF64 with v2f64 SIMD dot)
  let v64: Handle = vec64_new()
  let mut vi: i64 = 0i64
  while vi < 20i64 {
    vec64_push(v64, vi * 3i64)
    vi = vi + 1i64
  }
  vec64_set(v64, 5i64, 500i64)
  let vpop: i64 = vec64_pop(v64)
  r6_print_i64(vec64_len(v64))
  r6_print_i64(vec64_get(v64, 5i64))
  r6_print_i64(vpop)
  vec64_clear(v64)
  r6_print_i64(vec64_len(v64))
  vec64_free(v64)

  let vf_a: Handle = vecf64_new()
  let vf_b: Handle = vecf64_new()
  vecf64_push(vf_a, 1.0)
  vecf64_push(vf_a, 2.0)
  vecf64_push(vf_a, 3.0)
  vecf64_push(vf_a, 4.0)
  vecf64_push(vf_a, 5.0)
  vecf64_push(vf_b, 2.0)
  vecf64_push(vf_b, 3.0)
  vecf64_push(vf_b, 4.0)
  vecf64_push(vf_b, 5.0)
  vecf64_push(vf_b, 6.0)
  let vdot: f64 = vecf64_dot(vf_a, vf_b)
  r6_print_u64(r6_f64_to_bits(vdot))
  vecf64_free(vf_a)
  vecf64_free(vf_b)

  // 4) hashmap (Map64 rehash + StrMap)
  let mp: Handle = map64_new()
  let mut mk: i64 = 1i64
  while mk <= 40i64 {
    map64_set(mp, mk * 101i64, mk * mk)
    mk = mk + 1i64
  }
  map64_del(mp, 505i64)
  r6_print_i64(map64_len(mp))
  r6_print_i64(map64_has(mp, 505i64))
  r6_print_i64(map64_get(mp, 4040i64))
  r6_print_i64(map64_get_or(mp, 505i64, -1i64))
  map64_free(mp)

  let sm: Handle = strmap_new()
  let k1: str = "alpha"
  let k2: str = "beta"
  let k3: str = "gamma"
  strmap_set(sm, k1, 100i64)
  strmap_set(sm, k2, 200i64)
  strmap_set(sm, k1, 111i64)
  r6_print_i64(strmap_len(sm))
  r6_print_i64(strmap_get(sm, k1))
  r6_print_i64(strmap_has(sm, k2))
  r6_print_i64(strmap_has(sm, k3))
  strmap_free(sm)
  r6_free(k1)
  r6_free(k2)
  r6_free(k3)

  // 5) math (Vec4 sret + v2f64 SIMD + v4f32 dot_f32_simd)
  r6_print_i64(abs_i64(-42i64) + clamp_i64(15i64, 0i64, 10i64))
  r6_print_u64(r6_f64_to_bits(lerp_f64(10.0, 20.0, 0.25)))
  let c3: Vec3 = vec3_cross(vec3_make(1.0, 0.0, 0.0), vec3_make(0.0, 1.0, 0.0))
  r6_print_u64(r6_f64_to_bits(c3.z))
  let v4a: Vec4 = vec4_make(1.0, 2.0, 3.0, 4.0)
  let v4b: Vec4 = vec4_make(5.0, 6.0, 7.0, 8.0)
  let v4s: Vec4 = vec4_add(v4a, v4b)
  r6_print_u64(r6_f64_to_bits(v4s.x + v4s.y + v4s.z + v4s.w))
  r6_print_u64(r6_f64_to_bits(vec4_dot(v4a, v4b)))
  let f32_a: Handle = r6_alloc(32u64)
  let f32_b: Handle = r6_alloc(32u64)
  r6_setf32(f32_a, 0u64, 1.0f32)
  r6_setf32(f32_a, 1u64, 2.0f32)
  r6_setf32(f32_a, 2u64, 3.0f32)
  r6_setf32(f32_a, 3u64, 4.0f32)
  r6_setf32(f32_a, 4u64, 5.0f32)
  r6_setf32(f32_a, 5u64, 6.0f32)
  r6_setf32(f32_a, 6u64, 7.0f32)
  r6_setf32(f32_a, 7u64, 8.0f32)
  r6_setf32(f32_b, 0u64, 2.0f32)
  r6_setf32(f32_b, 1u64, 2.0f32)
  r6_setf32(f32_b, 2u64, 2.0f32)
  r6_setf32(f32_b, 3u64, 2.0f32)
  r6_setf32(f32_b, 4u64, 1.0f32)
  r6_setf32(f32_b, 5u64, 1.0f32)
  r6_setf32(f32_b, 6u64, 1.0f32)
  r6_setf32(f32_b, 7u64, 1.0f32)
  let d32: f32 = dot_f32_simd(f32_a, f32_b, 8u64)
  r6_print_u64(r6_f64_to_bits(f64_from_f32(d32)))
  r6_free(f32_a)
  r6_free(f32_b)
  let rng1: u64 = xorshift64(123456789u64)
  geis rng1 != 0u64 && rng1 != 123456789u64

  // 6) hash (NIST SHA-256 "abc", IEEE CRC32 "123456789", FNV1a64 "", hex_encode)
  let s_abc: str = "abc"
  let sha_abc: String = sha256_hex(s_abc)
  let s_129: str = "123456789"
  let c32: u64 = crc32(s_129)
  let s_empty: str = ""
  let fnv_e: u64 = fnv1a64(s_empty)
  let s_ab: str = "AB"
  let hx: String = hex_encode(s_ab)
  r6_print_str(sha_abc)
  r6_print_u64(c32)
  r6_print_u64(fnv_e)
  r6_print_str(hx)
  r6_free(s_abc)
  r6_free(sha_abc)
  r6_free(s_129)
  r6_free(s_empty)
  r6_free(s_ab)
  r6_free(hx)

  // 7) utf8
  let rocket: String = utf8_encode_cp(128640i64)
  let u_hi: str = "Hi"
  let u_combo: String = str_concat(u_hi, rocket)
  let u_step: Utf8Step = utf8_decode_at(u_combo, 2u64)
  let u_bad: Handle = r6_alloc(2u64)
  r6_set8(u_bad, 0u64, 192i64)
  r6_set8(u_bad, 1u64, 128i64)
  r6_print_i64(utf8_valid(u_combo))
  r6_print_i64(utf8_codepoint_count(u_combo))
  r6_print_i64(u_step.cp)
  r6_print_u64(u_step.next_off)
  r6_print_i64(utf8_valid(u_bad))
  r6_free(rocket)
  r6_free(u_hi)
  r6_free(u_combo)
  r6_free(u_bad)

  // 8) json
  let jdoc: str = "{\\"name\\":\\"Run\\\\n2\\",\\"ver\\":2027,\\"neg\\":-42,\\"nested\\":{\\"k\\":1}}"
  let jk_name: str = "name"
  let jk_ver: str = "ver"
  let jk_neg: str = "neg"
  let jk_miss: str = "nope"
  let j_name: String = json_get_str(jdoc, jk_name)
  let j_esc_in: str = "a\\"b"
  let j_esc: String = json_escape_str(j_esc_in)
  r6_print_i64(json_validate(jdoc))
  r6_print_i64(json_has_key(jdoc, jk_ver))
  r6_print_i64(json_has_key(jdoc, jk_miss))
  r6_print_u64(r6_len(j_name))
  r6_print_i64(json_get_i64(jdoc, jk_ver))
  r6_print_i64(json_get_i64(jdoc, jk_neg))
  r6_print_str(j_esc)
  r6_free(jdoc)
  r6_free(jk_name)
  r6_free(jk_ver)
  r6_free(jk_neg)
  r6_free(jk_miss)
  r6_free(j_name)
  r6_free(j_esc_in)
  r6_free(j_esc)

  // 9) path
  let pa: str = "/usr/local/"
  let pb: str = "bin/../lib/runelle.so"
  let pj: String = path_join(pa, pb)
  let pdir: String = path_dirname(pj)
  let pbase: String = path_basename(pj)
  let pext: String = path_ext(pj)
  r6_print_i64(path_is_abs(pj))
  r6_print_str(pj)
  r6_print_str(pdir)
  r6_print_str(pbase)
  r6_print_str(pext)
  r6_free(pa)
  r6_free(pb)
  r6_free(pj)
  r6_free(pdir)
  r6_free(pbase)
  r6_free(pext)

  // 10) args
  let f_verb: str = "--verbose"
  let f_mode: str = "--mode"
  let f_out: str = "--out"
  let f_beta: str = "--beta"
  let opt_mode: String = args_get_opt(f_mode)
  let opt_out: String = args_get_opt(f_out)
  let pos1: String = args_positional(1i64)
  let pos2: String = args_positional(2i64)
  r6_print_i64(args_count())
  r6_print_i64(args_has_flag(f_verb))
  r6_print_i64(args_has_flag(f_beta))
  r6_print_str(opt_mode)
  r6_print_str(pos1)
  r6_print_str(pos2)
  r6_free(f_verb)
  r6_free(f_mode)
  r6_free(f_out)
  r6_free(f_beta)
  r6_free(opt_mode)
  r6_free(pos1)
  r6_free(pos2)

  // 11) sync + 12) thread
  let at: Atomic64 = atomic_new(5i64)
  let prev_at: i64 = atomic_add(at, 10i64)
  let cas_ok: i64 = atomic_cas(at, 15i64, 25i64)
  let mx: Mutex = mutex_new()
  mutex_lock(mx)
  mutex_unlock(mx)
  let ch: Chan64 = chan_new(4i64)
  chan_send(ch, 777i64)
  chan_close(ch)
  let r1: i64 = match chan_recv_opt(ch) { ChanRecv::Val(v) => v, ChanRecv::Closed => -1i64 }
  let r2: i64 = match chan_recv_opt(ch) { ChanRecv::Val(v) => v, ChanRecv::Closed => -1i64 }
  let wg: WaitGroup = wg_new()
  wg_add(wg, 1i64)
  let wth: Handle = thread_spawn(u64(wg_worker), i64(u64(wg.h)))
  wg_wait(wg)
  let wres: i64 = thread_join(wth)
  let psum: i64 = parallel_run_n(4i64, u64(par_square))
  geis thread_id() == 1u64
  geis cpu_count() >= 1i64
  yield_now()
  r6_print_i64(prev_at)
  r6_print_i64(cas_ok)
  r6_print_i64(atomic_load(at))
  r6_print_i64(r1)
  r6_print_i64(r2)
  r6_print_i64(wres)
  r6_print_i64(psum)
  atomic_free(at)
  mutex_free(mx)
  chan_free(ch)
  wg_free(wg)

  // 13) io (uses opt_out as sandbox dir!)
  let mk_rc: i64 = io_mkdir(opt_out)
  let fname: str = "hello.txt"
  let fpath: String = path_join(opt_out, fname)
  let payload: str = "stage6d-io-ok"
  let wr_rc: i64 = io_write_file(fpath, payload)
  let ex_rc: i64 = io_exists(fpath)
  let rd_h: Handle = io_read_file(fpath)
  let mt_ns: u64 = io_mtime_ns(fpath)
  let env_k: str = "R6_TEST_ENV"
  let env_v: Handle = io_env(env_k)
  let t0: u64 = io_clock_ns()
  let sp_argv: Handle = r6_alloc(10u64)
  // "/bin/true\\0"
  r6_set8(sp_argv, 0u64, 47i64)
  r6_set8(sp_argv, 1u64, 98i64)
  r6_set8(sp_argv, 2u64, 105i64)
  r6_set8(sp_argv, 3u64, 110i64)
  r6_set8(sp_argv, 4u64, 47i64)
  r6_set8(sp_argv, 5u64, 116i64)
  r6_set8(sp_argv, 6u64, 114i64)
  r6_set8(sp_argv, 7u64, 117i64)
  r6_set8(sp_argv, 8u64, 101i64)
  r6_set8(sp_argv, 9u64, 0i64)
  let sp_rc: i64 = io_spawn_wait(sp_argv)
  let err_msg: str = "stage6d-stderr-ok"
  io_eprintln(err_msg)
  r6_print_i64(mk_rc)
  r6_print_i64(wr_rc)
  r6_print_i64(ex_rc)
  io_println(rd_h)
  r6_print_i64(if mt_ns > 0u64 { 1i64 } else { 0i64 })
  r6_print_str(env_v)
  r6_print_i64(if t0 > 0u64 { 1i64 } else { 0i64 })
  r6_print_i64(sp_rc)
  r6_free(opt_out)
  r6_free(fname)
  r6_free(fpath)
  r6_free(payload)
  r6_free(rd_h)
  r6_free(env_k)
  r6_free(env_v)
  r6_free(sp_argv)
  r6_free(err_msg)

  // 14) csv
  let csv_doc: str = "id,name,note\\n1,\\"Ada, L.\\",\\"says \\"\\"hi\\"\\"\\"\\n2,Bob,ok\\n"
  let c_cell1: String = csv_get_cell(csv_doc, 1i64, 1i64)
  let c_cell2: String = csv_get_cell(csv_doc, 1i64, 2i64)
  r6_print_i64(csv_count_rows(csv_doc))
  r6_print_i64(csv_count_cols(csv_doc, 1i64))
  r6_print_str(c_cell1)
  r6_print_str(c_cell2)
  r6_free(csv_doc)
  r6_free(c_cell1)
  r6_free(c_cell2)

  // Zero-leak assertion
  r6_print_u64(r6_vheap_live_handles())
  r6_print_u64(r6_vheap_live_bytes())
  return 0i64
}
`;

      const { res, exePath } = compileAndRun(rc6, rt6GccObj, tmp, 's6d_stdlib_all14', appSrc, {
        extraObjs: modObjs,
        extraFlags: importFlags,
        args: ['--verbose', '--mode=fast', '--out', ioSandboxDir, '--', 'alpha', '--beta'],
        env: { ...CLEAN_ENV, R6_TEST_ENV: 'runelle2' },
      });
      assert.equal(res.status, 0, `14-module stdlib app failed (${res.status}): ${res.stderr}`);
      assertElfHygiene(exePath);
      assert.equal(res.stderr.trim(), 'stage6d-stderr-ok');
      assert.equal(fs.readFileSync(ioFilePath, 'utf8'), 'stage6d-io-ok');

      const expected = [
        // mem
        '1', '3', 'CDE', '0',
        // str
        '11', '1', '1', '1', '7', 'Runelle2.0', '-9876543210', '1',
        // vec
        '19', '500', '57', '0', f64ToBits(70.0),
        // hashmap
        '39', '0', '1600', '-1', '2', '111', '1', '0',
        // math
        '52', f64ToBits(12.5), f64ToBits(1.0), f64ToBits(36.0), f64ToBits(70.0), f64ToBits(46.0),
        // hash
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
        '3421780262',
        '14695981039346656037',
        '4142',
        // utf8
        '1', '3', '128640', '6', '0',
        // json
        '1', '1', '0', '5', '2027', '-42', '"a\\"b"',
        // path
        '1', '/usr/local/lib/runelle.so', '/usr/local/lib', 'runelle.so', '.so',
        // args
        '8', '1', '0', 'fast', 'alpha', '--beta',
        // sync + thread
        '5', '1', '25', '777', '-1', '7', '30',
        // io
        '0', '0', '1', 'stage6d-io-ok', '1', 'runelle2', '1', '0',
        // csv
        '3', '3', 'Ada, L.', 'says "hi"',
        // zero leaks
        '0', '0',
      ];
      assert.deepEqual(res.stdout.trim().split('\n'), expected);
    });

    await t.test('6. 4-target cross-OS compilation (x64-elf, win64-coff, arm64-elf, arm64-macho) & AArch64 .text identity', () => {
      const s6dMtSrc = `program
service WorkerBias { fn bias(x: i64) -> i64 }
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
extern fn r6_sleep_ms(ms: i64) -> i64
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
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64

fn b1(x: i64) -> i64 { return x + 1i64 }
fn b2(x: i64) -> i64 { return x + 2i64 }

fn worker(id: i64) -> i64 {
  let st: Handle = r6_root_get()
  let at: Handle = Handle(u64(r6_get64(st, 0u64)))
  let mx: Handle = Handle(u64(r6_get64(st, 1u64)))
  let ch: Handle = Handle(u64(r6_get64(st, 2u64)))
  let src: Handle = Handle(u64(r6_get64(st, 3u64)))
  let dst: Handle = r6_alloc(16u64)
  r6_copy(dst, 0u64, src, 0u64, 16u64)
  let base: i64 = r6_get64(dst, 0u64)
  r6_free(dst)
  let m: u64 = r6_region_enter()
  let p: u64 = r6_region_alloc_u64(32u64)
  ptr_set64(p, 0u64, 4u64, base + id)
  let regv: i64 = ptr_get64(p, 0u64, 4u64)
  r6_region_exit(m)
  let mut sv: i64 = 0i64
  if (id % 2i64) == 0i64 {
    provide WorkerBias { bias: b1 } { sv = WorkerBias::bias(regv) }
  } else {
    provide WorkerBias { bias: b2 } { sv = WorkerBias::bias(regv) }
  }
  r6_atomic_add(at, sv)
  r6_mutex_lock(mx)
  r6_set64(st, 4u64, r6_get64(st, 4u64) + 1i64)
  r6_mutex_unlock(mx)
  r6_chan_send(ch, sv)
  r6_sleep_ms(1i64)
  return sv
}

fn main() -> i64 {
  let st: Handle = r6_alloc(40u64)
  let at: Handle = r6_atomic_new(0i64)
  let mx: Handle = r6_mutex_new()
  let ch: Handle = r6_chan_new(8i64)
  let src: Handle = r6_alloc(16u64)
  r6_set64(src, 0u64, 100i64)
  r6_set64(st, 0u64, i64(u64(at)))
  r6_set64(st, 1u64, i64(u64(mx)))
  r6_set64(st, 2u64, i64(u64(ch)))
  r6_set64(st, 3u64, i64(u64(src)))
  r6_set64(st, 4u64, 0i64)
  r6_root_set(st)

  let ths: Handle = r6_alloc(32u64)
  let mut i: i64 = 0i64
  while i < 4i64 {
    r6_set64(ths, u64(i), i64(u64(r6_thread_spawn(u64(worker), i))))
    i = i + 1i64
  }
  i = 0i64
  while i < 4i64 {
    r6_thread_join(Handle(u64(r6_get64(ths, u64(i)))))
    i = i + 1i64
  }
  r6_free(ths)
  r6_chan_close(ch)
  let out_h: Handle = r6_alloc(8u64)
  let mut csum: i64 = 0i64
  while r6_chan_recv_ok(ch, out_h) == 1i64 {
    csum = csum + r6_get64(out_h, 0u64)
  }
  r6_free(out_h)
  let cas_ok: i64 = r6_atomic_cas(at, 412i64, 500i64)
  r6_print_i64(r6_atomic_load(at))
  r6_print_i64(cas_ok)
  r6_print_i64(r6_get64(st, 4u64))
  r6_print_i64(csum)
  r6_atomic_free(at)
  r6_mutex_free(mx)
  r6_chan_free(ch)
  r6_free(src)
  r6_free(st)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const xdir = path.join(tmp, 'cross');
      fs.mkdirSync(xdir, { recursive: true });
      const sp = path.join(xdir, 's6d_mt.runelle');
      fs.writeFileSync(sp, s6dMtSrc);

      const targets = ['x64-elf', 'win64-coff', 'arm64-elf', 'arm64-macho'];
      const bufs = {};
      for (const tgt of targets) {
        const op = path.join(xdir, `s6d_mt.${tgt}.o`);
        mustRunRc6(rc6, [sp, '--target', tgt, '-o', op]);
        bufs[tgt] = fs.readFileSync(op);
      }
      assert.equal(bufs['x64-elf'].readUInt32LE(0), 0x464c457f);
      assert.equal(bufs['x64-elf'].readUInt16LE(18), 62);
      assert.equal(bufs['win64-coff'].readUInt16LE(0), 0x8664);
      assert.equal(bufs['arm64-elf'].readUInt32LE(0), 0x464c457f);
      assert.equal(bufs['arm64-elf'].readUInt16LE(18), 183);
      assert.equal(bufs['arm64-macho'].readUInt32LE(0), 0xfeedfacf);
      const elfText = extractTextSection('arm64-elf', bufs['arm64-elf']);
      const machoText = extractTextSection('arm64-macho', bufs['arm64-macho']);
      assert.ok(elfText.length > 0 && elfText.equals(machoText), 's6d_mt arm64-elf vs arm64-macho .text mismatch');

      // Also verify all 14 Wave-3 stdlib modules compile to all 4 targets with bit-identical AArch64 .text
      for (const mod of WAVE3_STDLIB_MODULES) {
        const msrc = path.join(STDLIB_S6_DIR, `${mod}.runelle`);
        const mbufs = {};
        for (const tgt of targets) {
          const mop = path.join(xdir, `${mod}.${tgt}.o`);
          mustRunRc6(rc6, [msrc, '--lib', '--target', tgt, '-o', mop]);
          mbufs[tgt] = fs.readFileSync(mop);
        }
        assert.equal(mbufs['win64-coff'].readUInt16LE(0), 0x8664, `${mod} win64-coff header`);
        const eT = extractTextSection('arm64-elf', mbufs['arm64-elf']);
        const mT = extractTextSection('arm64-macho', mbufs['arm64-macho']);
        assert.ok(eT.length > 0 && eT.equals(mT), `${mod} arm64-elf vs arm64-macho .text mismatch`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
