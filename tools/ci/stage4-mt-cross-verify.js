#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-5 Portable Thread-Safe Heap Runtime
//   - runtime-stage4-mt.c          (64-shard lock-safe managed heap + portable OS runtime)
//   - runtime-stage4-concurrency.c (POSIX pthreads + C11 atomics / Win32)
//   - stdlib/stage4/{mem,sync,thread,io}.runelle
//
// Targets:
//   - linux-x64   : ELF64 x86-64 (rc4_3)
//   - win64-coff  : Windows x64 PE/COFF .obj (rc4_win64)
//   - arm64-macho : macOS Apple Silicon Mach-O .o (rc4_arm64 --format macho)
//   - arm64-elf   : Linux ARM64 ELF64 AArch64 .o (rc4_arm64 --format elf)
//
// Modes:
//   1. Native Linux x64 end-to-end:
//        node tools/ci/stage4-mt-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI verification:
//        node tools/ci/stage4-mt-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object bundle on Linux x64 (for CI artifact upload):
//        node tools/ci/stage4-mt-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-mt-cross-verify.js --verify-bundle <dir> [--target <t>]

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
const RT_MT_C = path.join(STAGE4_DIR, 'runtime-stage4-mt.c');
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
        'Usage: node tools/ci/stage4-mt-cross-verify.js ' +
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

  return { target, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath };
}

function buildMtWorkloads() {
  return [
    {
      id: 'mt_heap_8thread_handoff',
      label: '8-thread concurrent alloc, channel handoff, realloc, and cross-thread free',
      libs: ['mem', 'sync', 'thread', 'io'],
      wantExit: 0,
      wantStdout: 'MT_HANDOFF_OK\n',
      wantStderr: '',
      src: `
program
fn worker_alloc(ch_to_main: Int, wid: Int) -> Int {
  let mut i = 0
  while i < 64 {
    let h = alloc(32)
    set32(h, 0, wid)
    set32(h, 1, i)
    set32(h, 2, wid * 1009 + i * 37)
    set32(h, 7, wid ^ (i * 13))
    geis chan_send(ch_to_main, h) == 0
    i = i + 1
  }
  return 64
}

fn worker_free(ch_to_free: Int) -> Int {
  let mut count = 0
  let mut i = 0
  while i < 64 {
    let h = chan_recv(ch_to_free)
    geis len(h) == 64
    let wid = get32(h, 0)
    let idx = get32(h, 1)
    geis get32(h, 2) == wid * 1009 + idx * 37
    geis get32(h, 7) == (wid ^ (idx * 13))
    geis get32(h, 15) == 987654
    free(h)
    count = count + 1
    i = i + 1
  }
  return count
}

fn main() -> Int {
  if thread_is_worker() == 1 {
    let tid = thread_task_id()
    let arg = thread_task_arg()
    if tid >= 10 && tid < 18 {
      return worker_alloc(arg, tid - 10)
    }
    if tid == 20 {
      return worker_free(arg)
    }
    return -1
  }

  let ch_in = chan_new(512)
  let ch_out = chan_new(512)
  let t0 = thread_spawn(10, ch_in)
  let t1 = thread_spawn(11, ch_in)
  let t2 = thread_spawn(12, ch_in)
  let t3 = thread_spawn(13, ch_in)
  let t4 = thread_spawn(14, ch_in)
  let t5 = thread_spawn(15, ch_in)
  let t6 = thread_spawn(16, ch_in)
  let t7 = thread_spawn(17, ch_in)

  let f0 = thread_spawn(20, ch_out)
  let f1 = thread_spawn(20, ch_out)
  let f2 = thread_spawn(20, ch_out)
  let f3 = thread_spawn(20, ch_out)
  let f4 = thread_spawn(20, ch_out)
  let f5 = thread_spawn(20, ch_out)
  let f6 = thread_spawn(20, ch_out)
  let f7 = thread_spawn(20, ch_out)

  let mut received = 0
  while received < 512 {
    let h = chan_recv(ch_in)
    geis len(h) == 32
    let wid = get32(h, 0)
    let idx = get32(h, 1)
    geis wid >= 0 && wid < 8
    geis idx >= 0 && idx < 64
    geis get32(h, 2) == wid * 1009 + idx * 37
    let h2 = realloc(h, 64)
    geis h2 == h
    set32(h2, 15, 987654)
    geis chan_send(ch_out, h2) == 0
    received = received + 1
  }

  geis thread_join(t0) == 64
  geis thread_join(t1) == 64
  geis thread_join(t2) == 64
  geis thread_join(t3) == 64
  geis thread_join(t4) == 64
  geis thread_join(t5) == 64
  geis thread_join(t6) == 64
  geis thread_join(t7) == 64
  geis thread_join(f0) == 64
  geis thread_join(f1) == 64
  geis thread_join(f2) == 64
  geis thread_join(f3) == 64
  geis thread_join(f4) == 64
  geis thread_join(f5) == 64
  geis thread_join(f6) == 64
  geis thread_join(f7) == 64
  chan_free(ch_in)
  chan_free(ch_out)
  io_println("MT_HANDOFF_OK")
  return 0
}
`,
    },
    {
      id: 'mt_heap_cross_copy_stress',
      label: '8-thread opposing-direction r4_copy deadlock-freedom and integrity stress',
      libs: ['mem', 'sync', 'thread', 'io'],
      wantExit: 0,
      wantStdout: 'MT_COPY_STRESS_OK\n',
      wantStderr: '',
      src: `
program
fn worker_copy(cfg: Int, wid: Int) -> Int {
  let h_a = chan_recv(cfg)
  let h_b = chan_recv(cfg)
  let mut i = 0
  while i < 200 {
    let tmp = alloc(64)
    set32(tmp, 0, wid * 100 + i)
    set32(tmp, 15, i * 17 + wid)
    if (wid & 1) == 0 {
      copy(h_a, 0, tmp, 0, 64)
      copy(h_b, 0, h_a, 0, 64)
    } else {
      copy(h_b, 0, tmp, 0, 64)
      copy(h_a, 0, h_b, 0, 64)
    }
    let back = alloc(64)
    copy(back, 0, if (wid & 1) == 0 { h_b } else { h_a }, 0, 64)
    free(tmp)
    free(back)
    i = i + 1
  }
  return 200
}

fn main() -> Int {
  if thread_is_worker() == 1 {
    let tid = thread_task_id()
    let cfg = thread_task_arg()
    if tid >= 1 && tid <= 8 {
      return worker_copy(cfg, tid - 1)
    }
    return -1
  }

  let ha = alloc(64)
  let hb = alloc(64)
  let c0 = chan_new(2) geis chan_send(c0, ha) == 0 geis chan_send(c0, hb) == 0
  let c1 = chan_new(2) geis chan_send(c1, ha) == 0 geis chan_send(c1, hb) == 0
  let c2 = chan_new(2) geis chan_send(c2, ha) == 0 geis chan_send(c2, hb) == 0
  let c3 = chan_new(2) geis chan_send(c3, ha) == 0 geis chan_send(c3, hb) == 0
  let c4 = chan_new(2) geis chan_send(c4, ha) == 0 geis chan_send(c4, hb) == 0
  let c5 = chan_new(2) geis chan_send(c5, ha) == 0 geis chan_send(c5, hb) == 0
  let c6 = chan_new(2) geis chan_send(c6, ha) == 0 geis chan_send(c6, hb) == 0
  let c7 = chan_new(2) geis chan_send(c7, ha) == 0 geis chan_send(c7, hb) == 0

  let t0 = thread_spawn(1, c0)
  let t1 = thread_spawn(2, c1)
  let t2 = thread_spawn(3, c2)
  let t3 = thread_spawn(4, c3)
  let t4 = thread_spawn(5, c4)
  let t5 = thread_spawn(6, c5)
  let t6 = thread_spawn(7, c6)
  let t7 = thread_spawn(8, c7)

  geis thread_join(t0) == 200
  geis thread_join(t1) == 200
  geis thread_join(t2) == 200
  geis thread_join(t3) == 200
  geis thread_join(t4) == 200
  geis thread_join(t5) == 200
  geis thread_join(t6) == 200
  geis thread_join(t7) == 200

  chan_free(c0) chan_free(c1) chan_free(c2) chan_free(c3)
  chan_free(c4) chan_free(c5) chan_free(c6) chan_free(c7)
  free(ha)
  free(hb)
  io_println("MT_COPY_STRESS_OK")
  return 0
}
`,
    },
    {
      id: 'mt_heap_cross_thread_uaf_trap',
      label: 'Cross-thread free followed by use-after-free read -> exit 2',
      libs: ['mem', 'sync', 'thread'],
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  if thread_is_worker() == 1 {
    let ch = thread_task_arg()
    let h = chan_recv(ch)
    geis get32(h, 0) == 12345
    free(h)
    return 1
  }
  let ch = chan_new(2)
  let h = alloc(16)
  set32(h, 0, 12345)
  geis chan_send(ch, h) == 0
  let t = thread_spawn(1, ch)
  geis thread_join(t) == 1
  let h_new = alloc(16)
  set32(h_new, 0, 99999)
  let v = get32(h, 0)
  return v
}
`,
    },
    {
      id: 'mt_heap_double_free_trap',
      label: 'Cross-thread free followed by double-free -> exit 2',
      libs: ['mem', 'sync', 'thread'],
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  if thread_is_worker() == 1 {
    let ch = thread_task_arg()
    let h = chan_recv(ch)
    free(h)
    return 1
  }
  let ch = chan_new(2)
  let h = alloc(16)
  geis chan_send(ch, h) == 0
  let t = thread_spawn(1, ch)
  geis thread_join(t) == 1
  free(h)
  return 0
}
`,
    },
    {
      id: 'mt_heap_cap_128m_trap',
      label: 'Global 128 MiB cap enforced across shards -> exit 3',
      libs: ['mem'],
      wantExit: 3,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let a = alloc(67108864)
  let b = alloc(67108864)
  let c = alloc(1)
  return len(a) + len(b) + len(c)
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
  const rtMtCopy = path.join(workDir, 'runtime-stage4-mt.c');
  const rtConcCopy = path.join(workDir, 'runtime-stage4-concurrency.c');
  fs.copyFileSync(RT_MT_C, rtMtCopy);
  fs.copyFileSync(RT_CONCURRENCY_C, rtConcCopy);

  if (target === 'win64-coff') {
    for (const [srcName, objName] of [
      ['runtime-stage4-mt.c', 'runtime-stage4-mt.obj'],
      ['runtime-stage4-concurrency.c', 'runtime-stage4-concurrency.obj'],
    ]) {
      const res = spawnSync('cl.exe', [
        '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', srcName, `/Fo${objName}`,
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (res.error || res.status !== 0) {
        throw new Error(`MSVC compile failed for ${srcName}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
      }
    }
    return {
      rtMtObj: path.join(workDir, 'runtime-stage4-mt.obj'),
      rtConcObj: path.join(workDir, 'runtime-stage4-concurrency.obj'),
      compiler: 'cl.exe',
    };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtMtObj = path.join(workDir, 'runtime-stage4-mt.o');
  const rtConcObj = path.join(workDir, 'runtime-stage4-concurrency.o');
  for (const [src, obj] of [[rtMtCopy, rtMtObj], [rtConcCopy, rtConcObj]]) {
    const res = spawnSync(cc, [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', src, '-o', obj,
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`${cc} compile failed for ${path.basename(src)}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
  }
  return { rtMtObj, rtConcObj, compiler: cc };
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
      '/nologo', `/Fe${exeName}`, runtime.rtMtObj, runtime.rtConcObj, objPath,
      'ws2_32.lib', 'kernel32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [runtime.rtMtObj, runtime.rtConcObj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [runtime.rtMtObj, runtime.rtConcObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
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
  const workloads = buildMtWorkloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s5mt-emit-'));
  try {
    const compilers = bootstrapStage4Compilers(tmp, targets);
    fs.mkdirSync(bundleDir, { recursive: true });
    const manifest = {
      schema_version: 1,
      generated_utc: new Date().toISOString(),
      targets: {},
    };
    for (const target of targets) {
      const ext = objectExtFor(target);
      const tDir = path.join(bundleDir, target);
      fs.mkdirSync(tDir, { recursive: true });
      const items = [];
      for (const wl of workloads) {
        const relObj = path.join(target, `${wl.id}${ext}`);
        const outObj = path.join(bundleDir, relObj);
        const objBuf = compileWorkloadObject(compilers, target, wl, outObj);
        validateAndOfflineCheck(target, wl, outObj, objBuf);
        items.push({
          id: wl.id,
          label: wl.label,
          obj: relObj.replace(/\\/g, '/'),
          sha256: sha256(objBuf),
          bytes: objBuf.length,
          wantExit: wl.wantExit,
          wantStdout: wl.wantStdout,
          wantStderr: wl.wantStderr,
        });
      }
      manifest.targets[target] = items;
    }
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    return {
      ok: true,
      mode: 'emit-bundle',
      targets,
      elapsed_ms: Date.now() - startAll,
      bundleDir,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runVerifyBundle(bundleDir, target, compileOnly) {
  const startAll = Date.now();
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
  const items = manifest.targets[target];
  assert(Array.isArray(items) && items.length > 0, `No bundle items for target ${target}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s5mt-verify-'));
  try {
    const runtime = compileOnly ? null : compileRuntimesNative(target, tmp);
    const results = [];
    for (const item of items) {
      const objPath = path.join(bundleDir, item.obj);
      const objBuf = fs.readFileSync(objPath);
      assert.equal(sha256(objBuf), item.sha256, `SHA-256 mismatch for ${item.obj}`);
      const { mode } = validateAndOfflineCheck(target, item, objPath, objBuf);
      if (!compileOnly) {
        const exePath = linkNative(target, tmp, runtime, objPath, item.id);
        executeAndAssertWorkload(exePath, item, tmp);
      }
      results.push({ id: item.id, status: 'ok', mode: compileOnly ? mode : 'native-exec' });
    }
    return {
      ok: true,
      mode: compileOnly ? 'verify-bundle-compile-only' : 'verify-bundle-native',
      target,
      elapsed_ms: Date.now() - startAll,
      results,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runDirect(target, compileOnly) {
  const startAll = Date.now();
  const workloads = buildMtWorkloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s5mt-direct-'));
  try {
    const compilers = bootstrapStage4Compilers(tmp, [target]);
    const runtime = compileOnly ? null : compileRuntimesNative(target, tmp);
    const ext = objectExtFor(target);
    const results = [];
    for (const wl of workloads) {
      const objPath = path.join(tmp, `${wl.id}${ext}`);
      const objBuf = compileWorkloadObject(compilers, target, wl, objPath);
      const { mode } = validateAndOfflineCheck(target, wl, objPath, objBuf);
      if (!compileOnly) {
        const exePath = linkNative(target, tmp, runtime, objPath, wl.id);
        executeAndAssertWorkload(exePath, wl, tmp);
      }
      results.push({ id: wl.id, status: 'ok', bytes: objBuf.length, mode: compileOnly ? mode : 'native-exec' });
    }
    return {
      ok: true,
      mode: compileOnly ? 'compile-only' : 'native',
      target,
      elapsed_ms: Date.now() - startAll,
      results,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
  } else if (opts.verifyBundle) {
    report = runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly);
  } else {
    report = runDirect(opts.target, opts.compileOnly);
  }

  const outText = JSON.stringify(report, null, 2) + '\n';
  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, outText);
  }
  if (opts.jsonOnly) {
    process.stdout.write(outText);
  } else {
    console.log(`[stage4-mt-cross-verify] OK (${report.mode}${report.target ? `:${report.target}` : ''}, ${report.elapsed_ms}ms)`);
    if (Array.isArray(report.results)) {
      for (const r of report.results) console.log(`  - ${r.id}: ${r.status} (${r.mode})`);
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  buildMtWorkloads,
  compileRuntimesNative,
  runDirect,
  runEmitBundle,
  runVerifyBundle,
};
