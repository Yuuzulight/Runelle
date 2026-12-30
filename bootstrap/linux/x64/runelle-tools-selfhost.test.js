'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BOOT = path.join(REPO_ROOT, 'bootstrap');
const RUNELLEC_SRC = path.join(__dirname, 'runellec.runelle');
const FMT_SRC = path.join(__dirname, 'runelle-fmt.runelle');
const CHECK_SRC = path.join(__dirname, 'runelle-check.runelle');
const MODEB_ENTRY_C = path.join(__dirname, 'modeb-entry.c');
const STANDALONE_SH = path.join(__dirname, 'runelle-standalone.sh');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const ALL_STDLIB_NAMES = [
  'ascii', 'bounds', 'csv', 'decimal', 'json', 'math', 'scalar', 'signed', 'utf8',
];

function readStdlib(name) {
  const local = path.join(REPO_ROOT, 'stdlib', `${name}.runelle`);
  if (fs.existsSync(local)) return { path: local, buf: fs.readFileSync(local) };
  const buf = execFileSync('git', ['show', `b54e6b4:stdlib/${name}.runelle`], { cwd: REPO_ROOT });
  return { path: null, buf };
}

function runBounded(exe, input, cwd, extraEnv = {}) {
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit',
    '--core=0', '--as=67108864', '--stack=2097152', '--cpu=5', '--fsize=262144', '--nofile=16',
    '--', exe,
  ], {
    cwd,
    env: { ...CLEAN_ENV, TMPDIR: cwd, ...extraEnv },
    input,
    maxBuffer: 16 << 20,
    timeout: 15000,
  });
  if (r.error) throw r.error;
  return r;
}

function assertLibcOnlyAndNoExecStack(exePath, env) {
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected exactly 1 NEEDED library for ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/, `expected libc.so.6 only, got: ${needed[0]}`);
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `expected non-executable GNU_STACK RW for ${exePath}`);
}

function assertZeroRelocations(objPath, env) {
  const rel = execFileSync('readelf', ['-rW', objPath], { encoding: 'utf8', env, timeout: 15000 });
  assert(!/R_X86_64_/.test(rel), `expected zero ELF relocations in ${objPath}, got:\n${rel}`);
}

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';

test.describe('self-hosted native Runelle developer tools (fmt, check, standalone CLI)', { skip: SKIP }, () => {
  let tmp;
  let binDir;
  let poisonDir;
  let stage3Exe;
  let rc3Exe;
  let fmtS3Exe;
  let fmtRc3Exe;
  let checkS3Exe;
  let checkRc3Exe;
  let fmtObjPath;
  let checkObjPath;
  let rc3ObjBuf;
  let cleanEnv;
  let poisonEnv;

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-tools-selfhost-'));
    binDir = path.join(tmp, 'bin');
    poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(binDir);
    fs.mkdirSync(poisonDir);
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    // Poison shims proving zero node, rustc, or GNU as during runellec3 & standalone CLI runs.
    for (const tool of ['node', 'rustc', 'as']) {
      const p = path.join(poisonDir, tool);
      fs.writeFileSync(p, `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`, { mode: 0o755 });
    }

    // Build runtime.o, entry.o, and modeb.o once.
    const entrySrc = fs.readFileSync(path.join(BOOT, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm');
    const runtimeSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'runtime.c'));
    fs.writeFileSync(path.join(tmp, 'entry.S'), entrySrc);
    fs.writeFileSync(path.join(tmp, 'runtime.c'), runtimeSrc);
    const runtimeObj = path.join(binDir, 'runtime.o');
    const entryObj = path.join(binDir, 'entry.o');
    const modebObj = path.join(binDir, 'modeb.o');
    execFileSync('cc', ['-c', 'entry.S', '-D__exit=_exit',
      ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
      '-o', entryObj], { cwd: tmp, env: cleanEnv, timeout: 15000 });
    execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: tmp, env: cleanEnv, timeout: 15000 });
    execFileSync('cc', ['-O2', '-std=c11', '-Wall', '-Werror', '-c', MODEB_ENTRY_C, '-o', modebObj],
      { cwd: tmp, env: cleanEnv, timeout: 15000 });

    // Bootstrap stage3 (#219) and runellec3.
    const snapSrc = fs.readFileSync(path.join(BOOT, 'compiler.runelle'));
    const histSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'compiler-f8228236.runelle'));
    const seedJs = fs.readFileSync(path.join(BOOT, 'seed.js'));
    const rcSrc = fs.readFileSync(RUNELLEC_SRC);
    fs.writeFileSync(path.join(tmp, 'seed.js'), seedJs);
    fs.writeFileSync(path.join(tmp, 'hist.runelle'), histSrc);
    execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: tmp, timeout: 15000 });

    const wrapLink = (name, raw, outDir = tmp) => {
      const rawPath = path.join(tmp, `${name}.raw`);
      const objPath = path.join(tmp, `${name}.o`);
      const exePath = path.join(outDir, name);
      fs.writeFileSync(rawPath, raw);
      execFileSync('as', ['--64', '-o', objPath], {
        cwd: tmp, env: cleanEnv, timeout: 15000,
        input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${rawPath}"\n`,
      });
      execFileSync('cc', [runtimeObj, entryObj, objPath, '-Wl,-z,noexecstack', '-o', exePath],
        { cwd: tmp, env: cleanEnv, timeout: 15000 });
      return exePath;
    };

    const runOk = (exe, input) => {
      const r = runBounded(exe, input, tmp);
      assert.equal(r.stderr.length, 0, r.stderr.toString());
      assert.equal(r.status, 0, `${exe} failed with status ${r.status}`);
      return r.stdout;
    };

    const s0 = wrapLink('s0', fs.readFileSync(path.join(tmp, 'seed.bin')));
    const hist = wrapLink('hist', runOk(s0, histSrc));
    const s1 = wrapLink('s1', runOk(hist, snapSrc));
    stage3Exe = wrapLink('stage3', runOk(s1, snapSrc));

    const rc1 = wrapLink('rc1', runOk(stage3Exe, rcSrc));
    const rc2ObjPath = path.join(tmp, 'rc2.o');
    fs.writeFileSync(rc2ObjPath, runOk(rc1, rcSrc));
    execFileSync('cc', [runtimeObj, entryObj, rc2ObjPath, '-Wl,-z,noexecstack', '-o', path.join(tmp, 'rc2')],
      { cwd: tmp, env: poisonEnv, timeout: 15000 });

    rc3ObjBuf = runOk(path.join(tmp, 'rc2'), rcSrc);
    const rc3ObjPath = path.join(tmp, 'rc3.o');
    fs.writeFileSync(rc3ObjPath, rc3ObjBuf);
    rc3Exe = path.join(binDir, 'runellec3');
    execFileSync('cc', [runtimeObj, entryObj, rc3ObjPath, '-Wl,-z,noexecstack', '-o', rc3Exe],
      { cwd: tmp, env: poisonEnv, timeout: 15000 });

    // Compile BOTH tools via stage3 (#219) AND via runellec3 (ZERO node, ZERO rustc, ZERO GNU as!).
    const fmtSrc = fs.readFileSync(FMT_SRC);
    const chkSrc = fs.readFileSync(CHECK_SRC);

    fmtS3Exe = wrapLink('runelle-fmt-s3', runOk(stage3Exe, fmtSrc));
    checkS3Exe = wrapLink('runelle-check-s3', runOk(stage3Exe, chkSrc));

    fmtObjPath = path.join(tmp, 'runelle-fmt.o');
    checkObjPath = path.join(tmp, 'runelle-check.o');
    fs.writeFileSync(fmtObjPath, runOk(rc3Exe, fmtSrc));
    fs.writeFileSync(checkObjPath, runOk(rc3Exe, chkSrc));

    fmtRc3Exe = path.join(binDir, 'runelle-fmt');
    checkRc3Exe = path.join(binDir, 'runelle-check');
    execFileSync('cc', [runtimeObj, entryObj, fmtObjPath, '-Wl,-z,noexecstack', '-o', fmtRc3Exe],
      { cwd: tmp, env: poisonEnv, timeout: 15000 });
    execFileSync('cc', [runtimeObj, entryObj, checkObjPath, '-Wl,-z,noexecstack', '-o', checkRc3Exe],
      { cwd: tmp, env: poisonEnv, timeout: 15000 });
  });

  test.after(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('source constraints: both tools fit #219 cap (<= 65,536 B, <= 5-letter lowercase names, zero comments)', { timeout: 15000 }, () => {
    for (const srcPath of [FMT_SRC, CHECK_SRC]) {
      const buf = fs.readFileSync(srcPath);
      const text = buf.toString('utf8');
      assert(buf.length <= 65536, `${path.basename(srcPath)} exceeds 65536 B: ${buf.length}`);
      assert(!text.includes('//'), `${path.basename(srcPath)} must not contain // comments for #219 compatibility`);
      for (const m of text.matchAll(/\bart\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/g)) {
        assert.match(m[1], /^[a-z]{1,5}$/, `function name ${m[1]} in ${path.basename(srcPath)} violates <=5 lowercase rule`);
        if (m[2].trim()) {
          const params = m[2].split(',');
          assert(params.length <= 4, `function ${m[1]} exceeds #219 4-param limit`);
          for (const p of params) {
            const pm = /^\s*([A-Za-z0-9_]+)\s*:\s*Int\s*$/.exec(p);
            assert(pm, `invalid param ${p} in ${m[1]}`);
            assert.match(pm[1], /^[a-z]{1,5}$/, `param ${pm[1]} in ${m[1]} violates <=5 lowercase rule`);
          }
        }
      }
    }
  });

  test('compiled ELF64 artifacts: zero relocations, libc.so.6-only, GNU_STACK RW, deterministic compilation', { timeout: 15000 }, () => {
    assertZeroRelocations(fmtObjPath, cleanEnv);
    assertZeroRelocations(checkObjPath, cleanEnv);
    assertLibcOnlyAndNoExecStack(fmtRc3Exe, cleanEnv);
    assertLibcOnlyAndNoExecStack(checkRc3Exe, cleanEnv);

    // Deterministic ELF64 object emission from runellec3.
    const fmtObj2 = runBounded(rc3Exe, fs.readFileSync(FMT_SRC), tmp);
    assert.equal(fmtObj2.status, 0);
    assert(fmtObj2.stdout.equals(fs.readFileSync(fmtObjPath)), 'runelle-fmt.o not deterministic');

    const chkObj2 = runBounded(rc3Exe, fs.readFileSync(CHECK_SRC), tmp);
    assert.equal(chkObj2.status, 0);
    assert(chkObj2.stdout.equals(fs.readFileSync(checkObjPath)), 'runelle-check.o not deterministic');
  });

  test('runelle-fmt canonical formatting, comments, spell syntax, strict idempotency, and stage3===runellec3 parity', { timeout: 15000 }, () => {
    // Verify messy input with comments, tabs, CRLF, tight/loose spacing, and ALL spell-like keywords.
    const messy = [
      '',
      '  // Leading comment with { braces } and -> arrows   ',
      'system   ',
      'form   Hero(level:Int,hp:Int)->Int',
      'element   Kind(Point,Line)',
      'rune   offset : Int=1;  // inline comment  ',
      'grant   Stronger   for   Int=higher;',
      'art   checked(x:Int,y:Int)->Int{',
      '\tgeis   lt(0,x)//tight comment',
      '',
      '',
      'if   lt(x,y){',
      'bind   z=generate   Hero(x,y)',
      'return   add(x,-1)',
      '}else{',
      'return   y',
      '}',
      '}',
      '',
      '',
    ].join('\r\n');
    const want = [
      '// Leading comment with { braces } and -> arrows',
      'system',
      'form Hero(level: Int, hp: Int) -> Int',
      'element Kind(Point, Line)',
      'rune offset: Int = 1; // inline comment',
      'grant Stronger for Int = higher;',
      'art checked(x: Int, y: Int) -> Int {',
      '  geis lt(0, x) //tight comment',
      '',
      '  if lt(x, y) {',
      '    bind z = generate Hero(x, y)',
      '    return add(x, -1)',
      '  } else {',
      '    return y',
      '  }',
      '}',
      '',
    ].join('\n');

    const r1 = runBounded(fmtRc3Exe, Buffer.from(messy), tmp);
    assert.equal(r1.status, 0);
    assert.equal(r1.stderr.length, 0);
    assert.equal(r1.stdout.toString('utf8'), want);
    const r2 = runBounded(fmtRc3Exe, r1.stdout, tmp);
    assert.equal(r2.status, 0);
    assert(r1.stdout.equals(r2.stdout), 'messy fixture not idempotent');
    const rS3 = runBounded(fmtS3Exe, Buffer.from(messy), tmp);
    assert.equal(rS3.status, 0);
    assert(r1.stdout.equals(rS3.stdout), 'stage3 vs runellec3 formatter mismatch');

    // Strict idempotency + stage3===runellec3 parity across all 9 stdlib modules, spell-syntax files, and runellec.runelle.
    const targets = [
      ...ALL_STDLIB_NAMES.map(name => ({ name: `stdlib/${name}.runelle`, buf: readStdlib(name).buf })),
      ...['hero', 'strongest', 'choose', 'decimal', 'main', 'math', 'earliest', 'digits', 'greet']
        .map(name => ({ name: `examples/system/${name}.runelle`, buf: fs.readFileSync(path.join(REPO_ROOT, 'examples', 'system', `${name}.runelle`)) })),
      { name: 'contract.runelle', buf: fs.readFileSync(path.join(REPO_ROOT, 'contract.runelle')) },
      { name: 'token.runelle', buf: fs.readFileSync(path.join(REPO_ROOT, 'token.runelle')) },
      { name: 'runellec.runelle', buf: fs.readFileSync(RUNELLEC_SRC) },
      { name: 'runelle-fmt.runelle', buf: fs.readFileSync(FMT_SRC) },
      { name: 'runelle-check.runelle', buf: fs.readFileSync(CHECK_SRC) },
      {
        name: 'spell-geis-modea',
        buf: Buffer.from('// Mode A geis\nsystem\nart guard_val(v:Int)->Int {\ngeis lt(0,v)\nreturn add(v,1)\n}\nart main()->Int { return guard_val(1) }\n'),
      },
      {
        name: 'spell-geis-modeb',
        buf: Buffer.from('// Mode B geis\ndomain d\nexport art inc(v:Int)->Int { geis lt(0,v) return add(v,1) }\n'),
      },
    ];

    for (const tc of targets) {
      const f1 = runBounded(fmtRc3Exe, tc.buf, tmp);
      assert.equal(f1.status, 0, `fmt failed on ${tc.name}`);
      assert.equal(f1.stderr.length, 0);
      const f2 = runBounded(fmtRc3Exe, f1.stdout, tmp);
      assert.equal(f2.status, 0, `second fmt pass failed on ${tc.name}`);
      assert(f1.stdout.equals(f2.stdout), `fmt(fmt(x)) !== fmt(x) on ${tc.name}`);
      const fs3 = runBounded(fmtS3Exe, tc.buf, tmp);
      assert.equal(fs3.status, 0);
      assert(f1.stdout.equals(fs3.stdout), `stage3 vs runellec3 fmt diverged on ${tc.name}`);
    }
  });

  test('runelle-fmt preserves compilability and bit-identical runellec3 ELF64 output', { timeout: 30000 }, () => {
    // 1. Formatted runellec.runelle: idempotent, passes runelle-check, and compiles BIT-IDENTICALLY with runellec3!
    //    (Note: compacted 65,511 B runellec.runelle expands past #219 stage3's 65,536 B cap when pretty-printed,
    //     so stage3 compilation is checked when formatted length <= 65,536 B; runellec3 supports up to 131,072 B.)
    const fmtRc = runBounded(fmtRc3Exe, fs.readFileSync(RUNELLEC_SRC), tmp);
    assert.equal(fmtRc.status, 0);
    const fmtRc2 = runBounded(fmtRc3Exe, fmtRc.stdout, tmp);
    assert.equal(fmtRc2.status, 0);
    assert(fmtRc.stdout.equals(fmtRc2.stdout), 'fmt(fmt(runellec.runelle)) !== fmt(runellec.runelle)');
    const chkFmtRc = runBounded(checkRc3Exe, fmtRc.stdout, tmp);
    assert.equal(chkFmtRc.status, 0, `runelle-check rejected formatted runellec.runelle: ${chkFmtRc.stdout.toString()}`);
    assert.equal(chkFmtRc.stdout.toString('utf8'), 'OK\n');
    const fmtRcObj = runBounded(rc3Exe, fmtRc.stdout, tmp);
    assert.equal(fmtRcObj.status, 0);
    assert(fmtRcObj.stdout.equals(rc3ObjBuf), 'runellec3(fmt(runellec.runelle)) diverged from runellec3.o!');
    if (fmtRc.stdout.length <= 65536) {
      const fmtRcS3 = runBounded(stage3Exe, fmtRc.stdout, tmp);
      assert.equal(fmtRcS3.status, 0, 'stage3 failed to compile formatted runellec.runelle');
    }

    // 2. All 9/9 formatted stdlib modules compile BIT-IDENTICALLY via runellec3!
    const modeBCases = [
      ['json', ['json'], 'program input Bytes\nimport json.init_state\nimport json.is_error\nreturn if is_error(init_state()) { 0 } else { 1 }\n'],
      ['csv', ['csv'], 'program input Bytes\nimport csv.csv_init\nimport csv.csv_step\nimport csv.csv_finish\nfn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { csv_step(s,byte(input(),i)) } }\nreturn csv_finish(repeat(length(input()),csv_init(),st))\n'],
      ['utf8', ['utf8'], 'program input Bytes\nimport utf8.utf8_init\nimport utf8.utf8_step\nimport utf8.utf8_finish\nfn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { utf8_step(s,byte(input(),i)) } }\nreturn utf8_finish(repeat(length(input()),utf8_init(),st))\n'],
      ['bounds', ['bounds'], 'program input Bytes\nimport bounds.validIndex\nreturn if validIndex(byte(input(),0),length(input())) { 1 } else { 0 }\n'],
      ['scalar', ['scalar'], 'program input Bytes\nimport scalar.minimum\nimport scalar.maximum\nreturn add(minimum(byte(input(),0),byte(input(),1)),maximum(byte(input(),0),byte(input(),1)))\n'],
      ['ascii', ['ascii', 'bounds'], 'program input Bytes\nimport ascii.isDigit\nreturn if isDigit(byte(input(),0)) { 1 } else { 0 }\n'],
      ['decimal', ['decimal', 'ascii', 'bounds', 'scalar'], 'program input Bytes\nimport decimal.decodeDigit\nreturn decodeDigit(byte(input(),0))\n'],
      ['math', ['math'], 'program input Bytes\nimport math.gcd_int\nreturn gcd_int(byte(input(),0),byte(input(),1))\n'],
      ['signed', ['signed', 'decimal', 'ascii', 'bounds', 'scalar'], 'program input Bytes\nimport signed.decimalWidth\nreturn decimalWidth(sub(0,byte(input(),0)))\n'],
    ];
    for (const [label, mods, entry] of modeBCases) {
      const origParts = mods.map(m => readStdlib(m).buf);
      const fmtParts = origParts.map(buf => {
        const f = runBounded(fmtRc3Exe, buf, tmp);
        assert.equal(f.status, 0, `fmt failed on ${label}`);
        return f.stdout;
      });
      const fmtEntry = runBounded(fmtRc3Exe, Buffer.from(entry), tmp);
      assert.equal(fmtEntry.status, 0);
      const sep = Buffer.from('\n');
      const origCombined = Buffer.concat([...origParts.flatMap(b => [b, sep]), Buffer.from(entry)]);
      const fmtCombined = Buffer.concat([...fmtParts.flatMap(b => [b, sep]), fmtEntry.stdout]);

      const objOrig = runBounded(rc3Exe, origCombined, tmp);
      const objFmt = runBounded(rc3Exe, fmtCombined, tmp);
      assert.equal(objOrig.status, 0, `runellec3 failed on orig ${label}`);
      assert.equal(objFmt.status, 0, `runellec3 failed on formatted ${label}`);
      assert(objOrig.stdout.equals(objFmt.stdout), `formatted stdlib/${label}.runelle changed ELF64 output!`);
    }

    // 3. Formatted spell-syntax geis Mode A program compiles BIT-IDENTICALLY via runellec3!
    const geisSrc = Buffer.from('// spell geis\nsystem\nart guard_pos(v:Int)->Int {\ngeis lt(0,v)\nreturn add(v,64)\n}\nart main()->Int {\nwrite(guard_pos(read()))\nreturn 0\n}\n');
    const geisFmt = runBounded(fmtRc3Exe, geisSrc, tmp);
    assert.equal(geisFmt.status, 0);
    const geisObjOrig = runBounded(rc3Exe, geisSrc, tmp);
    const geisObjFmt = runBounded(rc3Exe, geisFmt.stdout, tmp);
    assert.equal(geisObjOrig.status, 0);
    assert.equal(geisObjFmt.status, 0);
    assert(geisObjOrig.stdout.equals(geisObjFmt.stdout), 'formatted spell-geis changed ELF64 output!');

    // 4. Formatted self-hosted tools & cross-compilers (fmt, check, arm64, win64, simd) are idempotent and compile BIT-IDENTICALLY via runellec3!
    for (const toolFile of [
      'runelle-fmt.runelle',
      'runelle-check.runelle',
      'runellec-arm64.runelle',
      'runellec-win64.runelle',
      'runellec-simd.runelle',
    ]) {
      const p = path.join(__dirname, toolFile);
      const origBuf = fs.readFileSync(p);
      const f1 = runBounded(fmtRc3Exe, origBuf, tmp);
      assert.equal(f1.status, 0, `fmt failed on ${toolFile}`);
      const f2 = runBounded(fmtRc3Exe, f1.stdout, tmp);
      assert.equal(f2.status, 0, `second fmt pass failed on ${toolFile}`);
      assert(f1.stdout.equals(f2.stdout), `fmt not idempotent on ${toolFile}`);
      const origObj = runBounded(rc3Exe, origBuf, tmp);
      const fmtObj = runBounded(rc3Exe, f1.stdout, tmp);
      assert.equal(origObj.status, 0, `runellec3 failed on orig ${toolFile}`);
      assert.equal(fmtObj.status, 0, `runellec3 failed on formatted ${toolFile}`);
      assert(fmtObj.stdout.equals(origObj.stdout), `runellec3(fmt(${toolFile})) diverged from runellec3(${toolFile})!`);
    }

    // 5. Formatted pure stdlib modules (math, signed) and spell-syntax strongest.runelle evaluate identically under runelle/pure.js!
    const { run } = require(path.join(REPO_ROOT, 'runelle', 'pure'));
    const fmtMath = runBounded(fmtRc3Exe, readStdlib('math').buf, tmp).stdout.toString('utf8');
    const fmtSigned = runBounded(fmtRc3Exe, readStdlib('signed').buf, tmp).stdout.toString('utf8');
    const fmtDecimal = runBounded(fmtRc3Exe, readStdlib('decimal').buf, tmp).stdout.toString('utf8');
    const fmtScalar = runBounded(fmtRc3Exe, readStdlib('scalar').buf, tmp).stdout.toString('utf8');
    const fmtAscii = runBounded(fmtRc3Exe, readStdlib('ascii').buf, tmp).stdout.toString('utf8');
    const fmtBounds = runBounded(fmtRc3Exe, readStdlib('bounds').buf, tmp).stdout.toString('utf8');
    const fmtStrongest = runBounded(fmtRc3Exe, fs.readFileSync(path.join(REPO_ROOT, 'examples', 'system', 'strongest.runelle')), tmp).stdout.toString('utf8');
    assert.equal(run('program\nimport math.gcd_int\nreturn gcd_int(48, 18)\n', undefined, [fmtMath]), 6);
    assert.equal(
      run('program\nimport signed.decimalWidth\nreturn decimalWidth(-42)\n', undefined, [
        fmtSigned, fmtDecimal, fmtScalar, fmtAscii, fmtBounds,
      ]),
      3
    );
    assert.equal(run(fmtStrongest), 250);
  });

  test('runelle-check accepts all 9 stdlib modules, spell-syntax geis files, examples, and self-hosted compiler/tools', { timeout: 15000 }, () => {
    const validCases = [
      ...ALL_STDLIB_NAMES.map(name => ({ name: `stdlib/${name}.runelle`, buf: readStdlib(name).buf })),
      ...['hero', 'strongest', 'choose', 'decimal', 'main', 'math', 'earliest', 'digits']
        .map(name => ({ name: `examples/system/${name}.runelle`, buf: fs.readFileSync(path.join(REPO_ROOT, 'examples', 'system', `${name}.runelle`)) })),
      { name: 'contract.runelle', buf: fs.readFileSync(path.join(REPO_ROOT, 'contract.runelle')) },
      { name: 'records.runelle', buf: fs.readFileSync(path.join(REPO_ROOT, 'records.runelle')) },
      { name: 'token.runelle', buf: fs.readFileSync(path.join(REPO_ROOT, 'token.runelle')) },
      { name: 'scan.runelle', buf: fs.readFileSync(path.join(REPO_ROOT, 'scan.runelle')) },
      { name: 'runellec.runelle', buf: fs.readFileSync(RUNELLEC_SRC) },
      { name: 'runelle-fmt.runelle', buf: fs.readFileSync(FMT_SRC) },
      { name: 'runelle-check.runelle', buf: fs.readFileSync(CHECK_SRC) },
      { name: 'bootstrap/compiler.runelle', buf: fs.readFileSync(path.join(BOOT, 'compiler.runelle')) },
      { name: 'geis-modea', buf: Buffer.from('// Mode A geis\nsystem\nart pos(x: Int) -> Int {\n  geis lt(0, x)\n  return x\n}\nart main() -> Int { return pos(1) }\n') },
      { name: 'geis-modeb-body', buf: Buffer.from('system input Bytes\nart checked(v: Int) -> Int { geis lt(0, v) return add(v, 10) }\nreturn checked(byte(input(), 0))\n') },
      { name: 'geis-modeb-prebody', buf: Buffer.from('system input Bytes\nart checked(v: Int) -> Int geis lt(0, v) { return add(v, 10) }\nreturn checked(byte(input(), 0))\n') },
      { name: 'geis-toplevel', buf: Buffer.from('system input Bytes\ngeis lt(0, length(input()))\nreturn byte(input(), 0)\n') },
      { name: 'int32-extrema', buf: Buffer.from('system\nart main() -> Int { return add(-2147483648, 2147483647) }\n') },
      { name: 'utf8-comments-strings', buf: Buffer.from('// café 日本語 🚀\nsystem strings\nart greet(x: Int) -> String { return "héllo ${x} \\u{2713}" }\nreturn greet(7)\n') },
    ];

    for (const tc of validCases) {
      const r1 = runBounded(checkRc3Exe, tc.buf, tmp);
      const r2 = runBounded(checkS3Exe, tc.buf, tmp);
      assert.equal(r1.status, 0, `runelle-check rejected valid ${tc.name}: ${r1.stdout.toString()}`);
      assert.equal(r1.stdout.toString('utf8'), 'OK\n');
      assert.equal(r1.stderr.length, 0);
      assert.equal(r2.status, 0, `stage3-built runelle-check rejected valid ${tc.name}`);
      assert.equal(r2.stdout.toString('utf8'), 'OK\n');
    }
  });

  test('runelle-check rejects negative fixtures (malformed, unbalanced, invalid header, overflow, bad UTF-8, bad sig/geis) with exit 2', { timeout: 15000 }, () => {
    const negCases = [
      ['empty', Buffer.alloc(0), /^ERR size/],
      ['invalid-header', Buffer.from('bogus\nfn main() -> Int { return 0 }\n'), /^ERR header/],
      ['missing-header', Buffer.from('fn main() -> Int { return 0 }\n'), /^ERR header/],
      ['module-missing-name', Buffer.from('module\nfn f() -> Int { return 1 }\n'), /^ERR header/],
      ['module-input-bytes', Buffer.from('module m input Bytes\nfn f() -> Int { return 1 }\n'), /^ERR header/],
      ['program-bad-input', Buffer.from('program input Int\nreturn 1\n'), /^ERR header/],
      ['unbalanced-brace', Buffer.from('system\nart main() -> Int { return 0\n'), /^ERR balance/],
      ['unbalanced-paren', Buffer.from('system\nart main() -> Int { return add(1, 2 }\n'), /^ERR balance/],
      ['unbalanced-bracket', Buffer.from('system\nart main() -> Int { return a[0 }\n'), /^ERR balance/],
      ['mismatched-delim', Buffer.from('system\nart main() -> Int { return add(1, 2] }\n'), /^ERR balance/],
      ['extra-close-brace', Buffer.from('system\nart main() -> Int { return 0 } }\n'), /^ERR balance/],
      ['overflow-pos-int32', Buffer.from('system\nart main() -> Int { return 2147483648 }\n'), /^ERR number/],
      ['overflow-neg-int32', Buffer.from('system\nart main() -> Int { return -2147483649 }\n'), /^ERR number/],
      ['overflow-huge-int', Buffer.from('system\nart main() -> Int { return 99999999999 }\n'), /^ERR number/],
      ['bad-token-at', Buffer.from('system\nart main() -> Int { return @1 }\n'), /^ERR token/],
      ['bad-token-num-suffix', Buffer.from('system\nart main() -> Int { return 123abc }\n'), /^ERR token/],
      ['bad-token-lone-slash', Buffer.from('system\nart main() -> Int { return 1 / 2 }\n'), /^ERR token/],
      ['bad-token-lone-minus', Buffer.from('system\nart main() -> Int { return - x }\n'), /^ERR token/],
      ['bad-unclosed-string', Buffer.from('system strings\nart s() -> String { return "oops\n" }\n'), /^ERR token/],
      ['bad-string-escape', Buffer.from('system strings\nart s() -> String { return "\\q" }\nreturn s()\n'), /^ERR token/],
      ['bad-string-interp', Buffer.from('system strings\nart s() -> String { return "${}" }\nreturn s()\n'), /^ERR token/],
      ['bad-utf8-overlong', Buffer.concat([Buffer.from('system\n// '), Buffer.from([0xc0, 0xaf]), Buffer.from('\nart main() -> Int { return 0 }\n')]), /^ERR utf8/],
      ['bad-utf8-surrogate', Buffer.concat([Buffer.from('system strings\nart s() -> String { return "'), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from('" }\nreturn s()\n')]), /^ERR utf8/],
      ['bad-utf8-truncated', Buffer.concat([Buffer.from('system\n// '), Buffer.from([0xe2, 0x82]), Buffer.from('\nart main() -> Int { return 0 }\n')]), /^ERR utf8/],
      ['bad-utf8-in-code', Buffer.concat([Buffer.from('system\n'), Buffer.from([0xc3, 0xa9]), Buffer.from('\n')]), /^ERR utf8/],
      ['bad-nul-byte', Buffer.from('system\x00\nart main() -> Int { return 0 }\n'), /^ERR utf8/],
      ['bad-sig-missing-arrow', Buffer.from('system\nart main() Int { return 0 }\n'), /^ERR sig/],
      ['bad-sig-missing-param-type', Buffer.from('system\nart f(x) -> Int { return x }\n'), /^ERR sig/],
      ['bad-sig-trailing-comma', Buffer.from('system\nart f(x: Int, ) -> Int { return x }\n'), /^ERR sig/],
      ['bad-sig-empty-body', Buffer.from('system\nart f() -> Int {}\n'), /^ERR sig/],
      ['bad-sig-export-const', Buffer.from('module m\nexport const X: Int = 1;\n'), /^ERR sig/],
      ['bad-geis-empty-return', Buffer.from('system\nart f(x: Int) -> Int { geis return x }\n'), /^ERR geis/],
      ['bad-geis-empty-brace', Buffer.from('system\nart f(x: Int) -> Int { geis }\n'), /^ERR geis/],
      ['bad-geis-empty-semi', Buffer.from('system\nart f(x: Int) -> Int { geis ; return x }\n'), /^ERR geis/],
      ['bad-geis-in-module', Buffer.from('module m\ngeis lt(0, 1)\n'), /^ERR geis/],
      ['bad-themed-requires', Buffer.from('system\nart f(x: Int) -> Int requires lt(0, x) { return x }\nreturn f(1)\n'), /^ERR syntax/],
      ['bad-authority-keyword', Buffer.from('program\nfn authority() -> Int { return 1 }\nreturn authority()\n'), /^ERR syntax/],
    ];

    for (const [name, buf, pattern] of negCases) {
      const r1 = runBounded(checkRc3Exe, buf, tmp);
      const r2 = runBounded(checkS3Exe, buf, tmp);
      assert.equal(r1.status, 2, `expected exit 2 for ${name}, got ${r1.status} (${r1.stdout.toString()})`);
      assert.match(r1.stdout.toString('utf8'), pattern, `unexpected diagnostic for ${name}: ${r1.stdout.toString()}`);
      assert.equal(r1.stderr.length, 0);
      assert.equal(r2.status, 2, `stage3-built runelle-check did not reject ${name} with exit 2`);
      assert.equal(r1.stdout.toString('utf8'), r2.stdout.toString('utf8'), `stage3 vs runellec3 diagnostic mismatch on ${name}`);
    }
  });

  test('runelle-standalone.sh works end-to-end under PATH=/usr/bin:/bin (fmt + check + build) with zero node/rustc/as', { timeout: 15000 }, () => {
    const cliEnvStrict = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmp, RUNELLE_BIN_DIR: binDir };
    const cliEnvPoison = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp, RUNELLE_BIN_DIR: binDir };

    // 1. fmt (stdout, --check, --in-place)
    const samplePath = path.join(tmp, 'sample-geis.runelle');
    fs.writeFileSync(samplePath, '// standalone fmt+check+build test\nsystem\nart checked(x:Int)->Int{\ngeis lt(0,x)\nreturn add(64,x)\n}\nart main()->Int{\nwrite(checked(read()))\nreturn 0\n}\n');

    const chkBefore = spawnSync('/bin/sh', [STANDALONE_SH, 'fmt', '--check', samplePath], { cwd: tmp, env: cliEnvStrict, timeout: 15000 });
    assert.equal(chkBefore.status, 1, 'fmt --check should exit 1 before formatting');

    const fmtOut = execFileSync('/bin/sh', [STANDALONE_SH, 'fmt', samplePath], { cwd: tmp, env: cliEnvStrict, encoding: 'utf8', timeout: 15000 });
    assert.match(fmtOut, /art checked\(x: Int\) -> Int \{/);
    assert.match(fmtOut, /  geis lt\(0, x\)/);

    execFileSync('/bin/sh', [STANDALONE_SH, 'fmt', '--in-place', samplePath], { cwd: tmp, env: cliEnvPoison, timeout: 15000 });
    const chkAfter = spawnSync('/bin/sh', [STANDALONE_SH, 'fmt', '--check', samplePath], { cwd: tmp, env: cliEnvStrict, timeout: 15000 });
    assert.equal(chkAfter.status, 0, 'fmt --check should exit 0 after --in-place');

    // 2. check (valid exit 0, invalid exit 2)
    const checkValid = execFileSync('/bin/sh', [STANDALONE_SH, 'check', samplePath], { cwd: tmp, env: cliEnvStrict, encoding: 'utf8', timeout: 15000 });
    assert.equal(checkValid, 'OK\n');

    const badPath = path.join(tmp, 'bad.runelle');
    fs.writeFileSync(badPath, 'system\nart broken(x: Int) -> Int { return 2147483648 }\n');
    const checkInvalid = spawnSync('/bin/sh', [STANDALONE_SH, 'check', badPath], { cwd: tmp, env: cliEnvStrict, encoding: 'utf8', timeout: 15000 });
    assert.equal(checkInvalid.status, 2);
    assert.match(checkInvalid.stderr, /ERR number/);

    // 3. build Mode A executable (verified under both strict PATH=/usr/bin:/bin and poison PATH!)
    const modeAExe = path.join(tmp, 'sample-geis-exe');
    execFileSync('/bin/sh', [STANDALONE_SH, 'build', samplePath, '-o', modeAExe], { cwd: tmp, env: cliEnvPoison, timeout: 15000 });
    assertLibcOnlyAndNoExecStack(modeAExe, cleanEnv);
    const maPass = runBounded(modeAExe, Buffer.from([1]), tmp);
    assert.equal(maPass.status, 0);
    assert.equal(maPass.stdout.toString('utf8'), 'A');
    const maTrap = runBounded(modeAExe, Buffer.from([0]), tmp);
    assert.equal(maTrap.status, 2, 'geis guard should trap with exit 2');

    // 4. build Mode B executable with --lib stdlib/csv.runelle under strict PATH=/usr/bin:/bin & poison PATH!
    const csvLibPath = path.join(tmp, 'csv.runelle');
    fs.writeFileSync(csvLibPath, readStdlib('csv').buf);
    const csvEntryPath = path.join(tmp, 'csv-entry.runelle');
    fs.writeFileSync(csvEntryPath, [
      'program input Bytes',
      'import csv.csv_init',
      'import csv.csv_step',
      'import csv.csv_finish',
      'fn st(s: Int, i: Int) -> Int {',
      '  return if lt(s, 0) { s } else { csv_step(s, byte(input(), i)) }',
      '}',
      'return csv_finish(repeat(length(input()), csv_init(), st))',
      '',
    ].join('\n'));
    const csvExe = path.join(tmp, 'csv-cli');
    const csvObj = path.join(tmp, 'csv-cli.o');
    execFileSync('/bin/sh', [
      STANDALONE_SH, 'build', '--lib', csvLibPath, csvEntryPath, '-o', csvExe, '--emit-obj', csvObj,
    ], { cwd: tmp, env: cliEnvPoison, timeout: 15000 });
    assertZeroRelocations(csvObj, cleanEnv);
    assertLibcOnlyAndNoExecStack(csvExe, cleanEnv);
    assert.equal(runBounded(csvExe, Buffer.from('a,b,c'), tmp).stdout.toString('utf8'), '1\n');
    assert.equal(runBounded(csvExe, Buffer.from('"unterm'), tmp).stdout.toString('utf8'), '0\n');

    // 5. build Mode B executable with --lib stdlib/utf8.runelle strictly under PATH=/usr/bin:/bin!
    const utf8LibPath = path.join(tmp, 'utf8.runelle');
    fs.writeFileSync(utf8LibPath, readStdlib('utf8').buf);
    const utf8EntryPath = path.join(tmp, 'utf8-entry.runelle');
    fs.writeFileSync(utf8EntryPath, [
      'program input Bytes',
      'import utf8.utf8_init',
      'import utf8.utf8_step',
      'import utf8.utf8_finish',
      'fn st(s: Int, i: Int) -> Int {',
      '  return if lt(s, 0) { s } else { utf8_step(s, byte(input(), i)) }',
      '}',
      'return utf8_finish(repeat(length(input()), utf8_init(), st))',
      '',
    ].join('\n'));
    const utf8Exe = path.join(tmp, 'utf8-cli');
    execFileSync('/bin/sh', [
      STANDALONE_SH, 'build', '--lib', utf8LibPath, utf8EntryPath, '-o', utf8Exe,
    ], { cwd: tmp, env: cliEnvStrict, timeout: 15000 });
    assertLibcOnlyAndNoExecStack(utf8Exe, cleanEnv);
    assert.equal(runBounded(utf8Exe, Buffer.from([0xc3, 0xa9]), tmp).stdout.toString('utf8'), '1\n');
    assert.equal(runBounded(utf8Exe, Buffer.from([0xc0, 0xaf]), tmp).stdout.toString('utf8'), '0\n');

    // 6. build Mode B .o directly with -o *.o under strict PATH=/usr/bin:/bin!
    const jsonLibPath = path.join(tmp, 'json.runelle');
    fs.writeFileSync(jsonLibPath, readStdlib('json').buf);
    const jsonEntryPath = path.join(tmp, 'json-entry.runelle');
    fs.writeFileSync(jsonEntryPath, 'program input Bytes\nimport json.init_state\nreturn init_state()\n');
    const jsonObjOut = path.join(tmp, 'json-direct.o');
    execFileSync('/bin/sh', [
      STANDALONE_SH, 'build', '--lib', jsonLibPath, jsonEntryPath, '-o', jsonObjOut,
    ], { cwd: tmp, env: cliEnvStrict, timeout: 15000 });
    assertZeroRelocations(jsonObjOut, cleanEnv);
    const syms = execFileSync('nm', ['-g', jsonObjOut], { encoding: 'utf8', env: cleanEnv, timeout: 15000 });
    assert.match(syms, /\bT runelle_bytes\b/);
  });
});
