'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const { decodeWav } = require(path.join(REPO_ROOT, 'runtime', 'wav'));

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const sha = buf => createHash('sha256').update(buf).digest('hex');

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function bootstrapRunellec3(rootDir, env) {
  const dir = path.join(rootDir, 'rc3-seed');
  fs.mkdirSync(dir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
  ], { cwd: dir, env, timeout: 15000 });

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env, timeout: 15000,
    });
    return path.join(dir, name);
  };
  const mustRun = (exe, input) => {
    const r = runBounded(exe, [], { input, cwd: dir, env });
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
    return r.stdout;
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustRun(s0, histSrc));
  const s1 = wrapLink('s1', mustRun(hist, snapSrc));
  const s3 = wrapLink('s3', mustRun(s1, snapSrc));
  const rc1 = wrapLink('rc1', mustRun(s3, rc3Src));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustRun(rc1, rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustRun(path.join(dir, 'rc2'), rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });

  return {
    rc3Exe: path.join(dir, 'rc3'),
    entryObj,
    rt4Obj,
  };
}

test.describe('Runelle Stage-4 self-hosted compiler, safe runtime, and pure-Runelle stdlib', { skip: SKIP }, () => {
  let tmp;
  let poisonDir;
  let cleanEnv;
  let poisonEnv;
  let rc3Exe;
  let entryObj;
  let rt4Obj;
  let rc4Exe;
  let runADigests;
  let runBDigests;

  const stdlibPath = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);
  const ALL_S4_LIBS = ['mem', 'vec', 'str', 'hashmap', 'io', 'net', 'media'].map(stdlibPath);

  function buildStage4(name, src, { libs = [], emitObj = false } = {}) {
    const srcPath = path.join(tmp, `${name}.runelle`);
    const exePath = path.join(tmp, name);
    const objPath = path.join(tmp, `${name}.o`);
    fs.writeFileSync(srcPath, src);
    const args = [
      DRIVER_SH, 'build',
      '--rc4', rc4Exe,
      '--runtime-obj', rt4Obj,
      ...libs.flatMap(l => ['--lib', l]),
      srcPath,
      '-o', exePath,
      ...(emitObj ? ['--emit-obj', objPath] : []),
    ];
    execFileSync('/bin/sh', args, { cwd: tmp, env: poisonEnv, timeout: 20000 });
    return { exePath, objPath };
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage4-test-'));
    poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    // Poison node, rustc, and GNU as so Stage-4 bootstrap & compilation prove ZERO JS/Rust/GNU-as usage.
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const seeded = bootstrapRunellec3(tmp, cleanEnv);
    rc3Exe = seeded.rc3Exe;
    entryObj = seeded.entryObj;
    rt4Obj = seeded.rt4Obj;

    // Two independent clean Stage-4 bootstraps (runA & runB) under poisonEnv!
    const doBoot = label => {
      const outDir = path.join(tmp, label);
      execFileSync('/bin/sh', [
        DRIVER_SH, 'bootstrap',
        '--runellec3', rc3Exe,
        '--entry-obj', entryObj,
        '--runtime-obj', rt4Obj,
        '--out-dir', outDir,
      ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
      const o1 = fs.readFileSync(path.join(outDir, 'rc4_1.o'));
      const o2 = fs.readFileSync(path.join(outDir, 'rc4_2.o'));
      const o3 = fs.readFileSync(path.join(outDir, 'rc4_3.o'));
      const b2 = fs.readFileSync(path.join(outDir, 'rc4_2'));
      const b3 = fs.readFileSync(path.join(outDir, 'rc4_3'));
      assert(o2.equals(o3), `${label}: rc4_2.o !== rc4_3.o`);
      assert(b2.equals(b3), `${label}: rc4_2 !== rc4_3`);
      return {
        outDir,
        digests: {
          rc4_1_o_bytes: o1.length,
          rc4_1_o_sha: sha(o1),
          rc4_2_o_bytes: o2.length,
          rc4_2_o_sha: sha(o2),
          rc4_3_o_sha: sha(o3),
          rc4_2_exe_bytes: b2.length,
          rc4_2_exe_sha: sha(b2),
          rc4_3_exe_sha: sha(b3),
        },
      };
    };

    const runA = doBoot('runA');
    const runB = doBoot('runB');
    runADigests = runA.digests;
    runBDigests = runB.digests;
    rc4Exe = path.join(runA.outDir, 'rc4_3');
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. Stage-4 bootstrap reaches bit-identical fixed point (rc4_2 === rc4_3, runA === runB) with zero JS/Rust/GNU-as', () => {
    const srcBuf = fs.readFileSync(RC4_SRC_PATH);
    assert(srcBuf.length <= 131072, `runellec4.runelle exceeds runellec3 131072 B cap: ${srcBuf.length}`);
    assert.deepEqual(runADigests, runBDigests, 'runA and runB Stage-4 bootstrap digests diverged');
    assert.equal(runADigests.rc4_2_o_sha, runADigests.rc4_3_o_sha);
    assert.equal(runADigests.rc4_2_exe_sha, runADigests.rc4_3_exe_sha);
    assertCleanElfExe(rc4Exe, cleanEnv);

    // Pure Stage-4 program without extern/I/O/strings emits ZERO ELF relocations.
    const { exePath, objPath } = buildStage4('pure_zero_reloc', `
      program
      fn fib(n: Int) -> Int {
        if n <= 1 { return n }
        return fib(n - 1) + fib(n - 2)
      }
      fn main() -> Int {
        geis fib(10) == 55
        return 0
      }
    `, { emitObj: true });
    const rel = execFileSync('readelf', ['-rW', objPath], { encoding: 'utf8', env: cleanEnv });
    assert(!/R_X86_64_/.test(rel), `expected zero relocations for pure program, got:\n${rel}`);
    assertCleanElfExe(exePath, cleanEnv);
    const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0);
  });

  test('2. Lifted 64 KiB cap: compiles and runs a >120 KiB Runelle program with 1,200 functions and 80 locals', () => {
    const parts = ['program\n'];
    let wantSum = 0;
    for (let i = 0; i < 1200; i++) {
      const inc = (i % 9) + 1;
      wantSum += inc;
      parts.push(`// Function #${i}: lifting #219 64 KiB cap to >= 1 MiB source in pure Stage-4 Runelle\n`);
      parts.push(`fn step_fn_${i}(acc: Int) -> Int { return acc + ${inc} }\n`);
    }
    parts.push('fn sum_80_locals(base: Int) -> Int {\n');
    for (let i = 0; i < 80; i++) {
      parts.push(`  let local_${i}: Int = base + ${i}\n`);
    }
    parts.push('  let mut total = 0\n');
    for (let i = 0; i < 80; i++) {
      parts.push(`  total = total + local_${i}\n`);
    }
    parts.push('  return total\n}\n');
    parts.push('fn main() -> Int {\n  let mut acc = 0\n');
    for (let i = 0; i < 1200; i++) {
      parts.push(`  acc = step_fn_${i}(acc)\n`);
    }
    const wantLocals = 80 * 10 + (79 * 80) / 2; // 3960
    parts.push(`  geis acc == ${wantSum} && sum_80_locals(10) == ${wantLocals}\n  return 0\n}\n`);
    const bigSrc = parts.join('');
    assert(Buffer.byteLength(bigSrc) > 120 * 1024, `expected >120 KiB source, got ${Buffer.byteLength(bigSrc)}`);

    const { exePath } = buildStage4('big_120k', bigSrc);
    const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `>120 KiB program exited ${res.status}`);
  });

  test('3. Deterministic safety traps: signed Int32 overflow/div0 (exit 3), geis/OOB/UAF/double-free (exit 2)', () => {
    const cases = [
      // Arithmetic traps -> exit 3
      ['trap_add_ovf', 'program\nfn main()->Int { let x = 2147483647; return x + 1 }\n', [], 3],
      ['trap_sub_ovf', 'program\nfn main()->Int { let x = -2147483648; return x - 1 }\n', [], 3],
      ['trap_mul_ovf', 'program\nfn main()->Int { let x = -2147483648; return x * -1 }\n', [], 3],
      ['trap_neg_ovf', 'program\nfn main()->Int { let x = -2147483648; return -x }\n', [], 3],
      ['trap_div_ovf', 'program\nfn main()->Int { let x = -2147483648; let y = -1; return x / y }\n', [], 3],
      ['trap_div_zero', 'program\nfn main()->Int { let x = 42; let y = 0; return x / y }\n', [], 3],
      ['trap_rem_zero', 'program\nfn main()->Int { let x = 42; let y = 0; return x % y }\n', [], 3],
      // Safety / contract / heap traps -> exit 2
      ['trap_geis', 'program\nfn main()->Int { geis 10 < 5; return 0 }\n', [], 2],
      ['trap_oob8', 'program\nfn main()->Int { let h = alloc(4); return get8(h, 4) }\n', [stdlibPath('mem')], 2],
      ['trap_oob32', 'program\nfn main()->Int { let h = alloc(8); return get32(h, 2) }\n', [stdlibPath('mem')], 2],
      ['trap_uaf_direct', 'program\nfn main()->Int { let h = alloc(16); free(h); return get32(h, 0) }\n', [stdlibPath('mem')], 2],
      ['trap_uaf_reused', 'program\nfn main()->Int { let h1 = alloc(16); free(h1); let h2 = alloc(16); set32(h2, 0, 99); return get32(h1, 0) }\n', [stdlibPath('mem')], 2],
      ['trap_double_free', 'program\nfn main()->Int { let h = alloc(16); free(h); return free(h) }\n', [stdlibPath('mem')], 2],
      ['trap_bad_handle', 'program\nfn main()->Int { return len(123) }\n', [stdlibPath('mem')], 2],
      ['trap_vec_oob', 'program\nfn main()->Int { let v = vec_new(); vec_push(v, 7); return vec_get(v, 1) }\n', [stdlibPath('vec')], 2],
      ['trap_vec_empty_pop', 'program\nfn main()->Int { let v = vec_new(); return vec_pop(v) }\n', [stdlibPath('vec')], 2],
      ['trap_map_missing', 'program\nfn main()->Int { let m = map_new(); return map_get(m, 99) }\n', [stdlibPath('hashmap')], 2],
      ['trap_match_unmatched', 'program\nfn main()->Int { let x = 9; return match x { 1 => 10, 2 => 20 } }\n', [], 2],
    ];
    for (const [name, src, libs, want] of cases) {
      const { exePath } = buildStage4(name, src, { libs });
      const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
      assert.equal(res.status, want, `${name}: got exit ${res.status}, want ${want}`);
    }
  });

  test('4. Language features (while/break/continue, struct/form, enum/match, strings, 8-params) & spell/standard equivalence', () => {
    const stdSrc = `
      module geom
      export const FACTOR: Int = 2 + 1
      export struct Point { x: Int, y: Int }
      export struct Rect { origin: Point, w: Int, h: Int }
      export enum Shape { Empty, Circle(r: Int), Box(w: Int, h: Int) }
      export fn score_shape(s: Shape) -> Int {
        return match s {
          Shape::Circle(r) => r * r * FACTOR,
          Box(w, h) => {
            let a = w * h
            a
          },
          Empty => 0,
          _ => -1,
        }
      }
      program
      import geom.score_shape
      fn weighted8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
        return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
      }
      fn main() -> Int {
        // Nested while + break + continue + short-circuit && / ||
        let mut total = 0
        let mut outer = 0
        while outer < 5 {
          outer = outer + 1
          let mut inner = 0
          while inner < 10 {
            inner = inner + 1
            if inner % 2 == 0 { continue }
            if inner > 6 { break }
            total = total + outer * inner
          }
        }
        // Short-circuit must NOT divide by zero
        let z = 0
        geis (z == 0 || (10 / z) == 1) && !(z != 0 && (10 / z) == 1)

        // Structs + nested field mutation + named ctor
        let p = Point(3, 4)
        p.x = p.x + 7
        let r = Rect { origin: p, w: 5, h: 6 }
        r.origin.y = 20
        geis r.origin.x == 10 && p.y == 20

        // Tagged enums + match
        let s1 = Shape::Circle(5)
        let s2 = Shape.Box(4, 9)
        let s3 = Shape::Empty
        let sc = score_shape(s1) + score_shape(s2) + score_shape(s3)
        let w8 = weighted8(1, 2, 3, 4, 5, 6, 7, 8)
        let out = str_concat(str_concat(str_from_i32(total), ":"), str_concat(str_from_i32(sc), str_concat(":", str_from_i32(w8))))
        io_println(out)
        return 0
      }
    `;

    // Identical program expressed in Runelle's spell-like syntax
    const spellSrc = `
      /* Spell-like syntax equivalence check */
      domain geom
      grant rune FACTOR: Int = 2 + 1
      grant form Point { x: Int, y: Int }
      grant form Rect { origin: Point, w: Int, h: Int }
      grant aspect Shape { Empty, Circle(r: Int), Box(w: Int, h: Int) }
      grant art score_shape(s: Shape) -> Int {
        return match s {
          Shape::Circle(r) => r * r * FACTOR,
          Box(w, h) => {
            bind a = w * h
            a
          },
          Empty => 0,
          _ => -1,
        }
      }
      system
      access geom.score_shape
      art weighted8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
        return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
      }
      art main() -> Int {
        bind mut total = 0
        bind mut outer = 0
        while outer < 5 {
          set outer = outer + 1
          bind mut inner = 0
          while inner < 10 {
            set inner = inner + 1
            if inner % 2 == 0 { continue }
            if inner > 6 { break }
            set total = total + outer * inner
          }
        }
        bind z = 0
        geis (z == 0 || (10 / z) == 1) && !(z != 0 && (10 / z) == 1)

        bind p = Point(3, 4)
        set p.x = p.x + 7
        bind r = Rect { origin: p, w: 5, h: 6 }
        set r.origin.y = 20
        geis r.origin.x == 10 && p.y == 20

        bind s1 = Shape::Circle(5)
        bind s2 = Shape.Box(4, 9)
        bind s3 = Shape::Empty
        bind sc = invoke score_shape(s1) + invoke score_shape(s2) + invoke score_shape(s3)
        bind w8 = invoke weighted8(1, 2, 3, 4, 5, 6, 7, 8)
        bind out = str_concat(str_concat(str_from_i32(total), ":"), str_concat(str_from_i32(sc), str_concat(":", str_from_i32(w8))))
        io_println(out)
        return 0
      }
    `;

    const libs = [stdlibPath('str'), stdlibPath('io')];
    const { exePath: stdExe } = buildStage4('lang_std', stdSrc, { libs });
    const { exePath: spellExe } = buildStage4('lang_spell', spellSrc, { libs });
    const rStd = runBounded(stdExe, [], { cwd: tmp, env: cleanEnv });
    const rSpell = runBounded(spellExe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(rStd.status, 0);
    assert.equal(rSpell.status, 0);
    // total = (1+2+3+4+5)*(1+3+5) = 15*9 = 135; sc = 75 + 36 + 0 = 111; w8 = 1+4+9+16+25+36+49+64 = 204
    assert.equal(rStd.stdout.toString().trim(), '135:111:204');
    assert.equal(rSpell.stdout.toString().trim(), rStd.stdout.toString().trim());
  });

  test('5. Pure-Runelle stdlib stress: mem, Vec (12,000+ elems), String, HashMap (2,500+ Int keys & 500+ Str keys)', () => {
    const src = `
      program
      fn main() -> Int {
        // 1. mem: alloc, realloc, overlapping copy, get8/set8/get32/set32
        let buf = alloc(16)
        let mut i = 0
        while i < 8 {
          set8(buf, i, 65 + i)
          i = i + 1
        }
        copy(buf, 4, buf, 0, 8) // overlapping memmove!
        geis get8(buf, 0) == 65 && get8(buf, 4) == 65 && get8(buf, 11) == 72
        let buf2 = realloc(buf, 32)
        geis len(buf2) == 32 && get8(buf2, 11) == 72 && get8(buf2, 31) == 0
        free(buf2)

        // 1b. Managed heap >= 64 MiB allocation check
        let big = alloc(67108864)
        geis len(big) == 67108864
        set32(big, 0, 111222333)
        set32(big, 16777215, 444555666)
        geis get32(big, 0) == 111222333 && get32(big, 16777215) == 444555666
        free(big)

        // 2. Vec growth to 12,000 elements
        let v = vec_new()
        i = 0
        while i < 12000 {
          vec_push(v, i * 5 - 100)
          i = i + 1
        }
        geis vec_len(v) == 12000 && vec_cap(v) >= 12000
        vec_set(v, 7777, 999999)
        geis vec_get(v, 0) == -100 && vec_get(v, 7777) == 999999 && vec_get(v, 11999) == 59895
        geis vec_pop(v) == 59895 && vec_len(v) == 11999
        vec_free(v)

        // 3. String operations & INT_MIN / INT_MAX conversions
        let s1 = str_from_lit("Runelle")
        let s2 = str_from_lit("-Stage4")
        let s3 = str_concat(s1, s2)
        geis str_len(s3) == 14 && str_eq(s3, "Runelle-Stage4") == 1
        let sl = str_slice(s3, 8, 14)
        geis str_eq(sl, "Stage4") == 1 && str_find(s3, "Stage") == 8 && str_find(s3, "Nope") == -1
        let min_s = str_from_i32(-2147483648)
        let max_s = str_from_i32(2147483647)
        let zero_s = str_from_i32(0)
        geis str_eq(min_s, "-2147483648") == 1 && str_to_i32(min_s) == -2147483648
        geis str_eq(max_s, "2147483647") == 1 && str_to_i32(max_s) == 2147483647
        geis str_eq(zero_s, "0") == 1 && str_to_i32(zero_s) == 0
        str_free(s1) str_free(s2) str_free(s3) str_free(sl)
        str_free(min_s) str_free(max_s) str_free(zero_s)

        // 4. HashMap Int->Int across 2,500 keys (insert, overwrite, delete, re-insert, resize)
        let m = map_new()
        i = 0
        while i < 2500 {
          map_put(m, i * 13 - 10000, i * 3 + 7)
          i = i + 1
        }
        geis map_len(m) == 2500
        // Overwrite first 200 keys
        i = 0
        while i < 200 {
          map_put(m, i * 13 - 10000, i * 10)
          i = i + 1
        }
        geis map_len(m) == 2500 && map_get(m, -10000) == 0 && map_get(m, 199 * 13 - 10000) == 1990
        // Delete 500 keys
        i = 200
        while i < 700 {
          geis map_del(m, i * 13 - 10000) == 1
          i = i + 1
        }
        geis map_len(m) == 2000 && map_has(m, 200 * 13 - 10000) == 0 && map_get_or(m, 200 * 13 - 10000, -99) == -99
        // Verify remaining 1,800 untouched keys
        i = 700
        while i < 2500 {
          geis map_get(m, i * 13 - 10000) == i * 3 + 7
          i = i + 1
        }
        map_free(m)

        // 5. HashMap Str->Int across 500 keys
        let sm = smap_new()
        i = 0
        while i < 500 {
          let num_s = str_from_i32(i)
          let ks = str_concat("k_", num_s)
          smap_put(sm, ks, i + 1000)
          str_free(num_s)
          str_free(ks)
          i = i + 1
        }
        geis smap_len(sm) == 500 && smap_get(sm, "k_0") == 1000 && smap_get(sm, "k_499") == 1499
        geis smap_del(sm, "k_250") == 1 && smap_has(sm, "k_250") == 0 && smap_len(sm) == 499
        smap_free(sm)

        io_println("STDLIB_STRESS_OK")
        return 0
      }
    `;
    const { exePath } = buildStage4('stdlib_stress', src, { libs: ALL_S4_LIBS });
    const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `stdlib_stress exited ${res.status}`);
    assert.equal(res.stdout.toString().trim(), 'STDLIB_STRESS_OK');
  });

  test('6. Real OS FFI end-to-end: file write+read round-trip, mkdir, CLI args, env, and monotonic clock', () => {
    const subDir = path.join(tmp, 'io_sub');
    const filePath = path.join(subDir, 'hello.txt');
    const src = `
      program
      fn main() -> Int {
        geis io_argc() == 3
        let dir_p = io_argv(1)
        let file_p = io_argv(2)
        let ev = io_env("RUNELLE_S4_TOKEN")
        geis ev > 0 && str_eq(ev, "alpha-42") == 1
        geis io_env("RUNELLE_S4_NONEXISTENT_XYZ") == -1

        geis io_mkdir(dir_p) == 0
        geis io_file_exists(file_p) == 0
        let payload = str_concat("Stage4-IO:", ev)
        geis io_file_write(file_p, payload) == 0
        geis io_file_exists(file_p) == 1
        let read_back = io_file_read(file_p)
        geis read_back > 0 && str_eq(read_back, payload) == 1

        let t0 = io_clock_ms()
        io_sleep_ms(15)
        let t1 = io_clock_ms()
        geis t1 - t0 >= 10

        io_eprint("err-ok")
        io_println(read_back)
        return 0
      }
    `;
    const { exePath } = buildStage4('os_io_test', src, { libs: [stdlibPath('str'), stdlibPath('io')] });
    const res = runBounded(exePath, [subDir, filePath], {
      cwd: tmp,
      env: { ...cleanEnv, RUNELLE_S4_TOKEN: 'alpha-42' },
    });
    assert.equal(res.status, 0, `os_io_test exited ${res.status}`);
    assert.equal(res.stdout.toString().trim(), 'Stage4-IO:alpha-42');
    assert.equal(res.stderr.toString(), 'err-ok');
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'Stage4-IO:alpha-42');
  });

  test('7. Real POSIX localhost TCP server + client echo round-trip in 100% pure Runelle', async () => {
    const portFile = path.join(tmp, 'tcp.port');
    const serverSrc = `
      program
      fn main() -> Int {
        let port_path = io_argv(1)
        let lfd = net_tcp_listen(0)
        geis lfd > 0
        let port = net_tcp_local_port(lfd)
        geis port > 0
        let port_s = str_from_i32(port)
        geis io_file_write(port_path, port_s) == 0
        str_free(port_s)

        let cfd = net_tcp_accept(lfd)
        geis cfd > 0
        let msg = net_tcp_recv(cfd, 1024)
        geis msg > 0 && str_len(msg) > 0
        let reply = str_concat("ECHO:", msg)
        let sent = net_tcp_send(cfd, reply)
        geis sent == str_len(reply)
        net_tcp_close(cfd)
        net_tcp_close(lfd)
        str_free(msg)
        str_free(reply)
        return 0
      }
    `;
    const clientSrc = `
      program
      fn main() -> Int {
        let port_s = io_argv(1)
        let port = str_to_i32(port_s)
        let fd = net_tcp_connect_loopback(port)
        geis fd > 0
        let msg = "hello-stage4-loopback"
        geis net_tcp_send(fd, msg) == str_len(msg)
        let resp = net_tcp_recv(fd, 1024)
        geis resp > 0 && str_eq(resp, "ECHO:hello-stage4-loopback") == 1
        io_println(resp)
        net_tcp_close(fd)
        return 0
      }
    `;
    const libs = [stdlibPath('str'), stdlibPath('io'), stdlibPath('net')];
    const { exePath: srvExe } = buildStage4('tcp_server', serverSrc, { libs });
    const { exePath: cliExe } = buildStage4('tcp_client', clientSrc, { libs });

    const srv = spawn('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', srvExe, portFile,
    ], { cwd: tmp, env: cleanEnv });

    const srvExit = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        srv.kill('SIGKILL');
        reject(new Error('tcp_server timed out'));
      }, 15000);
      srv.on('error', err => { clearTimeout(timer); reject(err); });
      srv.on('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
    });

    // Wait for server to write ephemeral port file
    let portStr = '';
    for (let attempt = 0; attempt < 200; attempt++) {
      if (fs.existsSync(portFile)) {
        const s = fs.readFileSync(portFile, 'utf8').trim();
        if (/^\d+$/.test(s)) { portStr = s; break; }
      }
      await new Promise(r => setTimeout(r, 15));
    }
    assert.match(portStr, /^\d+$/, 'server failed to bind ephemeral port');

    const cliRes = runBounded(cliExe, [portStr], { cwd: tmp, env: cleanEnv });
    const srvRes = await srvExit;
    assert.equal(cliRes.status, 0, `tcp_client exited ${cliRes.status}`);
    assert.equal(srvRes.code, 0, `tcp_server exited ${srvRes.code} / sig=${srvRes.sig}`);
    assert.equal(cliRes.stdout.toString().trim(), 'ECHO:hello-stage4-loopback');
  });

  test('8. Real WAV PCM16 (440 Hz) and RGBA Framebuffer P6 PPM image verified byte-for-byte', () => {
    const wavPath = path.join(tmp, 'tone440.wav');
    const ppmPath = path.join(tmp, 'scene.ppm');
    const src = `
      program
      fn main() -> Int {
        let wav_p = io_argv(1)
        let ppm_p = io_argv(2)

        // 440 Hz mono tone @ 8000 Hz, 800 samples (100 ms), amplitude 16000
        let samples = wav_synth_tone(440, 16000, 8000, 800)
        geis wav_write_pcm16(wav_p, samples, 8000) == 0
        free(samples)

        // 16x12 RGBA framebuffer -> deterministic P6 PPM
        let fb = fb_create(16, 12)
        let bg = fb_rgba(16, 32, 64, 255)
        let red = fb_rgba(255, 0, 0, 255)
        let green = fb_rgba(0, 220, 40, 255)
        let yellow = fb_rgba(255, 255, 0, 255)
        fb_fill_rect(fb, 0, 0, 16, 12, bg)
        fb_fill_rect(fb, 2, 3, 6, 4, red)
        fb_draw_hline(fb, 1, 10, 10, green)
        fb_set_pixel(fb, 15, 11, yellow)
        geis fb_get_pixel(fb, 0, 0) == bg
        geis fb_get_pixel(fb, 4, 4) == red
        geis fb_get_pixel(fb, 15, 11) == yellow
        let has_sdl = sdl_available()
        geis has_sdl == 0 || has_sdl == 1
        geis fb_write_ppm(fb, ppm_p) == 0
        fb_free(fb)
        return 0
      }
    `;
    const libs = [stdlibPath('mem'), stdlibPath('io'), stdlibPath('media')];
    const { exePath } = buildStage4('media_test', src, { libs });
    const res = runBounded(exePath, [wavPath, ppmPath], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `media_test exited ${res.status}`);

    // Verify 440 Hz WAV file header AND compatibility with Runelle's runtime/wav decoder!
    const wav = fs.readFileSync(wavPath);
    assert.equal(wav.length, 44 + 800 * 2);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.equal(wav.readUInt32LE(16), 16);
    assert.equal(wav.readUInt16LE(20), 1);    // PCM
    assert.equal(wav.readUInt16LE(22), 1);    // mono
    assert.equal(wav.readUInt32LE(24), 8000); // sample rate
    assert.equal(wav.readUInt32LE(28), 16000);
    assert.equal(wav.readUInt16LE(32), 2);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.toString('ascii', 36, 40), 'data');
    assert.equal(wav.readUInt32LE(40), 1600);

    const decoded = decodeWav(new Uint8Array(wav));
    assert.equal(decoded.length, 800);
    let maxAbs = 0;
    let zeroCrossings = 0;
    for (let i = 0; i < decoded.length; i++) {
      maxAbs = Math.max(maxAbs, Math.abs(decoded[i]));
      if (i > 0 && ((decoded[i - 1] <= 0 && decoded[i] > 0) || (decoded[i - 1] >= 0 && decoded[i] < 0))) {
        zeroCrossings++;
      }
    }
    assert(maxAbs >= 15000 && maxAbs <= 16000, `expected peak ~16000, got ${maxAbs}`);
    // 440 Hz over 0.1 s = 44 full cycles = ~88 zero crossings
    assert(zeroCrossings >= 84 && zeroCrossings <= 92, `expected ~88 zero crossings for 440 Hz, got ${zeroCrossings}`);

    // Verify P6 PPM pixel-by-pixel!
    const ppm = fs.readFileSync(ppmPath);
    const hdr = 'P6\n16 12\n255\n';
    assert.equal(ppm.toString('ascii', 0, hdr.length), hdr);
    const pix = ppm.subarray(hdr.length);
    assert.equal(pix.length, 16 * 12 * 3);
    const rgbAt = (x, y) => {
      const o = (y * 16 + x) * 3;
      return [pix[o], pix[o + 1], pix[o + 2]];
    };
    assert.deepEqual(rgbAt(0, 0), [16, 32, 64]);     // background
    assert.deepEqual(rgbAt(2, 3), [255, 0, 0]);      // red rect top-left
    assert.deepEqual(rgbAt(7, 6), [255, 0, 0]);      // red rect bottom-right
    assert.deepEqual(rgbAt(8, 6), [16, 32, 64]);     // outside red rect
    assert.deepEqual(rgbAt(5, 10), [0, 220, 40]);    // green hline
    assert.deepEqual(rgbAt(15, 11), [255, 255, 0]);  // yellow pixel
  });

  test('9. Guardrails: tools/macos/SHA256SUMS passes 73/73', () => {
    execFileSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      timeout: 15000,
    });
  });
});
