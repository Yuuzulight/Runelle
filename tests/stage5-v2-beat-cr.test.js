'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RC5_SRC = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT5_SRC = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');
const BENCH_JSON = path.join(STAGE4_DIR, 'results-stage5-bench.json');
const CROSS_FAST_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage5-cross-fast-verify.js');
const { bootstrapStage4Compilers } = require('../tools/ci/stage4-cross-verify');

const FROZEN_RT4_SHA256 = 'c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d';
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const sha = buf => createHash('sha256').update(buf).digest('hex');

const F64_DECLS = `
extern fn r4_f64_new() -> Int
extern fn r4_f64_from_i32(v: Int) -> Int
extern fn r4_f64_to_i32(h: Int) -> Int
extern fn r4_f64_get(h: Int) -> Int
extern fn r4_f64_set(h: Int, v: Int) -> Int
extern fn r4_f64_add(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_sub(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_mul(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_div(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_sqrt(dst: Int, a: Int) -> Int
extern fn r4_f64_lt(a: Int, b: Int) -> Int
extern fn r4_f64_eq(a: Int, b: Int) -> Int
extern fn r4_f64_free(h: Int) -> Int
`;

test('frozen runtime-stage4.c remains untouched', () => {
  assert.equal(sha(fs.readFileSync(RT4_SRC)), FROZEN_RT4_SHA256);
});

test('Stage-5 v2 codegen, range soundness, versioning fallback, f64 aliasing, and cross-OS parity', { skip: SKIP }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s5-v2-'));
  try {
    const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmp };
    const pdir = path.join(tmp, 'poison');
    fs.mkdirSync(pdir, { recursive: true });
    for (const t of ['node', 'rustc', 'as']) {
      fs.writeFileSync(path.join(pdir, t), `#!/bin/sh\necho FORBIDDEN:${t} >&2\nexit 99\n`, { mode: 0o755 });
    }
    const poisonEnv = { PATH: `${pdir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    const rt4Obj = path.join(tmp, 'rt4.o');
    const rt5Obj = path.join(tmp, 'rt5.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC, '-o', rt4Obj], { env: cleanEnv });
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_SRC, '-o', rt5Obj], { env: cleanEnv });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_SRC, '-o', path.join(tmp, 'rt5_clang.o')], { env: cleanEnv });

    const bs = bootstrapStage4Compilers(tmp, ['linux-x64'], cleanEnv);
    const rc4Exe = bs.rc4Exe || path.join(tmp, 'rc4', 'rc4_3');
    const rc4optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
    for (let i = 1; i <= 3; i++) {
      const prev = i === 1 ? rc4Exe : path.join(tmp, `rc4opt_${i - 1}`);
      const o = execFileSync(prev, [], { input: rc4optSrc, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
      fs.writeFileSync(path.join(tmp, `rc4opt_${i}.o`), o);
      execFileSync('cc', [rt4Obj, `rc4opt_${i}.o`, '-Wl,-z,noexecstack', '-o', `rc4opt_${i}`], { cwd: tmp, env: cleanEnv });
    }
    const rc5Src = fs.readFileSync(RC5_SRC);
    for (let i = 1; i <= 3; i++) {
      const prev = i === 1 ? path.join(tmp, 'rc4opt_3') : path.join(tmp, `rc5_${i - 1}`);
      const o = execFileSync(prev, [], { input: rc5Src, cwd: tmp, env: poisonEnv, maxBuffer: 32 << 20 });
      fs.writeFileSync(path.join(tmp, `rc5_${i}.o`), o);
      execFileSync('cc', [rt5Obj, `rc5_${i}.o`, '-Wl,-z,noexecstack', '-o', `rc5_${i}`], { cwd: tmp, env: cleanEnv });
    }
    assert(fs.readFileSync(path.join(tmp, 'rc5_2.o')).equals(fs.readFileSync(path.join(tmp, 'rc5_3.o'))));
    const rc5 = path.join(tmp, 'rc5_3');

    const runProg = (name, code, libs = [], args = []) => {
      const full = [...libs.map(l => fs.readFileSync(path.join(STDLIB_S4_DIR, `${l}.runelle`), 'utf8')), code].join('\n');
      const obj = path.join(tmp, `${name}.o`);
      const exe = path.join(tmp, name);
      fs.writeFileSync(obj, execFileSync(rc5, [], { input: full, cwd: tmp, env: poisonEnv, maxBuffer: 16 << 20 }));
      execFileSync('cc', [rt5Obj, obj, '-Wl,-z,noexecstack', '-o', exe], { env: cleanEnv });
      const r = spawnSync(exe, args, { env: cleanEnv });
      return { status: r.status, stdout: r.stdout.toString(), obj };
    };

    // 1. Range-analysis overflow trap soundness (including continue-skipped clamp, neg(INT_MIN), INT_MIN/-1, div0)
    const trapCases = [
      ['ovf_add_loop', 3, 'program\nfn f(n: Int) -> Int { let mut x = 2147483640 let mut i = 0 while i < n { x = x + 5 i = i + 1 } return x }\nfn main() -> Int { return f(10) }\n'],
      ['ovf_continue_clamp', 3, 'program\nfn f(n: Int) -> Int { let mut x = 2147483640 let mut i = 0 while i < n { i = i + 1 x = x + 10 if i < 5 { continue } x = x & 255 } return x }\nfn main() -> Int { return f(6) }\n'],
      ['ovf_neg_min', 3, 'program\nfn f(x: Int) -> Int { return 0 - x }\nfn main() -> Int { return f(-2147483648) }\n'],
      ['ovf_div_min', 3, 'program\nfn f(a: Int, b: Int) -> Int { return a / b }\nfn main() -> Int { return f(-2147483648, -1) }\n'],
      ['ovf_mod_min', 3, 'program\nfn f(a: Int, b: Int) -> Int { return a % b }\nfn main() -> Int { return f(-2147483648, -1) }\n'],
      ['ovf_div_zero', 3, 'program\nfn f(a: Int, b: Int) -> Int { return a / b }\nfn main() -> Int { return f(5, 0) }\n'],
      ['ver_neg_off_trap2', 2, 'program\nfn f(buf: Int, off: Int, n: Int) -> Int { let mut i = 0 let mut s = 0 while i < n { s = s + get8(buf, off + i) i = i + 1 } return s }\nfn main() -> Int { let b = alloc(8) return f(b, -1, 4) }\n'],
      ['ver_zero_trip_bad_h', 0, 'program\nfn f(buf: Int, n: Int) -> Int { let mut i = 0 let mut s = 0 while i < n { s = s + get8(buf, i) i = i + 1 } return s }\nfn main() -> Int { return f(0, 0) }\n'],
      ['f64_fault_order_div0_before_bad', 3, `program\n${F64_DECLS}\nfn f(h: Int, z: Int, n: Int) -> Int { let mut i = 0 while i < n { let _k = 1 / z r4_f64_set(h, 1) i = i + 1 } return 0 }\nfn main() -> Int { return f(0, 0, 2) }\n`],
      ['f64_dst_eq_b_sub', 7, `program\n${F64_DECLS}\nfn main() -> Int { let a = r4_f64_from_i32(10) let b = r4_f64_from_i32(3) let mut i = 0 while i < 1 { r4_f64_sub(b, a, b) i = i + 1 } let r = r4_f64_to_i32(b) r4_f64_free(a) r4_f64_free(b) return r }\n`],
      ['f64_freed_before_loop', 2, `program\n${F64_DECLS}\nfn main() -> Int { let a = r4_f64_from_i32(1) let b = r4_f64_from_i32(2) r4_f64_free(a) let mut i = 0 while i < 2 { r4_f64_add(a, a, b) i = i + 1 } return 0 }\n`],
      ['f64_aliased_nonfresh', 0, `program\n${F64_DECLS}\nfn g(a: Int, b: Int) -> Int { let mut i = 0 while i < 2 { r4_f64_sub(a, a, b) r4_f64_add(b, b, a) i = i + 1 } return r4_f64_to_i32(b) }\nfn main() -> Int { let x = r4_f64_from_i32(5) let r = g(x, x) r4_f64_free(x) return r }\n`],
    ];
    for (const [id, want, code] of trapCases) {
      const libs = id.startsWith('ver_') ? ['mem'] : [];
      const r = runProg(id, code, libs);
      assert.equal(r.status, want, `${id}: expected exit ${want}, got ${r.status}`);
    }

    // 2. f64_aliased_nonfresh exact result check (dst == a == b)
    const aliasRes = runProg('f64_alias_ok', `program\n${F64_DECLS}\nfn g(a: Int, b: Int) -> Int { let mut i = 0 while i < 2 { r4_f64_add(a, a, b) r4_f64_add(b, b, a) i = i + 1 } return r4_f64_to_i32(b) }\nfn main() -> Int { let x = r4_f64_from_i32(1) return g(x, x) }\n`);
    assert.equal(aliasRes.status, 16);

    // 3. Verify v2 optimizations actively fire in generated machine code (sieve, adler, f64)
    const b4 = fs.readFileSync(path.join(STAGE4_DIR, 'bench-stage4.js'), 'utf8');
    const W123 = new Function(b4.slice(b4.indexOf('const W1_RUNELLE ='), b4.indexOf('function bootstrapCompilers(')) + '\nreturn WORKLOADS;\n')();
    const b5 = fs.readFileSync(path.join(STAGE4_DIR, 'bench-stage5.js'), 'utf8');
    const W4 = new Function(b5.slice(b5.indexOf('const W4_RUNELLE ='), b5.indexOf('function round2(')) + '\nreturn W4_WORKLOAD;\n')();

    const sAsm = execFileSync('objdump', ['-d', '-M', 'intel', runProg('chk_sieve', W123[0].runelle, W123[0].libs, W123[0].args).obj], { encoding: 'utf8' });
    assert(sAsm.includes('0x1999999a'), 'sieve_arith should use zero-shift 64-bit magic /10');
    assert(sAsm.includes('0x24924925'), 'sieve_arith should use zero-shift 64-bit magic %7');

    const pfAsm = execFileSync('objdump', ['-d', '-M', 'intel', runProg('chk_pf', W123[2].runelle, W123[2].libs, W123[2].args).obj], { encoding: 'utf8' });
    assert(pfAsm.includes('cmovge'), 'packet_framer adler_checksum should emit branchless cmovge % 251');

    const f64Asm = execFileSync('objdump', ['-d', '-M', 'intel', runProg('chk_f64', W4.runelle, W4.libs, W4.args).obj], { encoding: 'utf8' });
    assert(/xmm(?:[6-9]|1[01])\b/.test(f64Asm), 'f64_dot_norm should hoist unboxed f64 locals into xmm6..xmm11');
    assert(/xmm1[2-5]\b/.test(f64Asm), 'f64_dot_norm should BB-cache non-fresh f64 handles in xmm12..xmm15');

    // 4. Cross-OS Stage-5 verifier (arm64-elf, arm64-macho, win64-coff)
    for (const tgt of ['arm64-elf', 'arm64-macho', 'win64-coff']) {
      const out = execFileSync(process.execPath, [CROSS_FAST_JS, '--target', tgt, '--compile-only', '--json'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 });
      const rep = JSON.parse(out);
      assert.equal(rep.ok, true, tgt);
    }

    // 5. 15-trial confirmation benchmark assertions
    const rep = JSON.parse(fs.readFileSync(BENCH_JSON, 'utf8'));
    assert.equal(rep.methodology.confirmation_trials, 15);
    const byId = Object.fromEntries(rep.workloads.map(w => [w.id, w]));
    assert.equal(byId.sieve_arith.parity_100_pct, true);
    assert.equal(byId.packet_framer.parity_100_pct, true);
    assert.equal(byId.hashmap_ops.parity_100_pct, true);
    assert.equal(byId.f64_dot_norm.parity_100_pct, true);
    assert(byId.sieve_arith.engines.rc5opt_3.warm_median_ms < byId.sieve_arith.engines.gcc_O2.warm_median_ms, 'sieve_arith must beat gcc -O2');
    assert(byId.sieve_arith.engines.rc5opt_3.warm_median_ms < byId.sieve_arith.engines.clang_O2.warm_median_ms, 'sieve_arith must beat clang -O2');
    assert(byId.packet_framer.engines.rc5opt_3.warm_median_ms < byId.packet_framer.engines.gcc_O2.warm_median_ms, 'packet_framer must beat gcc -O2');
    assert(byId.f64_dot_norm.rc5opt_vs_rc4opt_3.paired_median_speedup >= 3.0, 'f64_dot_norm >= 3.0x vs rc4opt_3');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
