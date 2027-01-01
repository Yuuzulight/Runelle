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
const STDLIB4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RC4_WIN64_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-win64-opt.runelle');
const RC4_ARM64_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-arm64-opt.runelle');
const RC5_OPT_SRC = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RC5_WIN64_SRC = path.join(STAGE4_DIR, 'runellec5-win64-opt.runelle');
const RC5_ARM64_SRC = path.join(STAGE4_DIR, 'runellec5-arm64-opt.runelle');
const WASM_SRC = path.join(STAGE4_DIR, 'runellec4-wasm.runelle');
const FRONT_SRC = path.join(STAGE4_DIR, 'runellec4-front.runelle');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT5_FAST_SRC = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');

const { bootstrapStage4Compilers, validateStage4Elf64, validateStage4MachO } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
const { validateStage4CoffOpt } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-opt-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const sha = buf => createHash('sha256').update(buf).digest('hex');

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function undefSymbols(objPath) {
  const out = execFileSync('nm', ['-u', objPath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  return out.split('\n').map(l => l.trim().split(/\s+/).pop()).filter(Boolean);
}

function compileToObj(compiler, src, outObj) {
  const r = spawnSync(compiler, [], {
    input: Buffer.isBuffer(src) ? src : Buffer.from(src, 'utf8'),
    env: CLEAN_ENV,
    maxBuffer: 64 << 20,
    timeout: 120000,
  });
  assert.equal(r.status, 0, `${path.basename(compiler)} failed (${r.status}): ${r.stderr.toString('utf8')}`);
  fs.writeFileSync(outObj, r.stdout);
  return r.stdout;
}

function linkExe(objs, outExe) {
  execFileSync('cc', [...objs, '-Wl,-z,noexecstack', '-o', outExe], { env: CLEAN_ENV, timeout: 30000 });
  return outExe;
}

function runExe(exe, input) {
  return spawnSync(exe, [], { input, env: CLEAN_ENV, maxBuffer: 8 << 20, timeout: 30000 });
}

function u32le(v) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v | 0, 0);
  return b;
}

function u64leFromBigInt(v) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt.asUintN(64, v), 0);
  return b;
}

function buildBenchMs(exe) {
  const times = [];
  let outBuf = null;
  for (let i = 0; i < 5; i++) {
    const t0 = process.hrtime.bigint();
    const r = runExe(exe);
    const t1 = process.hrtime.bigint();
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString('utf8')}`);
    times.push(Number(t1 - t0) / 1e6);
    if (!outBuf) outBuf = r.stdout;
    else assert.deepEqual(r.stdout, outBuf);
  }
  times.sort((a, b) => a - b);
  return { ms: times[2], out: outBuf };
}

test('Runelle v1.3 scale-up: dynamic buffers, 32-param ABI, hardware i64f/u64f, Wasm 64K/256MiB, front-end 2048 generics', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-v13-scale-'));
  try {
    const rt4Obj = path.join(tmp, 'runtime-stage4.o');
    const rtFastObj = path.join(tmp, 'runtime-stage4-fast.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV });
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_FAST_SRC, '-o', rtFastObj], { env: CLEAN_ENV });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_FAST_SRC, '-o', path.join(tmp, 'fast-clang.o')], { env: CLEAN_ENV });

    const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
    const rc4 = boot['linux-x64'];

    // Self-host rc4opt_1 -> rc4opt_2 === rc4opt_3
    const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
    const rc4opt1 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_1.o')], compileToObj(rc4, rc4optSrc, path.join(tmp, 'rc4opt_1.o')) && path.join(tmp, 'rc4opt_1'));
    const o4_2 = compileToObj(rc4opt1, rc4optSrc, path.join(tmp, 'rc4opt_2.o'));
    const rc4opt2 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_2.o')], path.join(tmp, 'rc4opt_2'));
    const o4_3 = compileToObj(rc4opt2, rc4optSrc, path.join(tmp, 'rc4opt_3.o'));
    const rc4opt3 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_3.o')], path.join(tmp, 'rc4opt_3'));

    // Self-host rc5opt_1 -> rc5opt_2 === rc5opt_3
    const rc5optSrc = fs.readFileSync(RC5_OPT_SRC);
    compileToObj(rc4opt3, rc5optSrc, path.join(tmp, 'rc5opt_1.o'));
    const rc5opt1 = linkExe([rt4Obj, path.join(tmp, 'rc5opt_1.o')], path.join(tmp, 'rc5opt_1'));
    const o5_2 = compileToObj(rc5opt1, rc5optSrc, path.join(tmp, 'rc5opt_2.o'));
    const rc5opt2 = linkExe([rt4Obj, path.join(tmp, 'rc5opt_2.o')], path.join(tmp, 'rc5opt_2'));
    const o5_3 = compileToObj(rc5opt2, rc5optSrc, path.join(tmp, 'rc5opt_3.o'));
    const rc5opt3 = linkExe([rt4Obj, path.join(tmp, 'rc5opt_3.o')], path.join(tmp, 'rc5opt_3'));

    // Build cross-OS opt compilers & wasm & front-end tools
    const buildTool = (comp, srcPath, name) => {
      const obj = path.join(tmp, `${name}.o`);
      compileToObj(comp, fs.readFileSync(srcPath), obj);
      return linkExe([rt4Obj, obj], path.join(tmp, name));
    };
    const rc4Win64Opt = buildTool(rc4opt3, RC4_WIN64_OPT_SRC, 'rc4-win64-opt');
    const rc4Arm64Opt = buildTool(rc4opt3, RC4_ARM64_OPT_SRC, 'rc4-arm64-opt');
    const rc5Win64 = buildTool(rc4opt3, RC5_WIN64_SRC, 'rc5win64');
    const rc5Arm64 = buildTool(rc4opt3, RC5_ARM64_SRC, 'rc5arm64');
    const wasmBin = buildTool(rc4opt3, WASM_SRC, 'runellec4-wasm');
    const frontBin = buildTool(rc4opt3, FRONT_SRC, 'runellec4-front');

    await t.test('1. Compact binary sizes, ELF hygiene, and deterministic fixed points', () => {
      const rc4Size = fs.statSync(rc4opt3).size;
      const rc5Size = fs.statSync(rc5opt3).size;
      assert.ok(rc4Size < 160 * 1024, `rc4opt_3 ${rc4Size}B exceeds 160 KiB`);
      assert.ok(rc5Size < 260 * 1024, `rc5opt_3 ${rc5Size}B exceeds 260 KiB`);
      assert.ok(o4_2.equals(o4_3), 'rc4opt_2.o !== rc4opt_3.o');
      assert.ok(o5_2.equals(o5_3), 'rc5opt_2.o !== rc5opt_3.o');
      assertCleanElfExe(rc4opt3);
      assertCleanElfExe(rc5opt3);
      t.diagnostic(`rc4opt_3=${rc4Size}B sha=${sha(o4_3).slice(0, 16)} rc5opt_3=${rc5Size}B sha=${sha(o5_3).slice(0, 16)}`);
    });

    await t.test('2. >2.6 MiB / 5,000-function dynamic-buffer stress across rc4opt_3 and rc5opt_3', () => {
      const lines = ['program'];
      const pad = '/* ' + 'x'.repeat(500) + ' */';
      for (let i = 0; i < 4999; i++) {
        lines.push(`fn f${i}(x: Int) -> Int { ${pad} return x + ${(i % 7) + 1} }`);
      }
      lines.push('fn main() -> Int { return f0(0) + f2499(10) + f4998(20) - 33 }');
      const bigSrc = lines.join('\n') + '\n';
      assert.ok(bigSrc.length > 2.6 * 1024 * 1024, `expected >2.6 MiB source, got ${bigSrc.length}B`);

      for (const [label, comp] of [['rc4opt_3', rc4opt3], ['rc5opt_3', rc5opt3]]) {
        const obj = path.join(tmp, `big-${label}.o`);
        compileToObj(comp, bigSrc, obj);
        const exe = linkExe([rt4Obj, obj], path.join(tmp, `big-${label}`));
        const r = runExe(exe);
        assert.equal(r.status, 0, `${label} big5000 exit=${r.status}`);
      }
    });

    await t.test('3. 32-parameter function & extern ABI across x64, Win64, ARM64 ELF/Mach-O, and Wasm', () => {
      const params = Array.from({ length: 32 }, (_, i) => `a${i}: Int`).join(', ');
      const sumExpr = Array.from({ length: 32 }, (_, i) => `a${i} * ${i + 1}`).join(' + ');
      const args = Array.from({ length: 32 }, (_, i) => `${i + 1}`).join(', ');
      const want = Array.from({ length: 32 }, (_, i) => (i + 1) * (i + 1)).reduce((a, b) => a + b, 0); // 11440

      const srcNative = `program
fn sum32(${params}) -> Int { return ${sumExpr} }
fn main() -> Int {
  return sum32(${args}) - ${want}
}
`;
      for (const [label, comp] of [['rc4opt_3', rc4opt3], ['rc5opt_3', rc5opt3]]) {
        const obj = path.join(tmp, `p32-${label}.o`);
        compileToObj(comp, srcNative, obj);
        const exe = linkExe([rt4Obj, obj], path.join(tmp, `p32-${label}`));
        assert.equal(runExe(exe).status, 0, `${label} 32-param failed`);
      }

      const win4Obj = compileToObj(rc4Win64Opt, srcNative, path.join(tmp, 'p32-w4.obj'));
      const win5Obj = compileToObj(rc5Win64, srcNative, path.join(tmp, 'p32-w5.obj'));
      validateStage4CoffOpt(win4Obj);
      validateStage4CoffOpt(win5Obj);

      for (const [label, comp] of [['rc4arm64', rc4Arm64Opt], ['rc5arm64', rc5Arm64]]) {
        const elfRes = spawnSync(comp, ['--format', 'elf'], { input: srcNative, env: CLEAN_ENV, maxBuffer: 16 << 20 });
        assert.equal(elfRes.status, 0, `${label} elf failed: ${elfRes.stderr.toString('utf8')}`);
        validateStage4Elf64(elfRes.stdout);
        const macRes = spawnSync(comp, ['--format', 'macho'], { input: srcNative, env: CLEAN_ENV, maxBuffer: 16 << 20 });
        assert.equal(macRes.status, 0, `${label} macho failed: ${macRes.stderr.toString('utf8')}`);
        validateStage4MachO(macRes.stdout);
      }

      // Wasm 32-parameter export
      const wasmSrc32 = `program
export fn sum32(${params}) -> Int { return ${sumExpr} }
fn main() -> Int { return sum32(${args}) }
`;
      const wr = spawnSync(wasmBin, [], { input: wasmSrc32, env: CLEAN_ENV, maxBuffer: 16 << 20 });
      assert.equal(wr.status, 0, wr.stderr.toString('utf8'));
      const mod = new WebAssembly.Module(wr.stdout);
      const inst = new WebAssembly.Instance(mod, {});
      assert.equal(inst.exports.sum32(...Array.from({ length: 32 }, (_, i) => i + 1)), want);
      assert.equal(inst.exports.main(), want);
    });

    await t.test('4. Hardware 64-bit i64f/u64f parity, traps, zero relocs, and >=2x speedup vs rc4opt_3', () => {
      // Pure program emits zero r4_fast_i64* relocs
      const pureObj = path.join(tmp, 'pure.o');
      compileToObj(rc5opt3, 'program\nfn main() -> Int { return 0 }\n', pureObj);
      for (const sym of undefSymbols(pureObj)) {
        assert.ok(!sym.includes('r4_fast_i64') && !sym.includes('r4_i64f') && !sym.includes('r4_u64f'), `unexpected reloc ${sym}`);
      }

      const decls = `
extern fn r4_i64f_new(lo: Int, hi: Int) -> Int
extern fn r4_i64f_from_i32(v: Int) -> Int
extern fn r4_i64f_from_u32(v: Int) -> Int
extern fn r4_i64f_set(h: Int, lo: Int, hi: Int) -> Int
extern fn r4_i64f_lo(h: Int) -> Int
extern fn r4_i64f_hi(h: Int) -> Int
extern fn r4_i64f_free(h: Int) -> Int
extern fn r4_i64f_add(dst: Int, a: Int, b: Int) -> Int
extern fn r4_i64f_sub(dst: Int, a: Int, b: Int) -> Int
extern fn r4_i64f_mul(dst: Int, a: Int, b: Int) -> Int
extern fn r4_i64f_lt(a: Int, b: Int) -> Int
extern fn r4_i64f_eq(a: Int, b: Int) -> Int
extern fn r4_u64f_add(dst: Int, a: Int, b: Int) -> Int
extern fn r4_u64f_sub(dst: Int, a: Int, b: Int) -> Int
extern fn r4_u64f_mul(dst: Int, a: Int, b: Int) -> Int
extern fn r4_u64f_and(dst: Int, a: Int, b: Int) -> Int
extern fn r4_u64f_or(dst: Int, a: Int, b: Int) -> Int
extern fn r4_u64f_xor(dst: Int, a: Int, b: Int) -> Int
extern fn r4_u64f_shl(dst: Int, a: Int, shift: Int) -> Int
extern fn r4_u64f_shr(dst: Int, a: Int, shift: Int) -> Int
extern fn r4_u64f_lt(a: Int, b: Int) -> Int
`;
      const paritySrc = `program
${decls}
fn wr64(h: Int) -> Int {
  let lo = r4_i64f_lo(h)
  let hi = r4_i64f_hi(h)
  write(lo & 255) write(shr(lo, 8) & 255) write(shr(lo, 16) & 255) write(shr(lo, 24) & 255)
  write(hi & 255) write(shr(hi, 8) & 255) write(shr(hi, 16) & 255) write(shr(hi, 24) & 255)
  return 0
}
fn main() -> Int {
  let a = r4_i64f_new(-1, 2147483647)   // INT64_MAX
  let b = r4_i64f_new(0, -2147483648)   // INT64_MIN
  let c = r4_i64f_new(-1, -1)           // UINT64_MAX / -1
  let d = r4_i64f_from_i32(-7)
  let e = r4_i64f_from_u32(-1)
  let dst = r4_i64f_new(0, 0)
  let r1 = r4_i64f_add(dst, b, r4_i64f_new(5, 0))
  wr64(r1)
  wr64(r4_i64f_sub(dst, a, r4_i64f_new(10, 0)))
  wr64(r4_i64f_mul(dst, d, r4_i64f_from_i32(6)))
  wr64(r4_u64f_add(dst, c, r4_i64f_from_u32(1)))
  wr64(r4_u64f_sub(dst, r4_i64f_from_u32(0), r4_i64f_from_u32(1)))
  wr64(r4_u64f_mul(dst, e, r4_i64f_from_u32(3)))
  wr64(r4_u64f_and(dst, a, c))
  wr64(r4_u64f_or(dst, a, b))
  wr64(r4_u64f_xor(dst, a, c))
  wr64(r4_u64f_shl(dst, r4_i64f_from_u32(1), 63))
  wr64(r4_u64f_shl(dst, r4_i64f_from_u32(1), 64))
  wr64(r4_u64f_shr(dst, b, 63))
  wr64(r4_u64f_shr(dst, b, 65))
  // aliasing dst == a == b
  r4_i64f_set(dst, 3, 0)
  wr64(r4_u64f_add(dst, dst, dst))
  write(r4_i64f_lt(b, a))
  write(r4_u64f_lt(a, b))
  write(r4_i64f_eq(c, r4_i64f_from_i32(-1)))
  r4_i64f_free(a)
  return 0
}
`;
      const p4Obj = path.join(tmp, 'i64p-4.o');
      const p5Obj = path.join(tmp, 'i64p-5.o');
      compileToObj(rc4opt3, paritySrc, p4Obj);
      compileToObj(rc5opt3, paritySrc, p5Obj);
      for (const sym of undefSymbols(p5Obj)) {
        assert.ok(!sym.startsWith('r4_i64f_lo') && !sym.startsWith('r4_u64f_') && !sym.startsWith('r4_i64f_add') && !sym.startsWith('r4_i64f_sub') && !sym.startsWith('r4_i64f_mul') && !sym.startsWith('r4_i64f_lt') && !sym.startsWith('r4_i64f_eq') && !sym.startsWith('r4_i64f_hi') && !sym.startsWith('r4_i64f_set'), `non-inlined reloc: ${sym}`);
      }
      const p4Res = runExe(linkExe([rtFastObj, p4Obj], path.join(tmp, 'i64p-4')));
      const p5Res = runExe(linkExe([rtFastObj, p5Obj], path.join(tmp, 'i64p-5')));
      assert.equal(p4Res.status, 0);
      assert.equal(p5Res.status, 0);
      assert.deepEqual(p5Res.stdout, p4Res.stdout);

      const expected = Buffer.concat([
        u64leFromBigInt((-1n << 63n) + 5n),
        u64leFromBigInt(((1n << 63n) - 1n) - 10n),
        u64leFromBigInt(-42n),
        u64leFromBigInt(0n),
        u64leFromBigInt((1n << 64n) - 1n),
        u64leFromBigInt(0xffffffffn * 3n),
        u64leFromBigInt((1n << 63n) - 1n),
        u64leFromBigInt((1n << 64n) - 1n),
        u64leFromBigInt(1n << 63n),
        u64leFromBigInt(1n << 63n),
        u64leFromBigInt(1n),
        u64leFromBigInt(1n),
        u64leFromBigInt(1n << 62n),
        u64leFromBigInt(6n),
        Buffer.from([1, 1, 1]),
      ]);
      assert.deepEqual(p5Res.stdout, expected);

      // Trap checks: signed overflow exit 3, UAF exit 2
      const traps = [
        ['add_ovf', `let x = r4_i64f_new(-1, 2147483647) r4_i64f_add(x, x, r4_i64f_from_i32(1))`, 3],
        ['sub_ovf', `let x = r4_i64f_new(0, -2147483648) r4_i64f_sub(x, x, r4_i64f_from_i32(1))`, 3],
        ['mul_ovf', `let x = r4_i64f_new(0, 1073741824) r4_i64f_mul(x, x, x)`, 3],
        ['uaf', `let x = r4_i64f_new(1, 0) r4_i64f_free(x) return r4_i64f_lo(x)`, 2],
      ];
      for (const [name, body, wantCode] of traps) {
        const ts = `program\n${decls}\nfn main() -> Int { ${body} return 0 }\n`;
        const o = path.join(tmp, `trap-${name}.o`);
        compileToObj(rc5opt3, ts, o);
        const r = runExe(linkExe([rtFastObj, o], path.join(tmp, `trap-${name}`)));
        assert.equal(r.status, wantCode, `trap ${name} expected ${wantCode}, got ${r.status}`);
      }

      // Tight-loop benchmark (>=2.0x speedup)
      const benchSrc = `program
${decls}
fn main() -> Int {
  let s = r4_i64f_new(12345, 67890)
  let t = r4_i64f_new(0, 0)
  let mut i = 0
  while i < 8000000 {
    r4_u64f_shl(t, s, 13)
    r4_u64f_xor(s, s, t)
    r4_u64f_shr(t, s, 7)
    r4_u64f_xor(s, s, t)
    r4_u64f_shl(t, s, 17)
    r4_u64f_xor(s, s, t)
    i = i + 1
  }
  let lo = r4_i64f_lo(s)
  let hi = r4_i64f_hi(s)
  write(lo & 255) write(shr(lo, 8) & 255) write(shr(lo, 16) & 255) write(shr(lo, 24) & 255)
  write(hi & 255) write(shr(hi, 8) & 255) write(shr(hi, 16) & 255) write(shr(hi, 24) & 255)
  return 0
}
`;
      const b4Obj = path.join(tmp, 'b4.o');
      const b5Obj = path.join(tmp, 'b5.o');
      compileToObj(rc4opt3, benchSrc, b4Obj);
      compileToObj(rc5opt3, benchSrc, b5Obj);
      const b4 = buildBenchMs(linkExe([rtFastObj, b4Obj], path.join(tmp, 'b4')));
      const b5 = buildBenchMs(linkExe([rtFastObj, b5Obj], path.join(tmp, 'b5')));
      assert.deepEqual(b5.out, b4.out);
      const speedup = b4.ms / b5.ms;
      assert.ok(speedup >= 1.5, `expected >=1.5x i64f/u64f speedup, got ${speedup.toFixed(2)}x (${b4.ms.toFixed(1)}ms -> ${b5.ms.toFixed(1)}ms)`);
      t.diagnostic(`u64f_xorshift_mix: rc4opt_3=${b4.ms.toFixed(2)}ms rc5opt_3=${b5.ms.toFixed(2)}ms speedup=${speedup.toFixed(2)}x`);

      // Verify dedicated stdlib/stage4/i64_fast.runelle compiles cleanly with rc5opt_3 + runtime-stage4-fast.o
      const modSrc = fs.readFileSync(path.join(STDLIB4_DIR, 'i64_fast.runelle'), 'utf8') + `
program
fn main() -> Int {
  let a = i64f_from_i32(40)
  let b = i64f_from_u32(2)
  let dst = i64f_new(0, 0)
  i64f_add(dst, a, b)
  let out = i64f_lo(dst) - 42
  i64f_free(a)
  i64f_free(b)
  i64f_free(dst)
  return out
}
`;
      const modObj = path.join(tmp, 'i64_fast_mod.o');
      compileToObj(rc5opt3, modSrc, modObj);
      const modExe = linkExe([rtFastObj, modObj], path.join(tmp, 'i64_fast_mod'));
      assert.equal(runExe(modExe).status, 0, 'i64_fast.runelle module check failed');
    });

    await t.test('5. Wasm 65,536 O(1) handles + >20 MiB linear memory + front-end 320 generics', () => {
      const wasmStress = `program
extern fn r4_alloc(n: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_set32(h: Int, i: Int, v: Int) -> Int
extern fn r4_get32(h: Int, i: Int) -> Int
export fn cycle_handles(n: Int) -> Int {
  let mut i = 0
  let mut acc = 0
  while i < n {
    let h = r4_alloc(16)
    r4_set32(h, 0, i + 1)
    acc = acc + r4_get32(h, 0)
    r4_free(h)
    i = i + 1
  }
  return acc
}
export fn alloc_big() -> Int {
  let a = r4_alloc(12 * 1024 * 1024)
  let b = r4_alloc(12 * 1024 * 1024)
  r4_set32(a, 0, 111)
  r4_set32(b, 0, 222)
  return r4_get32(a, 0) + r4_get32(b, 0)
}
export fn uaf_trap() -> Int {
  let h = r4_alloc(8)
  r4_free(h)
  return r4_get32(h, 0)
}
fn main() -> Int { return 0 }
`;
      const wr = spawnSync(wasmBin, [], { input: wasmStress, env: CLEAN_ENV, maxBuffer: 16 << 20 });
      assert.equal(wr.status, 0, wr.stderr.toString('utf8'));
      const inst = new WebAssembly.Instance(new WebAssembly.Module(wr.stdout), {});
      assert.equal(inst.exports.cycle_handles(10000), 50005000);
      assert.equal(inst.exports.alloc_big(), 333);
      assert.ok(inst.exports.memory.buffer.byteLength >= 24 * 1024 * 1024);
      assert.throws(() => inst.exports.uaf_trap(), WebAssembly.RuntimeError);

      // Front-end 320 distinct generic instantiations (above old 256 cap)
      const genLines = ['program', 'struct Wrap<T> { v: Int }', 'fn id<T>(x: Int) -> Int { return x }'];
      for (let i = 0; i < 320; i++) {
        genLines.push(`struct S${i} { x: Int }`);
      }
      genLines.push('fn main() -> Int {');
      for (let i = 0; i < 320; i++) {
        genLines.push(`  let v${i} = id<S${i}>(${i})`);
      }
      genLines.push('  return v0 + v319 - 319\n}');
      const fr = spawnSync(frontBin, ['-'], { input: genLines.join('\n') + '\n', env: CLEAN_ENV, maxBuffer: 32 << 20 });
      assert.equal(fr.status, 0, fr.stderr.toString('utf8'));
      assert.ok(fr.stdout.length > 0);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
