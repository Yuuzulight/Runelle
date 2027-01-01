'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const PKG_STDLIB_MODS = ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'hash'];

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

function buildCombinedSource(entryPath) {
  const parts = PKG_STDLIB_MODS.map(m => fs.readFileSync(path.join(STDLIB_S4_DIR, `${m}.runelle`), 'utf8'));
  parts.push(fs.readFileSync(entryPath, 'utf8'));
  return parts.join('\n') + '\n';
}

function bootstrapToolchain(workDir) {
  const seedDir = path.join(workDir, 'seed');
  const binDir = path.join(workDir, 'bin');
  fs.mkdirSync(seedDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(seedDir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(seedDir, 'runtime.c'), runtimeSrc);

  const entryObj = path.join(seedDir, 'entry.o');
  const runtimeObj = path.join(seedDir, 'runtime.o');
  const rt4Obj = path.join(binDir, 'runtime-stage4.o');
  const rtAgentObj = path.join(binDir, 'runtime-stage4-agent-portable.o');
  const rtCliObj = path.join(binDir, 'runtime-stage4-cli.o');

  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: seedDir, env: CLEAN_ENV, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: seedDir, env: CLEAN_ENV, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
    '-c', path.join(STAGE4_DIR, 'runtime-stage4.c'), '-o', rt4Obj,
  ], { env: CLEAN_ENV, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
    '-c', path.join(STAGE4_DIR, 'runtime-stage4-agent-portable.c'), '-o', rtAgentObj,
  ], { env: CLEAN_ENV, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
    '-c', path.join(STAGE4_DIR, 'runtime-stage4-cli.c'), '-o', rtCliObj,
  ], { env: CLEAN_ENV, timeout: 15000 });

  // Bootstrap runellec3
  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const rc3Src = fs.readFileSync(path.join(X64_DIR, 'runellec.runelle'));
  fs.writeFileSync(path.join(seedDir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(seedDir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: seedDir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(seedDir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: seedDir,
      env: CLEAN_ENV,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: seedDir, env: CLEAN_ENV, timeout: 15000,
    });
    return path.join(seedDir, name);
  };
  const mustRun = (exe, input) => {
    const r = runBounded(exe, [], { input, cwd: seedDir, env: CLEAN_ENV });
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
    return r.stdout;
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(seedDir, 'seed.bin')));
  const hist = wrapLink('hist', mustRun(s0, histSrc));
  const s1 = wrapLink('s1', mustRun(hist, snapSrc));
  const s3 = wrapLink('s3', mustRun(s1, snapSrc));
  const rc1 = wrapLink('rc1', mustRun(s3, rc3Src));

  const rc2Obj = path.join(seedDir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustRun(rc1, rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: seedDir, env: CLEAN_ENV, timeout: 15000 });

  const rc3Obj = path.join(seedDir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustRun(path.join(seedDir, 'rc2'), rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: seedDir, env: CLEAN_ENV, timeout: 15000 });

  // Bootstrap rc4_3 via stage4-build.sh
  execFileSync('/bin/sh', [
    path.join(STAGE4_DIR, 'stage4-build.sh'), 'bootstrap',
    '--runellec3', path.join(seedDir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', binDir,
  ], { env: CLEAN_ENV, timeout: 30000 });

  const rc4 = path.join(binDir, 'rc4_3');

  // Compile rc4opt_3 via rc4_3
  const rc4optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
  const rc4optObj = path.join(seedDir, 'rc4opt.o');
  fs.writeFileSync(rc4optObj, mustRun(rc4, rc4optSrc));
  const rc4opt = path.join(binDir, 'rc4opt_3');
  execFileSync('cc', [rt4Obj, rc4optObj, '-Wl,-z,noexecstack', '-o', rc4opt], { env: CLEAN_ENV, timeout: 15000 });

  // Compile runelle-pkg natively
  const pkgComb = buildCombinedSource(path.join(STAGE4_DIR, 'runelle-pkg.runelle'));
  const pkgObj = path.join(seedDir, 'runelle-pkg.o');
  fs.writeFileSync(pkgObj, mustRun(rc4, pkgComb));
  const pkgBin = path.join(binDir, 'runelle-pkg');
  execFileSync('cc', [rt4Obj, rtCliObj, pkgObj, '-Wl,-z,noexecstack', '-o', pkgBin], { env: CLEAN_ENV, timeout: 15000 });

  // Compile runelle-cli.runelle with BOTH rc4_3 and rc4opt_3 (links against libc.so.6 only!)
  const cliComb = buildCombinedSource(path.join(STAGE4_DIR, 'runelle-cli.runelle'));
  const cliObjBase = path.join(seedDir, 'runelle-cli-base.o');
  fs.writeFileSync(cliObjBase, mustRun(rc4, cliComb));
  const cliBinBase = path.join(seedDir, 'runelle-base');
  execFileSync('cc', [rt4Obj, rtCliObj, cliObjBase, '-Wl,-z,noexecstack', '-o', cliBinBase], { env: CLEAN_ENV, timeout: 15000 });

  const cliObjOpt = path.join(seedDir, 'runelle-cli-opt.o');
  fs.writeFileSync(cliObjOpt, mustRun(rc4opt, cliComb));
  const cliBin = path.join(binDir, 'runelle');
  execFileSync('cc', [rt4Obj, rtCliObj, cliObjOpt, '-Wl,-z,noexecstack', '-o', cliBin], { env: CLEAN_ENV, timeout: 15000 });

  return { binDir, cliBin, cliBinBase, rc4, rc4opt, rt4Obj, rtAgentObj, rtCliObj, pkgBin };
}

test('Zero-Node native runelle CLI (rc4_3 & rc4opt_3) + reproducible release packaging & offline installer', { skip: SKIP }, () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-cli-dist-'));
  try {
    // 1. effect-check passes cleanly on runelle-cli.runelle
    const effOut = execFileSync(process.execPath, [
      path.join(REPO_ROOT, 'tools/verify/effect-check.js'),
      ...PKG_STDLIB_MODS.flatMap(m => ['--lib', path.join(STDLIB_S4_DIR, `${m}.runelle`)]),
      path.join(STAGE4_DIR, 'runelle-cli.runelle'),
    ], { encoding: 'utf8', timeout: 15000 });
    assert.match(effOut, /effect-check PASS/);

    // 2. Bootstrap toolchain & compile native runelle CLI with rc4_3 and rc4opt_3
    const tc = bootstrapToolchain(workDir);

    // Verify clean ELF binary (non-exec stack, NEEDED: [libc.so.6] only)
    const ph = execFileSync('readelf', ['-lW', tc.cliBin], { encoding: 'utf8', env: CLEAN_ENV });
    assert.match(ph, /GNU_STACK.* RW /);
    const dyn = execFileSync('readelf', ['-d', tc.cliBin], { encoding: 'utf8', env: CLEAN_ENV });
    const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
    assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED, got:\n${needed.join('\n')}`);
    assert.match(needed[0], /\[libc\.so\.6\]/);

    const cliEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: workDir };

    // 3. version & help (strictly zero Node, PATH=/usr/bin:/bin)
    const verBase = runBounded(tc.cliBinBase, ['version'], { env: cliEnv });
    const verOpt = runBounded(tc.cliBin, ['version'], { env: cliEnv });
    assert.equal(verBase.status, 0);
    assert.equal(verOpt.status, 0);
    assert.equal(verBase.stdout.toString(), verOpt.stdout.toString());
    assert.match(verOpt.stdout.toString(), /runelle 1\.1\.0/);

    const helpRes = runBounded(tc.cliBin, ['help'], { env: cliEnv });
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout.toString(), /migrate.*build.*run.*test.*pkg/s);

    // 4. init (Standard & Spell)
    const stdProj = path.join(workDir, 'proj_std');
    const spellProj = path.join(workDir, 'proj_spell');
    assert.equal(runBounded(tc.cliBin, ['init', stdProj, 'demo-std'], { env: cliEnv }).status, 0);
    assert.equal(runBounded(tc.cliBin, ['init', spellProj, 'demo-spell', '--spell'], { env: cliEnv }).status, 0);
    const stdPkgText = fs.readFileSync(path.join(stdProj, 'runelle.pkg'), 'utf8');
    assert.match(stdPkgText, /edition = 2026/);
    assert.match(stdPkgText, /min_runelle = 1\.1\.0/);
    assert.ok(fs.existsSync(path.join(spellProj, 'src/main.runelle')));

    // 5. fmt & fmt --check (idempotent)
    const fmtFile = path.join(workDir, 'messy.runelle');
    fs.writeFileSync(fmtFile, 'program\n  fn main() -> Int {   \nreturn 0\n\n\n}\n');
    const checkBefore = runBounded(tc.cliBin, ['fmt', fmtFile, '--check'], { env: cliEnv });
    assert.equal(checkBefore.status, 1, 'unformatted file should fail fmt --check with exit 1');
    assert.equal(runBounded(tc.cliBin, ['fmt', fmtFile], { env: cliEnv }).status, 0);
    assert.equal(runBounded(tc.cliBin, ['fmt', fmtFile, '--check'], { env: cliEnv }).status, 0);
    assert.equal(fs.readFileSync(fmtFile, 'utf8'), 'program\nfn main() -> Int {\n  return 0\n}\n');

    // 6. doc
    const docFile = path.join(workDir, 'api.runelle');
    fs.writeFileSync(docFile, [
      'program',
      '// Adds two numbers cleanly.',
      '//@pure',
      'export fn add_two(a: Int, b: Int) -> Int {',
      '  return a + b',
      '}',
    ].join('\n') + '\n');
    const docRes = runBounded(tc.cliBin, ['doc', docFile], { env: cliEnv });
    assert.equal(docRes.status, 0);
    assert.match(docRes.stdout.toString(), /## `export fn add_two\(a: Int, b: Int\) -> Int`/);
    assert.match(docRes.stdout.toString(), /\/\/@pure/);
    assert.match(docRes.stdout.toString(), /Adds two numbers cleanly\./);

    // 7. check (valid, delimiter error, unknown cap, //@pure violation)
    assert.equal(runBounded(tc.cliBin, ['check', docFile], { env: cliEnv }).status, 0);
    const badCheck = path.join(workDir, 'bad_check.runelle');
    fs.writeFileSync(badCheck, 'program\n//@needs teleport\nfn f() -> Int { return 0 }\n');
    assert.equal(runBounded(tc.cliBin, ['check', badCheck], { env: cliEnv }).status, 2);
    fs.writeFileSync(badCheck, 'program\n//@pure\nfn f(p: Int) -> Int {\n  return r4_file_read(p)\n}\n');
    assert.equal(runBounded(tc.cliBin, ['check', badCheck], { env: cliEnv }).status, 2);
    fs.writeFileSync(badCheck, 'program\nfn f() -> Int { return (1 + 2 }\n');
    assert.equal(runBounded(tc.cliBin, ['check', badCheck], { env: cliEnv }).status, 2);

    // 8. build (default, --opt, .o, project dir) + run with -- args + test
    const argsSrc = path.join(workDir, 'echo_args.runelle');
    fs.writeFileSync(argsSrc, [
      'program',
      'extern fn r4_argc() -> Int',
      'extern fn r4_argv(i: Int) -> Int',
      'extern fn r4_print_h(h: Int) -> Int',
      'extern fn r4_write(b: Int) -> Int',
      'fn main() -> Int {',
      '  let n = r4_argc()',
      '  let mut i = 1',
      '  while i < n {',
      '    r4_print_h(r4_argv(i))',
      '    r4_write(10)',
      '    i = i + 1',
      '  }',
      '  return 0',
      '}',
    ].join('\n') + '\n');

    const builtOut = path.join(workDir, 'echo_bin');
    const builtOpt = path.join(workDir, 'echo_opt');
    const builtObj = path.join(workDir, 'echo.o');
    assert.equal(runBounded(tc.cliBin, ['build', argsSrc, '-o', builtOut], { env: cliEnv }).status, 0);
    assert.equal(runBounded(tc.cliBin, ['build', argsSrc, '-o', builtOpt, '--opt'], { env: cliEnv }).status, 0);
    assert.equal(runBounded(tc.cliBin, ['build', argsSrc, '-o', builtObj], { env: cliEnv }).status, 0);
    assert.ok(fs.readFileSync(builtObj).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])));

    const runArgs = runBounded(tc.cliBin, ['run', argsSrc, '--', 'alpha', 'beta'], { env: cliEnv });
    assert.equal(runArgs.status, 0, runArgs.stderr.toString());
    assert.equal(runArgs.stdout.toString(), 'alpha\nbeta\n');

    const runStd = runBounded(tc.cliBin, ['run', stdProj], { env: cliEnv });
    assert.equal(runStd.status, 0, runStd.stderr.toString());
    assert.equal(runStd.stdout.toString(), 'hello from demo-std\n');

    const runSpell = runBounded(tc.cliBin, ['run', spellProj], { env: cliEnv });
    assert.equal(runSpell.status, 0, runSpell.stderr.toString());
    assert.equal(runSpell.stdout.toString(), 'hello from demo-spell\n');

    assert.equal(runBounded(tc.cliBin, ['build', stdProj], { env: cliEnv }).status, 0);
    assert.ok(fs.existsSync(path.join(stdProj, 'target', 'proj_std')));

    const testStd = runBounded(tc.cliBin, ['test', stdProj], { env: cliEnv });
    assert.equal(testStd.status, 0, testStd.stderr.toString());
    assert.match(testStd.stdout.toString(), /1\/1 passed/);

    const testSpell = runBounded(tc.cliBin, ['test', spellProj], { env: cliEnv });
    assert.equal(testSpell.status, 0, testSpell.stderr.toString());
    assert.match(testSpell.stdout.toString(), /1\/1 passed/);

    // 9. pkg subcommand passthrough + edition / min_runelle enforcement
    assert.equal(runBounded(tc.cliBin, ['pkg', 'lock', stdProj], { env: cliEnv }).status, 0);
    assert.equal(runBounded(tc.cliBin, ['pkg', 'verify-lock', stdProj], { env: cliEnv }).status, 0);

    const legacyProj = path.join(workDir, 'proj_legacy');
    fs.mkdirSync(path.join(legacyProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(legacyProj, 'runelle.pkg'), 'name = legacy_ok\nversion = 0.1.0\nentry = src/main.runelle\n');
    const legacyMain = [
      'system',
      '// requires Arcana.Read<Folio,Fixture> stays untouched in comment',
      'extern art r4_print_h(h: Int) -> Int',
      'art main() -> Int {',
      '  // legacy grant: Elysia.Read<OneSummary>',
      '  let msg = "requires program fn Arcana.Read<Folio,Fixture>"',
      '  r4_print_h(msg)',
      '  requires 1 == 1',
      '  return 0',
      '}',
    ].join('\n') + '\n';
    fs.writeFileSync(path.join(legacyProj, 'src/main.runelle'), legacyMain);
    assert.equal(runBounded(tc.cliBin, ['pkg', 'lock', legacyProj], { env: cliEnv }).status, 0);

    const badEdProj = path.join(workDir, 'proj_bad_ed');
    fs.mkdirSync(path.join(badEdProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badEdProj, 'runelle.pkg'), 'name = bad_ed\nversion = 0.1.0\nedition = 2099\nentry = src/main.runelle\n');
    fs.writeFileSync(path.join(badEdProj, 'src/main.runelle'), 'program\nfn main() -> Int { return 0 }\n');
    const badEdRes = runBounded(tc.cliBin, ['pkg', 'lock', badEdProj], { env: cliEnv });
    assert.equal(badEdRes.status, 2);
    assert.match(badEdRes.stderr.toString(), /unsupported Runelle edition/);

    const badMinProj = path.join(workDir, 'proj_bad_min');
    fs.mkdirSync(path.join(badMinProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badMinProj, 'runelle.pkg'), 'name = bad_min\nversion = 0.1.0\nmin_runelle = 9.0.0\nentry = src/main.runelle\n');
    fs.writeFileSync(path.join(badMinProj, 'src/main.runelle'), 'program\nfn main() -> Int { return 0 }\n');
    const badMinRes = runBounded(tc.cliBin, ['pkg', 'lock', badMinProj], { env: cliEnv });
    assert.equal(badMinRes.status, 2);
    assert.match(badMinRes.stderr.toString(), /newer Runelle compiler/);

    // 9b. runelle migrate (dry-run --check, --write, idempotency, comment/string preservation, grant aliases, dialect round-trip)
    const migDry = runBounded(tc.cliBin, ['migrate', legacyProj, '--check'], { env: cliEnv });
    assert.equal(migDry.status, 1, 'legacy project should fail migrate --check with exit 1');
    assert.equal(fs.readFileSync(path.join(legacyProj, 'runelle.pkg'), 'utf8').includes('edition ='), false);

    const migWrite = runBounded(tc.cliBin, ['migrate', legacyProj, '--write', '--to-edition', '2026'], { env: cliEnv });
    assert.equal(migWrite.status, 0, migWrite.stderr.toString());
    assert.match(fs.readFileSync(path.join(legacyProj, 'runelle.pkg'), 'utf8'), /edition = 2026/);
    const migratedMain = fs.readFileSync(path.join(legacyProj, 'src/main.runelle'), 'utf8');
    assert.ok(migratedMain.includes('// requires Arcana.Read<Folio,Fixture> stays untouched in comment'));
    assert.ok(migratedMain.includes('"requires program fn Arcana.Read<Folio,Fixture>"'));
    assert.ok(migratedMain.includes('  geis 1 == 1'));
    assert.equal(runBounded(tc.cliBin, ['migrate', legacyProj, '--check'], { env: cliEnv }).status, 0);

    const grantFile = path.join(workDir, 'grants.runelle');
    fs.writeFileSync(grantFile, 'Arcana.Read<Folio,Fixture> Elysia.Read<OneSummary> Aether.Local<Compare> Sylphira.Cue<Completion>\n');
    assert.equal(runBounded(tc.cliBin, ['migrate', grantFile, '--write'], { env: cliEnv }).status, 0);
    assert.equal(
      fs.readFileSync(grantFile, 'utf8'),
      'Host.Read<Snapshot> Host.Read<Text> Host.Transform<Compare> Host.Notify<Completion>\n'
    );
    assert.equal(runBounded(tc.cliBin, ['migrate', grantFile, '--check'], { env: cliEnv }).status, 0);

    const rtFile = path.join(workDir, 'roundtrip.runelle');
    fs.writeFileSync(rtFile, 'program\nfn helper(x: Int) -> Int { return x + 1 }\nfn main() -> Int { return helper(41) - 42 }\n');
    assert.equal(runBounded(tc.cliBin, ['migrate', rtFile, '--write', '--to-spell'], { env: cliEnv }).status, 0);
    const rtSpell = fs.readFileSync(rtFile, 'utf8');
    assert.match(rtSpell, /^system\nart helper/m);
    assert.equal(runBounded(tc.cliBin, ['run', rtFile], { env: cliEnv }).status, 0);
    assert.equal(runBounded(tc.cliBin, ['migrate', rtFile, '--write', '--to-standard'], { env: cliEnv }).status, 0);
    assert.match(fs.readFileSync(rtFile, 'utf8'), /^program\nfn helper/m);
    assert.equal(runBounded(tc.cliBin, ['run', rtFile], { env: cliEnv }).status, 0);

    // 10. Reproducible release packaging & SHA256SUMS + offline installer
    const outA = path.join(workDir, 'rel-a');
    const outB = path.join(workDir, 'rel-b');
    const pkgScript = path.join(REPO_ROOT, 'tools/release/package-release.js');
    execFileSync(process.execPath, [
      pkgScript, '--target', 'all', '--version', '1.2.3', '--source-date-epoch', '1704067200',
      '--bin-dir-for', `linux-x64=${tc.binDir}`, '--out', outA,
    ], { timeout: 30000 });
    execFileSync(process.execPath, [
      pkgScript, '--target', 'all', '--version', '1.2.3', '--source-date-epoch', '1704067200',
      '--bin-dir-for', `linux-x64=${tc.binDir}`, '--out', outB,
    ], { timeout: 30000 });

    const sumsA = fs.readFileSync(path.join(outA, 'SHA256SUMS'), 'utf8');
    const sumsB = fs.readFileSync(path.join(outB, 'SHA256SUMS'), 'utf8');
    assert.equal(sumsA, sumsB, 'SHA256SUMS must be byte-identical across repeated packaging runs');

    const manifest = JSON.parse(fs.readFileSync(path.join(outA, 'manifest.json'), 'utf8'));
    assert.equal(manifest.artifacts.length, 4);
    for (const art of manifest.artifacts) {
      const bufA = fs.readFileSync(path.join(outA, art.filename));
      const bufB = fs.readFileSync(path.join(outB, art.filename));
      assert.ok(bufA.equals(bufB), `Archive ${art.filename} must be byte-identical`);
      assert.equal(art.hasPrebuiltBinaries, art.target === 'linux-x64', `${art.filename} prebuilt flag mismatch`);
    }

    // Verify SHA256SUMS via sha256sum -c
    execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: outA, env: CLEAN_ENV, timeout: 15000 });

    // Verify ZIP archive integrity via python3 zipfile
    execFileSync('python3', ['-m', 'zipfile', '-t', path.join(outA, 'runelle-1.2.3-win64.zip')], { timeout: 15000 });

    // Verify offline installer extracts cleanly and rejects tampered checksum
    const installDir = path.join(workDir, 'installed');
    const linuxTar = path.join(outA, 'runelle-1.2.3-linux-x64.tar.gz');
    const goodSums = path.join(outA, 'SHA256SUMS');
    const instOk = runBounded('/bin/sh', [
      path.join(REPO_ROOT, 'scripts/install-runelle.sh'),
      '--archive', linuxTar, '--checksums', goodSums, '--prefix', installDir, '--no-path-hint',
    ], { env: cliEnv });
    assert.equal(instOk.status, 0, instOk.stderr.toString());

    const installedVer = runBounded(path.join(installDir, 'bin/runelle'), ['version'], { env: cliEnv });
    assert.equal(installedVer.status, 0);
    assert.match(installedVer.stdout.toString(), /runelle 1\.1\.0/);

    const badSums = path.join(workDir, 'BAD_SHA256SUMS');
    fs.writeFileSync(badSums, `${'0'.repeat(64)}  runelle-1.2.3-linux-x64.tar.gz\n`);
    const instBad = runBounded('/bin/sh', [
      path.join(REPO_ROOT, 'scripts/install-runelle.sh'),
      '--archive', linuxTar, '--checksums', badSums, '--prefix', path.join(workDir, 'installed-bad'),
    ], { env: cliEnv });
    assert.equal(instBad.status, 1, 'installer must fail on SHA-256 mismatch');

    // Sanity check PowerShell installer script exists and checks SHA256
    const ps1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts/install-runelle.ps1'), 'utf8');
    assert.match(ps1, /Get-FileHash/);
    assert.match(ps1, /Expand-Archive/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
