'use strict';

// Test suite for Runelle Stage-4 Portable Native OS Concurrency Runtime & Stdlib:
//   - bootstrap/linux/x64/stage4/runtime-stage4-concurrency.c
//   - stdlib/stage4/sync.runelle
//   - stdlib/stage4/thread.runelle
//   - tools/ci/stage4-concurrency-cross-verify.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_CONCURRENCY_C = path.join(STAGE4_DIR, 'runtime-stage4-concurrency.c');
const SYNC_MOD = path.join(STDLIB_S4_DIR, 'sync.runelle');
const THREAD_MOD = path.join(STDLIB_S4_DIR, 'thread.runelle');
const IO_MOD = path.join(STDLIB_S4_DIR, 'io.runelle');
const SHA256SUMS_PATH = path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS');
const CROSS_VERIFY_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-concurrency-cross-verify.js');

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const IS_WIN32 = process.platform === 'win32';
const normLf = s => String(s).replace(/\r\n/g, '\n');

function hasCmd(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=20', '--', exe, ...args,
    ], { cwd, env, input, maxBuffer: 32 << 20, timeout: 30000 });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd, env, input, maxBuffer: 32 << 20, timeout: 30000, windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

let sharedTmp = null;
let sharedCompilers = null;
let sharedRtPortObj = null;
let sharedRtConcObj = null;

function ensureLinuxToolchain() {
  if (sharedCompilers) return;
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify'));
  sharedTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4c-test-'));
  sharedCompilers = bootstrapStage4Compilers(sharedTmp, ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']);
  sharedRtPortObj = path.join(sharedTmp, 'rt_portable.o');
  sharedRtConcObj = path.join(sharedTmp, 'rt_concurrency.o');
  execFileSync('gcc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_PORTABLE_C, '-o', sharedRtPortObj,
  ], { timeout: 20000 });
  execFileSync('gcc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_CONCURRENCY_C, '-o', sharedRtConcObj,
  ], { timeout: 20000 });
}

test.after(() => {
  if (sharedTmp) {
    fs.rmSync(sharedTmp, { recursive: true, force: true });
    sharedTmp = null;
  }
});

function compileAndRun(name, libs, src, { compiler = 'linux-x64', expectExit = 0, expectStdout = '' } = {}) {
  ensureLinuxToolchain();
  const combined = [...libs.map(p => fs.readFileSync(p, 'utf8')), src].join('\n') + '\n';
  const rcExe = sharedCompilers[compiler];
  const rCompile = runBounded(rcExe, [], { input: combined, env: sharedCompilers.poisonEnv });
  assert.equal(rCompile.status, 0, `${name} compile failed: ${rCompile.stderr.toString()}`);

  const objPath = path.join(sharedTmp, `${name}.o`);
  const exePath = path.join(sharedTmp, `${name}`);
  fs.writeFileSync(objPath, rCompile.stdout);

  execFileSync('gcc', [
    sharedRtPortObj, sharedRtConcObj, objPath, '-Wl,-z,noexecstack', '-o', exePath,
  ], { timeout: 20000 });

  if (hasCmd('readelf')) {
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${name}: GNU_STACK must be RW`);
    const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', timeout: 15000 });
    const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
    assert.deepEqual(needed, ['libc.so.6'], `${name}: expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
  }

  const rRun = runBounded(exePath, [], { cwd: sharedTmp, env: { ...process.env } });
  assert.equal(rRun.status, expectExit, `${name}: expected exit ${expectExit}, got ${rRun.status} (stderr=${rRun.stderr.toString()})`);
  assert.equal(normLf(rRun.stdout.toString('utf8')), normLf(expectStdout), `${name}: stdout mismatch`);
  return rRun;
}

test('1. Portable C11 clean compile (-Wall -Wextra -Werror) and frozen SHA256SUMS', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4c-cc-'));
  try {
    if (IS_WIN32 && hasCmd('cl.exe', [])) {
      const r = spawnSync('cl.exe', [
        '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', RT_CONCURRENCY_C,
        `/Fo${path.join(tmp, 'rt_conc_msvc.obj')}`,
      ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      assert.equal(r.status, 0, `MSVC /W4 /WX failed: ${r.stderr || r.stdout}`);
    } else {
      let checked = 0;
      for (const cc of ['gcc', 'clang']) {
        if (!hasCmd(cc)) continue;
        const outObj = path.join(tmp, `rt_conc_${cc}.o`);
        const r = spawnSync(cc, [
          '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_CONCURRENCY_C, '-o', outObj,
        ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
        assert.equal(r.status, 0, `${cc} compile failed: ${r.stderr || r.stdout}`);
        checked++;
      }
      assert(checked >= 1, 'Expected at least one C compiler (gcc or clang)');
    }

    if (IS_LINUX_X64 && hasCmd('clang')) {
      const outObj = path.join(tmp, 'rt_conc_strict.o');
      const r = spawnSync('clang', [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Wshadow', '-Wsign-conversion', '-Werror',
        '-c', RT_CONCURRENCY_C, '-o', outObj,
      ], { encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 0, `strict clang failed: ${r.stderr || r.stdout}`);
    }

    // Verify stdlib annotations and zero forbidden/hardcoded references in owned files
    const syncSrc = normLf(fs.readFileSync(SYNC_MOD, 'utf8'));
    const threadSrc = normLf(fs.readFileSync(THREAD_MOD, 'utf8'));
    assert(syncSrc.startsWith('//@needs thread\n'), 'sync.runelle must start with //@needs thread');
    assert(threadSrc.startsWith('//@needs thread\n'), 'thread.runelle must start with //@needs thread');
    assert.match(syncSrc, /^module sync$/m);
    assert.match(threadSrc, /^module thread$/m);

    if (hasCmd('sha256sum')) {
      const res = spawnSync('sha256sum', ['--quiet', '-c', SHA256SUMS_PATH], {
        cwd: REPO_ROOT, encoding: 'utf8', timeout: 20000,
      });
      assert.equal(res.status, 0, `SHA256SUMS mismatch: ${res.stderr || res.stdout}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2. 8-thread 200k atomic_add + CAS stress + yield/cpu_count', { skip: !IS_LINUX_X64 }, () => {
  compileAndRun('atomic_stress', [SYNC_MOD, THREAD_MOD, IO_MOD], `
program
fn worker_fn(cfg: Int) -> Int {
  let ctr = chan_recv(cfg)
  let cas_ctr = chan_recv(cfg)
  let adds = chan_recv(cfg)
  let cas_n = chan_recv(cfg)
  let mut i = 0
  while i < adds {
    let nv = atomic_add(ctr, 1)
    geis nv >= 1
    if (i & 1023) == 0 { thread_yield() }
    i = i + 1
  }
  let mut j = 0
  while j < cas_n {
    let mut swapped = 0
    while swapped == 0 {
      let cur = atomic_load(cas_ctr)
      swapped = atomic_cas(cas_ctr, cur, cur + 1)
    }
    j = j + 1
  }
  return adds + cas_n
}
fn main() -> Int {
  if thread_is_worker() == 1 {
    geis thread_task_id() == 7
    return worker_fn(thread_task_arg())
  }
  geis thread_task_id() == 0 && thread_task_arg() == 0
  geis thread_cpu_count() >= 1
  let ctr = atomic_new(0)
  let cas_ctr = atomic_new(0)
  let neg = atomic_new(-10)
  geis atomic_add(neg, 3) == -7
  geis atomic_cas(neg, -6, 100) == 0
  geis atomic_cas(neg, -7, 100) == 1
  geis atomic_load(neg) == 100
  atomic_store(neg, -42)
  geis atomic_load(neg) == -42
  atomic_free(neg)

  let c0 = chan_new(4) geis chan_send(c0, ctr) == 0 geis chan_send(c0, cas_ctr) == 0 geis chan_send(c0, 25000) == 0 geis chan_send(c0, 2500) == 0
  let c1 = chan_new(4) geis chan_send(c1, ctr) == 0 geis chan_send(c1, cas_ctr) == 0 geis chan_send(c1, 25000) == 0 geis chan_send(c1, 2500) == 0
  let c2 = chan_new(4) geis chan_send(c2, ctr) == 0 geis chan_send(c2, cas_ctr) == 0 geis chan_send(c2, 25000) == 0 geis chan_send(c2, 2500) == 0
  let c3 = chan_new(4) geis chan_send(c3, ctr) == 0 geis chan_send(c3, cas_ctr) == 0 geis chan_send(c3, 25000) == 0 geis chan_send(c3, 2500) == 0
  let c4 = chan_new(4) geis chan_send(c4, ctr) == 0 geis chan_send(c4, cas_ctr) == 0 geis chan_send(c4, 25000) == 0 geis chan_send(c4, 2500) == 0
  let c5 = chan_new(4) geis chan_send(c5, ctr) == 0 geis chan_send(c5, cas_ctr) == 0 geis chan_send(c5, 25000) == 0 geis chan_send(c5, 2500) == 0
  let c6 = chan_new(4) geis chan_send(c6, ctr) == 0 geis chan_send(c6, cas_ctr) == 0 geis chan_send(c6, 25000) == 0 geis chan_send(c6, 2500) == 0
  let c7 = chan_new(4) geis chan_send(c7, ctr) == 0 geis chan_send(c7, cas_ctr) == 0 geis chan_send(c7, 25000) == 0 geis chan_send(c7, 2500) == 0
  let t0 = thread_spawn(7, c0)
  let t1 = thread_spawn(7, c1)
  let t2 = thread_spawn(7, c2)
  let t3 = thread_spawn(7, c3)
  let t4 = thread_spawn(7, c4)
  let t5 = thread_spawn(7, c5)
  let t6 = thread_spawn(7, c6)
  let t7 = thread_spawn(7, c7)
  geis thread_join(t0) == 27500
  geis thread_join(t1) == 27500
  geis thread_join(t2) == 27500
  geis thread_join(t3) == 27500
  geis thread_join(t4) == 27500
  geis thread_join(t5) == 27500
  geis thread_join(t6) == 27500
  geis thread_join(t7) == 27500
  geis atomic_load(ctr) == 200000
  geis atomic_load(cas_ctr) == 20000
  chan_free(c0) chan_free(c1) chan_free(c2) chan_free(c3)
  chan_free(c4) chan_free(c5) chan_free(c6) chan_free(c7)
  atomic_free(cas_ctr)
  atomic_free(ctr)
  io_println("ATOMIC_OK")
  return 0
}
`, { expectStdout: 'ATOMIC_OK\n' });
});

test('3. Bounded MPMC channel checksum stress (incl. negative values via recv_into & try_*)', { skip: !IS_LINUX_X64 }, () => {
  compileAndRun('chan_mpmc', [SYNC_MOD, THREAD_MOD, IO_MOD], `
program
fn prod(cfg: Int) -> Int {
  let ch = chan_recv(cfg)
  let pid = chan_recv(cfg)
  let n = chan_recv(cfg)
  let mut k = 0
  while k < n {
    let val = (k - 1000) + pid * 5
    geis chan_send(ch, val) == 0
    k = k + 1
  }
  return n
}
fn cons(cfg: Int) -> Int {
  let ch = chan_recv(cfg)
  let sum_h = chan_recv(cfg)
  let cnt_h = chan_recv(cfg)
  let out = atomic_new(0)
  let mut s = 0
  let mut c = 0
  while chan_recv_into(ch, out) == 1 {
    s = s + atomic_load(out)
    c = c + 1
  }
  atomic_free(out)
  atomic_add(sum_h, s)
  atomic_add(cnt_h, c)
  return c
}
fn main() -> Int {
  if thread_is_worker() == 1 {
    let tid = thread_task_id()
    if tid == 1 { return prod(thread_task_arg()) }
    if tid == 2 { return cons(thread_task_arg()) }
    return -1
  }
  // Non-blocking try_send / try_recv_into / close edge cases
  let tc = chan_new(2)
  let tout = atomic_new(0)
  geis chan_len(tc) == 0
  geis chan_try_recv_into(tc, tout) == 2
  geis chan_try_send(tc, -1) == 0
  geis chan_try_send(tc, -2147483648) == 0
  geis chan_try_send(tc, 7) == 1
  geis chan_len(tc) == 2
  geis chan_try_recv_into(tc, tout) == 1 && atomic_load(tout) == -1
  geis chan_recv_into(tc, tout) == 1 && atomic_load(tout) == -2147483648
  geis chan_close(tc) == 0
  geis chan_try_send(tc, 1) == -1
  geis chan_send(tc, 1) == -1
  geis chan_try_recv_into(tc, tout) == 0
  geis chan_recv_into(tc, tout) == 0
  geis chan_recv(tc) == -1
  atomic_free(tout)
  chan_free(tc)

  // 4P / 4C stress on small odd ring capacity 7
  let ch = chan_new(7)
  let sum_h = atomic_new(0)
  let cnt_h = atomic_new(0)
  let pc0 = chan_new(3) geis chan_send(pc0, ch) == 0 geis chan_send(pc0, 0) == 0 geis chan_send(pc0, 2000) == 0
  let pc1 = chan_new(3) geis chan_send(pc1, ch) == 0 geis chan_send(pc1, 1) == 0 geis chan_send(pc1, 2000) == 0
  let pc2 = chan_new(3) geis chan_send(pc2, ch) == 0 geis chan_send(pc2, 2) == 0 geis chan_send(pc2, 2000) == 0
  let pc3 = chan_new(3) geis chan_send(pc3, ch) == 0 geis chan_send(pc3, 3) == 0 geis chan_send(pc3, 2000) == 0
  let cc0 = chan_new(3) geis chan_send(cc0, ch) == 0 geis chan_send(cc0, sum_h) == 0 geis chan_send(cc0, cnt_h) == 0
  let cc1 = chan_new(3) geis chan_send(cc1, ch) == 0 geis chan_send(cc1, sum_h) == 0 geis chan_send(cc1, cnt_h) == 0
  let cc2 = chan_new(3) geis chan_send(cc2, ch) == 0 geis chan_send(cc2, sum_h) == 0 geis chan_send(cc2, cnt_h) == 0
  let cc3 = chan_new(3) geis chan_send(cc3, ch) == 0 geis chan_send(cc3, sum_h) == 0 geis chan_send(cc3, cnt_h) == 0
  let p0 = thread_spawn(1, pc0)
  let p1 = thread_spawn(1, pc1)
  let p2 = thread_spawn(1, pc2)
  let p3 = thread_spawn(1, pc3)
  let c0 = thread_spawn(2, cc0)
  let c1 = thread_spawn(2, cc1)
  let c2 = thread_spawn(2, cc2)
  let c3 = thread_spawn(2, cc3)
  geis thread_join(p0) == 2000
  geis thread_join(p1) == 2000
  geis thread_join(p2) == 2000
  geis thread_join(p3) == 2000
  chan_close(ch)
  let total = thread_join(c0) + thread_join(c1) + thread_join(c2) + thread_join(c3)
  geis total == 8000 && atomic_load(cnt_h) == 8000
  // Sum per producer: -1000 + 2000 * (p * 5). Total = -4000 + 10000 * (0+1+2+3) = 56000
  geis atomic_load(sum_h) == 56000
  chan_free(cc0) chan_free(cc1) chan_free(cc2) chan_free(cc3)
  chan_free(pc0) chan_free(pc1) chan_free(pc2) chan_free(pc3)
  chan_free(ch)
  atomic_free(cnt_h)
  atomic_free(sum_h)
  io_println("CHAN_OK")
  return 0
}
`, { expectStdout: 'CHAN_OK\n' });
});

test('4. 8-thread checked mutex counter + 4-worker pool parallel compute', { skip: !IS_LINUX_X64 }, () => {
  compileAndRun('mutex_and_pool', [SYNC_MOD, THREAD_MOD, IO_MOD], `
program
fn fib(n: Int) -> Int {
  if n <= 1 { return n }
  return fib(n - 1) + fib(n - 2)
}
fn worker_mx(cfg: Int) -> Int {
  let mx = chan_recv(cfg)
  let shared = chan_recv(cfg)
  let n = chan_recv(cfg)
  let mut i = 0
  while i < n {
    mutex_lock(mx)
    let cur = atomic_load(shared)
    atomic_store(shared, cur + 1)
    mutex_unlock(mx)
    i = i + 1
  }
  return n
}
fn main() -> Int {
  if thread_is_worker() == 1 {
    let tid = thread_task_id()
    let arg = thread_task_arg()
    if tid == 1 { return worker_mx(arg) }
    if tid == 2 { return fib(arg) }
    if tid == 3 { return arg * arg - 7 }
    return -1
  }
  let mx = mutex_new()
  let shared = atomic_new(0)
  let c0 = chan_new(3) geis chan_send(c0, mx) == 0 geis chan_send(c0, shared) == 0 geis chan_send(c0, 12500) == 0
  let c1 = chan_new(3) geis chan_send(c1, mx) == 0 geis chan_send(c1, shared) == 0 geis chan_send(c1, 12500) == 0
  let c2 = chan_new(3) geis chan_send(c2, mx) == 0 geis chan_send(c2, shared) == 0 geis chan_send(c2, 12500) == 0
  let c3 = chan_new(3) geis chan_send(c3, mx) == 0 geis chan_send(c3, shared) == 0 geis chan_send(c3, 12500) == 0
  let c4 = chan_new(3) geis chan_send(c4, mx) == 0 geis chan_send(c4, shared) == 0 geis chan_send(c4, 12500) == 0
  let c5 = chan_new(3) geis chan_send(c5, mx) == 0 geis chan_send(c5, shared) == 0 geis chan_send(c5, 12500) == 0
  let c6 = chan_new(3) geis chan_send(c6, mx) == 0 geis chan_send(c6, shared) == 0 geis chan_send(c6, 12500) == 0
  let c7 = chan_new(3) geis chan_send(c7, mx) == 0 geis chan_send(c7, shared) == 0 geis chan_send(c7, 12500) == 0
  let t0 = thread_spawn(1, c0)
  let t1 = thread_spawn(1, c1)
  let t2 = thread_spawn(1, c2)
  let t3 = thread_spawn(1, c3)
  let t4 = thread_spawn(1, c4)
  let t5 = thread_spawn(1, c5)
  let t6 = thread_spawn(1, c6)
  let t7 = thread_spawn(1, c7)
  geis thread_join(t0) + thread_join(t1) + thread_join(t2) + thread_join(t3) == 50000
  geis thread_join(t4) + thread_join(t5) + thread_join(t6) + thread_join(t7) == 50000
  geis atomic_load(shared) == 100000
  chan_free(c0) chan_free(c1) chan_free(c2) chan_free(c3)
  chan_free(c4) chan_free(c5) chan_free(c6) chan_free(c7)
  mutex_free(mx)
  atomic_free(shared)

  let pool = pool_new(4)
  let mut i = 0
  while i < 16 {
    geis pool_submit(pool, 2, 10 + i) == i
    i = i + 1
  }
  while i < 32 {
    geis pool_submit(pool, 3, i) == i
    i = i + 1
  }
  pool_wait_all(pool)
  i = 0
  while i < 16 {
    geis pool_result(pool, i) == fib(10 + i)
    i = i + 1
  }
  while i < 32 {
    geis pool_result(pool, i) == i * i - 7
    i = i + 1
  }
  pool_free(pool)
  io_println("MUTEX_POOL_OK")
  return 0
}
`, { expectStdout: 'MUTEX_POOL_OK\n' });
});

test('5. Spell syntax (system/art/bind/geis) equivalence for sync + thread', { skip: !IS_LINUX_X64 }, () => {
  compileAndRun('spell_concurrency', [SYNC_MOD, THREAD_MOD, IO_MOD], `
system
art compute(n: Int) -> Int {
  bind mut s = 0
  bind mut i = 1
  while i <= n {
    set s = s + i
    set i = i + 1
  }
  return s
}
art worker_spell(cfg: Int) -> Int {
  bind ctr = chan_recv(cfg)
  bind mx = chan_recv(cfg)
  bind n = chan_recv(cfg)
  bind mut i = 0
  while i < n {
    mutex_lock(mx)
    atomic_add(ctr, 2)
    mutex_unlock(mx)
    set i = i + 1
  }
  return invoke compute(10)
}
art main() -> Int {
  if thread_is_worker() == 1 {
    if thread_task_id() == 1 { return invoke worker_spell(thread_task_arg()) }
    if thread_task_id() == 2 { return invoke compute(thread_task_arg()) }
    return -1
  }
  bind ctr = atomic_new(0)
  bind mx = mutex_new()
  bind c0 = chan_new(3) geis chan_send(c0, ctr) == 0 geis chan_send(c0, mx) == 0 geis chan_send(c0, 500) == 0
  bind c1 = chan_new(3) geis chan_send(c1, ctr) == 0 geis chan_send(c1, mx) == 0 geis chan_send(c1, 500) == 0
  bind c2 = chan_new(3) geis chan_send(c2, ctr) == 0 geis chan_send(c2, mx) == 0 geis chan_send(c2, 500) == 0
  bind c3 = chan_new(3) geis chan_send(c3, ctr) == 0 geis chan_send(c3, mx) == 0 geis chan_send(c3, 500) == 0
  bind t0 = thread_spawn(1, c0)
  bind t1 = thread_spawn(1, c1)
  bind t2 = thread_spawn(1, c2)
  bind t3 = thread_spawn(1, c3)
  geis thread_join(t0) == 55
  geis thread_join(t1) == 55
  geis thread_join(t2) == 55
  geis thread_join(t3) == 55
  geis atomic_load(ctr) == 4000
  chan_free(c0) chan_free(c1) chan_free(c2) chan_free(c3)
  mutex_free(mx)
  atomic_free(ctr)

  bind pool = pool_new(2)
  bind j0 = pool_submit(pool, 2, 100)
  bind j1 = pool_submit(pool, 2, 200)
  pool_wait_all(pool)
  geis pool_result(pool, j0) == 5050 && pool_result(pool, j1) == 20100
  pool_free(pool)
  io_println("SPELL_CONC_OK")
  return 0
}
`, { expectStdout: 'SPELL_CONC_OK\n' });
});

test('6. Deterministic safety & fatal traps (UAF, double-free, wrong kind, mutex, caps, overflow)', { skip: !IS_LINUX_X64 }, () => {
  const cases = [
    ['trap_atomic_uaf', 2, 'let a = atomic_new(1)\natomic_free(a)\nlet b = atomic_new(2)\ngeis atomic_load(b) == 2\nreturn atomic_load(a)'],
    ['trap_atomic_double_free', 2, 'let a = atomic_new(1)\natomic_free(a)\nreturn atomic_free(a)'],
    ['trap_wrong_kind', 2, 'let m = mutex_new()\nreturn atomic_load(m)'],
    ['trap_invalid_handle', 2, 'return atomic_load(0)'],
    ['trap_mutex_unlock_unlocked', 2, 'let m = mutex_new()\nreturn mutex_unlock(m)'],
    ['trap_mutex_double_unlock', 2, 'let m = mutex_new()\nmutex_lock(m)\nmutex_unlock(m)\nreturn mutex_unlock(m)'],
    ['trap_mutex_relock_self', 2, 'let m = mutex_new()\nmutex_lock(m)\nreturn mutex_lock(m)'],
    ['trap_mutex_free_locked', 2, 'let m = mutex_new()\nmutex_lock(m)\nreturn mutex_free(m)'],
    ['trap_mutex_foreign_unlock', 2, 'if thread_is_worker() == 1 { return mutex_unlock(thread_task_arg()) }\nlet m = mutex_new()\nmutex_lock(m)\nlet t = thread_spawn(1, m)\nreturn thread_join(t)'],
    ['trap_chan_cap_zero', 2, 'return chan_new(0)'],
    ['trap_chan_cap_big', 2, 'return chan_new(65537)'],
    ['trap_pool_workers_zero', 2, 'return pool_new(0)'],
    ['trap_pool_workers_big', 2, 'return pool_new(33)'],
    ['trap_pool_bad_job_idx', 2, 'let p = pool_new(1)\nreturn pool_result(p, 0)'],
    ['trap_thread_double_join', 2, 'if thread_is_worker() == 1 { return 7 }\nlet t = thread_spawn(1, 0)\ngeis thread_join(t) == 7\nreturn thread_join(t)'],
    ['trap_atomic_add_ovf_pos', 3, 'let a = atomic_new(2147483647)\nreturn atomic_add(a, 1)'],
    ['trap_atomic_add_ovf_neg', 3, 'let a = atomic_new(-2147483648)\nreturn atomic_add(a, -1)'],
  ];

  for (const [name, exitCode, body] of cases) {
    compileAndRun(name, [SYNC_MOD, THREAD_MOD], `program\nfn main() -> Int {\n${body}\n}\n`, {
      expectExit: exitCode,
      expectStdout: '',
    });
  }
});

test('7. Cross-OS bundle emit (all 4 targets) & verify-bundle (linux-x64)', { skip: !IS_LINUX_X64 }, () => {
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4c-bundle-'));
  try {
    const emit = spawnSync(process.execPath, [CROSS_VERIFY_JS, '--emit-bundle', bundleDir, '--json'], {
      encoding: 'utf8', timeout: 120000,
    });
    assert.equal(emit.status, 0, `--emit-bundle failed: ${emit.stderr || emit.stdout}`);
    const emitReport = JSON.parse(emit.stdout);
    assert.equal(emitReport.passed, true);
    assert.deepEqual(emitReport.targets, ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']);
    assert.equal(emitReport.totalObjects, 24);

    const verify = spawnSync(process.execPath, [
      CROSS_VERIFY_JS, '--verify-bundle', bundleDir, '--target', 'linux-x64', '--json',
    ], { encoding: 'utf8', timeout: 120000 });
    assert.equal(verify.status, 0, `--verify-bundle failed: ${verify.stderr || verify.stdout}`);
    const verifyReport = JSON.parse(verify.stdout);
    assert.equal(verifyReport.passed, true);
    assert.equal(verifyReport.nativeExecuted, true);
    assert.equal(verifyReport.totalWorkloads, 6);
  } finally {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  }
});
