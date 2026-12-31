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
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT5_FAST_C = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');
const RC5_X64_SRC = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RC5_ARM64_SRC = path.join(STAGE4_DIR, 'runellec5-arm64-opt.runelle');
const RC5_WIN64_SRC = path.join(STAGE4_DIR, 'runellec5-win64-opt.runelle');
const VALID_TARGETS = ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf'];

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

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
  let target = 'linux-x64';
  let compileOnly = false;
  let jsonOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') target = argv[++i];
    else if (a === '--compile-only') compileOnly = true;
    else if (a === '--json') jsonOnly = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!VALID_TARGETS.includes(target)) {
    throw new Error(`Unsupported target: ${target}`);
  }
  return { target, compileOnly, jsonOnly };
}

function makePoisonEnv(dir) {
  const pdir = path.join(dir, 'poison');
  fs.mkdirSync(pdir, { recursive: true });
  for (const t of ['node', 'rustc', 'as']) {
    fs.writeFileSync(path.join(pdir, t), `#!/bin/sh\necho FORBIDDEN:${t} >&2\nexit 99\n`, { mode: 0o755 });
  }
  return { PATH: `${pdir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: dir };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s5-cross-'));
  try {
    const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmp };
    const poisonEnv = makePoisonEnv(tmp);
    const bs = bootstrapStage4Compilers(tmp, ['linux-x64'], cleanEnv);
    const rt4Obj = path.join(tmp, 'rt4.o');
    const rt5Obj = path.join(tmp, 'rt5.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4.c'), '-o', rt4Obj], { env: cleanEnv });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_FAST_C, '-o', rt5Obj], { env: cleanEnv });

    const rc4Exe = bs.rc4Exe || path.join(tmp, 'rc4', 'rc4_3');
    // Build rc4opt_3 as cross-check compiler
    const rc4optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
    for (let i = 1; i <= 3; i++) {
      const prev = i === 1 ? rc4Exe : path.join(tmp, `rc4opt_${i - 1}`);
      const o = execFileSync(prev, [], { input: rc4optSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
      fs.writeFileSync(path.join(tmp, `rc4opt_${i}.o`), o);
      execFileSync('cc', [rt4Obj, `rc4opt_${i}.o`, '-Wl,-z,noexecstack', '-o', `rc4opt_${i}`], { cwd: tmp, env: cleanEnv });
    }
    const rc4optExe = path.join(tmp, 'rc4opt_3');

    const result = { target: opts.target, ok: true, mode: opts.compileOnly ? 'compile-only' : 'native-exec' };
    if (opts.target === 'linux-x64') {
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
      result.rc5_sha256 = sha256(o3);
      const smokeBuf = execFileSync(path.join(tmp, 'rc5_3'), [], { input: FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
      const smokeObj = path.join(tmp, 'smoke.o');
      fs.writeFileSync(smokeObj, smokeBuf);
      validateStage4Elf64(smokeBuf, 'x64');
      if (!opts.compileOnly) {
        const smokeExe = path.join(tmp, 'smoke');
        execFileSync('cc', [rt5Obj, smokeObj, '-Wl,-z,noexecstack', '-o', smokeExe], { env: cleanEnv });
        const r = spawnSync(smokeExe, [], { env: cleanEnv });
        assert.equal(r.status, 0, `smoke exited ${r.status}`);
      }
    } else if (opts.target === 'arm64-elf' || opts.target === 'arm64-macho') {
      const armSrc = fs.readFileSync(RC5_ARM64_SRC);
      const a1 = execFileSync(rc4Exe, [], { input: armSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
      const a2 = execFileSync(rc4optExe, [], { input: armSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
      fs.writeFileSync(path.join(tmp, 'a1.o'), a1);
      fs.writeFileSync(path.join(tmp, 'a2.o'), a2);
      execFileSync('cc', [rt4Obj, 'a1.o', '-Wl,-z,noexecstack', '-o', 'a1'], { cwd: tmp, env: cleanEnv });
      execFileSync('cc', [rt5Obj, 'a2.o', '-Wl,-z,noexecstack', '-o', 'a2'], { cwd: tmp, env: cleanEnv });
      const pfx = opts.target === 'arm64-macho' ? '// target: arm64-macho\n' : '// target: arm64-elf\n';
      const out1 = execFileSync(path.join(tmp, 'a1'), [], { input: pfx + FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
      const out2 = execFileSync(path.join(tmp, 'a2'), [], { input: pfx + FAST_SMOKE_SRC, cwd: tmp, env: poisonEnv });
      assert(out1.equals(out2), `${opts.target} rc4_3 vs rc4opt_3 output mismatch`);
      const outPath = path.join(tmp, 'smoke_arm64.o');
      fs.writeFileSync(outPath, out2);
      if (opts.target === 'arm64-elf') {
        validateStage4Elf64(out2, 'arm64');
        const rel = execFileSync('readelf', ['-rW', outPath], { encoding: 'utf8', env: cleanEnv });
        assert(rel.includes('r4_fast_slots') && rel.includes('r4_fast_f64') && rel.includes('r4_fast_f64_gen'));
      } else {
        validateStage4MachO(out2);
        assert(out2.includes(Buffer.from('_r4_fast_slots')));
        assert(out2.includes(Buffer.from('_r4_fast_f64_gen')));
      }
      result.smoke_sha256 = sha256(out2);
      result.smoke_bytes = out2.length;
    } else if (opts.target === 'win64-coff') {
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
      const outPath = path.join(tmp, 'smoke_win64.obj');
      fs.writeFileSync(outPath, out2);
      validateStage4Coff(out2);
      const dis = execFileSync('objdump', ['-dr', '-M', 'intel', outPath], { encoding: 'utf8', env: cleanEnv });
      assert(dis.includes('r4_fast_slots') && dis.includes('r4_fast_f64_gen') && dis.includes('r4_fast_f64'));
      assert(dis.includes('addsd') && dis.includes('sqrtsd') && dis.includes('cvttsd2si'));
      result.smoke_sha256 = sha256(out2);
      result.smoke_bytes = out2.length;
    }

    if (opts.jsonOnly) console.log(JSON.stringify(result, null, 2));
    else console.log(`[stage5-cross-fast-verify] OK target=${result.target} mode=${result.mode}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
