#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 Portable Concurrency Runtime
//   - runtime-stage4-concurrency.c (POSIX pthreads + C11 atomics / Win32)
//   - runtime-stage4-portable.c    (portable C11 base runtime across all 4 OSes)
//   - stdlib/stage4/{sync,thread}.runelle
//
// Targets:
//   - linux-x64   : ELF64 x86-64 (rc4_3)
//   - win64-coff  : Windows x64 PE/COFF .obj (rc4_win64)
//   - arm64-macho : macOS Apple Silicon Mach-O .o (rc4_arm64 --format macho)
//   - arm64-elf   : Linux ARM64 ELF64 AArch64 .o (rc4_arm64 --format elf)
//
// Modes:
//   1. Native Linux x64 end-to-end:
//        node tools/ci/stage4-concurrency-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI verification:
//        node tools/ci/stage4-concurrency-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object bundle on Linux x64 (for CI artifact upload):
//        node tools/ci/stage4-concurrency-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-concurrency-cross-verify.js --verify-bundle <dir> [--target <t>]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  VALID_TARGETS,
  detectHostTarget,
  objectExtFor,
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require('./stage4-cross-verify');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_CONCURRENCY_C = path.join(STAGE4_DIR, 'runtime-stage4-concurrency.c');
const VALID_TARGET_SET = new Set(VALID_TARGETS);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const normLf = s => String(s).replace(/\r\n/g, '\n');

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=20', '--', exe, ...args,
    ], {
      cwd,
      env,
      input,
      maxBuffer: 32 << 20,
      timeout: 30000,
    });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 30000,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let emitBundle = null;
  let verifyBundle = null;
  let jsonOnly = false;
  let outPath = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --target');
      target = argv[++i];
    } else if (arg === '--compile-only') {
      compileOnly = true;
    } else if (arg === '--emit-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --emit-bundle');
      emitBundle = path.resolve(argv[++i]);
    } else if (arg === '--verify-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --verify-bundle');
      verifyBundle = path.resolve(argv[++i]);
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      outPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node tools/ci/stage4-concurrency-cross-verify.js ' +
        '[--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] ' +
        '[--emit-bundle <dir>] [--verify-bundle <dir>] [--json] [--out <file.json>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (emitBundle && verifyBundle) {
    throw new Error('Cannot specify both --emit-bundle and --verify-bundle');
  }
  if (target && !VALID_TARGET_SET.has(target)) {
    throw new Error(`Unsupported --target: ${target} (expected ${VALID_TARGETS.join('|')})`);
  }

  const hostTarget = detectHostTarget();
  if (emitBundle) {
    if (hostTarget !== 'linux-x64') {
      throw new Error(`--emit-bundle requires Linux x64 host (got ${process.platform}/${process.arch})`);
    }
  } else if (verifyBundle) {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(`Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}`);
    }
  } else {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target --compile-only`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(
        `Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}; pass --compile-only or --emit-bundle`
      );
    }
  }

  return { target, hostTarget, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath };
}

function buildConcurrencyWorkloads() {
  return [
    {
      id: 'conc_atomic_stress',
      label: '8-thread 200k atomic_add + 16k CAS stress',
      libs: ['sync', 'thread', 'io'],
      wantExit: 0,
      wantStdout: 'ATOMIC_STRESS_OK\n',
      wantStderr: '',
      src: `
program
fn worker_add(cfg: Int) -> Int {
  let counter = chan_recv(cfg)
  let cas_counter = chan_recv(cfg)
  let add_iters = chan_recv(cfg)
  let cas_iters = chan_recv(cfg)
  let mut i = 0
  while i < add_iters {
    atomic_add(counter, 1)
    i = i + 1
  }
  let mut j = 0
  while j < cas_iters {
    let mut done = 0
    while done == 0 {
      let cur = atomic_load(cas_counter)
      done = atomic_cas(cas_counter, cur, cur + 1)
    }
    j = j + 1
  }
  return add_iters + cas_iters
}
fn main() -> Int {
  if thread_is_worker() == 1 {
    if thread_task_id() == 1 {
      return worker_add(thread_task_arg())
    }
    return -1
  }
  geis thread_cpu_count() >= 1
  let counter = atomic_new(0)
  let cas_counter = atomic_new(0)
  let c0 = chan_new(4) geis chan_send(c0, counter) == 0 geis chan_send(c0, cas_counter) == 0 geis chan_send(c0, 25000) == 0 geis chan_send(c0, 2000) == 0
  let c1 = chan_new(4) geis chan_send(c1, counter) == 0 geis chan_send(c1, cas_counter) == 0 geis chan_send(c1, 25000) == 0 geis chan_send(c1, 2000) == 0
  let c2 = chan_new(4) geis chan_send(c2, counter) == 0 geis chan_send(c2, cas_counter) == 0 geis chan_send(c2, 25000) == 0 geis chan_send(c2, 2000) == 0
  let c3 = chan_new(4) geis chan_send(c3, counter) == 0 geis chan_send(c3, cas_counter) == 0 geis chan_send(c3, 25000) == 0 geis chan_send(c3, 2000) == 0
  let c4 = chan_new(4) geis chan_send(c4, counter) == 0 geis chan_send(c4, cas_counter) == 0 geis chan_send(c4, 25000) == 0 geis chan_send(c4, 2000) == 0
  let c5 = chan_new(4) geis chan_send(c5, counter) == 0 geis chan_send(c5, cas_counter) == 0 geis chan_send(c5, 25000) == 0 geis chan_send(c5, 2000) == 0
  let c6 = chan_new(4) geis chan_send(c6, counter) == 0 geis chan_send(c6, cas_counter) == 0 geis chan_send(c6, 25000) == 0 geis chan_send(c6, 2000) == 0
  let c7 = chan_new(4) geis chan_send(c7, counter) == 0 geis chan_send(c7, cas_counter) == 0 geis chan_send(c7, 25000) == 0 geis chan_send(c7, 2000) == 0
  let t0 = thread_spawn(1, c0)
  let t1 = thread_spawn(1, c1)
  let t2 = thread_spawn(1, c2)
  let t3 = thread_spawn(1, c3)
  let t4 = thread_spawn(1, c4)
  let t5 = thread_spawn(1, c5)
  let t6 = thread_spawn(1, c6)
  let t7 = thread_spawn(1, c7)
  geis thread_join(t0) == 27000
  geis thread_join(t1) == 27000
  geis thread_join(t2) == 27000
  geis thread_join(t3) == 27000
  geis thread_join(t4) == 27000
  geis thread_join(t5) == 27000
  geis thread_join(t6) == 27000
  geis thread_join(t7) == 27000
  geis atomic_load(counter) == 200000
  geis atomic_load(cas_counter) == 16000
  chan_free(c0) chan_free(c1) chan_free(c2) chan_free(c3)
  chan_free(c4) chan_free(c5) chan_free(c6) chan_free(c7)
  atomic_free(cas_counter)
  atomic_free(counter)
  io_println("ATOMIC_STRESS_OK")
  return 0
}
`,
    },
    {
      id: 'conc_chan_mpmc',
      label: '4P/4C bounded MPMC channel checksum with negatives',
      libs: ['sync', 'thread', 'io'],
      wantExit: 0,
      wantStdout: 'CHAN_MPMC_OK\n',
      wantStderr: '',
      src: `
program
fn producer(cfg: Int) -> Int {
  let ch = chan_recv(cfg)
  let pid = chan_recv(cfg)
  let count = chan_recv(cfg)
  let mut k = 0
  while k < count {
    let val = (k - 1000) + pid * 3
    geis chan_send(ch, val) == 0
    k = k + 1
  }
  return count
}
fn consumer(cfg: Int) -> Int {
  let ch = chan_recv(cfg)
  let sum_h = chan_recv(cfg)
  let cnt_h = chan_recv(cfg)
  let out = atomic_new(0)
  let mut local_sum = 0
  let mut local_cnt = 0
  while chan_recv_into(ch, out) == 1 {
    local_sum = local_sum + atomic_load(out)
    local_cnt = local_cnt + 1
  }
  atomic_free(out)
  atomic_add(sum_h, local_sum)
  atomic_add(cnt_h, local_cnt)
  return local_cnt
}
fn main() -> Int {
  if thread_is_worker() == 1 {
    let tid = thread_task_id()
    if tid == 1 { return producer(thread_task_arg()) }
    if tid == 2 { return consumer(thread_task_arg()) }
    return -1
  }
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
  let total_c = thread_join(c0) + thread_join(c1) + thread_join(c2) + thread_join(c3)
  geis total_c == 8000
  geis atomic_load(cnt_h) == 8000
  geis atomic_load(sum_h) == 32000
  geis chan_len(ch) == 0
  chan_free(cc0) chan_free(cc1) chan_free(cc2) chan_free(cc3)
  chan_free(pc0) chan_free(pc1) chan_free(pc2) chan_free(pc3)
  chan_free(ch)
  atomic_free(cnt_h)
  atomic_free(sum_h)
  io_println("CHAN_MPMC_OK")
  return 0
}
`,
    },
    {
      id: 'conc_mutex_counter',
      label: '8-thread checked mutex non-atomic RMW counter',
      libs: ['sync', 'thread', 'io'],
      wantExit: 0,
      wantStdout: 'MUTEX_COUNTER_OK\n',
      wantStderr: '',
      src: `
program
fn worker_mx(cfg: Int) -> Int {
  let mx = chan_recv(cfg)
  let shared = chan_recv(cfg)
  let iters = chan_recv(cfg)
  let mut i = 0
  while i < iters {
    mutex_lock(mx)
    let v = atomic_load(shared)
    atomic_store(shared, v + 1)
    mutex_unlock(mx)
    i = i + 1
  }
  return iters
}
fn main() -> Int {
  if thread_is_worker() == 1 {
    if thread_task_id() == 1 { return worker_mx(thread_task_arg()) }
    return -1
  }
  let mx = mutex_new()
  let shared = atomic_new(0)
  let c0 = chan_new(3) geis chan_send(c0, mx) == 0 geis chan_send(c0, shared) == 0 geis chan_send(c0, 10000) == 0
  let c1 = chan_new(3) geis chan_send(c1, mx) == 0 geis chan_send(c1, shared) == 0 geis chan_send(c1, 10000) == 0
  let c2 = chan_new(3) geis chan_send(c2, mx) == 0 geis chan_send(c2, shared) == 0 geis chan_send(c2, 10000) == 0
  let c3 = chan_new(3) geis chan_send(c3, mx) == 0 geis chan_send(c3, shared) == 0 geis chan_send(c3, 10000) == 0
  let c4 = chan_new(3) geis chan_send(c4, mx) == 0 geis chan_send(c4, shared) == 0 geis chan_send(c4, 10000) == 0
  let c5 = chan_new(3) geis chan_send(c5, mx) == 0 geis chan_send(c5, shared) == 0 geis chan_send(c5, 10000) == 0
  let c6 = chan_new(3) geis chan_send(c6, mx) == 0 geis chan_send(c6, shared) == 0 geis chan_send(c6, 10000) == 0
  let c7 = chan_new(3) geis chan_send(c7, mx) == 0 geis chan_send(c7, shared) == 0 geis chan_send(c7, 10000) == 0
  let t0 = thread_spawn(1, c0)
  let t1 = thread_spawn(1, c1)
  let t2 = thread_spawn(1, c2)
  let t3 = thread_spawn(1, c3)
  let t4 = thread_spawn(1, c4)
  let t5 = thread_spawn(1, c5)
  let t6 = thread_spawn(1, c6)
  let t7 = thread_spawn(1, c7)
  geis thread_join(t0) == 10000
  geis thread_join(t1) == 10000
  geis thread_join(t2) == 10000
  geis thread_join(t3) == 10000
  geis thread_join(t4) == 10000
  geis thread_join(t5) == 10000
  geis thread_join(t6) == 10000
  geis thread_join(t7) == 10000
  geis atomic_load(shared) == 80000
  chan_free(c0) chan_free(c1) chan_free(c2) chan_free(c3)
  chan_free(c4) chan_free(c5) chan_free(c6) chan_free(c7)
  mutex_free(mx)
  atomic_free(shared)
  io_println("MUTEX_COUNTER_OK")
  return 0
}
`,
    },
    {
      id: 'conc_pool_compute',
      label: '4-worker pool parallel fib and sum jobs',
      libs: ['thread', 'io'],
      wantExit: 0,
      wantStdout: 'POOL_COMPUTE_OK\n',
      wantStderr: '',
      src: `
program
fn fib(n: Int) -> Int {
  if n <= 1 { return n }
  return fib(n - 1) + fib(n - 2)
}
fn tri(n: Int) -> Int {
  let mut s = 0
  let mut i = 1
  while i <= n {
    s = s + i
    i = i + 1
  }
  return s
}
fn main() -> Int {
  if thread_is_worker() == 1 {
    let tid = thread_task_id()
    let arg = thread_task_arg()
    if tid == 1 { return fib(arg) }
    if tid == 2 { return tri(arg) }
    return -1
  }
  let pool = pool_new(4)
  let mut i = 0
  while i < 12 {
    geis pool_submit(pool, 1, 10 + i) == i
    i = i + 1
  }
  while i < 24 {
    geis pool_submit(pool, 2, (i - 11) * 100) == i
    i = i + 1
  }
  pool_wait_all(pool)
  i = 0
  while i < 12 {
    geis pool_result(pool, i) == fib(10 + i)
    i = i + 1
  }
  while i < 24 {
    let n = (i - 11) * 100
    geis pool_result(pool, i) == (n * (n + 1)) / 2
    i = i + 1
  }
  pool_free(pool)
  io_println("POOL_COMPUTE_OK")
  return 0
}
`,
    },
    {
      id: 'conc_trap_uaf',
      label: 'Atomic handle use-after-free after reuse -> exit 2',
      libs: ['sync'],
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let a1 = atomic_new(42)
  atomic_free(a1)
  let a2 = atomic_new(99)
  geis atomic_load(a2) == 99
  return atomic_load(a1)
}
`,
    },
    {
      id: 'conc_trap_overflow',
      label: 'Checked atomic_add Int32 overflow -> exit 3',
      libs: ['sync'],
      wantExit: 3,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let a = atomic_new(2147483647)
  return atomic_add(a, 1)
}
`,
    },
  ];
}

function combineSource(workload) {
  const parts = [];
  for (const lib of workload.libs) {
    parts.push(fs.readFileSync(path.join(STDLIB_S4_DIR, `${lib}.runelle`), 'utf8'));
  }
  parts.push(workload.src);
  return parts.join('\n') + '\n';
}

function compileWorkloadObject(compilers, target, workload, outObjPath) {
  const combined = combineSource(workload);
  const exe = compilers[target];
  const args = target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [];
  const r = runBounded(exe, args, { input: combined, env: compilers.poisonEnv });
  assert.equal(r.status, 0, `${target}:${workload.id} compile failed (exit ${r.status}): ${r.stderr.toString()}`);
  fs.mkdirSync(path.dirname(outObjPath), { recursive: true });
  fs.writeFileSync(outObjPath, r.stdout);
  return r.stdout;
}

function validateAndOfflineCheck(target, workload, objPath, objBuf) {
  let meta;
  let mode = 'offline-structural';
  if (target === 'linux-x64') {
    meta = validateStage4Elf64(objBuf, { expectMachine: 62, expectZeroRelocs: false });
  } else if (target === 'win64-coff') {
    meta = validateStage4Coff(objBuf, { expectZeroRelocs: false, objPath });
    mode = meta.objdumpAudited ? 'offline-coff-objdump' : 'offline-coff-structural';
  } else if (target === 'arm64-macho') {
    meta = validateStage4MachO(objBuf, { expectZeroRelocs: false });
  } else if (target === 'arm64-elf') {
    meta = validateStage4Elf64(objBuf, { expectMachine: 183, expectZeroRelocs: false });
  } else {
    throw new Error(`Unsupported target: ${target}`);
  }
  return { meta, mode };
}

function compileRuntimesNative(target, workDir) {
  const rtPortCopy = path.join(workDir, 'runtime-stage4-portable.c');
  const rtConcCopy = path.join(workDir, 'runtime-stage4-concurrency.c');
  fs.copyFileSync(RT_PORTABLE_C, rtPortCopy);
  fs.copyFileSync(RT_CONCURRENCY_C, rtConcCopy);

  if (target === 'win64-coff') {
    let res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC portable runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', 'runtime-stage4-concurrency.c', '/Foruntime-stage4-concurrency.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC concurrency runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return {
      rtPortObj: path.join(workDir, 'runtime-stage4-portable.obj'),
      rtConcObj: path.join(workDir, 'runtime-stage4-concurrency.obj'),
      compiler: 'cl.exe',
    };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtPortObj = path.join(workDir, 'runtime-stage4-portable.o');
  const rtConcObj = path.join(workDir, 'runtime-stage4-concurrency.o');
  for (const [src, obj] of [[rtPortCopy, rtPortObj], [rtConcCopy, rtConcObj]]) {
    const res = spawnSync(cc, [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', src, '-o', obj,
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`${cc} compile failed for ${path.basename(src)}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
  }
  return { rtPortObj, rtConcObj, compiler: cc };
}

function assertLinuxElfHygiene(exePath, exeBase) {
  if (!hasCommand('readelf')) return;
  const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
  assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `${exeBase}: expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
}

function linkNative(target, workDir, runtime, objPath, exeBase) {
  if (target === 'win64-coff') {
    const exeName = `${exeBase}.exe`;
    const res = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, runtime.rtPortObj, runtime.rtConcObj, objPath,
      'ws2_32.lib', 'kernel32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [runtime.rtPortObj, runtime.rtConcObj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [runtime.rtPortObj, runtime.rtConcObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
    cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`cc link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  if (target === 'linux-x64') {
    assertLinuxElfHygiene(exePath, exeBase);
  } else if (hasCommand('readelf')) {
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  }
  return exePath;
}

function executeAndAssertWorkload(exePath, spec, workDir) {
  const r = runBounded(exePath, [], { cwd: workDir, env: { ...process.env } });
  assert.equal(
    r.status,
    spec.wantExit,
    `${spec.id}: expected exit ${spec.wantExit}, got ${r.status} (stderr=${r.stderr.toString()})`
  );
  if (spec.wantStdout !== undefined) {
    assert.equal(normLf(r.stdout.toString('utf8')), normLf(spec.wantStdout), `${spec.id}: stdout mismatch`);
  }
  if (spec.wantStderr !== undefined) {
    assert.equal(normLf(r.stderr.toString('utf8')), normLf(spec.wantStderr), `${spec.id}: stderr mismatch`);
  }
}

function runEmitBundle(bundleDir, selectedTarget) {
  const startAll = Date.now();
  const targets = selectedTarget ? [selectedTarget] : [...VALID_TARGETS];
  const workloads = buildConcurrencyWorkloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4c-emit-'));

  try {
    fs.mkdirSync(bundleDir, { recursive: true });
    const compilers = bootstrapStage4Compilers(tmp, targets);
    const targetEntries = {};

    for (const tgt of targets) {
      const ext = objectExtFor(tgt);
      const items = [];
      for (const w of workloads) {
        const relObj = path.posix.join(tgt, `${w.id}${ext}`);
        const absObj = path.join(bundleDir, relObj);
        const buf = compileWorkloadObject(compilers, tgt, w, absObj);
        const { meta, mode } = validateAndOfflineCheck(tgt, w, absObj, buf);
        items.push({
          id: w.id,
          label: w.label,
          objectPath: relObj,
          objectBytes: buf.length,
          textBytes: meta.textSize,
          relocations: meta.relocations,
          sha256: sha256(buf),
          wantExit: w.wantExit,
          wantStdout: w.wantStdout,
          wantStderr: w.wantStderr,
          offlineMode: mode,
        });
      }
      targetEntries[tgt] = items;
    }

    const manifest = {
      schema: 'runelle.stage4-concurrency-bundle.v1',
      timestamp: new Date().toISOString(),
      hostPlatform: process.platform,
      hostArch: process.arch,
      targets,
      workloadsPerTarget: workloads.length,
      entries: targetEntries,
    };
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    return {
      schema: 'runelle.stage4-concurrency-cross-verify.v1',
      mode: 'emit-bundle',
      bundleDir,
      targets,
      workloadsPerTarget: workloads.length,
      totalObjects: targets.length * workloads.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      entries: targetEntries,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runVerifyBundle(bundleDir, target, compileOnly) {
  const startAll = Date.now();
  const manifestPath = path.join(bundleDir, 'manifest.json');
  assert(fs.existsSync(manifestPath), `Missing bundle manifest: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4-concurrency-bundle.v1');
  const items = manifest.entries[target];
  assert(Array.isArray(items) && items.length > 0, `Bundle has no objects for target '${target}'`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4c-verify-${target}-`));
  try {
    let runtime = null;
    if (!compileOnly) {
      runtime = compileRuntimesNative(target, workDir);
    }

    const results = [];
    for (const item of items) {
      const t0 = Date.now();
      const absObj = path.join(bundleDir, item.objectPath);
      assert(fs.existsSync(absObj), `Missing bundled object: ${absObj}`);
      const buf = fs.readFileSync(absObj);
      assert.equal(sha256(buf), item.sha256, `SHA-256 mismatch for ${item.objectPath}`);

      const { meta, mode } = validateAndOfflineCheck(target, item, absObj, buf);
      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkNative(target, workDir, runtime, absObj, `s4c_${item.id}`);
        executeAndAssertWorkload(exePath, item, workDir);
        execMode = 'native-hardware';
      }

      results.push({
        id: item.id,
        label: item.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        wantExit: item.wantExit,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-concurrency-cross-verify.v1',
      mode: 'verify-bundle',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function runDirectTarget(target, compileOnly) {
  const startAll = Date.now();
  const workloads = buildConcurrencyWorkloads();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4c-cross-${target}-`));

  try {
    const compilers = bootstrapStage4Compilers(workDir, [target]);
    let runtime = null;
    if (!compileOnly) {
      runtime = compileRuntimesNative(target, workDir);
    }

    const ext = objectExtFor(target);
    const results = [];
    for (const w of workloads) {
      const t0 = Date.now();
      const objPath = path.join(workDir, `${w.id}${ext}`);
      const buf = compileWorkloadObject(compilers, target, w, objPath);
      const { meta, mode } = validateAndOfflineCheck(target, w, objPath, buf);

      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkNative(target, workDir, runtime, objPath, `s4c_${w.id}`);
        executeAndAssertWorkload(exePath, w, workDir);
        execMode = 'native-hardware';
      }

      results.push({
        id: w.id,
        label: w.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        wantExit: w.wantExit,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-concurrency-cross-verify.v1',
      mode: 'direct',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
  } else if (opts.verifyBundle) {
    report = runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly);
  } else {
    report = runDirectTarget(opts.target, opts.compileOnly);
  }

  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
  }

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.mode === 'emit-bundle') {
    for (const tgt of report.targets) {
      const items = report.entries[tgt];
      console.log(
        `[EMIT PASS] ${tgt.padEnd(12)} | objects=${items.length} | ` +
        `totalBytes=${items.reduce((a, b) => a + b.objectBytes, 0)}`
      );
    }
    console.log(
      `\nSTAGE4-CONCURRENCY-BUNDLE EMITTED: dir=${report.bundleDir} targets=${report.targets.join(',')} ` +
      `objects=${report.totalObjects} duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  } else {
    for (const w of report.workloads) {
      console.log(
        `[PASS] ${w.id.padEnd(20)} | ${w.format.padEnd(13)} | ` +
        `obj=${String(w.objectBytes).padStart(6)}B | .text=${String(w.textBytes).padStart(5)}B | ` +
        `relocs=${String(w.relocations).padStart(3)} | exit=${w.wantExit} | mode=${w.executionMode}`
      );
    }
    console.log(
      `\nSTAGE4-CONCURRENCY-CROSS-VERIFY PASS: target=${report.target} host=${report.hostPlatform}/${report.hostArch} ` +
      `nativeExecuted=${report.nativeExecuted} workloads=${report.totalWorkloads}/${report.totalWorkloads} ` +
      `duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error('STAGE4-CONCURRENCY-CROSS-VERIFY FAIL:', err?.message || String(err));
    process.exitCode = 1;
  }
}

module.exports = {
  buildConcurrencyWorkloads,
  parseArgs,
  runEmitBundle,
  runVerifyBundle,
  runDirectTarget,
};
