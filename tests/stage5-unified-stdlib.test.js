'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const REPO_ROOT = path.resolve(__dirname, '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const EFFECT_CHECK = path.join(REPO_ROOT, 'tools', 'verify', 'effect-check.js');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const NEW_STDLIB_MODS = ['regex', 'crypto', 'compress', 'toml_csv', 'btree_db', 'args'];

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV, timeout = 20000 } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout,
  });
  if (r.error) throw r.error;
  return r;
}

function makePoisonBin(workDir) {
  const poisonDir = path.join(workDir, 'poison-bin');
  fs.mkdirSync(poisonDir, { recursive: true });
  for (const name of ['node', 'rustc', 'as']) {
    const p = path.join(poisonDir, name);
    fs.writeFileSync(p, '#!/bin/sh\necho "POISONED:' + name + '" >&2\nexit 99\n', { mode: 0o755 });
  }
  return poisonDir;
}

function bootstrapAll(workDir) {
  const seedDir = path.join(workDir, 'seed');
  const binDir = path.join(workDir, 'bin');
  fs.mkdirSync(seedDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  const poisonDir = makePoisonBin(workDir);
  const poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', RUNELLE_BIN_DIR: binDir };

  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(seedDir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(seedDir, 'runtime.c'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c')));

  const entryObj = path.join(seedDir, 'entry.o');
  const runtimeObj = path.join(seedDir, 'runtime.o');
  const rt4Obj = path.join(binDir, 'runtime-stage4.o');
  const rtCliObj = path.join(binDir, 'runtime-stage4-cli.o');
  const rtFastObj = path.join(binDir, 'runtime-stage4-fast.o');

  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map((s) => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: seedDir, env: CLEAN_ENV, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: seedDir, env: CLEAN_ENV, timeout: 15000 });
  for (const [src, dst] of [
    ['runtime-stage4.c', rt4Obj],
    ['runtime-stage4-cli.c', rtCliObj],
    ['runtime-stage4-fast.c', rtFastObj],
  ]) {
    execFileSync('cc', [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
      '-c', path.join(STAGE4_DIR, src), '-o', dst,
    ], { env: CLEAN_ENV, timeout: 15000 });
  }

  // Bootstrap runellec3 -> rc4_3
  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const rc3Src = fs.readFileSync(path.join(X64_DIR, 'runellec.runelle'));
  fs.writeFileSync(path.join(seedDir, 'seed.js'), fs.readFileSync(path.join(BOOT_DIR, 'seed.js')));
  fs.writeFileSync(path.join(seedDir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: seedDir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(seedDir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: seedDir, env: CLEAN_ENV,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: seedDir, env: CLEAN_ENV, timeout: 15000,
    });
    return path.join(seedDir, name);
  };
  const mustRun = (exe, input, env = CLEAN_ENV) => {
    const r = runBounded(exe, [], { input, cwd: seedDir, env });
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
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: seedDir, env: CLEAN_ENV });
  const rc3Obj = path.join(seedDir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustRun(path.join(seedDir, 'rc2'), rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: seedDir, env: CLEAN_ENV });

  execFileSync('/bin/sh', [
    path.join(STAGE4_DIR, 'stage4-build.sh'), 'bootstrap',
    '--runellec3', path.join(seedDir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', binDir,
  ], { env: CLEAN_ENV, timeout: 30000 });

  const rc4 = path.join(binDir, 'rc4_3');
  const rc4optObj = path.join(seedDir, 'rc4opt.o');
  fs.writeFileSync(rc4optObj, mustRun(rc4, fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle')), poisonEnv));
  const rc4opt = path.join(binDir, 'rc4opt_3');
  execFileSync('cc', [rt4Obj, rc4optObj, '-Wl,-z,noexecstack', '-o', rc4opt], { env: poisonEnv });

  const buildTool = (srcFile, outName, compiler = rc4opt, extraObjs = []) => {
    const o = path.join(seedDir, `${outName}.o`);
    fs.writeFileSync(o, mustRun(compiler, fs.readFileSync(path.join(STAGE4_DIR, srcFile)), poisonEnv));
    const exe = path.join(binDir, outName);
    execFileSync('cc', [rt4Obj, ...extraObjs, o, '-Wl,-z,noexecstack', '-o', exe], { env: poisonEnv });
    return exe;
  };

  buildTool('runellec4-front.runelle', 'rc4_front');
  buildTool('runellec5-opt.runelle', 'rc5opt_3');
  buildTool('runellec4-dwarf.runelle', 'rc4_dwarf');
  buildTool('runellec4-win64.runelle', 'rc4_win64');
  buildTool('runellec4-win64-opt.runelle', 'rc4opt_win64');
  buildTool('runellec4-arm64.runelle', 'rc4_arm64');
  buildTool('runellec4-arm64-opt.runelle', 'rc4opt_arm64');
  buildTool('runellec-ptx.runelle', 'runellec_ptx');

  const uniFromRc4 = buildTool('runellec5-unified.runelle', 'runellec5-unified-rc4', rc4, [rtCliObj]);
  const uniFromOpt = buildTool('runellec5-unified.runelle', 'runellec5-unified', rc4opt, [rtCliObj]);

  return { workDir, seedDir, binDir, poisonEnv, rt4Obj, rtCliObj, rtFastObj, rc4, rc4opt, uniFromRc4, uniFromOpt };
}

function compileWithBoth(env, modNames, driverSrc, tag) {
  const parts = modNames.map((m) => fs.readFileSync(path.join(STDLIB_S4_DIR, `${m}.runelle`), 'utf8'));
  parts.push(driverSrc);
  const combined = parts.join('\n') + '\n';
  const out = {};
  for (const [label, comp] of [['rc4', env.rc4], ['opt', env.rc4opt]]) {
    const obj = path.join(env.seedDir, `${tag}_${label}.o`);
    const exe = path.join(env.seedDir, `${tag}_${label}`);
    const r = runBounded(comp, [], { input: combined, env: env.poisonEnv });
    assert.equal(r.status, 0, `${tag} (${label}) compile failed: ${r.stderr.toString()}`);
    fs.writeFileSync(obj, r.stdout);
    execFileSync('cc', [env.rt4Obj, obj, '-Wl,-z,noexecstack', '-o', exe], { env: env.poisonEnv });
    out[label] = exe;
  }
  return out;
}

function checkElfHygiene(exePath) {
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV });
  const needed = [...dyn.matchAll(/Shared library:\s*\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `unexpected NEEDED libs for ${exePath}: ${needed}`);
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV });
  assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exePath} stack must be RW (noexec)`);
}

let tc;

test.before(() => {
  if (SKIP) return;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s5-ustd-'));
  tc = bootstrapAll(workDir);
});

test.after(() => {
  if (tc && tc.workDir) fs.rmSync(tc.workDir, { recursive: true, force: true });
});

test('effect-check and export hygiene across unified driver and all 6 new stdlib modules', { skip: SKIP }, () => {
  const targets = [
    path.join(STAGE4_DIR, 'runellec5-unified.runelle'),
    ...NEW_STDLIB_MODS.map((m) => path.join(STDLIB_S4_DIR, `${m}.runelle`)),
  ];
  const r = spawnSync(process.execPath, [EFFECT_CHECK, '--json', ...targets], { encoding: 'utf8' });
  assert.equal(r.status, 0, `effect-check failed: ${r.stderr}\n${r.stdout}`);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.violations.length, 0);
  assert.equal(parsed.parseErrors.length, 0);

  // Confirm zero export name collisions across ALL stdlib/stage4/*.runelle modules
  const seen = new Map();
  for (const f of fs.readdirSync(STDLIB_S4_DIR).filter((n) => n.endsWith('.runelle')).sort()) {
    const txt = fs.readFileSync(path.join(STDLIB_S4_DIR, f), 'utf8');
    for (const m of txt.matchAll(/^(?:export|grant)\s+(?:const|rune|fn|art)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) {
      assert.equal(seen.has(m[1]), false, `duplicate export ${m[1]} in ${seen.get(m[1])} and ${f}`);
      seen.set(m[1], f);
    }
  }
});

test('runellec5-unified: multi-file topo/diamond, cycles, caret diagnostics, Stage-4.5, DWARF, cross & PTX', { skip: SKIP }, () => {
  checkElfHygiene(tc.uniFromRc4);
  checkElfHygiene(tc.uniFromOpt);

  const d = path.join(tc.workDir, 'uni-proj');
  fs.mkdirSync(d, { recursive: true });
  const uEnv = { ...tc.poisonEnv, RUNELLE_STDLIB_DIR: STDLIB_S4_DIR };

  // Diamond dependency graph + stdlib auto-discovery (Standard)
  fs.writeFileSync(path.join(d, 'leaf.runelle'), 'module leaf\nexport fn base_v() -> Int { return 10 }\n');
  fs.writeFileSync(path.join(d, 'left.runelle'), 'module left\nimport leaf\nexport fn fl() -> Int { return base_v() + 1 }\n');
  fs.writeFileSync(path.join(d, 'right.runelle'), 'module right\nimport leaf\nexport fn fr() -> Int { return base_v() + 2 }\n');
  const appPath = path.join(d, 'app.runelle');
  fs.writeFileSync(appPath, 'program\nimport left\nimport right\nimport str\nfn main() -> Int { let s = str_from_lit("ok") str_free(s) return fl() + fr() }\n');

  const depsRes = runBounded(tc.uniFromOpt, ['--print-deps', appPath], { env: uEnv });
  assert.equal(depsRes.status, 0, depsRes.stderr.toString());
  const deps = depsRes.stdout.toString().trim().split('\n');
  const leafIdx = deps.indexOf(path.join(d, 'leaf.runelle'));
  assert.ok(leafIdx >= 0, `missing leaf.runelle in ${deps}`);
  assert.equal(deps.filter((x) => x.endsWith('/leaf.runelle')).length, 1, 'diamond dep must appear once');
  assert.ok(leafIdx < deps.indexOf(path.join(d, 'left.runelle')));
  assert.ok(leafIdx < deps.indexOf(path.join(d, 'right.runelle')));
  assert.ok(deps.some((x) => x.endsWith('stdlib/stage4/str.runelle')));

  // Build & run via both rc4-built and rc4opt-built unified drivers
  const outRc5 = path.join(d, 'app_rc5');
  assert.equal(runBounded(tc.uniFromOpt, ['--backend', 'rc5', '-o', outRc5, appPath], { env: uEnv }).status, 0);
  checkElfHygiene(outRc5);
  assert.equal(runBounded(outRc5, [], { env: uEnv }).status, 23);

  const outRc4 = path.join(d, 'app_rc4');
  assert.equal(runBounded(tc.uniFromRc4, ['--backend', 'rc4', '-o', outRc4, appPath], { env: uEnv }).status, 0);
  assert.equal(runBounded(outRc4, [], { env: uEnv }).status, 23);

  // Spell multi-file `access` parity
  fs.writeFileSync(path.join(d, 'sleaf.runelle'), 'domain sleaf\ngrant art sbase() -> Int { return 10 }\n');
  fs.writeFileSync(path.join(d, 'sleft.runelle'), 'domain sleft\naccess sleaf\ngrant art sfl() -> Int { return sbase() + 1 }\n');
  fs.writeFileSync(path.join(d, 'sright.runelle'), 'domain sright\naccess sleaf\ngrant art sfr() -> Int { return sbase() + 2 }\n');
  const sAppPath = path.join(d, 'sapp.runelle');
  fs.writeFileSync(sAppPath, 'system\naccess sleft\naccess sright\nart main() -> Int { return sfl() + sfr() }\n');
  const sOut = path.join(d, 'sapp_rc5');
  const sr = runBounded(tc.uniFromOpt, ['--backend', 'rc5', '-o', sOut, sAppPath], { env: uEnv });
  assert.equal(sr.status, 0, sr.stderr.toString());
  assert.equal(runBounded(sOut, [], { env: uEnv }).status, 23);

  // Cycle detection (Standard import & Spell access) -> exit 2 + caret
  fs.writeFileSync(path.join(d, 'cyc_a.runelle'), 'module cyc_a\nimport cyc_b\nexport fn fa() -> Int { return 1 }\n');
  fs.writeFileSync(path.join(d, 'cyc_b.runelle'), 'module cyc_b\nimport cyc_a\nexport fn fb() -> Int { return 2 }\n');
  const cycStd = runBounded(tc.uniFromOpt, ['--check', path.join(d, 'cyc_a.runelle')], { env: uEnv });
  assert.equal(cycStd.status, 2);
  assert.match(cycStd.stderr.toString(), /cyc_b\.runelle:2:8: error: circular import cycle: cyc_a -> cyc_b -> cyc_a/);
  assert.match(cycStd.stderr.toString(), /\^/);

  fs.writeFileSync(path.join(d, 'scyc_a.runelle'), 'domain scyc_a\naccess scyc_b\ngrant art sa() -> Int { return 1 }\n');
  fs.writeFileSync(path.join(d, 'scyc_b.runelle'), 'domain scyc_b\naccess scyc_a\ngrant art sb() -> Int { return 2 }\n');
  const cycSpell = runBounded(tc.uniFromOpt, ['--check', path.join(d, 'scyc_a.runelle')], { env: uEnv });
  assert.equal(cycSpell.status, 2);
  assert.match(cycSpell.stderr.toString(), /circular import cycle: scyc_a -> scyc_b -> scyc_a/);
  assert.match(cycSpell.stderr.toString(), /\^/);

  // Missing module + caret syntax diagnostics
  const missPath = path.join(d, 'miss.runelle');
  fs.writeFileSync(missPath, 'program\nimport no_such_mod_xyz\nfn main() -> Int { return 0 }\n');
  const missR = runBounded(tc.uniFromOpt, ['--check', missPath], { env: uEnv });
  assert.equal(missR.status, 2);
  assert.match(missR.stderr.toString(), /miss\.runelle:2:8: error: cannot find imported module 'no_such_mod_xyz'/);
  assert.match(missR.stderr.toString(), /\^/);

  const badOp = path.join(d, 'bad_op.runelle');
  fs.writeFileSync(badOp, 'program\nfn main() -> Int {\n  let x = 1 +\n  return x\n}\n');
  const badOpR = runBounded(tc.uniFromOpt, ['--check', badOp], { env: uEnv });
  assert.equal(badOpR.status, 2);
  assert.match(badOpR.stderr.toString(), /bad_op\.runelle:3:13: error: expected expression after operator '\+'/);
  assert.match(badOpR.stderr.toString(), /3 \|   let x = 1 \+\n\s+\|             \^/);

  const badDelim = path.join(d, 'bad_delim.runelle');
  fs.writeFileSync(badDelim, 'program\nfn main() -> Int {\n  return (1 + 2]\n}\n');
  const badDelimR = runBounded(tc.uniFromOpt, ['--check', badDelim], { env: uEnv });
  assert.equal(badDelimR.status, 2);
  assert.match(badDelimR.stderr.toString(), /bad_delim\.runelle:3:16: error: mismatched delimiter '\]'/);

  // Automatic Stage-4.5 lowering (Standard & Spell: generics + ? + closures)
  const s45Std = path.join(d, 's45_std.runelle');
  fs.writeFileSync(s45Std, `program
enum Option<T> { Some(T), None }
fn add_via_clos(x: Option<Int>) -> Option<Int> {
  let v = x?
  let f = |a: Int| -> Int { return a + 10 }
  return Option::Some(f(v))
}
fn main() -> Int {
  match add_via_clos(Option::Some(32)) {
    Option::Some(n) => { return n }
    Option::None => { return 1 }
  }
}
`);
  const s45StdOut = path.join(d, 's45_std');
  const s45r = runBounded(tc.uniFromOpt, ['-v', '--backend', 'rc5', '-o', s45StdOut, s45Std], { env: uEnv });
  assert.equal(s45r.status, 0, s45r.stderr.toString());
  assert.match(s45r.stderr.toString(), /lowering Stage-4\.5 via rc4_front/);
  assert.equal(runBounded(s45StdOut, [], { env: uEnv }).status, 42);

  const s45Spell = path.join(d, 's45_spell.runelle');
  fs.writeFileSync(s45Spell, `system
aspect Option<T> { Some(T), None }
art add_via_clos(x: Option<Int>) -> Option<Int> {
  bind v = x?
  bind f = cast |a: Int| -> Int { return a + 10 }
  return Option::Some(f(v))
}
art main() -> Int {
  match add_via_clos(Option::Some(32)) {
    Option::Some(n) => { return n }
    Option::None => { return 1 }
  }
}
`);
  const s45SpellOut = path.join(d, 's45_spell');
  const s45sr = runBounded(tc.uniFromOpt, ['-v', '--backend', 'rc5', '-o', s45SpellOut, s45Spell], { env: uEnv });
  assert.equal(s45sr.status, 0, s45sr.stderr.toString());
  assert.match(s45sr.stderr.toString(), /lowering Stage-4\.5 via rc4_front/);
  assert.equal(runBounded(s45SpellOut, [], { env: uEnv }).status, 42);

  // DWARF v4 multi-file target
  const dwarfOut = path.join(d, 'app_dwarf');
  const dr = runBounded(tc.uniFromOpt, ['--backend', 'dwarf', '-o', dwarfOut, appPath], { env: uEnv });
  assert.equal(dr.status, 0, dr.stderr.toString());
  assert.equal(runBounded(dwarfOut, [], { env: uEnv }).status, 23);
  const dbgLine = execFileSync('readelf', ['--debug-dump=decodedline', dwarfOut], { encoding: 'utf8', env: CLEAN_ENV });
  assert.match(dbgLine, /leaf\.runelle/);
  assert.match(dbgLine, /app\.runelle/);

  // Remaining backend dispatches: rc4opt, win64, win64-opt, arm64, arm64-opt (ELF + Mach-O), ptx
  const outOpt = path.join(d, 'app_opt');
  assert.equal(runBounded(tc.uniFromOpt, ['--backend', 'rc4opt', '-o', outOpt, appPath], { env: uEnv }).status, 0);
  assert.equal(runBounded(outOpt, [], { env: uEnv }).status, 23);

  for (const wb of ['win64', 'win64-opt']) {
    const wp = path.join(d, `${wb}.obj`);
    assert.equal(runBounded(tc.uniFromOpt, ['--backend', wb, '-o', wp, appPath], { env: uEnv }).status, 0);
    assert.equal(fs.readFileSync(wp).readUInt16LE(0), 0x8664, `${wb} COFF AMD64 magic`);
  }
  for (const ab of ['arm64', 'arm64-opt']) {
    const ap = path.join(d, `${ab}_elf.o`);
    assert.equal(runBounded(tc.uniFromOpt, ['--backend', ab, '-o', ap, appPath], { env: uEnv }).status, 0);
    const elfBuf = fs.readFileSync(ap);
    assert.equal(elfBuf.readUInt32LE(0), 0x464c457f, `${ab} ELF magic`);
    assert.equal(elfBuf.readUInt16LE(18), 183, `${ab} EM_AARCH64`);
    const mp = path.join(d, `${ab}_macho.o`);
    assert.equal(runBounded(tc.uniFromOpt, ['--backend', ab, '--format', 'macho', '-o', mp, appPath], { env: uEnv }).status, 0);
    assert.equal(fs.readFileSync(mp).readUInt32LE(0), 0xfeedfacf, `${ab} Mach-O 64 magic`);
  }
  const ptxSrc = path.join(d, 'k.runelle');
  fs.writeFileSync(ptxSrc, 'program\n@gpu kernel fn add1(a: *const i32, n: Int) -> Int {\n  let id = tid()\n  return load_i32(a, id, n) + 1\n}\n');
  const ptxOut = path.join(d, 'k.ptx');
  const pr = runBounded(tc.uniFromOpt, ['--backend', 'ptx', '--arch', 'sm_120', '-o', ptxOut, ptxSrc], { env: uEnv });
  assert.equal(pr.status, 0, pr.stderr.toString());
  const ptxTxt = fs.readFileSync(ptxOut, 'utf8');
  assert.match(ptxTxt, /\.version 8\.0/);
  assert.match(ptxTxt, /\.target sm_120/);
  assert.match(ptxTxt, /\.visible \.entry runelle_add1/);
});

test('stdlib/stage4/regex.runelle: linear-time Thompson NFA & ReDoS immunity (< 50ms)', { skip: SKIP }, () => {
  const driver = `
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_alloc(bytes: Int) -> Int
extern fn r4_set8(h: Int, i: Int, v: Int) -> Int
extern fn r4_get32(h: Int, i: Int) -> Int
extern fn r4_clock_ms() -> Int

fn make_rep(ch: Int, n: Int) -> Int {
  let b = r4_alloc(n)
  let mut i = 0
  while i < n { r4_set8(b, i, ch) i = i + 1 }
  return b
}
fn make_aq(n: Int) -> Int {
  let b = r4_alloc(n * 3)
  let mut i = 0
  while i < n {
    r4_set8(b, i * 2, 97)
    r4_set8(b, i * 2 + 1, 63)
    i = i + 1
  }
  i = 0
  while i < n {
    r4_set8(b, n * 2 + i, 97)
    i = i + 1
  }
  return b
}
fn chk(cond: Int, code: Int) -> Int {
  if cond == 0 { return abort(code) }
  return 0
}
fn main() -> Int {
  chk(regex_match("foo", "xxfooyy") == 1, 10)
  chk(regex_match("^foo$", "foo") == 1, 11)
  chk(regex_match("^foo$", "xfoo") == 0, 12)
  chk(regex_match("a(b|c)+d?", "zzacbd") == 1, 13)
  chk(regex_match("^[a-z]+_\\\\d{0}$", "abc_") == 0, 14)
  chk(regex_full_match("\\\\d+-\\\\w+-\\\\s+", "42-ok_1- \\t") == 1, 15)
  chk(regex_match("[^0-9]+", "12345") == 0, 16)
  chk(regex_find("\\\\d+", "abc123def456") == 3, 17)
  let rng = regex_find_range("\\\\d+", "abc123def456", 0)
  chk(r4_get32(rng, 0) == 3 && r4_get32(rng, 1) == 6, 18)
  r4_free(rng)
  chk(regex_find_end("\\\\d+", "abc123def", 0) == 6, 19)
  let rep = regex_replace_all("\\\\d+", "a1b22c333", "#")
  let mut same = r4_len(rep) == 6
  if same != 0 {
    same = r4_get8(rep, 0) == 97 && r4_get8(rep, 1) == 35 && r4_get8(rep, 2) == 98 &&
           r4_get8(rep, 3) == 35 && r4_get8(rep, 4) == 99 && r4_get8(rep, 5) == 35
  }
  chk(same, 20)
  r4_free(rep)
  let bad = regex_compile("(unclosed")
  chk(regex_is_err(bad) == 1, 21)
  regex_free(bad)

  // ReDoS linear-time test: a?^25 a^25 and ((a+)+)b
  let p25 = make_aq(25)
  let s25 = make_rep(97, 25)
  chk(regex_full_match(p25, s25) == 1, 22)
  let s24b = make_rep(97, 25)
  r4_set8(s24b, 24, 98)
  chk(regex_full_match(p25, s24b) == 0, 23)
  let s30c = make_rep(97, 31)
  r4_set8(s30c, 30, 99)
  chk(regex_match("((a+)+)b", s30c) == 0, 24)
  r4_free(p25) r4_free(s25) r4_free(s24b) r4_free(s30c)
  r4_print_h("RX_OK\\n")
  return 0
}
`;
  const bins = compileWithBoth(tc, ['regex'], driver, 'rx');
  for (const [k, exe] of Object.entries(bins)) {
    const t0 = process.hrtime.bigint();
    const r = runBounded(exe, [], { env: tc.poisonEnv });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.equal(r.status, 0, `regex ${k} failed: ${r.stderr.toString()}`);
    assert.equal(r.stdout.toString(), 'RX_OK\n');
    assert.ok(ms < 50, `ReDoS regex (${k}) exceeded 50ms budget: ${ms.toFixed(2)}ms`);
  }
});

test('stdlib/stage4/crypto.runelle: RFC 4231, 6070 & 8439 vectors vs Node crypto', { skip: SKIP }, () => {
  // Expected outputs computed independently via Node crypto
  const rfc4231Cases = [
    ['0b'.repeat(20), Buffer.from('Hi There').toString('hex')],
    [Buffer.from('Jefe').toString('hex'), Buffer.from('what do ya want for nothing?').toString('hex')],
    ['aa'.repeat(20), 'dd'.repeat(50)],
    ['0102030405060708090a0b0c0d0e0f10111213141516171819', 'cd'.repeat(50)],
    ['aa'.repeat(131), Buffer.from('Test Using Larger Than Block-Size Key - Hash Key First').toString('hex')],
    ['aa'.repeat(131), Buffer.from('This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.').toString('hex')],
  ].map(([kHex, mHex]) => ({
    kHex, mHex,
    mac: crypto.createHmac('sha256', Buffer.from(kHex, 'hex')).update(Buffer.from(mHex, 'hex')).digest('hex'),
  }));

  const pbkdfKey = crypto.pbkdf2Sync('password', 'salt', 4096, 64, 'sha256').toString('hex');
  const pbkdf1 = crypto.pbkdf2Sync('password', 'salt', 1, 20, 'sha256').toString('hex');

  const aeadKey = '808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f';
  const aeadNonce = '070000004041424344454647';
  const aeadAad = '50515253c0c1c2c3c4c5c6c7';
  const aeadPt = Buffer.from("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
  const cipher = crypto.createCipheriv('chacha20-poly1305', Buffer.from(aeadKey, 'hex'), Buffer.from(aeadNonce, 'hex'), { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aeadAad, 'hex'));
  const ctWithTag = Buffer.concat([cipher.update(aeadPt), cipher.final(), cipher.getAuthTag()]).toString('hex');

  const chachaKey = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const chachaNonce = '000000000000004a00000000';
  const chachaPt = Buffer.from("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
  const chachaIv = Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.from(chachaNonce, 'hex')]);
  const chachaCiph = crypto.createCipheriv('chacha20', Buffer.from(chachaKey, 'hex'), chachaIv);
  const chachaOut = Buffer.concat([chachaCiph.update(chachaPt), chachaCiph.final()]).toString('hex');

  const driver = `
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, i: Int) -> Int
extern fn r4_set8(h: Int, i: Int, v: Int) -> Int

fn chk(cond: Int, code: Int) -> Int {
  if cond == 0 { return abort(code) }
  return 0
}
fn chk_hex(raw: Int, exp_hex: Int, code: Int) -> Int {
  let got = crypto_hex_encode(raw)
  chk(ct_eq(got, exp_hex) == 1, code)
  r4_free(got)
  return 0
}
fn main() -> Int {
  chk(ct_eq("abc", "abc") == 1, 1)
  chk(ct_eq("abc", "abd") == 0, 2)
  chk(ct_eq("abc", "ab") == 0, 3)

  ${rfc4231Cases.map((c, idx) => `
  let k${idx} = crypto_hex_decode("${c.kHex}")
  let m${idx} = crypto_hex_decode("${c.mHex}")
  let h${idx} = hmac_sha256_hex(k${idx}, m${idx})
  chk(ct_eq(h${idx}, "${c.mac}") == 1, ${10 + idx})
  r4_free(k${idx}) r4_free(m${idx}) r4_free(h${idx})`).join('\n')}

  let pk1 = pbkdf2_hmac_sha256("password", "salt", 1, 20)
  chk_hex(pk1, "${pbkdf1}", 30)
  r4_free(pk1)
  let pk2 = pbkdf2_hmac_sha256("password", "salt", 4096, 64)
  chk_hex(pk2, "${pbkdfKey}", 31)
  r4_free(pk2)

  let ck = crypto_hex_decode("${chachaKey}")
  let cn = crypto_hex_decode("${chachaNonce}")
  let cp = crypto_hex_decode("${chachaPt.toString('hex')}")
  let cx = chacha20_xor(ck, 1, cn, cp)
  chk_hex(cx, "${chachaOut}", 40)
  r4_free(ck) r4_free(cn) r4_free(cp) r4_free(cx)

  // RFC 8439 Section 2.5.2 Poly1305 vector
  let pkey = crypto_hex_decode("85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b")
  let pt2 = "Cryptographic Forum Research Group"
  let pmac = poly1305_mac(pkey, pt2)
  chk_hex(pmac, "a8061dc1305136c6c22b8baf0c0127a9", 50)
  r4_free(pkey) r4_free(pmac)

  // RFC 8439 Section 2.8.2 ChaCha20-Poly1305 AEAD seal/open + tamper rejection
  let ak = crypto_hex_decode("${aeadKey}")
  let an = crypto_hex_decode("${aeadNonce}")
  let aa = crypto_hex_decode("${aeadAad}")
  let ap = crypto_hex_decode("${aeadPt.toString('hex')}")
  let sealed = chacha20_poly1305_seal(ak, an, aa, ap)
  chk_hex(sealed, "${ctWithTag}", 60)
  let opened = chacha20_poly1305_open(ak, an, aa, sealed)
  chk(opened >= 0 && ct_eq(opened, ap) == 1, 61)
  r4_free(opened)
  // Flip 1 bit in ciphertext
  r4_set8(sealed, 0, r4_get8(sealed, 0) ^ 1)
  chk(chacha20_poly1305_open(ak, an, aa, sealed) == -1, 62)
  r4_set8(sealed, 0, r4_get8(sealed, 0) ^ 1)
  // Flip 1 bit in tag
  let slen = r4_len(sealed)
  r4_set8(sealed, slen - 1, r4_get8(sealed, slen - 1) ^ 1)
  chk(chacha20_poly1305_open(ak, an, aa, sealed) == -1, 63)
  // Truncated ciphertext+tag (< 16)
  let tiny = crypto_hex_decode("0102030405")
  chk(chacha20_poly1305_open(ak, an, aa, tiny) == -1, 64)
  r4_free(tiny) r4_free(sealed) r4_free(ak) r4_free(an) r4_free(aa) r4_free(ap)
  r4_print_h("CRYPTO_OK\\n")
  return 0
}
`;
  const bins = compileWithBoth(tc, ['crypto'], driver, 'crypto');
  for (const [k, exe] of Object.entries(bins)) {
    const r = runBounded(exe, [], { env: tc.poisonEnv });
    assert.equal(r.status, 0, `crypto ${k} failed (exit ${r.status}): ${r.stderr.toString()}`);
    assert.equal(r.stdout.toString(), 'CRYPTO_OK\n');
  }
});

test('stdlib/stage4/compress.runelle: CRC32, DEFLATE & GZIP bidirectional Node zlib interop', { skip: SKIP }, () => {
  const payloadText = 'Runelle Stage-5 unified compiler and batteries-included stdlib! '.repeat(64);
  const payloadBuf = Buffer.from(payloadText);
  const nodeDeflate = zlib.deflateRawSync(payloadBuf, { level: 9 });
  const nodeGzip = zlib.gzipSync(payloadBuf, { level: 6 });
  const expectedCrc = zlib.crc32(payloadBuf) | 0;

  const inRaw = path.join(tc.workDir, 'comp_in.bin');
  const inNodeDef = path.join(tc.workDir, 'comp_node.def');
  const inNodeGz = path.join(tc.workDir, 'comp_node.gz');
  const outRunDef = path.join(tc.workDir, 'comp_run.def');
  const outRunGz = path.join(tc.workDir, 'comp_run.gz');
  fs.writeFileSync(inRaw, payloadBuf);
  fs.writeFileSync(inNodeDef, nodeDeflate);
  fs.writeFileSync(inNodeGz, nodeGzip);

  const driver = `
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, i: Int) -> Int
extern fn r4_set8(h: Int, i: Int, v: Int) -> Int
extern fn r4_file_read(p: Int) -> Int
extern fn r4_file_write(p: Int, d: Int) -> Int

fn eq_b(a: Int, b: Int) -> Int {
  let n = r4_len(a)
  if n != r4_len(b) { return 0 }
  let mut i = 0
  while i < n { if r4_get8(a, i) != r4_get8(b, i) { return 0 } i = i + 1 }
  return 1
}
fn chk(cond: Int, code: Int) -> Int {
  if cond == 0 { return abort(code) }
  return 0
}
fn main() -> Int {
  let raw = r4_file_read("${inRaw}")
  chk(crc32(raw) == ${expectedCrc}, 1)
  let c0 = crc32_init()
  let c1 = crc32_update(c0, raw, 0, 100)
  let c2 = crc32_update(c1, raw, 100, r4_len(raw) - 100)
  chk(crc32_finish(c2) == ${expectedCrc}, 2)

  // Runelle compress -> saved for Node zlib.inflateRawSync / gunzipSync
  let rdef = deflate_compress(raw)
  chk(r4_len(rdef) < r4_len(raw), 3)
  let rinf = inflate_decompress(rdef)
  chk(rinf >= 0 && eq_b(rinf, raw) == 1, 4)
  r4_file_write("${outRunDef}", rdef)
  r4_free(rdef) r4_free(rinf)

  let rgz = gzip_compress(raw)
  let rgunz = gzip_decompress(rgz)
  chk(rgunz >= 0 && eq_b(rgunz, raw) == 1, 5)
  r4_file_write("${outRunGz}", rgz)
  // Flip 1 byte in CRC trailer -> must fail returning -1
  let gl = r4_len(rgz)
  r4_set8(rgz, gl - 6, r4_get8(rgz, gl - 6) ^ 1)
  chk(gzip_decompress(rgz) == -1, 6)
  r4_free(rgz) r4_free(rgunz)

  // Node zlib dynamic-Huffman outputs -> Runelle inflate/gunzip
  let ndef = r4_file_read("${inNodeDef}")
  let ninf = inflate_decompress(ndef)
  chk(ninf >= 0 && eq_b(ninf, raw) == 1, 7)
  r4_free(ndef) r4_free(ninf)

  let ngz = r4_file_read("${inNodeGz}")
  let ngunz = gzip_decompress(ngz)
  chk(ngunz >= 0 && eq_b(ngunz, raw) == 1, 8)
  r4_free(ngz) r4_free(ngunz)

  // Bad magic -> -1
  chk(gzip_decompress("not gzip data") == -1, 9)
  r4_free(raw)
  r4_print_h("ZIP_OK\\n")
  return 0
}
`;
  const bins = compileWithBoth(tc, ['compress'], driver, 'compress');
  for (const [k, exe] of Object.entries(bins)) {
    const r = runBounded(exe, [], { env: tc.poisonEnv });
    assert.equal(r.status, 0, `compress ${k} failed (exit ${r.status}): ${r.stderr.toString()}`);
    assert.equal(r.stdout.toString(), 'ZIP_OK\n');
    assert.deepEqual(zlib.inflateRawSync(fs.readFileSync(outRunDef)), payloadBuf);
    assert.deepEqual(zlib.gunzipSync(fs.readFileSync(outRunGz)), payloadBuf);
  }
});

test('stdlib/stage4/toml_csv.runelle: RFC 4180 CSV & TOML v1.0 round-trips', { skip: SKIP }, () => {
  const csvSample = 'name,note,score\r\n"Alice","hi, ""world""",42\r\n"Bob","line1\nline2",99\r\n';
  const tomlSample = [
    '# config',
    'title = "Runelle App"',
    'count = 1_000',
    'enabled = true',
    '[server]',
    'host = "127.0.0.1"',
    'port = 8080',
    'tls = { cert = "a.pem", verify = false }',
    '[[items]]',
    'name = "alpha"',
    '[[items]]',
    'name = "beta"',
    '',
  ].join('\n');

  const csvPath = path.join(tc.workDir, 'sample.csv');
  const tomlPath = path.join(tc.workDir, 'sample.toml');
  fs.writeFileSync(csvPath, csvSample);
  fs.writeFileSync(tomlPath, tomlSample);

  const driver = `
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, i: Int) -> Int
extern fn r4_file_read(p: Int) -> Int

fn seq(a: Int, b: Int) -> Int {
  let n = r4_len(a)
  if n != r4_len(b) { return 0 }
  let mut i = 0
  while i < n { if r4_get8(a, i) != r4_get8(b, i) { return 0 } i = i + 1 }
  return 1
}
fn chk(cond: Int, code: Int) -> Int {
  if cond == 0 { return abort(code) }
  return 0
}
fn main() -> Int {
  let csrc = r4_file_read("${csvPath}")
  let cdoc = csv_parse(csrc)
  chk(csv_is_err(cdoc) == 0 && csv_row_count(cdoc) == 3, 1)
  let c11 = csv_get(cdoc, 1, 1)
  chk(seq(c11, "hi, \\"world\\"") == 1, 2)
  r4_free(c11)
  let c21 = csv_get(cdoc, 2, 1)
  chk(seq(c21, "line1\\nline2") == 1, 3)
  r4_free(c21)
  let enc = csv_encode(cdoc)
  let cdoc2 = csv_parse(enc)
  chk(csv_is_err(cdoc2) == 0 && csv_row_count(cdoc2) == 3, 4)
  let c11b = csv_get(cdoc2, 1, 1)
  chk(seq(c11b, "hi, \\"world\\"") == 1, 5)
  r4_free(c11b) r4_free(enc) csv_free(cdoc2) csv_free(cdoc) r4_free(csrc)
  let bad_csv = csv_parse("\\"unterminated")
  chk(csv_is_err(bad_csv) == 1, 6)
  csv_free(bad_csv)

  let tsrc = r4_file_read("${tomlPath}")
  let tdoc = toml_parse(tsrc)
  chk(toml_is_err(tdoc) == 0, 10)
  let title = toml_get(tdoc, "title")
  chk(seq(title, "Runelle App") == 1, 11)
  r4_free(title)
  chk(toml_get_int(tdoc, "count", -1) == 1000, 12)
  chk(toml_get_bool(tdoc, "enabled", 0) == 1, 13)
  chk(toml_get_int(tdoc, "server.port", -1) == 8080, 14)
  let cert = toml_get(tdoc, "server.tls.cert")
  chk(seq(cert, "a.pem") == 1, 15)
  r4_free(cert)
  chk(toml_get_bool(tdoc, "server.tls.verify", 1) == 0, 16)
  let it1 = toml_get(tdoc, "items.1.name")
  chk(seq(it1, "beta") == 1, 17)
  r4_free(it1)
  let tenc = toml_encode(tdoc)
  let tdoc2 = toml_parse(tenc)
  chk(toml_is_err(tdoc2) == 0 && toml_get_int(tdoc2, "server.port", -1) == 8080, 18)
  r4_free(tenc) toml_free(tdoc2) toml_free(tdoc) r4_free(tsrc)
  let dup_toml = toml_parse("a = 1\\na = 2\\n")
  chk(toml_is_err(dup_toml) == 1, 19)
  toml_free(dup_toml)
  r4_print_h("DATA_OK\\n")
  return 0
}
`;
  const bins = compileWithBoth(tc, ['toml_csv'], driver, 'toml_csv');
  for (const [k, exe] of Object.entries(bins)) {
    const r = runBounded(exe, [], { env: tc.poisonEnv });
    assert.equal(r.status, 0, `toml_csv ${k} failed (exit ${r.status}): ${r.stderr.toString()}`);
    assert.equal(r.stdout.toString(), 'DATA_OK\n');
  }
});

test('stdlib/stage4/btree_db.runelle: 2,000-key CRUD, range scan, compact, WAL recovery & exit-2 tamper', { skip: SKIP }, () => {
  const dbPath = path.join(tc.workDir, 'test.rbt');
  const crashDb = path.join(tc.workDir, 'crash.rbt');
  const driver = `
program
extern fn r4_argc() -> Int
extern fn r4_argv(i: Int) -> Int
extern fn r4_print_h(h: Int) -> Int
extern fn r4_alloc(n: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, i: Int) -> Int
extern fn r4_set8(h: Int, i: Int, v: Int) -> Int

fn pad4_key(prefix: Int, num: Int) -> Int {
  let k = r4_alloc(6)
  r4_set8(k, 0, prefix)
  r4_set8(k, 1, 58)
  r4_set8(k, 2, 48 + ((num / 1000) % 10))
  r4_set8(k, 3, 48 + ((num / 100) % 10))
  r4_set8(k, 4, 48 + ((num / 10) % 10))
  r4_set8(k, 5, 48 + (num % 10))
  return k
}
fn seq(a: Int, b: Int) -> Int {
  let n = r4_len(a)
  if n != r4_len(b) { return 0 }
  let mut i = 0
  while i < n { if r4_get8(a, i) != r4_get8(b, i) { return 0 } i = i + 1 }
  return 1
}
fn chk(cond: Int, code: Int) -> Int {
  if cond == 0 { return abort(code) }
  return 0
}
fn main() -> Int {
  let mode = r4_argv(1)
  let path = r4_argv(2)
  if seq(mode, "open") != 0 {
    let db = btree_open(path)
    chk(btree_verify(db) == 1, 1)
    let mut i = 0
    while i < 150 {
      let k = pad4_key(119, i)
      chk(btree_has(db, k) == 1, 2)
      r4_free(k)
      i = i + 1
    }
    let badk = pad4_key(119, 999)
    chk(btree_has(db, badk) == 0, 3)
    r4_free(badk)
    btree_close(db)
    r4_print_h("RECOVER_OK\\n")
    return 0
  }
  if seq(mode, "crash") != 0 {
    let db = btree_open(path)
    let mut i = 0
    while i < 100 {
      let k = pad4_key(119, i)
      btree_put(db, k, "ckpt")
      r4_free(k)
      i = i + 1
    }
    btree_checkpoint(db)
    while i < 150 {
      let k = pad4_key(119, i)
      btree_put(db, k, "wal")
      r4_free(k)
      i = i + 1
    }
    // Simulate sudden process termination before close/checkpoint
    return abort(42)
  }

  let db = btree_open(path)
  chk(BTREE_PAGE_SIZE == 4096, 10)
  // 2,000 scrambled inserts
  let mut i = 0
  while i < 2000 {
    let id = (i * 733) % 2000
    let k = pad4_key(107, id)
    let v = pad4_key(118, id)
    chk(btree_put(db, k, v) == 1, 11)
    r4_free(k) r4_free(v)
    i = i + 1
  }
  chk(btree_count(db) == 2000, 12)
  chk(btree_page_count(db) >= 5, 13)
  chk(btree_verify(db) == 1, 14)

  // Verify range scan k:0100..k:0149
  let sc = btree_scan_new(db, "k:0100", "k:0149")
  let mut sc_n = 0
  while btree_scan_next(sc) != 0 {
    let sk = btree_scan_key(sc)
    let sv = btree_scan_val(sc)
    let ek = pad4_key(107, 100 + sc_n)
    let ev = pad4_key(118, 100 + sc_n)
    chk(seq(sk, ek) == 1 && seq(sv, ev) == 1, 15)
    r4_free(sk) r4_free(sv) r4_free(ek) r4_free(ev)
    sc_n = sc_n + 1
  }
  btree_scan_free(sc)
  chk(sc_n == 50, 16)

  // Delete 1,500 keys and verify compact shrinks page count
  btree_checkpoint(db)
  let pages_before = btree_page_count(db)
  i = 0
  while i < 1500 {
    let k = pad4_key(107, i)
    chk(btree_del(db, k) == 1, 17)
    r4_free(k)
    i = i + 1
  }
  chk(btree_count(db) == 500, 18)
  btree_compact(db)
  let pages_after = btree_page_count(db)
  chk(pages_after < pages_before, 19)
  chk(btree_verify(db) == 1, 20)
  let chk_k = pad4_key(107, 1999)
  let chk_v = btree_get(db, chk_k)
  let exp_v = pad4_key(118, 1999)
  chk(chk_v >= 0 && seq(chk_v, exp_v) == 1, 21)
  r4_free(chk_k) r4_free(chk_v) r4_free(exp_v)
  btree_close(db)
  r4_print_h("BTREE_OK\\n")
  return 0
}
`;
  const bins = compileWithBoth(tc, ['btree_db'], driver, 'btree');
  const exe = bins.opt;
  const r = runBounded(exe, ['crud', dbPath], { env: tc.poisonEnv });
  assert.equal(r.status, 0, `btree crud failed (exit ${r.status}): ${r.stderr.toString()}`);
  assert.equal(r.stdout.toString(), 'BTREE_OK\n');
  assert.equal(fs.statSync(dbPath).size % 4096, 0, 'DB file size must be multiple of 4096');

  // Crash recovery via WAL
  const cr = runBounded(exe, ['crash', crashDb], { env: tc.poisonEnv });
  assert.equal(cr.status, 42);
  assert.ok(fs.existsSync(crashDb + '.wal'));
  const rec = runBounded(exe, ['open', crashDb], { env: tc.poisonEnv });
  assert.equal(rec.status, 0, `WAL recovery failed: ${rec.stderr.toString()}`);
  assert.equal(rec.stdout.toString(), 'RECOVER_OK\n');

  // 1-byte corruption in main DB -> exit 2
  const corrupt = fs.readFileSync(dbPath);
  corrupt[100] ^= 0x01;
  const corruptPath = path.join(tc.workDir, 'corrupt.rbt');
  fs.writeFileSync(corruptPath, corrupt);
  assert.equal(runBounded(exe, ['open', corruptPath], { env: tc.poisonEnv }).status, 2);

  // Also ensure rc4_3-compiled btree runs clean
  const dbRc4 = path.join(tc.workDir, 'test_rc4.rbt');
  const r4 = runBounded(bins.rc4, ['crud', dbRc4], { env: tc.poisonEnv });
  assert.equal(r4.status, 0, `btree rc4 failed: ${r4.stderr.toString()}`);
});

test('stdlib/stage4/args.runelle: flags, options, subcommands, passthrough & live argv', { skip: SKIP }, () => {
  const driver = `
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, i: Int) -> Int

fn seq(a: Int, b: Int) -> Int {
  let n = r4_len(a)
  if n != r4_len(b) { return 0 }
  let mut i = 0
  while i < n { if r4_get8(a, i) != r4_get8(b, i) { return 0 } i = i + 1 }
  return 1
}
fn chk(cond: Int, code: Int) -> Int {
  if cond == 0 { return abort(code) }
  return 0
}
fn main() -> Int {
  let sp = args_new()
  args_add_flag(sp, "verbose", 118, "verbose output")
  args_add_opt(sp, "port", 112, "8080", "listen port")
  args_add_opt(sp, "out", 111, "", "output file")
  args_add_subcmd(sp, "build", "build target")

  let res = args_parse_argv(sp, 1)
  chk(args_is_err(res) == 0, 1)
  let sub = args_subcmd(res)
  chk(seq(sub, "build") == 1, 2)
  r4_free(sub)
  chk(args_has_flag(res, "verbose") == 1 && args_flag_count(res, "verbose") == 2, 3)
  chk(args_get_opt_int(res, "port", 0) == 9090, 4)
  let out = args_get_opt(res, "out")
  chk(seq(out, "a.bin") == 1, 5)
  r4_free(out)
  chk(args_pos_count(res) == 3, 6)
  chk(args_rest_count(res) == 2, 7)
  let r0 = args_rest_get(res, 0)
  chk(seq(r0, "--raw") == 1, 8)
  r4_free(r0)
  args_result_free(res)

  // Unknown subcommand error check
  let bad = args_list_new()
  args_list_push(bad, "nope")
  let br = args_parse_list(sp, bad)
  chk(args_is_err(br) == 1, 9)
  args_result_free(br)
  args_list_free(bad)

  let help = args_format_help(sp, "mytool")
  chk(r4_len(help) > 40, 10)
  r4_free(help)
  args_free(sp)
  r4_print_h("ARGS_OK\\n")
  return 0
}
`;
  const bins = compileWithBoth(tc, ['args'], driver, 'args');
  for (const [k, exe] of Object.entries(bins)) {
    const r = runBounded(exe, ['build', '-vv', '--port=9090', '-oa.bin', 'main.runelle', '--', '--raw', 'tail'], { env: tc.poisonEnv });
    assert.equal(r.status, 0, `args ${k} failed (exit ${r.status}): ${r.stderr.toString()}`);
    assert.equal(r.stdout.toString(), 'ARGS_OK\n');
  }
});
