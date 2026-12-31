'use strict';

// End-to-end verification suite for Runelle Stage-4 Native DWARF v4 Compiler
// (bootstrap/linux/x64/stage4/runellec4-dwarf.runelle).
//
// Zero mocks: bootstraps rc4_3 and compiles runellec4-dwarf.runelle strictly
// under poisoned PATH (node/rustc/as blocked), then verifies every emitted .o
// and linked executable directly with real host readelf, objdump, addr2line,
// and gdb --batch -nx.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4_DWARF_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-dwarf.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const HAS_GDB = !SKIP && spawnSync('gdb', ['--version'], { encoding: 'utf8' }).status === 0;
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

function assertReadelfDwarfClean(filePath, env) {
  const r = spawnSync('readelf', ['--debug-dump=info,abbrev,line', filePath], {
    encoding: 'utf8',
    env,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `readelf failed on ${filePath} (exit ${r.status}):\n${r.stderr}`);
  assert.equal(
    r.stderr.trim(),
    '',
    `readelf emitted DWARF warnings/errors on ${filePath}:\n${r.stderr}`
  );
  return r.stdout;
}

function findElfFuncSymbol(filePath, symName, env, { bind } = {}) {
  const out = execFileSync('readelf', ['-Ws', filePath], {
    encoding: 'utf8',
    env,
    maxBuffer: 16 << 20,
    timeout: 15000,
  });
  const bindPat = bind || '(?:LOCAL|GLOBAL)';
  const re = new RegExp(
    `^\\s*\\d+:\\s+([0-9a-f]+)\\s+(\\d+)\\s+FUNC\\s+(${bindPat})\\s+DEFAULT\\s+(\\d+)\\s+${symName}$`,
    'gm'
  );
  const matches = [...out.matchAll(re)];
  assert(matches.length > 0, `Expected ELF FUNC symbol ${symName} in ${filePath}`);
  const m = matches[0];
  return {
    addr: parseInt(m[1], 16),
    addrHex: '0x' + m[1],
    size: Number(m[2]),
    bind: m[3],
    shndx: Number(m[4]),
  };
}

function resolveWithAddr2line(binPath, addrHex, env) {
  const r = spawnSync('addr2line', ['-e', binPath, '-f', '-p', addrHex], {
    encoding: 'utf8',
    env,
    timeout: 15000,
  });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `addr2line failed: ${r.stderr}`);
  return r.stdout.trim();
}

function runGdbBatch(binPath, commands, env, cwd) {
  const args = [
    '--batch', '-nx',
    '-ex', 'set pagination off',
    '-ex', 'set confirm off',
    ...commands.flatMap(c => ['-ex', c]),
    binPath,
  ];
  const r = spawnSync('gdb', args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 16 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `gdb exited ${r.status}:\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`);
  return r.stdout;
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
    '-std=c11', '-O2', '-g', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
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

test.describe('Runelle Stage-4 pure-Runelle native DWARF v4 compiler (rc4_dwarf)', { skip: SKIP }, () => {
  let tmp;
  let poisonDir;
  let cleanEnv;
  let poisonEnv;
  let rt4Obj;
  let rc4Exe;
  let rc4DwarfExe;
  let rc4DwarfObj;

  const stdlibPath = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);

  function compileWithDwarf(name, src, { libs = [], cliMode = 'auto', cwd } = {}) {
    const workDir = cwd || tmp;
    const srcPath = path.join(workDir, `${name}.runelle`);
    const objPath = path.join(workDir, `${name}.o`);
    const binPath = path.join(workDir, name);
    fs.writeFileSync(srcPath, src);

    let compRes;
    if (libs.length > 0) {
      const cliArgs = [
        ...libs.flatMap(l => ['--lib', l]),
        '--src', srcPath,
      ];
      compRes = runBounded(rc4DwarfExe, cliArgs, { cwd: workDir, env: poisonEnv });
    } else if (cliMode === 'default') {
      compRes = runBounded(rc4DwarfExe, [], {
        cwd: workDir,
        env: poisonEnv,
        input: fs.readFileSync(srcPath),
      });
    } else if (cliMode === 'two-arg') {
      compRes = runBounded(rc4DwarfExe, [`${name}.runelle`, workDir], {
        cwd: workDir,
        env: poisonEnv,
        input: fs.readFileSync(srcPath),
      });
    } else {
      compRes = runBounded(rc4DwarfExe, [srcPath], {
        cwd: workDir,
        env: poisonEnv,
        input: fs.readFileSync(srcPath),
      });
    }
    assert.equal(compRes.status, 0, `rc4_dwarf failed on ${name}: exit ${compRes.status}\n${compRes.stderr.toString()}`);
    fs.writeFileSync(objPath, compRes.stdout);

    execFileSync('cc', ['-g', rt4Obj, objPath, '-Wl,-z,noexecstack', '-o', binPath], {
      cwd: workDir,
      env: poisonEnv,
      timeout: 20000,
    });
    return { srcPath, objPath, binPath };
  }

  function compileWithPlainRc4(name, src, { libs = [] } = {}) {
    const srcPath = path.join(tmp, `${name}_plain.runelle`);
    const binPath = path.join(tmp, `${name}_plain`);
    fs.writeFileSync(srcPath, src);
    execFileSync('/bin/sh', [
      DRIVER_SH, 'build',
      '--rc4', rc4Exe,
      '--runtime-obj', rt4Obj,
      ...libs.flatMap(l => ['--lib', l]),
      srcPath,
      '-o', binPath,
    ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
    return binPath;
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage4-dwarf-test-'));
    poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp, HOME: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp, HOME: tmp };

    // Poison node, rustc, and GNU as to guarantee ZERO JS/Rust/GNU-as during Stage-4 & DWARF builds.
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const seeded = bootstrapRunellec3(tmp, cleanEnv);
    rt4Obj = seeded.rt4Obj;

    // 1. Bootstrap rc4_3 strictly under poisonEnv
    const out4 = path.join(tmp, 'stage4-boot');
    execFileSync('/bin/sh', [
      DRIVER_SH, 'bootstrap',
      '--runellec3', seeded.rc3Exe,
      '--entry-obj', seeded.entryObj,
      '--runtime-obj', rt4Obj,
      '--out-dir', out4,
    ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
    rc4Exe = path.join(out4, 'rc4_3');

    // 2. Compile runellec4-dwarf.runelle with rc4_3 strictly under poisonEnv
    const dwarfSrc = fs.readFileSync(RC4_DWARF_SRC_PATH);
    const comp = runBounded(rc4Exe, [], { cwd: tmp, env: poisonEnv, input: dwarfSrc });
    assert.equal(comp.status, 0, `rc4_3 failed compiling runellec4-dwarf.runelle: exit ${comp.status}`);
    rc4DwarfObj = path.join(tmp, 'rc4_dwarf.o');
    rc4DwarfExe = path.join(tmp, 'rc4_dwarf');
    fs.writeFileSync(rc4DwarfObj, comp.stdout);
    execFileSync('cc', ['-g', rt4Obj, rc4DwarfObj, '-Wl,-z,noexecstack', '-o', rc4DwarfExe], {
      cwd: tmp,
      env: poisonEnv,
      timeout: 20000,
    });
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. rc4_dwarf builds cleanly under poisoned PATH, self-hosts to a bit-identical DWARF fixed point, and supports default CLI args', () => {
    // Verify rc4_dwarf binary hygiene: libc.so.6 only, GNU_STACK RW
    assertCleanElfExe(rc4DwarfExe, cleanEnv);

    // Self-hosting DWARF fixed point: rc4_dwarf -> rc4_dwarf_2.o -> rc4_dwarf_2 -> rc4_dwarf_3.o
    const dwarfSrc = fs.readFileSync(RC4_DWARF_SRC_PATH);
    const gen2 = runBounded(rc4DwarfExe, ['runellec4-dwarf.runelle', STAGE4_DIR], {
      cwd: tmp,
      env: poisonEnv,
      input: dwarfSrc,
    });
    assert.equal(gen2.status, 0, `rc4_dwarf self-compile gen2 failed: exit ${gen2.status}`);
    const obj2 = path.join(tmp, 'rc4_dwarf_2.o');
    const bin2 = path.join(tmp, 'rc4_dwarf_2');
    fs.writeFileSync(obj2, gen2.stdout);
    execFileSync('cc', ['-g', rt4Obj, obj2, '-Wl,-z,noexecstack', '-o', bin2], {
      cwd: tmp,
      env: poisonEnv,
      timeout: 20000,
    });
    assertCleanElfExe(bin2, cleanEnv);

    const gen3 = runBounded(bin2, ['runellec4-dwarf.runelle', STAGE4_DIR], {
      cwd: tmp,
      env: poisonEnv,
      input: dwarfSrc,
    });
    assert.equal(gen3.status, 0, `rc4_dwarf self-compile gen3 failed: exit ${gen3.status}`);
    assert.equal(sha(gen2.stdout), sha(gen3.stdout), 'rc4_dwarf self-hosting DWARF .o must be bit-identical');

    // readelf --debug-dump=info,abbrev,line on self-compiled .o and executable: 0 warnings/errors!
    const dumpSelfO = assertReadelfDwarfClean(obj2, cleanEnv);
    assert.match(dumpSelfO, /Runelle Stage-4 native x64/);
    assert.match(dumpSelfO, /runellec4-dwarf\.runelle/);
    assert.match(dumpSelfO, /DW_AT_name\s*:.*build_debug_info/);
    assert.match(dumpSelfO, /DW_AT_name\s*:.*build_debug_line/);
    assertReadelfDwarfClean(bin2, cleanEnv);

    // Default no-arg CLI mode defaults to ("input.runelle", ".")
    const defProg = [
      'program',
      'fn main() -> Int {',
      '  let v = 42',
      '  geis v == 42',
      '  return 0',
      '}',
    ].join('\n') + '\n';
    const { objPath: defO, binPath: defBin } = compileWithDwarf('default_meta', defProg, { cliMode: 'default' });
    const defDump = assertReadelfDwarfClean(defO, cleanEnv);
    assertReadelfDwarfClean(defBin, cleanEnv);
    assert.match(defDump, /DW_AT_name\s*:.*input\.runelle/);
    assert.match(defDump, /DW_AT_comp_dir\s*:.*\./);
    assert.equal(runBounded(defBin, [], { cwd: tmp, env: cleanEnv }).status, 0);
  });

  test('2. Standard multi-function program with parameters, mutable locals, and while loop: readelf, objdump -d -l, addr2line, and gdb', () => {
    const src = [
      'program',                                       // line 1
      'fn print_pos(n: Int) -> Int {',                 // line 2
      '  if n >= 10 { print_pos(n / 10) }',            // line 3
      '  write(48 + (n % 10))',                        // line 4
      '  return 0',                                    // line 5
      '}',                                             // line 6
      'fn weighted_step(k: Int, weight: Int) -> Int {',// line 7
      '  let prod = k * weight',                       // line 8
      '  return prod + 1',                             // line 9
      '}',                                             // line 10
      'fn sum_weighted(n: Int, bias: Int) -> Int {',   // line 11
      '  let mut total = bias',                        // line 12
      '  let mut i = 1',                               // line 13
      '  while i <= n {',                              // line 14
      '    let term = weighted_step(i, 3)',            // line 15
      '    total = total + term',                      // line 16
      '    i = i + 1',                                 // line 17
      '  }',                                           // line 18
      '  return total',                                // line 19
      '}',                                             // line 20
      'fn main() -> Int {',                            // line 21
      '  let ans = sum_weighted(4, 10)',               // line 22
      '  geis ans == 44',                              // line 23 (10 + 4 + 7 + 10 + 13 = 44)
      '  print_pos(ans)',                              // line 24
      '  write(10)',                                   // line 25
      '  return 0',                                    // line 26
      '}',                                             // line 27
    ].join('\n') + '\n';

    const { objPath, binPath } = compileWithDwarf('std_loop', src, { cliMode: 'two-arg' });
    const plainBin = compileWithPlainRc4('std_loop', src);

    assertCleanElfExe(binPath, cleanEnv);
    const dbgRun = runBounded(binPath, [], { cwd: tmp, env: cleanEnv });
    const plainRun = runBounded(plainBin, [], { cwd: tmp, env: cleanEnv });
    assert.equal(dbgRun.status, 0);
    assert.equal(plainRun.status, 0);
    assert.equal(dbgRun.stdout.toString().trim(), '44');
    assert.equal(dbgRun.stdout.toString(), plainRun.stdout.toString());

    // 1. readelf --debug-dump=info,abbrev,line on BOTH .o and linked executable (0 warnings/errors)
    for (const target of [objPath, binPath]) {
      const dump = assertReadelfDwarfClean(target, cleanEnv);
      assert.match(dump, /DW_TAG_compile_unit/);
      assert.match(dump, /Runelle Stage-4 native x64/);
      assert.match(dump, /DW_TAG_base_type/);
      assert.match(dump, /DW_TAG_subprogram/);
      assert.match(dump, /DW_TAG_formal_parameter/);
      assert.match(dump, /DW_TAG_variable/);
      assert.match(dump, /DW_OP_reg6 \(rbp\)/);
      assert.match(dump, /DW_OP_fbreg:/);
      assert.match(dump, /std_loop\.runelle/);
      for (const name of ['weighted_step', 'sum_weighted', 'print_pos', 'runelle_stage4_entry']) {
        assert.match(dump, new RegExp(`DW_AT_name\\s*:.*${name}`));
      }
    }

    // 2. .symtab STT_FUNC verification on .o
    for (const fnName of ['print_pos', 'weighted_step', 'sum_weighted', 'main']) {
      const sym = findElfFuncSymbol(objPath, fnName, cleanEnv, { bind: 'LOCAL' });
      assert(sym.size > 0, `${fnName} must have positive st_size`);
    }
    const entrySym = findElfFuncSymbol(objPath, 'runelle_stage4_entry', cleanEnv, { bind: 'GLOBAL' });
    assert(entrySym.size > 0);

    // 3. objdump -d -l interleaves std_loop.runelle:<line> annotations
    const dis = execFileSync('objdump', ['-d', '-l', binPath], {
      encoding: 'utf8',
      env: cleanEnv,
      maxBuffer: 16 << 20,
      timeout: 15000,
    });
    assert.match(dis, /std_loop\.runelle:8\b/);
    assert.match(dis, /std_loop\.runelle:12\b/);
    assert.match(dis, /std_loop\.runelle:16\b/);
    assert.match(dis, /std_loop\.runelle:22\b/);

    // 4. addr2line -e <bin> -f -p <pc> resolves linked function PCs to exact Stage-4 name & file:line
    const wsSym = findElfFuncSymbol(binPath, 'weighted_step', cleanEnv, { bind: 'LOCAL' });
    const swSym = findElfFuncSymbol(binPath, 'sum_weighted', cleanEnv, { bind: 'LOCAL' });
    const a2lWs = resolveWithAddr2line(binPath, wsSym.addrHex, cleanEnv);
    const a2lSw = resolveWithAddr2line(binPath, swSym.addrHex, cleanEnv);
    assert.match(a2lWs, /^weighted_step at .*std_loop\.runelle:7$/);
    assert.match(a2lSw, /^sum_weighted at .*std_loop\.runelle:11$/);

    // 5. Real gdb --batch -nx: function & file:line breakpoints, bt, info args, mid-loop info locals, stdout parity!
    if (HAS_GDB) {
      const gdbOut = runGdbBatch(binPath, [
        'break weighted_step',
        'break std_loop.runelle:16',
        'run',
        'echo ===HIT1_WEIGHTED===\\n',
        'bt',
        'info args',
        'delete 1',
        'continue',
        'echo ===HIT2_LOOP1===\\n',
        'bt',
        'info args',
        'info locals',
        'continue',
        'echo ===HIT3_LOOP2===\\n',
        'info locals',
        'continue',
        'echo ===HIT4_LOOP3===\\n',
        'info locals',
        'delete breakpoints',
        'continue',
      ], cleanEnv, tmp);

      // Hit 1: inside weighted_step(k=1, weight=3) called from sum_weighted(n=4, bias=10) at line 15 -> main at line 22
      const hit1 = gdbOut.split('===HIT1_WEIGHTED===')[1].split('===HIT2_LOOP1===')[0];
      assert.match(hit1, /#0\s+weighted_step\s*\(k=1,\s*weight=3\)\s+at\s+.*std_loop\.runelle:8/);
      assert.match(hit1, /#1\s+0x[0-9a-f]+\s+in\s+sum_weighted\s*\(n=4,\s*bias=10\)\s+at\s+.*std_loop\.runelle:15/);
      assert.match(hit1, /#2\s+0x[0-9a-f]+\s+in\s+main\s*\(\)\s+at\s+.*std_loop\.runelle:22/);
      assert.match(hit1, /^k = 1$/m);
      assert.match(hit1, /^weight = 3$/m);

      // Hit 2: loop iteration 1 at line 16 (total = total + term): total=10, i=1, term=4
      const hit2 = gdbOut.split('===HIT2_LOOP1===')[1].split('===HIT3_LOOP2===')[0];
      assert.match(hit2, /#0\s+sum_weighted\s*\(n=4,\s*bias=10\)\s+at\s+.*std_loop\.runelle:16/);
      assert.match(hit2, /^n = 4$/m);
      assert.match(hit2, /^bias = 10$/m);
      assert.match(hit2, /^total = 10$/m);
      assert.match(hit2, /^i = 1$/m);
      assert.match(hit2, /^term = 4$/m);

      // Hit 3: loop iteration 2 at line 16: total=14, i=2, term=7
      const hit3 = gdbOut.split('===HIT3_LOOP2===')[1].split('===HIT4_LOOP3===')[0];
      assert.match(hit3, /^total = 14$/m);
      assert.match(hit3, /^i = 2$/m);
      assert.match(hit3, /^term = 7$/m);

      // Hit 4: loop iteration 3 at line 16: total=21, i=3, term=10
      const hit4 = gdbOut.split('===HIT4_LOOP3===')[1];
      assert.match(hit4, /^total = 21$/m);
      assert.match(hit4, /^i = 3$/m);
      assert.match(hit4, /^term = 10$/m);
      assert.match(hit4, /^44$/m);
      assert.match(hit4, /exited normally/);
    }
  });

  test('3. Spell-syntax program (system/domain/art/form/aspect/rune/bind/set/match/geis): readelf, objdump, addr2line, and gdb', () => {
    const src = [
      'domain arcane',                                           // line 1
      'grant rune SCALE: Int = 3',                               // line 2
      'grant form Sigil { x: Int, y: Int }',                     // line 3
      'grant aspect Spell { Void, Spark(p: Int), Nova(w: Int, h: Int) }', // line 4
      'grant art eval_spell(s: Spell, bonus: Int) -> Int {',     // line 5
      '  bind base = match s {',                                 // line 6
      '    Spell::Spark(p) => p * SCALE,',                       // line 7
      '    Nova(w, h) => {',                                     // line 8
      '      bind area = w * h',                                 // line 9
      '      area + SCALE',                                      // line 10
      '    },',                                                  // line 11
      '    Void => 0,',                                          // line 12
      '    _ => -1,',                                            // line 13
      '  }',                                                     // line 14
      '  geis base >= 0',                                        // line 15
      '  return base + bonus',                                   // line 16
      '}',                                                       // line 17
      'system',                                                  // line 18
      'access arcane.eval_spell',                                // line 19
      'art print_u(n: Int) -> Int {',                            // line 20
      '  if n >= 10 { invoke print_u(n / 10) }',                 // line 21
      '  write(48 + (n % 10))',                                  // line 22
      '  return 0',                                              // line 23
      '}',                                                       // line 24
      'art cast_series(rounds: Int) -> Int {',                   // line 25
      '  bind mut energy = 5',                                   // line 26
      '  bind mut r = 1',                                        // line 27
      '  while r <= rounds {',                                   // line 28
      '    bind sp = Spell::Spark(r + 2)',                       // line 29
      '    bind gain = invoke eval_spell(sp, 2)',                // line 30
      '    set energy = energy + gain',                          // line 31
      '    set r = r + 1',                                       // line 32
      '  }',                                                     // line 33
      '  return energy',                                         // line 34
      '}',                                                       // line 35
      'art main() -> Int {',                                     // line 36
      '  bind sig = Sigil(4, 6)',                                // line 37
      '  set sig.x = sig.x + 1',                                 // line 38
      '  bind nova = Spell::Nova(sig.x, sig.y)',                 // line 39
      '  bind s1 = invoke eval_spell(nova, 7)',                  // line 40 (5*6+3+7 = 40)
      '  bind s2 = invoke cast_series(3)',                       // line 41 (5 + 11 + 14 + 17 = 47)
      '  bind total = s1 + s2',                                  // line 42 (87)
      '  geis total == 87',                                      // line 43
      '  invoke print_u(total)',                                 // line 44
      '  write(10)',                                             // line 45
      '  return 0',                                              // line 46
      '}',                                                       // line 47
    ].join('\n') + '\n';

    const { objPath, binPath } = compileWithDwarf('spell_realm', src);
    const plainBin = compileWithPlainRc4('spell_realm', src);

    assertCleanElfExe(binPath, cleanEnv);
    const dbgRun = runBounded(binPath, [], { cwd: tmp, env: cleanEnv });
    const plainRun = runBounded(plainBin, [], { cwd: tmp, env: cleanEnv });
    assert.equal(dbgRun.status, 0);
    assert.equal(plainRun.status, 0);
    assert.equal(dbgRun.stdout.toString().trim(), '87');
    assert.equal(dbgRun.stdout.toString(), plainRun.stdout.toString());

    for (const target of [objPath, binPath]) {
      const dump = assertReadelfDwarfClean(target, cleanEnv);
      assert.match(dump, /spell_realm\.runelle/);
      assert.match(dump, /DW_AT_name\s*:.*eval_spell/);
      assert.match(dump, /DW_AT_name\s*:.*cast_series/);
      assert.match(dump, /DW_AT_name\s*:.*energy/);
      assert.match(dump, /DW_AT_name\s*:.*area/);
    }

    const dis = execFileSync('objdump', ['-d', '-l', binPath], {
      encoding: 'utf8',
      env: cleanEnv,
      maxBuffer: 16 << 20,
      timeout: 15000,
    });
    assert.match(dis, /spell_realm\.runelle:9\b/);
    assert.match(dis, /spell_realm\.runelle:15\b/);
    assert.match(dis, /spell_realm\.runelle:31\b/);

    const evalSym = findElfFuncSymbol(binPath, 'eval_spell', cleanEnv, { bind: 'LOCAL' });
    const castSym = findElfFuncSymbol(binPath, 'cast_series', cleanEnv, { bind: 'LOCAL' });
    assert.match(resolveWithAddr2line(binPath, evalSym.addrHex, cleanEnv), /^eval_spell at .*spell_realm\.runelle:5$/);
    assert.match(resolveWithAddr2line(binPath, castSym.addrHex, cleanEnv), /^cast_series at .*spell_realm\.runelle:25$/);

    if (HAS_GDB) {
      const gdbOut = runGdbBatch(binPath, [
        'break spell_realm.runelle:10',
        'break eval_spell',
        'break spell_realm.runelle:31',
        'run',
        'echo ===SPELL_EVAL_NOVA===\\n',
        'bt',
        'info args',
        'delete 2',
        'continue',
        'echo ===SPELL_NOVA_ARM===\\n',
        'info locals',
        'delete 1',
        'continue',
        'echo ===SPELL_LOOP1===\\n',
        'bt',
        'info args',
        'info locals',
        'continue',
        'echo ===SPELL_LOOP2===\\n',
        'info locals',
        'delete breakpoints',
        'continue',
      ], cleanEnv, tmp);

      // Hit 1: eval_spell called from main for Nova(5, 6), bonus=7
      const h1 = gdbOut.split('===SPELL_EVAL_NOVA===')[1].split('===SPELL_NOVA_ARM===')[0];
      assert.match(h1, /#0\s+eval_spell\s*\(s=\d+,\s*bonus=7\)\s+at\s+.*spell_realm\.runelle:6/);
      assert.match(h1, /#1\s+0x[0-9a-f]+\s+in\s+main\s*\(\)\s+at\s+.*spell_realm\.runelle:40/);
      assert.match(h1, /^bonus = 7$/m);

      // Hit 2: inside Nova(w, h) match arm at line 10: w=5, h=6, area=30!
      const h2 = gdbOut.split('===SPELL_NOVA_ARM===')[1].split('===SPELL_LOOP1===')[0];
      assert.match(h2, /^w = 5$/m);
      assert.match(h2, /^h = 6$/m);
      assert.match(h2, /^area = 30$/m);

      // Hit 3: cast_series loop iteration 1 at line 31: rounds=3, energy=5, r=1, gain=11
      const h3 = gdbOut.split('===SPELL_LOOP1===')[1].split('===SPELL_LOOP2===')[0];
      assert.match(h3, /#0\s+cast_series\s*\(rounds=3\)\s+at\s+.*spell_realm\.runelle:31/);
      assert.match(h3, /#1\s+0x[0-9a-f]+\s+in\s+main\s*\(\)\s+at\s+.*spell_realm\.runelle:41/);
      assert.match(h3, /^rounds = 3$/m);
      assert.match(h3, /^energy = 5$/m);
      assert.match(h3, /^r = 1$/m);
      assert.match(h3, /^gain = 11$/m);

      // Hit 4: cast_series loop iteration 2 at line 31: energy=16, r=2, gain=14
      const h4 = gdbOut.split('===SPELL_LOOP2===')[1];
      assert.match(h4, /^energy = 16$/m);
      assert.match(h4, /^r = 2$/m);
      assert.match(h4, /^gain = 14$/m);
      assert.match(h4, /^87$/m);
      assert.match(h4, /exited normally/);
    }
  });

  test('4. Real Stage-4 stdlib program (vec.runelle + str.runelle + io.runelle + strings + heap): multi-file DWARF & gdb', () => {
    const src = [
      'program',                                                  // line 1
      'fn accumulate_vec(count: Int) -> Int {',                   // line 2
      '  let v = vec_new()',                                      // line 3
      '  let mut i = 1',                                          // line 4
      '  while i <= count {',                                     // line 5
      '    vec_push(v, i * 10)',                                  // line 6
      '    i = i + 1',                                            // line 7
      '  }',                                                      // line 8
      '  let mut total = 0',                                      // line 9
      '  let mut j = 0',                                          // line 10
      '  while j < vec_len(v) {',                                 // line 11
      '    let elem = vec_get(v, j)',                             // line 12
      '    total = total + elem',                                 // line 13
      '    j = j + 1',                                            // line 14
      '  }',                                                      // line 15
      '  vec_free(v)',                                            // line 16
      '  return total',                                           // line 17
      '}',                                                        // line 18
      'fn main() -> Int {',                                       // line 19
      '  let s = accumulate_vec(5)',                              // line 20 (10+20+30+40+50 = 150)
      '  let num_s = str_from_i32(s)',                            // line 21
      '  let label = str_concat("VEC_SUM=", num_s)',              // line 22
      '  geis str_eq(label, "VEC_SUM=150") == 1',                 // line 23
      '  io_println(label)',                                      // line 24
      '  str_free(num_s)',                                        // line 25
      '  str_free(label)',                                        // line 26
      '  return 0',                                               // line 27
      '}',                                                        // line 28
    ].join('\n') + '\n';

    const libs = [stdlibPath('vec'), stdlibPath('str'), stdlibPath('io')];
    const { objPath, binPath } = compileWithDwarf('stdlib_demo', src, { libs });
    const plainBin = compileWithPlainRc4('stdlib_demo', src, { libs });

    assertCleanElfExe(binPath, cleanEnv);
    const dbgRun = runBounded(binPath, [], { cwd: tmp, env: cleanEnv });
    const plainRun = runBounded(plainBin, [], { cwd: tmp, env: cleanEnv });
    assert.equal(dbgRun.status, 0);
    assert.equal(plainRun.status, 0);
    assert.equal(dbgRun.stdout.toString().trim(), 'VEC_SUM=150');
    assert.equal(dbgRun.stdout.toString(), plainRun.stdout.toString());

    // 1. readelf --debug-dump=info,abbrev,line on BOTH .o and linked executable: 0 warnings/errors!
    for (const target of [objPath, binPath]) {
      const dump = assertReadelfDwarfClean(target, cleanEnv);
      assert.match(dump, /vec\.runelle/);
      assert.match(dump, /str\.runelle/);
      assert.match(dump, /io\.runelle/);
      assert.match(dump, /stdlib_demo\.runelle/);
      assert.match(dump, /DW_AT_name\s*:.*vec_push/);
      assert.match(dump, /DW_AT_name\s*:.*str_concat/);
      assert.match(dump, /DW_AT_name\s*:.*accumulate_vec/);
    }

    // 2. objdump -d -l interleaves real stdlib + entry .runelle:<line> annotations
    const dis = execFileSync('objdump', ['-d', '-l', binPath], {
      encoding: 'utf8',
      env: cleanEnv,
      maxBuffer: 16 << 20,
      timeout: 15000,
    });
    assert.match(dis, /vec\.runelle:36\b/);
    assert.match(dis, /str\.runelle:33\b/);
    assert.match(dis, /stdlib_demo\.runelle:13\b/);

    // 3. addr2line resolves stdlib and user functions to their EXACT respective files & lines!
    const vpSym = findElfFuncSymbol(binPath, 'vec_push', cleanEnv, { bind: 'LOCAL' });
    const scSym = findElfFuncSymbol(binPath, 'str_concat', cleanEnv, { bind: 'LOCAL' });
    const avSym = findElfFuncSymbol(binPath, 'accumulate_vec', cleanEnv, { bind: 'LOCAL' });
    assert.match(resolveWithAddr2line(binPath, vpSym.addrHex, cleanEnv), /^vec_push at .*vec\.runelle:35$/);
    assert.match(resolveWithAddr2line(binPath, scSym.addrHex, cleanEnv), /^str_concat at .*str\.runelle:32$/);
    assert.match(resolveWithAddr2line(binPath, avSym.addrHex, cleanEnv), /^accumulate_vec at .*stdlib_demo\.runelle:2$/);

    // 4. Real gdb --batch -nx across stdlib/stage4/vec.runelle, str.runelle, and stdlib_demo.runelle!
    if (HAS_GDB) {
      const gdbOut = runGdbBatch(binPath, [
        'break vec_push',
        'break stdlib_demo.runelle:13',
        'break str_concat',
        'run',
        'echo ===STDLIB_VEC_PUSH1===\\n',
        'bt',
        'info args',
        'continue',
        'echo ===STDLIB_VEC_PUSH2===\\n',
        'info args',
        'delete 1',
        'continue',
        'echo ===STDLIB_LOOP1===\\n',
        'bt',
        'info args',
        'info locals',
        'continue',
        'echo ===STDLIB_LOOP2===\\n',
        'info locals',
        'delete 2',
        'continue',
        'echo ===STDLIB_STR_CONCAT===\\n',
        'bt',
        'delete breakpoints',
        'continue',
      ], cleanEnv, tmp);

      // Hit 1: vec_push(v=..., val=10) at stdlib/stage4/vec.runelle:36 -> accumulate_vec at line 6 -> main at line 20
      const p1 = gdbOut.split('===STDLIB_VEC_PUSH1===')[1].split('===STDLIB_VEC_PUSH2===')[0];
      assert.match(p1, /#0\s+vec_push\s*\(v=\d+,\s*val=10\)\s+at\s+.*vec\.runelle:36/);
      assert.match(p1, /#1\s+0x[0-9a-f]+\s+in\s+accumulate_vec\s*\(count=5\)\s+at\s+.*stdlib_demo\.runelle:6/);
      assert.match(p1, /#2\s+0x[0-9a-f]+\s+in\s+main\s*\(\)\s+at\s+.*stdlib_demo\.runelle:20/);
      assert.match(p1, /^val = 10$/m);

      // Hit 2: vec_push(v=..., val=20)
      const p2 = gdbOut.split('===STDLIB_VEC_PUSH2===')[1].split('===STDLIB_LOOP1===')[0];
      assert.match(p2, /^val = 20$/m);

      // Hit 3: accumulate_vec loop iteration 1 at line 13: total=0, j=0, elem=10
      const l1 = gdbOut.split('===STDLIB_LOOP1===')[1].split('===STDLIB_LOOP2===')[0];
      assert.match(l1, /#0\s+accumulate_vec\s*\(count=5\)\s+at\s+.*stdlib_demo\.runelle:13/);
      assert.match(l1, /^count = 5$/m);
      assert.match(l1, /^total = 0$/m);
      assert.match(l1, /^j = 0$/m);
      assert.match(l1, /^elem = 10$/m);

      // Hit 4: accumulate_vec loop iteration 2 at line 13: total=10, j=1, elem=20
      const l2 = gdbOut.split('===STDLIB_LOOP2===')[1].split('===STDLIB_STR_CONCAT===')[0];
      assert.match(l2, /^total = 10$/m);
      assert.match(l2, /^j = 1$/m);
      assert.match(l2, /^elem = 20$/m);

      // Hit 5: str_concat inside stdlib/stage4/str.runelle:33 -> main at stdlib_demo.runelle:22
      const sc = gdbOut.split('===STDLIB_STR_CONCAT===')[1];
      assert.match(sc, /#0\s+str_concat\s*\(a=\d+,\s*b=\d+\)\s+at\s+.*str\.runelle:33/);
      assert.match(sc, /#1\s+0x[0-9a-f]+\s+in\s+main\s*\(\)\s+at\s+.*stdlib_demo\.runelle:22/);
      assert.match(sc, /^VEC_SUM=150$/m);
      assert.match(sc, /exited normally/);
    }
  });

  test('5. Deterministic fault program (geis exit 2 + checked Int32 overflow exit 3): readelf, objdump, addr2line, and gdb', () => {
    const src = [
      'program',                                               // line 1
      'extern fn r4_argc() -> Int',                            // line 2
      'fn guard_positive(val: Int) -> Int {',                  // line 3
      '  let doubled = val * 2',                               // line 4
      '  geis val > 0',                                        // line 5 (traps exit 2 when val <= 0)
      '  return doubled',                                      // line 6
      '}',                                                     // line 7
      'fn checked_bump(a: Int, b: Int) -> Int {',              // line 8
      '  let sum = a + b',                                     // line 9 (traps exit 3 on Int32 overflow)
      '  return sum',                                          // line 10
      '}',                                                     // line 11
      'fn main() -> Int {',                                    // line 12
      '  let n = r4_argc()',                                   // line 13
      '  if n == 2 {',                                         // line 14
      '    return guard_positive(-7)',                         // line 15
      '  }',                                                   // line 16
      '  if n == 3 {',                                         // line 17
      '    return checked_bump(2147483647, 1)',                // line 18
      '  }',                                                   // line 19
      '  let ok = guard_positive(5) + checked_bump(10, 2)',    // line 20
      '  geis ok == 22',                                       // line 21
      '  return 0',                                            // line 22
      '}',                                                     // line 23
    ].join('\n') + '\n';

    const { objPath, binPath } = compileWithDwarf('fault_demo', src);
    const plainBin = compileWithPlainRc4('fault_demo', src);

    assertCleanElfExe(binPath, cleanEnv);

    // Direct execution parity: ok (0), geis trap (2), overflow trap (3)
    assert.equal(runBounded(binPath, [], { cwd: tmp, env: cleanEnv }).status, 0);
    assert.equal(runBounded(plainBin, [], { cwd: tmp, env: cleanEnv }).status, 0);
    assert.equal(runBounded(binPath, ['geis'], { cwd: tmp, env: cleanEnv }).status, 2);
    assert.equal(runBounded(plainBin, ['geis'], { cwd: tmp, env: cleanEnv }).status, 2);
    assert.equal(runBounded(binPath, ['ovf', '1'], { cwd: tmp, env: cleanEnv }).status, 3);
    assert.equal(runBounded(plainBin, ['ovf', '1'], { cwd: tmp, env: cleanEnv }).status, 3);

    // readelf, objdump -d -l, addr2line
    for (const target of [objPath, binPath]) {
      const dump = assertReadelfDwarfClean(target, cleanEnv);
      assert.match(dump, /fault_demo\.runelle/);
      assert.match(dump, /DW_AT_name\s*:.*guard_positive/);
      assert.match(dump, /DW_AT_name\s*:.*checked_bump/);
    }
    const dis = execFileSync('objdump', ['-d', '-l', binPath], {
      encoding: 'utf8',
      env: cleanEnv,
      maxBuffer: 16 << 20,
      timeout: 15000,
    });
    assert.match(dis, /fault_demo\.runelle:5\b/);
    assert.match(dis, /fault_demo\.runelle:9\b/);

    const gpSym = findElfFuncSymbol(binPath, 'guard_positive', cleanEnv, { bind: 'LOCAL' });
    const cbSym = findElfFuncSymbol(binPath, 'checked_bump', cleanEnv, { bind: 'LOCAL' });
    assert.match(resolveWithAddr2line(binPath, gpSym.addrHex, cleanEnv), /^guard_positive at .*fault_demo\.runelle:3$/);
    assert.match(resolveWithAddr2line(binPath, cbSym.addrHex, cleanEnv), /^checked_bump at .*fault_demo\.runelle:8$/);

    if (HAS_GDB) {
      // GDB run 1: break on geis line 5, inspect val=-7 and doubled=-14, continue -> exit code 02!
      const gdbGeis = runGdbBatch(binPath, [
        'break fault_demo.runelle:5',
        'run geis',
        'bt',
        'info args',
        'info locals',
        'continue',
      ], cleanEnv, tmp);
      assert.match(gdbGeis, /#0\s+guard_positive\s*\(val=-7\)\s+at\s+.*fault_demo\.runelle:5/);
      assert.match(gdbGeis, /#1\s+0x[0-9a-f]+\s+in\s+main\s*\(\)\s+at\s+.*fault_demo\.runelle:15/);
      assert.match(gdbGeis, /^val = -7$/m);
      assert.match(gdbGeis, /^doubled = -14$/m);
      assert.match(gdbGeis, /exited with code 02/);

      // GDB run 2: break on checked_bump line 9, inspect a=2147483647, b=1, continue -> exit code 03!
      const gdbOvf = runGdbBatch(binPath, [
        'break fault_demo.runelle:9',
        'run ovf 1',
        'bt',
        'info args',
        'continue',
      ], cleanEnv, tmp);
      assert.match(gdbOvf, /#0\s+checked_bump\s*\(a=2147483647,\s*b=1\)\s+at\s+.*fault_demo\.runelle:9/);
      assert.match(gdbOvf, /#1\s+0x[0-9a-f]+\s+in\s+main\s*\(\)\s+at\s+.*fault_demo\.runelle:18/);
      assert.match(gdbOvf, /^a = 2147483647$/m);
      assert.match(gdbOvf, /^b = 1$/m);
      assert.match(gdbOvf, /exited with code 03/);
    }
  });

  test('6. Guardrails: SHA256SUMS 73/73 PASS, Stage-4 base files untouched, zero hardcoded home/worktree paths', () => {
    execFileSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      timeout: 15000,
    });

    // Verify Stage-4 base pins remain untouched
    assert.equal(
      sha(fs.readFileSync(RC4_SRC_PATH)),
      '02a2a31ee69d527eb3805a7ff1c91acfc27fd652d1eaaab4010b34635fb6fa18',
      'runellec4.runelle must remain untouched'
    );
    assert.equal(
      sha(fs.readFileSync(RT4_SRC_PATH)),
      'c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d',
      'runtime-stage4.c must remain untouched'
    );

    // Zero hardcoded home or worktree paths in Stage-4 DWARF deliverables
    const forbidden = [
      new RegExp('/home/' + '[a-z0-9_-]+', 'i'),
      new RegExp('runelle' + '-worktrees/'),
    ];
    for (const rel of ['runellec4-dwarf.runelle', 'stage4-dwarf.test.js', 'STAGE4_DWARF.md']) {
      const full = path.join(STAGE4_DIR, rel);
      assert(fs.existsSync(full), `missing deliverable: ${rel}`);
      const text = fs.readFileSync(full, 'utf8');
      for (const re of forbidden) {
        assert(!re.test(text), `${rel} must not contain hardcoded path matching ${re}`);
      }
    }
  });
});
