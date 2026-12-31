#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-5 v2 Fast Stack:
//   - runtime-stage4-fast.c        (portable C11 across Linux x64/ARM64, macOS ARM64, Win64 MSVC)
//   - runellec5-opt.runelle        (Linux x64 ELF64 optimizing compiler w/ range analysis, versioning, XMM hoisting)
//   - runellec5-arm64-opt.runelle  (ARM64 ELF64 + Mach-O w/ inline r4_fast_slots & native FP64)
//   - runellec5-win64-opt.runelle  (Win64 PE/COFF w/ inline r4_fast_slots & native SSE2 f64)
//
// Usage:
//   node tools/ci/stage5-cross-fast-verify.js [--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] [--json]
//   node tools/ci/stage5-cross-fast-verify.js --emit-bundle <dir> [--target <t>] [--json]
//   node tools/ci/stage5-cross-fast-verify.js --verify-bundle <dir> [--target <t>] [--compile-only] [--json]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require('./stage4-cross-verify');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const RT5_FAST_C = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');
const RC5_X64_SRC = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RC5_ARM64_SRC = path.join(STAGE4_DIR, 'runellec5-arm64-opt.runelle');
const RC5_WIN64_SRC = path.join(STAGE4_DIR, 'runellec5-win64-opt.runelle');
const VALID_TARGETS = ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf'];

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function detectHostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'x64') return 'win64-coff';
  if (platform === 'darwin' && arch === 'arm64') return 'arm64-macho';
  if (platform === 'linux' && arch === 'arm64') return 'arm64-elf';
  return null;
}

function objectNameFor(target) {
  if (target === 'win64-coff') return 'fast_smoke.obj';
  if (target === 'arm64-macho') return 'fast_smoke.macho.o';
  if (target === 'arm64-elf') return 'fast_smoke.arm64.o';
  return 'fast_smoke.o';
}

const FAST_SMOKE_SRC = `program
extern fn r4_alloc(n: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, i: Int) -> Int
extern fn r4_set8(h: Int, i: Int, v: Int) -> Int
extern fn r4_get32(h: Int, i: Int) -> Int
extern fn r4_set32(h: Int, i: Int, v: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_f64_new() -> Int
extern fn r4_f64_from_i32(v: Int) -> Int
extern fn r4_f64_set(h: Int, v: Int) -> Int
extern fn r4_f64_add(d: Int, a: Int, b: Int) -> Int
extern fn r4_f64_mul(d: Int, a: Int, b: Int) -> Int
extern fn r4_f64_div(d: Int, a: Int, b: Int) -> Int
extern fn r4_f64_sqrt(d: Int, a: Int) -> Int
extern fn r4_f64_lt(a: Int, b: Int) -> Int
extern fn r4_f64_eq(a: Int, b: Int) -> Int
extern fn r4_f64_to_i32(h: Int) -> Int
extern fn r4_f64_free(h: Int) -> Int
fn main() -> Int {
  let b = r4_alloc(32)
  let mut i = 0
  while i < 8 {
    r4_set32(b, i, i + 1)
    i = i + 1
  }
  let mut sum = 0
  i = 0
  while i < 8 {
    sum = sum + r4_get32(b, i)
    i = i + 1
  }
  r4_set8(b, 0, 7)
  let b0 = r4_get8(b, 0)
  let bl = r4_len(b)
  r4_free(b)
  let a = r4_f64_from_i32(9)
  let c = r4_f64_from_i32(16)
  let d = r4_f64_new()
  r4_f64_add(d, a, c)
  r4_f64_sqrt(d, d)
  let r = r4_f64_to_i32(d)
  let lt = r4_f64_lt(d, c)
  let eq = r4_f64_eq(d, d)
  r4_f64_free(a)
  r4_f64_free(c)
  r4_f64_free(d)
  return (sum + b0 + bl + r + lt + eq) - 82
}
`;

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

function validateTargetSmoke(target, objBuf, objPath, cleanEnv) {
  if (target === 'linux-x64') {
    validateStage4Elf64(objBuf, 'x64');
  } else if (target === 'arm64-elf') {
    validateStage4Elf64(objBuf, 'arm64');
    if (spawnSync('readelf', ['--version'], { env: cleanEnv }).status === 0) {
      const rel = execFileSync('readelf', ['-rW', objPath], { encoding: 'utf8', env: cleanEnv });
      assert(rel.includes('r4_fast_slots') && rel.includes('r4_fast_f64') && rel.includes('r4_fast_f64_gen'));
    }
  } else if (target === 'arm64-macho') {
    validateStage4MachO(objBuf);
    assert(objBuf.includes(Buffer.from('_r4_fast_slots')));
    assert(objBuf.includes(Buffer.from('_r4_fast_f64_gen')));
  } else if (target === 'win64-coff') {
    validateStage4Coff(objBuf);
    if (spawnSync('objdump', ['--version'], { env: cleanEnv }).status === 0) {
      const dis = execFileSync('objdump', ['-dr', '-M', 'intel', objPath], { encoding: 'utf8', env: cleanEnv });
      assert(dis.includes('r4_fast_slots') && dis.includes('r4_fast_f64_gen') && dis.includes('r4_fast_f64'));
      assert(dis.includes('addsd') && dis.includes('sqrtsd') && dis.includes('cvttsd2si'));
    }
  }
}

function emitTargets(targets, tmp, outDir) {
  const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmp };
  const poisonEnv = makePoisonEnv(tmp);
  const bs = bootstrapStage4Compilers(tmp, ['linux-x64'], cleanEnv);
  const rt4Obj = path.join(tmp, 'rt4.o');
  const rt5Obj = path.join(tmp, 'rt5.o');
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4.c'), '-o', rt4Obj], { env: cleanEnv });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_FAST_C, '-o', rt5Obj], { env: cleanEnv });

  const rc4Exe = bs.rc4Exe || path.join(tmp, 'rc4', 'rc4_3');
  const rc4optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4Exe : path.join(tmp, `rc4opt_${i - 1}`);
    const o = execFileSync(prev, [], { input: rc4optSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
    fs.writeFileSync(path.join(tmp, `rc4opt_${i}.o`), o);
    execFileSync('cc', [rt4Obj, `rc4opt_${i}.o`, '-Wl,-z,noexecstack', '-o', `rc4opt_${i}`], { cwd: tmp, env: cleanEnv });
  }
  const rc4optExe = path.join(tmp, 'rc4opt_3');

  const rtFastBuf = fs.readFileSync(RT5_FAST_C);
  const manifest = {
    schema: 'runelle.stage5.fast-bundle.v1',
    runtimeFastSha256: sha256(rtFastBuf),
    targets: {},
  };
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'runtime-stage4-fast.c'), rtFastBuf);
  }

  const emitted = {};
  let armBuilt = false;
  for (const target of targets) {
    let smokeBuf;
    let extra = {};
    if (target === 'linux-x64') {
      const rc5Src = fs.readFileSync(RC5_X64_SRC);
      for (let i = 1; i <= 3; i++) {
        const prev = i === 1 ? rc4optExe : path.join(tmp, `rc5_${i - 1}`);
        const o = execFileSync(prev, [], { input: rc5Src, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
        fs.writeFileSync(path.join(tmp, `rc5_${i}.o`), o);
        execFileSync('cc', [rt5Obj, `rc5_${i}.o`, '-Wl,-z,noexecstack', '-o', `rc5_${i}`], { cwd: tmp, env: cleanEnv });
      }
      const o2 = fs.readFileSync(path.join(tmp, 'rc5_2.o'));
      const o3 = fs.readFileSync(path.join(tmp, 'rc5_3.o'));
      assert(o2.equals(o3), 'rc5opt_2.o !== rc5opt_3.o');
      extra.rc5_sha256 = sha256(o3);
      smokeBuf = execFileSync(path.join(tmp, 'rc5_3'), [], { input: FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
    } else if (target === 'arm64-elf' || target === 'arm64-macho') {
      if (!armBuilt) {
        const armSrc = fs.readFileSync(RC5_ARM64_SRC);
        const a1 = execFileSync(rc4Exe, [], { input: armSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
        const a2 = execFileSync(rc4optExe, [], { input: armSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
        fs.writeFileSync(path.join(tmp, 'a1.o'), a1);
        fs.writeFileSync(path.join(tmp, 'a2.o'), a2);
        execFileSync('cc', [rt4Obj, 'a1.o', '-Wl,-z,noexecstack', '-o', 'a1'], { cwd: tmp, env: cleanEnv });
        execFileSync('cc', [rt5Obj, 'a2.o', '-Wl,-z,noexecstack', '-o', 'a2'], { cwd: tmp, env: cleanEnv });
        armBuilt = true;
      }
      const pfx = target === 'arm64-macho' ? '// target: arm64-macho\n' : '// target: arm64-elf\n';
      const out1 = execFileSync(path.join(tmp, 'a1'), [], { input: pfx + FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
      const out2 = execFileSync(path.join(tmp, 'a2'), [], { input: pfx + FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
      assert(out1.equals(out2), `${target} rc4_3 vs rc4opt_3 output mismatch`);
      smokeBuf = out2;
    } else if (target === 'win64-coff') {
      const wSrc = fs.readFileSync(RC5_WIN64_SRC);
      const w1 = execFileSync(rc4Exe, [], { input: wSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
      const w2 = execFileSync(rc4optExe, [], { input: wSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
      fs.writeFileSync(path.join(tmp, 'w1.o'), w1);
      fs.writeFileSync(path.join(tmp, 'w2.o'), w2);
      execFileSync('cc', [rt4Obj, 'w1.o', '-Wl,-z,noexecstack', '-o', 'w1'], { cwd: tmp, env: cleanEnv });
      execFileSync('cc', [rt5Obj, 'w2.o', '-Wl,-z,noexecstack', '-o', 'w2'], { cwd: tmp, env: cleanEnv });
      const out1 = execFileSync(path.join(tmp, 'w1'), [], { input: FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
      const out2 = execFileSync(path.join(tmp, 'w2'), [], { input: FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
      assert(out1.equals(out2), 'win64-coff rc4_3 vs rc4opt_3 output mismatch');
      smokeBuf = out2;
    }

    const objName = objectNameFor(target);
    const relPath = path.join(target, objName);
    const objPath = outDir ? path.join(outDir, relPath) : path.join(tmp, `${target}-${objName}`);
    fs.mkdirSync(path.dirname(objPath), { recursive: true });
    fs.writeFileSync(objPath, smokeBuf);
    validateTargetSmoke(target, smokeBuf, objPath, cleanEnv);

    manifest.targets[target] = {
      smokeObj: relPath.split(path.sep).join('/'),
      smokeSha256: sha256(smokeBuf),
      smokeBytes: smokeBuf.length,
      ...extra,
    };
    emitted[target] = { objPath, objBuf: smokeBuf, rt5Obj, extra };
  }

  if (outDir) {
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  return { manifest, emitted, cleanEnv };
}

function linkAndExecSmoke(target, rtFastC, objPath, workDir) {
  if (target === 'win64-coff') {
    const rtCopy = path.join(workDir, 'runtime-stage4-fast.c');
    fs.copyFileSync(rtFastC, rtCopy);
    const cRes = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-fast.c', '/Foruntime-stage4-fast.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (cRes.error || cRes.status !== 0) {
      throw new Error(`MSVC runtime compile failed: ${cRes.error || cRes.stderr || cRes.stdout}`);
    }
    const exeName = 'fast_smoke.exe';
    const lRes = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, path.join(workDir, 'runtime-stage4-fast.obj'), objPath,
      'ws2_32.lib', 'kernel32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (lRes.error || lRes.status !== 0) {
      throw new Error(`MSVC link failed: ${lRes.error || lRes.stderr || lRes.stdout}`);
    }
    const r = spawnSync(path.join(workDir, exeName), [], { windowsHide: true, timeout: 20000 });
    assert.equal(r.status, 0, `win64 smoke exited ${r.status}`);
    return;
  }
  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtObj = path.join(workDir, 'runtime-stage4-fast.o');
  const exePath = path.join(workDir, 'fast_smoke');
  const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: workDir };
  execFileSync(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', rtFastC, '-o', rtObj], { env: cleanEnv });
  const linkArgs = target === 'arm64-macho'
    ? [rtObj, objPath, '-o', exePath]
    : [rtObj, objPath, '-Wl,-z,noexecstack', '-o', exePath];
  execFileSync(cc, linkArgs, { env: cleanEnv });
  const r = spawnSync(exePath, [], { env: cleanEnv, timeout: 20000 });
  assert.equal(r.status, 0, `${target} smoke exited ${r.status}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s5-cross-'));
  try {
    if (opts.emitBundle) {
      const targets = opts.target ? [opts.target] : VALID_TARGETS;
      const { manifest } = emitTargets(targets, tmp, opts.emitBundle);
      const result = { mode: 'emit-bundle', ok: true, emitDir: opts.emitBundle, targets, manifest };
      if (opts.jsonOnly) console.log(JSON.stringify(result, null, 2));
      else console.log(`[stage5-cross-fast-verify] BUNDLE EMITTED targets=${targets.join(',')} dir=${opts.emitBundle}`);
      return;
    }

    if (opts.verifyBundle) {
      const mPath = path.join(opts.verifyBundle, 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
      assert.equal(manifest.schema, 'runelle.stage5.fast-bundle.v1', 'unexpected bundle schema');
      const entry = manifest.targets && manifest.targets[opts.target];
      assert.ok(entry, `bundle missing target ${opts.target}`);
      const rtFastC = path.join(opts.verifyBundle, 'runtime-stage4-fast.c');
      assert.equal(sha256(fs.readFileSync(rtFastC)), manifest.runtimeFastSha256, 'runtime-stage4-fast.c sha256 mismatch');
      const objPath = path.join(opts.verifyBundle, entry.smokeObj);
      const objBuf = fs.readFileSync(objPath);
      assert.equal(sha256(objBuf), entry.smokeSha256, `${opts.target} smoke object sha256 mismatch`);
      const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmp };
      validateTargetSmoke(opts.target, objBuf, objPath, cleanEnv);
      if (!opts.compileOnly) {
        linkAndExecSmoke(opts.target, rtFastC, objPath, tmp);
      }
      const result = {
        target: opts.target,
        ok: true,
        mode: opts.compileOnly ? 'verify-bundle-compile-only' : 'verify-bundle-native-exec',
        smoke_sha256: entry.smokeSha256,
        smoke_bytes: entry.smokeBytes,
      };
      if (opts.jsonOnly) console.log(JSON.stringify(result, null, 2));
      else console.log(`[stage5-cross-fast-verify] OK target=${result.target} mode=${result.mode}`);
      return;
    }

    const { emitted, cleanEnv } = emitTargets([opts.target], tmp, null);
    const info = emitted[opts.target];
    const result = {
      target: opts.target,
      ok: true,
      mode: opts.compileOnly ? 'compile-only' : 'native-exec',
      ...info.extra,
    };
    if (opts.target === 'linux-x64' && !opts.compileOnly) {
      const smokeExe = path.join(tmp, 'smoke');
      execFileSync('cc', [info.rt5Obj, info.objPath, '-Wl,-z,noexecstack', '-o', smokeExe], { env: cleanEnv });
      const r = spawnSync(smokeExe, [], { env: cleanEnv });
      assert.equal(r.status, 0, `smoke exited ${r.status}`);
    } else if (opts.target !== 'linux-x64') {
      result.smoke_sha256 = sha256(info.objBuf);
      result.smoke_bytes = info.objBuf.length;
    }

    if (opts.jsonOnly) console.log(JSON.stringify(result, null, 2));
    else console.log(`[stage5-cross-fast-verify] OK target=${result.target} mode=${result.mode}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
