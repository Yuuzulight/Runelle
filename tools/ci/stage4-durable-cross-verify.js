#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 Durable Runtime & Stdlib:
//   - runtime-stage4-durable.c (Linux getrandom / macOS arc4random_buf / Windows BCryptGenRandom)
//   - runtime-stage4-portable.c (portable C11 base runtime)
//   - stdlib/stage4/durable.runelle, stdlib/stage4/blake3.runelle, stdlib/stage4/dst.runelle
//
// Targets:
//   - linux-x64   : ELF64 x86-64 (rc4_3)
//   - win64-coff  : Windows x64 PE/COFF .obj (rc4_win64)
//   - arm64-macho : macOS Apple Silicon Mach-O .o (rc4_arm64 --format macho)
//   - arm64-elf   : Linux ARM64 ELF64 AArch64 .o (rc4_arm64 --format elf)
//
// Modes:
//   1. Native Linux x64 end-to-end:
//        node tools/ci/stage4-durable-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI verification:
//        node tools/ci/stage4-durable-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object bundle on Linux x64:
//        node tools/ci/stage4-durable-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-durable-cross-verify.js --verify-bundle <dir> [--target <t>]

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
const RT_DURABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-durable.c');
const VALID_TARGET_SET = new Set(VALID_TARGETS);

const EXPECTED_DURABLE_EXPORTS = [
  'r4_dir_sync',
  'r4_flock_try',
  'r4_flock_unlock',
  'r4_fsync',
  'r4_rand_bytes',
  'r4_rename_atomic',
  'r4_time_unix_ms_hi',
  'r4_time_unix_ms_lo',
];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function hasCommand(cmd, args = ['--version']) {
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
        'Usage: node tools/ci/stage4-durable-cross-verify.js ' +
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
  } else if (!target) {
    if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target`);
    target = hostTarget;
  }
  if (!emitBundle && !compileOnly && target !== hostTarget) {
    throw new Error(`Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}`);
  }
  return { target, hostTarget, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath };
}

function buildWorkloads() {
  return [
    {
      id: 'durable_core_ok',
      libs: ['durable', 'mem', 'io'],
      wantExit: 0,
      wantStdout: 'DURABLE_CORE_OK\n',
      src: `
program
fn main() -> Int {
  let d = io_env("DUR_TMP_DIR")
  geis len(d) > 0
  let p_a = alloc(len(d) + 6)
  copy(p_a, 0, d, 0, len(d))
  copy(p_a, len(d), "/a.txt", 0, 6)
  let p_b = alloc(len(d) + 6)
  copy(p_b, 0, d, 0, len(d))
  copy(p_b, len(d), "/b.txt", 0, 6)
  let p_lk = alloc(len(d) + 6)
  copy(p_lk, 0, d, 0, len(d))
  copy(p_lk, len(d), "/t.lck", 0, 6)
  let p_miss = alloc(len(d) + 10)
  copy(p_miss, 0, d, 0, len(d))
  copy(p_miss, len(d), "/missing.x", 0, 10)

  let r1 = alloc(32)
  let r2 = alloc(32)
  geis durable_rand_bytes(r1, 0, 32) == 32
  geis durable_rand_bytes(r2, 0, 32) == 32
  let mut diff = 0
  let mut i = 0
  while i < 32 {
    if get8(r1, i) != get8(r2, i) { diff = 1 }
    i = i + 1
  }
  geis diff == 1
  geis durable_rand_bytes(r1, 0, 0) == 0

  geis io_file_write(p_a, "payload-v1") == 0
  geis durable_fsync(p_a) == 0
  geis durable_fsync(p_miss) == -1
  geis durable_dir_sync(d) == 0
  geis durable_dir_sync(p_miss) == -1

  geis durable_rename_atomic(p_a, p_b) == 0
  let got = io_file_read(p_b)
  geis len(got) == 10 && get8(got, 9) == 49

  let lk = durable_flock_try(p_lk)
  geis lk > 0
  let slot = lk & 131071
  geis slot >= 46000 && slot <= 46511
  geis durable_flock_try(p_lk) == DURABLE_FLOCK_BUSY
  geis durable_flock_unlock(lk) == 0
  let lk2 = durable_flock_try(p_lk)
  geis lk2 > 0 && lk2 != lk
  geis durable_flock_unlock(lk2) == 0

  let hi = durable_time_unix_ms_hi()
  let lo = durable_time_unix_ms_lo()
  geis hi >= 350 || (hi == 0 && lo == -1)

  io_print("DURABLE_CORE_OK\\n")
  return 0
}
`,
    },
    {
      id: 'durable_flock_uaf_trap',
      libs: ['durable', 'mem', 'io'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let d = io_env("DUR_TMP_DIR")
  let p_lk = alloc(len(d) + 6)
  copy(p_lk, 0, d, 0, len(d))
  copy(p_lk, len(d), "/uaf.l", 0, 6)
  let lk = durable_flock_try(p_lk)
  geis lk > 0
  durable_flock_unlock(lk)
  durable_flock_unlock(lk)
  return 0
}
`,
    },
    {
      id: 'durable_rand_oob_trap',
      libs: ['durable', 'mem'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let b = alloc(8)
  durable_rand_bytes(b, 4, 8)
  return 0
}
`,
    },
    {
      id: 'blake3_vectors_ok',
      libs: ['blake3'],
      wantExit: 0,
      wantStdout: 'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262\n42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7\n68d647e619a930e7b1082f74f334b0c65a315725569bdc123f0ee11881717bfe\n',
      src: `
program
extern fn r4_print_h(h: Int) -> Int
fn mk(n: Int) -> Int {
  let h = r4_alloc(n)
  let mut i = 0
  while i < n { r4_set8(h, i, i % 251) i = i + 1 }
  return h
}
fn main() -> Int {
  let h0 = blake3_hex(mk(0))
  r4_print_h(h0) r4_print_h("\\n")
  let h1024 = blake3_hex(mk(1024))
  r4_print_h(h1024) r4_print_h("\\n")
  let h64k = blake3_hex(mk(65536))
  r4_print_h(h64k) r4_print_h("\\n")
  return 0
}
`,
    },
    {
      id: 'dst_sim_ok',
      libs: ['dst'],
      wantExit: 0,
      wantStdout: 'DST_SIM_OK\n',
      src: `
program
extern fn r4_print_h(h: Int) -> Int
fn main() -> Int {
  let n1 = dst_net_new(42, 4)
  let n2 = dst_net_new(42, 4)
  geis dst_rng_u32(n1) == dst_rng_u32(n2)
  dst_partition(n1, 3)
  geis dst_send(n1, 0, 2, 7, "hi", 1) == 0
  geis dst_send(n1, 0, 1, 8, "ok", 1) == 1
  geis dst_tick(n1) == 1
  let f = dst_recv_pop(n1, 1)
  geis f > 0 && r4_get32(f, 0) == 0 && r4_get32(f, 2) == 8 && r4_get32(f, 3) == 2
  r4_free(f)
  dst_heal(n1)
  geis dst_send(n1, 0, 2, 9, "yo", 1) == 1
  geis dst_tick(n1) == 1
  geis dst_recv_count(n1, 2) == 1
  dst_net_free(n1)
  dst_net_free(n2)

  let c1 = hlc_new(1)
  hlc_tick(c1, 100)
  hlc_merge(c1, 120, 4, 110)
  geis hlc_ms(c1) == 120 && hlc_log(c1) == 5
  geis hlc_cmp(120, 5, 1, 120, 5, 2) == -1
  hlc_free(c1)

  let bf = bloom_new(1024, 4)
  bloom_add(bf, "alpha")
  geis bloom_maybe_has(bf, "alpha") == 1
  bloom_free(bf)
  r4_print_h("DST_SIM_OK\\n")
  return 0
}
`,
    },
  ];
}

function combineWorkloadSource(wl) {
  let out = '';
  for (const lib of wl.libs) {
    out += fs.readFileSync(path.join(STDLIB_S4_DIR, `${lib}.runelle`), 'utf8') + '\n';
  }
  out += wl.src;
  return out;
}

function compileWorkloadForTarget(target, compilerBin, poisonEnv, combinedSrc, outObjPath) {
  const args = target === 'arm64-macho'
    ? ['--format', 'macho']
    : target === 'arm64-elf'
      ? ['--format', 'elf']
      : [];
  const r = runBounded(compilerBin, args, { input: combinedSrc, env: poisonEnv });
  assert.equal(r.status, 0, `compile ${outObjPath} (${target}) failed: ${r.stderr.toString()}`);
  fs.writeFileSync(outObjPath, r.stdout);
  if (target === 'linux-x64') validateStage4Elf64(r.stdout, 'x64');
  else if (target === 'win64-coff') validateStage4Coff(r.stdout);
  else if (target === 'arm64-macho') validateStage4MachO(r.stdout);
  else if (target === 'arm64-elf') validateStage4Elf64(r.stdout, 'arm64');
  return r.stdout;
}

function compileCObjectsForHost(workDir) {
  const rtPortObj = path.join(workDir, process.platform === 'win32' ? 'rt_portable.obj' : 'rt_portable.o');
  const rtDurObj = path.join(workDir, process.platform === 'win32' ? 'rt_durable.obj' : 'rt_durable.o');
  if (process.platform === 'win32') {
    execFileSync('cl', ['/nologo', '/std:c11', '/O2', '/W4', '/WX', '/c', RT_PORTABLE_C, `/Fo${rtPortObj}`]);
    execFileSync('cl', ['/nologo', '/std:c11', '/O2', '/W4', '/WX', '/c', RT_DURABLE_C, `/Fo${rtDurObj}`]);
  } else {
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_PORTABLE_C, '-o', rtPortObj]);
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_DURABLE_C, '-o', rtDurObj]);
    if (process.platform === 'linux' && hasCommand('clang')) {
      const clangObj = path.join(workDir, 'rt_durable_clang.o');
      execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_DURABLE_C, '-o', clangObj]);
    }
    if (process.platform === 'linux' && hasCommand('nm')) {
      const nmOut = execFileSync('nm', ['-g', '--defined-only', rtDurObj], { encoding: 'utf8' });
      const syms = nmOut.trim().split('\n').map((l) => l.trim().split(/\s+/).pop()).sort();
      assert.deepEqual(syms, EXPECTED_DURABLE_EXPORTS, `unexpected exports: ${syms.join(',')}`);
    }
  }
  return { rtPortObj, rtDurObj };
}

function linkAndRunHost(target, workDir, rtPortObj, rtDurObj, workloads, objPathFor) {
  const results = [];
  const durTmp = path.join(workDir, 'dur-tmp');
  fs.mkdirSync(durTmp, { recursive: true });
  for (const wl of workloads) {
    const obj = objPathFor(wl);
    const exe = path.join(workDir, process.platform === 'win32' ? `${wl.id}.exe` : wl.id);
    if (process.platform === 'win32') {
      execFileSync('cl', ['/nologo', rtPortObj, rtDurObj, obj, 'ws2_32.lib', 'bcrypt.lib', `/Fe${exe}`]);
    } else if (process.platform === 'linux') {
      execFileSync('cc', [rtPortObj, rtDurObj, obj, '-Wl,-z,noexecstack', '-o', exe]);
      if (hasCommand('readelf')) {
        const dyn = execFileSync('readelf', ['-d', exe], { encoding: 'utf8' });
        const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
        if (target === 'linux-x64') {
          assert.deepEqual(needed, ['libc.so.6'], `${wl.id} unexpected NEEDED libs: ${needed.join(', ')}`);
        } else {
          const unexpected = needed.filter((lib) => lib !== 'libc.so.6' && lib !== 'ld-linux-aarch64.so.1');
          assert.deepEqual(unexpected, [], `${wl.id} unexpected NEEDED libs: ${needed.join(', ')}`);
          assert.ok(needed.includes('libc.so.6'), `${wl.id} missing libc.so.6 in NEEDED: ${needed.join(', ')}`);
        }
      }
    } else {
      execFileSync('cc', [rtPortObj, rtDurObj, obj, '-o', exe]);
    }
    const r = runBounded(exe, [], { env: { ...process.env, DUR_TMP_DIR: durTmp } });
    assert.equal(r.status, wl.wantExit, `${wl.id} exit ${r.status} != ${wl.wantExit}, stderr=${r.stderr.toString()}`);
    if (wl.wantStdout !== undefined) {
      assert.equal(r.stdout.toString(), wl.wantStdout, `${wl.id} stdout mismatch`);
    }
    results.push({ id: wl.id, target, exit: r.status, pass: true });
  }
  return results;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-dur-xverify-'));
  try {
    const workloads = buildWorkloads();
    if (opts.emitBundle) {
      const targets = opts.target ? [opts.target] : VALID_TARGETS;
      fs.mkdirSync(opts.emitBundle, { recursive: true });
      const b = bootstrapStage4Compilers(path.join(workDir, 'boot'), targets);
      const manifest = { schema: 1, runtimeDurableSha256: sha256(fs.readFileSync(RT_DURABLE_C)), targets: {} };
      for (const t of targets) {
        const ext = objectExtFor(t);
        const dir = path.join(opts.emitBundle, t);
        fs.mkdirSync(dir, { recursive: true });
        manifest.targets[t] = [];
        for (const wl of workloads) {
          const objPath = path.join(dir, `${wl.id}${ext}`);
          const bytes = compileWorkloadForTarget(t, b[t], b.poisonEnv, combineWorkloadSource(wl), objPath);
          manifest.targets[t].push({ id: wl.id, file: path.join(t, `${wl.id}${ext}`), sha256: sha256(bytes), bytes: bytes.length });
        }
      }
      fs.writeFileSync(path.join(opts.emitBundle, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
      console.log(`Emitted durable bundle to ${opts.emitBundle} (${targets.length} targets, ${workloads.length} workloads)`);
      return;
    }

    if (opts.verifyBundle) {
      const manifest = JSON.parse(fs.readFileSync(path.join(opts.verifyBundle, 'manifest.json'), 'utf8'));
      const entries = manifest.targets[opts.target];
      assert.ok(Array.isArray(entries), `Bundle missing target ${opts.target}`);
      for (const e of entries) {
        const buf = fs.readFileSync(path.join(opts.verifyBundle, e.file));
        assert.equal(sha256(buf), e.sha256, `SHA mismatch for ${e.file}`);
      }
      const { rtPortObj, rtDurObj } = compileCObjectsForHost(workDir);
      const byId = new Map(entries.map((e) => [e.id, path.join(opts.verifyBundle, e.file)]));
      const results = linkAndRunHost(opts.target, workDir, rtPortObj, rtDurObj, workloads, (wl) => byId.get(wl.id));
      const report = { pass: true, target: opts.target, mode: 'verify-bundle', results };
      if (opts.outPath) fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
      console.log(opts.jsonOnly ? JSON.stringify(report) : `stage4-durable-cross-verify PASS (${opts.target}, verify-bundle, ${results.length}/${workloads.length})`);
      return;
    }

    const b = bootstrapStage4Compilers(path.join(workDir, 'boot'), [opts.target]);
    const ext = objectExtFor(opts.target);
    const objMap = new Map();
    for (const wl of workloads) {
      const objPath = path.join(workDir, `${wl.id}${ext}`);
      compileWorkloadForTarget(opts.target, b[opts.target], b.poisonEnv, combineWorkloadSource(wl), objPath);
      objMap.set(wl.id, objPath);
    }

    let results;
    if (opts.compileOnly) {
      results = workloads.map((wl) => ({ id: wl.id, target: opts.target, pass: true, mode: 'compile-only' }));
    } else {
      const { rtPortObj, rtDurObj } = compileCObjectsForHost(workDir);
      results = linkAndRunHost(opts.target, workDir, rtPortObj, rtDurObj, workloads, (wl) => objMap.get(wl.id));
    }

    const report = { pass: true, target: opts.target, mode: opts.compileOnly ? 'compile-only' : 'native', results };
    if (opts.outPath) fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
    console.log(opts.jsonOnly ? JSON.stringify(report) : `stage4-durable-cross-verify PASS (${opts.target}, ${report.mode}, ${results.length}/${workloads.length})`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
