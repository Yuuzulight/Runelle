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

const EFFECT_CHECK_JS = path.join(REPO_ROOT, 'tools', 'verify', 'effect-check.js');
const DOCS_PATH = path.join(REPO_ROOT, 'docs', 'EFFECTS_AND_VERIFY.md');
const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP_NATIVE = process.platform !== 'linux' || process.arch !== 'x64';

const stdlibPath = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);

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

function mustBounded(exe, input, cwd, env) {
  const r = runBounded(exe, [], { input, cwd, env });
  assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
  return r.stdout;
}

function runEffectCheck(args, cwd = REPO_ROOT) {
  const r = spawnSync(process.execPath, [EFFECT_CHECK_JS, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 << 20,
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

function bootstrapStage4Compilers(rootDir, env) {
  const dir = path.join(rootDir, 'stage4-boot');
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

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, env));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, env));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, env));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, env));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustBounded(rc1, rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustBounded(path.join(dir, 'rc2'), rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });

  // Bootstrap rc4_3 via stage4-build.sh
  const rc4OutDir = path.join(dir, 'rc4');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(dir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', rc4OutDir,
  ], { cwd: dir, env, timeout: 20000 });
  const rc4Exe = path.join(rc4OutDir, 'rc4_3');

  // Bootstrap rc4opt_3 (rc4_3 -> rc4opt_1 -> rc4opt_2 === rc4opt_3)
  const optDir = path.join(dir, 'rc4opt');
  fs.mkdirSync(optDir);
  const optSrc = fs.readFileSync(RC4OPT_SRC_PATH);
  const compileLinkOpt = (compiler, tag) => {
    const obj = path.join(optDir, `${tag}.o`);
    const exe = path.join(optDir, tag);
    fs.writeFileSync(obj, mustBounded(compiler, optSrc, optDir, env));
    execFileSync('cc', [rt4Obj, obj, '-Wl,-z,noexecstack', '-o', exe], { cwd: optDir, env, timeout: 15000 });
    return { obj, exe };
  };
  const opt1 = compileLinkOpt(rc4Exe, 'rc4opt_1');
  const opt2 = compileLinkOpt(opt1.exe, 'rc4opt_2');
  const opt3 = compileLinkOpt(opt2.exe, 'rc4opt_3');
  assert(fs.readFileSync(opt2.obj).equals(fs.readFileSync(opt3.obj)), 'rc4opt_2.o !== rc4opt_3.o');

  return {
    rc4Exe,
    rc4optExe: opt3.exe,
    rt4Obj,
  };
}

// ============================================================================
// Suite 1: Static Capability & Effect Verifier + Hygiene (Platform-Independent)
// ============================================================================

test.describe('Stage-4 Static Capability/Effect Verifier (tools/verify/effect-check.js)', () => {
  let tmp;

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-effects-test-'));
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. SHA256SUMS 73/73 pin integrity, deliverables present, and zero cross-worktree/home refs', () => {
    const shaLines = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS'), 'utf8')
      .trimEnd().split('\n').filter(Boolean);
    assert.equal(shaLines.length, 73);
    if (process.platform === 'linux') {
      const shaRes = spawnSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 20000,
      });
      assert.equal(shaRes.status, 0, `SHA256SUMS failed: ${shaRes.stderr}`);
    } else {
      const crypto = require('node:crypto');
      for (const line of shaLines) {
        const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
        assert(m, `Malformed SHA256SUMS line: ${line}`);
        const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO_ROOT, m[2]))).digest('hex');
        assert.equal(digest, m[1], `SHA-256 mismatch for ${m[2]}`);
      }
    }

    const deliverables = [
      EFFECT_CHECK_JS,
      stdlibPath('prop_test'),
      stdlibPath('model_check'),
      DOCS_PATH,
      __filename,
    ];
    const forbiddenPathNeedles = [
      'runelle-' + 'worktrees',
      '/home/' + 'antigravity',
    ];
    for (const file of deliverables) {
      assert(fs.existsSync(file), `missing deliverable: ${file}`);
      const content = fs.readFileSync(file, 'utf8');
      for (const needle of forbiddenPathNeedles) {
        assert(!content.includes(needle), `forbidden path reference found in ${file}`);
      }
    }
  });

  test('2. Valid annotated Standard and Spell multi-file programs pass with exact capability/fault reports', () => {
    const helperPath = path.join(tmp, 'helper_std.runelle');
    const mainPath = path.join(tmp, 'app_std.runelle');
    fs.writeFileSync(helperPath, `
      module app_helper

      //@pure
      //@fails overflow
      export fn double_plus_one(x: Int) -> Int {
        return x * 2 + 1
      }

      //@pure
      //@fails none
      export fn mix_bits(x: Int) -> Int {
        return (x ^ shr(x, 3)) & 255
      }

      //@needs fs, io
      //@fails io, bounds, overflow
      export fn check_and_log(path_h: Int) -> Int {
        let ex = io_file_exists(path_h)
        if ex != 0 {
          io_println("exists")
        }
        return ex
      }

      //@needs net, clock
      export fn probe_loopback() -> Int {
        let t0 = io_clock_ms()
        let fd = net_tcp_listen(0)
        if fd > 0 { net_tcp_close(fd) }
        return t0
      }
    `);
    fs.writeFileSync(mainPath, `
      program

      //@needs fs, io, net, clock, env, heap
      fn main() -> Int {
        let a = double_plus_one(20)
        let b = mix_bits(a)
        let s = str_from_i32(b)
        io_println(s)
        str_free(s)
        let _c = io_argc()
        let _e = check_and_log("/nonexistent-runelle-check")
        let _p = probe_loopback()
        return 0
      }
    `);

    const res = runEffectCheck([
      '--json',
      '--lib', stdlibPath('mem'),
      '--lib', stdlibPath('str'),
      '--lib', stdlibPath('io'),
      '--lib', stdlibPath('net'),
      '--lib', helperPath,
      mainPath,
    ]);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.summary.violationsCount, 0);
    assert.equal(report.summary.parseErrorsCount, 0);

    const byId = new Map(report.functions.map(f => [f.id, f]));
    assert.deepEqual(byId.get('app_helper::double_plus_one').inferredCapabilities, []);
    assert.deepEqual(byId.get('app_helper::double_plus_one').inferredFaults, ['overflow']);
    assert.deepEqual(byId.get('app_helper::mix_bits').inferredCapabilities, []);
    assert.deepEqual(byId.get('app_helper::mix_bits').inferredFaults, []);
    assert.deepEqual(byId.get('app_helper::check_and_log').inferredCapabilities, ['fs', 'io']);
    assert.deepEqual(byId.get('app_helper::probe_loopback').inferredCapabilities, ['clock', 'net']);
    assert.deepEqual(byId.get('main').inferredCapabilities, ['clock', 'env', 'fs', 'heap', 'io', 'net']);

    // Spell-syntax program with auto-stdlib resolution via `access io` & `access net`
    const spellPath = path.join(tmp, 'app_spell.runelle');
    fs.writeFileSync(spellPath, `
      domain spell_ops
      access io
      access net

      rune BASE: Int = 7

      form Counter (
        val: Int
      )

      aspect Mode {
        Idle,
        Active(n: Int)
      }

      //@pure
      //@faults overflow, geis
      grant art ward_add(x: Int) -> Int {
        geis x >= 0
        bind mut y = x + BASE
        set y = y + 1
        return y
      }

      //@invokes io, clock
      grant art herald(msg: Int) -> Int {
        bind t = invoke io_clock_ms()
        invoke io_println(msg)
        return t
      }

      system
      //@invokes io, clock
      art main() -> Int {
        bind v = invoke spell_ops::ward_add(10)
        geis v == 18
        invoke spell_ops::herald("spell-ok")
        return 0
      }
    `);

    const spellRes = runEffectCheck(['--json', spellPath]);
    assert.equal(spellRes.status, 0, `spell check failed:\n${spellRes.stdout}\n${spellRes.stderr}`);
    const spellReport = JSON.parse(spellRes.stdout);
    assert.equal(spellReport.ok, true);
    assert.equal(spellReport.summary.violationsCount, 0);
    const sById = new Map(spellReport.functions.map(f => [f.id, f]));
    assert.equal(sById.get('spell_ops::ward_add').syntax, 'spell');
    assert.equal(sById.get('spell_ops::ward_add').pure, true);
    assert.deepEqual(sById.get('spell_ops::ward_add').inferredCapabilities, []);
    assert.deepEqual(sById.get('spell_ops::herald').inferredCapabilities, ['clock', 'io']);
    assert.deepEqual(sById.get('main').inferredCapabilities, ['clock', 'io']);
  });

  test('3. Fail-closed rejection on transitive //@pure violations with exact file, line, and call chain', () => {
    const badPurePath = path.join(tmp, 'bad_pure.runelle');
    fs.writeFileSync(badPurePath, `
      program
      extern fn r4_proc_spawn(cmd: Int) -> Int

      fn leaf_fs(p: Int) -> Int { return io_file_read(p) }
      fn mid_fs(p: Int) -> Int { return leaf_fs(p) }

      //@pure
      fn pure_sneaky_fs(p: Int) -> Int {
        return mid_fs(p)
      }

      fn mid_net() -> Int { return net_tcp_listen(0) }
      //@pure
      fn pure_sneaky_net() -> Int {
        return mid_net()
      }

      //@pure
      fn pure_sneaky_clock() -> Int {
        return io_clock_ms()
      }

      //@pure
      fn pure_sneaky_io() -> Int {
        return io_println("leak")
      }

      //@pure
      fn pure_sneaky_env(k: Int) -> Int {
        return io_env(k)
      }

      //@pure
      fn pure_sneaky_proc(c: Int) -> Int {
        return r4_proc_spawn(c)
      }

      //@pure
      fn pure_sneaky_media() -> Int {
        return fb_create(8, 8)
      }

      fn main() -> Int { return 0 }
    `);

    const jsonRes = runEffectCheck([
      '--json',
      '--lib', stdlibPath('io'),
      '--lib', stdlibPath('net'),
      '--lib', stdlibPath('media'),
      badPurePath,
    ]);
    assert.equal(jsonRes.status, 1, `expected fail-closed exit 1, got ${jsonRes.status}`);
    const report = JSON.parse(jsonRes.stdout);
    assert.equal(report.ok, false);
    assert.equal(report.violations.length, 7);

    const findViol = fnName => report.violations.find(v => v.function === fnName);

    const vFs = findViol('pure_sneaky_fs');
    assert(vFs);
    assert.equal(vFs.kind, 'pure_violation');
    assert.equal(vFs.missingCapability, 'fs');
    assert.equal(vFs.file, badPurePath);
    assert.equal(vFs.line, 9);
    assert.equal(vFs.callChainText, 'pure_sneaky_fs -> mid_fs -> leaf_fs -> io::io_file_read -> r4_file_read');

    const vNet = findViol('pure_sneaky_net');
    assert(vNet);
    assert.equal(vNet.missingCapability, 'net');
    assert.equal(vNet.callChainText, 'pure_sneaky_net -> mid_net -> net::net_tcp_listen -> r4_tcp_listen');

    const vClock = findViol('pure_sneaky_clock');
    assert.equal(vClock.missingCapability, 'clock');
    assert.match(vClock.callChainText, /pure_sneaky_clock -> io::io_clock_ms -> r4_clock_ms/);

    const vIo = findViol('pure_sneaky_io');
    assert.equal(vIo.missingCapability, 'io');
    assert.match(vIo.callChainText, /pure_sneaky_io -> io::io_println -> (r4_print_h|r4_write)/);

    const vEnv = findViol('pure_sneaky_env');
    assert.equal(vEnv.missingCapability, 'env');
    assert.match(vEnv.callChainText, /pure_sneaky_env -> io::io_env -> r4_env/);

    const vProc = findViol('pure_sneaky_proc');
    assert.equal(vProc.missingCapability, 'proc');
    assert.equal(vProc.callChainText, 'pure_sneaky_proc -> r4_proc_spawn');

    const vMedia = findViol('pure_sneaky_media');
    assert.equal(vMedia.missingCapability, 'media');
    assert.equal(vMedia.callChainText, 'pure_sneaky_media -> media::fb_create -> r4_fb_create');

    // Verify human diagnostic mode writes structured errors to stderr and exits 1
    const humanRes = runEffectCheck([
      '--lib', stdlibPath('io'),
      '--lib', stdlibPath('net'),
      '--lib', stdlibPath('media'),
      badPurePath,
    ]);
    assert.equal(humanRes.status, 1);
    assert.match(humanRes.stderr, /error\[E_PURE\]: .*bad_pure\.runelle:9:/);
    assert.match(humanRes.stderr, /call chain: pure_sneaky_fs -> mid_fs -> leaf_fs -> io::io_file_read -> r4_file_read/);
  });

  test('4. Fail-closed rejection on undeclared //@needs, //@invokes, //@fails, unknown externs, and invalid pragmas', () => {
    const badCapsPath = path.join(tmp, 'bad_caps.runelle');
    fs.writeFileSync(badCapsPath, `
      program
      extern fn r4_unmapped_magic(x: Int) -> Int
      extern fn r4_net_dial(addr: Int) -> Int
      extern fn r4_tls_handshake(fd: Int) -> Int

      fn do_connect(p: Int) -> Int { return net_tcp_connect_loopback(p) }
      fn do_div(a: Int, b: Int) -> Int {
        geis b != 0
        return a / b
      }

      // Mutual recursion hiding a TLS network effect
      fn ping_a(n: Int) -> Int {
        if n <= 0 { return 0 }
        return pong_b(n - 1)
      }
      fn pong_b(n: Int) -> Int {
        if n == 1 { return r4_tls_handshake(n) }
        return ping_a(n - 1)
      }

      //@still
      art spell_mutual_rec_tls(n: Int) -> Int {
        return invoke ping_a(n)
      }

      //@needs fs
      fn claims_only_fs(p: Int) -> Int {
        let _ok = io_file_exists(p)
        return do_connect(8080)
      }

      //@needs fs
      fn claims_fs_calls_net_dial(a: Int) -> Int {
        return r4_net_dial(a)
      }

      //@invokes io
      art spell_claims_only_io(dir_h: Int) -> Int {
        invoke io_println(dir_h)
        bind _t = invoke io_clock_ms()
        return invoke io_mkdir(dir_h)
      }

      //@pure
      //@fails overflow
      fn claims_only_overflow(a: Int, b: Int) -> Int {
        return do_div(a, b)
      }

      //@needs fs
      fn calls_unknown_extern(x: Int) -> Int {
        return r4_unmapped_magic(x)
      }

      fn main() -> Int { return 0 }
    `);

    const res = runEffectCheck([
      '--json',
      '--lib', stdlibPath('io'),
      '--lib', stdlibPath('net'),
      badCapsPath,
    ]);
    assert.equal(res.status, 1);
    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, false);

    const vMutTls = report.violations.find(v => v.function === 'spell_mutual_rec_tls' && v.missingCapability === 'net');
    assert(vMutTls, 'expected mutual-recursion TLS net violation');
    assert.equal(vMutTls.kind, 'pure_violation');
    assert.equal(vMutTls.callChainText, 'spell_mutual_rec_tls -> ping_a -> pong_b -> r4_tls_handshake');

    const vNetDial = report.violations.find(v => v.function === 'claims_fs_calls_net_dial' && v.missingCapability === 'net');
    assert(vNetDial, 'expected r4_net_dial net violation');

    const vNet = report.violations.find(v => v.function === 'claims_only_fs' && v.missingCapability === 'net');
    assert(vNet, 'expected undeclared net violation');
    assert.equal(vNet.kind, 'undeclared_capability');
    assert.equal(vNet.callChainText, 'claims_only_fs -> do_connect -> net::net_tcp_connect_loopback -> r4_tcp_connect_loopback');

    const vSpellClock = report.violations.find(v => v.function === 'spell_claims_only_io' && v.missingCapability === 'clock');
    const vSpellFs = report.violations.find(v => v.function === 'spell_claims_only_io' && v.missingCapability === 'fs');
    assert(vSpellClock && vSpellFs, 'expected undeclared clock and fs violations in spell art');

    const vDiv0 = report.violations.find(v => v.function === 'claims_only_overflow' && v.missingFault === 'div0');
    const vGeis = report.violations.find(v => v.function === 'claims_only_overflow' && v.missingFault === 'geis');
    assert(vDiv0 && vGeis, 'expected undeclared div0 and geis fault violations');
    assert.equal(vDiv0.kind, 'undeclared_fault');

    const vUnknown = report.violations.find(v => v.function === 'calls_unknown_extern' && v.missingCapability === 'unknown');
    assert(vUnknown, 'unrecognized extern must fail closed with unknown capability');

    // Invalid capability name and contradictory //@pure + //@needs fail closed with exit 2
    const badPragmaPath = path.join(tmp, 'bad_pragma.runelle');
    fs.writeFileSync(badPragmaPath, `
      program
      //@needs warp_drive
      fn f1() -> Int { return 0 }

      //@pure
      //@needs fs
      fn f2() -> Int { return 0 }

      fn main() -> Int { return 0 }
    `);
    const pRes = runEffectCheck(['--json', badPragmaPath]);
    assert.equal(pRes.status, 2, `expected exit 2 on invalid pragma, got ${pRes.status}`);
    const pReport = JSON.parse(pRes.stdout);
    assert.equal(pReport.ok, false);
    assert(pReport.parseErrors.length >= 2);
  });

  test('5. Real stdlib/stage4/*.runelle audit is deterministic with 0 violations and 0 unresolved calls', () => {
    const stdlibFiles = fs.readdirSync(STDLIB_S4_DIR)
      .filter(f => f.endsWith('.runelle'))
      .sort()
      .map(f => path.join('stdlib', 'stage4', f));

    assert(stdlibFiles.length >= 13, `expected >= 13 stdlib/stage4 modules, got ${stdlibFiles.length}`);

    const run1 = runEffectCheck(['--json', ...stdlibFiles]);
    const run2 = runEffectCheck(['--json', ...stdlibFiles]);
    assert.equal(run1.status, 0, `stdlib audit failed:\n${run1.stdout}\n${run1.stderr}`);
    assert.equal(run1.stdout, run2.stdout, 'effect-check --json output must be bit-identical deterministic');

    const report = JSON.parse(run1.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.summary.violationsCount, 0);
    assert.equal(report.summary.parseErrorsCount, 0);

    const unresolved = report.functions.filter(f => f.unresolvedCalls.length > 0);
    assert.deepEqual(unresolved, [], `unexpected unresolved calls in stdlib: ${JSON.stringify(unresolved)}`);

    const byId = new Map(report.functions.map(f => [f.id, f]));
    assert.deepEqual(byId.get('io::io_file_read').inferredCapabilities, ['fs']);
    assert.deepEqual(byId.get('io::io_clock_ms').inferredCapabilities, ['clock']);
    assert.deepEqual(byId.get('io::io_env').inferredCapabilities, ['env']);
    assert.deepEqual(byId.get('io::io_println').inferredCapabilities, ['io']);
    assert.deepEqual(byId.get('net::net_tcp_listen').inferredCapabilities, ['net']);
    assert.deepEqual(byId.get('media::fb_create').inferredCapabilities, ['media']);
    assert.deepEqual(byId.get('media::fb_rgba').inferredCapabilities, []);
    assert.deepEqual(byId.get('hash::u32_add').inferredCapabilities, []);
    assert.deepEqual(byId.get('hashmap::map_hash_i32').inferredCapabilities, []);
    assert.deepEqual(byId.get('vec::vec_push').inferredCapabilities, ['heap']);
    assert.deepEqual(byId.get('prop_test::pt_u32_add').inferredCapabilities, []);
    assert.deepEqual(byId.get('prop_test::rng_range').inferredCapabilities, ['heap']);
    assert.deepEqual(byId.get('prop_test::prop_report_fail').inferredCapabilities, ['heap', 'io']);
    assert.deepEqual(byId.get('model_check::mc_pack4').inferredCapabilities, []);
    assert.deepEqual(byId.get('model_check::mc_enqueue_step').inferredCapabilities, ['heap']);
    assert.deepEqual(byId.get('model_check::mc_print_trace').inferredCapabilities, ['heap', 'io']);
  });
});

// ============================================================================
// Suite 2: Native Stage-4 Compilation & Execution via rc4_3 AND rc4opt_3
// ============================================================================

test.describe('Stage-4 Native Execution: Annotated Programs, Property Testing & Finite-State Model Checker', { skip: SKIP_NATIVE }, () => {
  let tmp;
  let cleanEnv;
  let rc4Exe;
  let rc4optExe;
  let rt4Obj;

  function buildAndRun(compilerExe, name, src, libs) {
    const srcPath = path.join(tmp, `${name}.runelle`);
    const exePath = path.join(tmp, name);
    fs.writeFileSync(srcPath, src);
    const args = [
      DRIVER_SH, 'build',
      '--rc4', compilerExe,
      '--runtime-obj', rt4Obj,
      ...libs.flatMap(l => ['--lib', l]),
      srcPath,
      '-o', exePath,
    ];
    execFileSync('/bin/sh', args, { cwd: tmp, env: cleanEnv, timeout: 20000 });
    assertCleanElfExe(exePath, cleanEnv);
    const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
    return {
      srcPath,
      exePath,
      status: res.status,
      stdout: res.stdout.toString('utf8'),
      stderr: res.stderr.toString('utf8'),
    };
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-verify-native-'));
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    const boot = bootstrapStage4Compilers(tmp, cleanEnv);
    rc4Exe = boot.rc4Exe;
    rc4optExe = boot.rc4optExe;
    rt4Obj = boot.rt4Obj;
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('6. Annotated Standard & Spell programs pass effect-check AND compile/run cleanly on rc4_3 and rc4opt_3', () => {
    const stdSrc = `
      program

      //@pure
      //@fails overflow
      fn tri(n: Int) -> Int {
        let mut s = 0
        let mut i = 1
        while i <= n {
          s = s + i
          i = i + 1
        }
        return s
      }

      //@needs io, heap
      fn main() -> Int {
        let v = tri(10)
        geis v == 55
        let txt = str_from_i32(v)
        io_println(txt)
        str_free(txt)
        return 0
      }
    `;
    const libs = ['mem', 'str', 'io'].map(stdlibPath);
    const r4 = buildAndRun(rc4Exe, 'ann_std_rc4', stdSrc, libs);
    const rOpt = buildAndRun(rc4optExe, 'ann_std_rc4opt', stdSrc, libs);
    assert.equal(r4.status, 0, r4.stderr);
    assert.equal(rOpt.status, 0, rOpt.stderr);
    assert.equal(r4.stdout, '55\n');
    assert.equal(rOpt.stdout, r4.stdout);

    const ecStd = runEffectCheck(['--json', ...libs.flatMap(l => ['--lib', l]), r4.srcPath]);
    assert.equal(ecStd.status, 0, ecStd.stdout);

    const spellSrc = `
      system

      //@pure
      //@faults overflow, geis
      art ward_square(n: Int) -> Int {
        geis n >= 0 && n <= 1000
        return n * n
      }

      //@invokes io, heap
      art main() -> Int {
        bind v = invoke ward_square(12)
        geis v == 144
        bind s = invoke str_from_i32(v)
        invoke io_println(s)
        invoke str_free(s)
        return 0
      }
    `;
    const s4 = buildAndRun(rc4Exe, 'ann_spell_rc4', spellSrc, libs);
    const sOpt = buildAndRun(rc4optExe, 'ann_spell_rc4opt', spellSrc, libs);
    assert.equal(s4.status, 0, s4.stderr);
    assert.equal(sOpt.status, 0, sOpt.stderr);
    assert.equal(s4.stdout, '144\n');
    assert.equal(sOpt.stdout, s4.stdout);

    const ecSpell = runEffectCheck(['--json', ...libs.flatMap(l => ['--lib', l]), s4.srcPath]);
    assert.equal(ecSpell.status, 0, ecSpell.stdout);
  });

  test('7. Pure-Runelle prop_test.runelle: 500+ passing cases, edge injection, negative/wide ranges on rc4_3 & rc4opt_3', () => {
    const propPassSrc = `
      program

      //@needs io, heap
      fn main() -> Int {
        let seed = 20261230

        // 1. Determinism check: identical seeds produce identical streams
        let r1 = rng_new(seed)
        let r2 = rng_new(seed)
        let r3 = rng_new(seed + 1)
        let mut diff_seen = 0
        let mut k = 0
        while k < 64 {
          let a = rng_next_u31(r1)
          let b = rng_next_u31(r2)
          let c = rng_next_u31(r3)
          geis a >= 0
          geis a == b
          if a != c { diff_seen = diff_seen + 1 }
          k = k + 1
        }
        geis diff_seen > 0
        rng_free(r1)
        rng_free(r2)
        rng_free(r3)

        // 2. Edge injection + 512-case str_from_i32 / str_to_i32 round-trip property
        let rng = rng_new(seed)
        let mut seen_zero = 0
        let mut seen_one = 0
        let mut seen_neg1 = 0
        let mut seen_min = 0
        let mut seen_max = 0
        let mut i = 0
        while i < 512 {
          let x = gen_edge_i32(rng, i, PT_INT_MIN, PT_INT_MAX)
          if x == 0 { seen_zero = 1 }
          if x == 1 { seen_one = 1 }
          if x == -1 { seen_neg1 = 1 }
          if x == PT_INT_MIN { seen_min = 1 }
          if x == PT_INT_MAX { seen_max = 1 }
          let s = str_from_i32(x)
          let back = str_to_i32(s)
          str_free(s)
          geis back == x
          i = i + 1
        }
        geis seen_zero == 1 && seen_one == 1 && seen_neg1 == 1 && seen_min == 1 && seen_max == 1
        prop_report_pass("str_i32_roundtrip", 512, seed)

        // 3. Negative and wide full-32-bit ranges without signed Int32 overflow
        let mut j = 0
        while j < 600 {
          let n1 = gen_i32_range(rng, -50, -10)
          geis n1 >= -50 && n1 <= -10
          let n2 = gen_i32_range(rng, -2000000000, 2000000000)
          geis n2 >= -2000000000 && n2 <= 2000000000
          let n3 = gen_i32_range(rng, -7, -7)
          geis n3 == -7
          j = j + 1
        }
        prop_report_pass("rng_negative_and_wide_ranges", 600, seed)

        // 4. ASCII string generator property (500 cases)
        let mut m = 0
        while m < 500 {
          let s = gen_ascii_str(rng, 0, 24)
          let sl = str_len(s)
          geis sl >= 0 && sl <= 24
          let mut p = 0
          while p < sl {
            let ch = str_byte(s, p)
            geis ch >= 32 && ch <= 126
            p = p + 1
          }
          let copy = str_from_lit(s)
          geis str_eq(s, copy) == 1
          str_free(copy)
          str_free(s)
          m = m + 1
        }
        prop_report_pass("ascii_str_roundtrip", 500, seed)

        // 5. Vec Int32 generator LIFO property (500 cases)
        let mut t = 0
        while t < 500 {
          let v = gen_vec_i32(rng, 0, 16, -500, 500)
          let n = vec_len(v)
          geis n >= 0 && n <= 16
          let rev = vec_with_cap(n)
          let mut idx = 0
          while idx < n {
            let elem = vec_get(v, idx)
            geis elem >= -500 && elem <= 500
            vec_push(rev, elem)
            idx = idx + 1
          }
          let mut back_i = n - 1
          while back_i >= 0 {
            let popped = vec_pop(rev)
            geis popped == vec_get(v, back_i)
            back_i = back_i - 1
          }
          geis vec_len(rev) == 0
          vec_free(rev)
          vec_free(v)
          t = t + 1
        }
        prop_report_pass("vec_i32_lifo", 500, seed)

        rng_free(rng)
        return 0
      }
    `;

    const libs = ['mem', 'vec', 'str', 'io', 'prop_test'].map(stdlibPath);
    const r4 = buildAndRun(rc4Exe, 'prop_pass_rc4', propPassSrc, libs);
    const rOpt = buildAndRun(rc4optExe, 'prop_pass_rc4opt', propPassSrc, libs);

    assert.equal(r4.status, 0, `rc4_3 prop pass failed:\n${r4.stdout}\n${r4.stderr}`);
    assert.equal(rOpt.status, 0, `rc4opt_3 prop pass failed:\n${rOpt.stdout}\n${rOpt.stderr}`);
    assert.equal(rOpt.stdout, r4.stdout, 'rc4_3 and rc4opt_3 prop_test outputs must match identically');
    assert.match(r4.stdout, /PROP PASS str_i32_roundtrip cases=512 seed=20261230/);
    assert.match(r4.stdout, /PROP PASS rng_negative_and_wide_ranges cases=600 seed=20261230/);
    assert.match(r4.stdout, /PROP PASS ascii_str_roundtrip cases=500 seed=20261230/);
    assert.match(r4.stdout, /PROP PASS vec_i32_lifo cases=500 seed=20261230/);

    const ecRes = runEffectCheck(['--json', ...libs.flatMap(l => ['--lib', l]), r4.srcPath]);
    assert.equal(ecRes.status, 0, ecRes.stdout);
  });

  test('8. Pure-Runelle prop_test.runelle: automatic counterexample shrinking to exact minimal thresholds (rc4_3 & rc4opt_3)', () => {
    const shrinkSrc = `
      program

      // Bug 1: fails for any x >= 100
      //@pure
      fn prop_under_100(x: Int) -> Int {
        return x < 100
      }

      // Bug 2: fails for any x <= -73
      //@pure
      fn prop_above_neg73(x: Int) -> Int {
        return x > -73
      }

      // Bug 3: fails for any pair (a, b) with a >= 40 && b >= 40 && a + b >= 120
      //@pure
      fn prop_pair_budget(a: Int, b: Int) -> Int {
        if a >= 40 && b >= 40 && (a + b) >= 120 { return 0 }
        return 1
      }

      // Bug 4: coupled equality bug failing iff a == b && a >= 50
      //@pure
      fn prop_pair_coupled(a: Int, b: Int) -> Int {
        if a == b && a >= 50 { return 0 }
        return 1
      }

      // Bug 5: fails for x <= -1000 (tests shrinking straight from INT_MIN without overflow)
      //@pure
      fn prop_above_neg1000(x: Int) -> Int {
        return x > -1000
      }

      //@needs io, heap
      fn main() -> Int {
        let seed = 424242
        let rng = rng_new(seed)

        // 1. Random search finds large failing x >= 100, then shrinks to EXACT 100
        let mut found_case = -1
        let mut orig_x = 0
        let mut i = 0
        while i < 200 {
          let x = gen_i32_range(rng, 1000, 200000)
          if prop_under_100(x) == 0 {
            found_case = i
            orig_x = x
            break
          }
          i = i + 1
        }
        geis found_case >= 0 && orig_x >= 1000
        let sh1 = shrink_i32_start(orig_x)
        while shrink_i32_has_next(sh1) != 0 {
          let cand = shrink_i32_next(sh1)
          if prop_under_100(cand) == 0 {
            shrink_i32_accept(sh1, cand)
          }
        }
        let min1 = shrink_i32_best(sh1)
        let steps1 = shrink_i32_steps(sh1)
        shrink_i32_free(sh1)
        geis min1 == 100 && steps1 > 0
        prop_report_fail("random_threshold_100", seed, found_case, orig_x, min1, steps1)

        // 2. Direct x = 98421 shrinks to EXACT 100
        let sh2 = shrink_i32_start(98421)
        while shrink_i32_has_next(sh2) != 0 {
          let cand = shrink_i32_next(sh2)
          if prop_under_100(cand) == 0 {
            shrink_i32_accept(sh2, cand)
          }
        }
        let min2 = shrink_i32_best(sh2)
        let steps2 = shrink_i32_steps(sh2)
        shrink_i32_free(sh2)
        geis min2 == 100 && steps2 <= 25
        prop_report_fail("direct_98421_threshold", seed, 0, 98421, min2, steps2)

        // 3. Negative random failing x <= -73 shrinks to EXACT -73
        let bad_neg = gen_i32_range(rng, -500000, -5000)
        geis prop_above_neg73(bad_neg) == 0
        let sh3 = shrink_i32_start(bad_neg)
        while shrink_i32_has_next(sh3) != 0 {
          let cand = shrink_i32_next(sh3)
          if prop_above_neg73(cand) == 0 {
            shrink_i32_accept(sh3, cand)
          }
        }
        let min3 = shrink_i32_best(sh3)
        let steps3 = shrink_i32_steps(sh3)
        shrink_i32_free(sh3)
        geis min3 == -73
        prop_report_fail("negative_threshold_73", seed, 1, bad_neg, min3, steps3)

        // 4. Pair shrinking (a + b >= 120 && a >= 40 && b >= 40) from large random pair
        let bad_a = gen_i32_range(rng, 2000, 50000)
        let bad_b = gen_i32_range(rng, 2000, 50000)
        geis prop_pair_budget(bad_a, bad_b) == 0
        let sh4 = shrink_pair_start(bad_a, bad_b)
        while shrink_pair_has_next(sh4) != 0 {
          let ca = shrink_pair_cand_a(sh4)
          let cb = shrink_pair_cand_b(sh4)
          shrink_pair_advance(sh4)
          if prop_pair_budget(ca, cb) == 0 {
            shrink_pair_accept(sh4, ca, cb)
          }
        }
        let min_a = shrink_pair_best_a(sh4)
        let min_b = shrink_pair_best_b(sh4)
        shrink_pair_free(sh4)
        geis min_a >= 40 && min_b >= 40 && (min_a + min_b) == 120
        prop_report_fail_pair("pair_budget_120", seed, 2, bad_a, bad_b, min_a, min_b)

        // 5. Coupled pair shrinking (a == b && a >= 50) from (98421, 98421) -> EXACT (50, 50)
        let sh5 = shrink_pair_start(98421, 98421)
        while shrink_pair_has_next(sh5) != 0 {
          let ca = shrink_pair_cand_a(sh5)
          let cb = shrink_pair_cand_b(sh5)
          shrink_pair_advance(sh5)
          if prop_pair_coupled(ca, cb) == 0 {
            shrink_pair_accept(sh5, ca, cb)
          }
        }
        let c_a = shrink_pair_best_a(sh5)
        let c_b = shrink_pair_best_b(sh5)
        shrink_pair_free(sh5)
        geis c_a == 50 && c_b == 50
        prop_report_fail_pair("pair_coupled_50", seed, 3, 98421, 98421, c_a, c_b)

        // 6. INT_MIN overflow-free shrink down to EXACT -1000
        let sh6 = shrink_i32_start(PT_INT_MIN)
        while shrink_i32_has_next(sh6) != 0 {
          let cand = shrink_i32_next(sh6)
          if prop_above_neg1000(cand) == 0 {
            shrink_i32_accept(sh6, cand)
          }
        }
        let min6 = shrink_i32_best(sh6)
        let steps6 = shrink_i32_steps(sh6)
        shrink_i32_free(sh6)
        geis min6 == -1000
        prop_report_fail("int_min_shrink_1000", seed, 4, PT_INT_MIN, min6, steps6)

        rng_free(rng)
        return 0
      }
    `;

    const libs = ['mem', 'vec', 'str', 'io', 'prop_test'].map(stdlibPath);
    const r4 = buildAndRun(rc4Exe, 'prop_shrink_rc4', shrinkSrc, libs);
    const rOpt = buildAndRun(rc4optExe, 'prop_shrink_rc4opt', shrinkSrc, libs);

    assert.equal(r4.status, 0, `rc4_3 shrink failed:\n${r4.stdout}\n${r4.stderr}`);
    assert.equal(rOpt.status, 0, `rc4opt_3 shrink failed:\n${rOpt.stdout}\n${rOpt.stderr}`);
    assert.equal(rOpt.stdout, r4.stdout, 'rc4_3 and rc4opt_3 shrink output must be bit-identical');

    assert.match(r4.stdout, /PROP FAIL random_threshold_100 seed=424242 case=0 original=\d+ shrunk=100 shrink_steps=\d+/);
    assert.match(r4.stdout, /PROP FAIL direct_98421_threshold seed=424242 case=0 original=98421 shrunk=100 shrink_steps=\d+/);
    assert.match(r4.stdout, /PROP FAIL negative_threshold_73 seed=424242 case=1 original=-\d+ shrunk=-73 shrink_steps=\d+/);
    assert.match(r4.stdout, /PROP FAIL pair_budget_120 seed=424242 case=2 original=\(\d+,\d+\) shrunk=\(\d+,\d+\)/);
    assert.match(r4.stdout, /PROP FAIL pair_coupled_50 seed=424242 case=3 original=\(98421,98421\) shrunk=\(50,50\)/);
    assert.match(r4.stdout, /PROP FAIL int_min_shrink_1000 seed=424242 case=4 original=-2147483648 shrunk=-1000 shrink_steps=\d+/);
  });

  test('9. Pure-Runelle model_check.runelle: sound mutex+queue exhaustive proof & buggy shortest counterexample trace (rc4_3 & rc4opt_3)', () => {
    const mcSrc = `
      program

      // State encoding via mc_pack4(p1, p2, lock, qlen):
      //   p1, p2 in {0=IDLE, 1=WAIT, 2=CRIT}
      //   lock   in {0=FREE, 1=HELD_BY_W1, 2=HELD_BY_W2}
      //   qlen   in {0, 1, 2} (capacity = 2)
      const ACT_W1_REQ: Int = 1
      const ACT_W1_ENTER: Int = 2
      const ACT_W1_PRODUCE_REL: Int = 3
      const ACT_W2_REQ: Int = 4
      const ACT_W2_ENTER: Int = 5
      const ACT_W2_CONSUME_REL: Int = 6
      const ACT_W2_BUGGY_ENTER: Int = 7

      //@pure
      fn inv_ok(st: Int) -> Int {
        let p1 = mc_unpack_byte(st, 3)
        let p2 = mc_unpack_byte(st, 2)
        let lk = mc_unpack_byte(st, 1)
        let ql = mc_unpack_byte(st, 0)
        // Mutual exclusion: never both in CRIT
        if p1 == 2 && p2 == 2 { return 0 }
        // Ownership: CRIT requires holding lock
        if p1 == 2 && lk != 1 { return 0 }
        if p2 == 2 && lk != 2 { return 0 }
        // Bounded queue capacity
        if ql > 2 { return 0 }
        return 1
      }

      //@needs io, heap
      fn run_protocol(inject_bug: Int) -> Int {
        let mc = mc_new(4096, 64)
        mc_register_action(mc, ACT_W1_REQ, "w1_req")
        mc_register_action(mc, ACT_W1_ENTER, "w1_enter")
        mc_register_action(mc, ACT_W1_PRODUCE_REL, "w1_produce_rel")
        mc_register_action(mc, ACT_W2_REQ, "w2_req")
        mc_register_action(mc, ACT_W2_ENTER, "w2_enter")
        mc_register_action(mc, ACT_W2_CONSUME_REL, "w2_consume_rel")
        mc_register_action(mc, ACT_W2_BUGGY_ENTER, "w2_buggy_enter")

        let init = mc_pack4(0, 0, 0, 0)
        mc_push_init(mc, init)

        let mut bad_found = 0
        let mut bad_state = 0

        while mc_has_next(mc) != 0 && bad_found == 0 {
          let st = mc_pop_state(mc)
          if inv_ok(st) == 0 {
            mc_record_violation(mc, st, 1)
            bad_found = 1
            bad_state = st
            break
          }
          if inject_bug == 0 {
            // In sound mode, assert geis safety invariant on EVERY reachable state!
            geis inv_ok(st) == 1
          }

          let p1 = mc_unpack_byte(st, 3)
          let p2 = mc_unpack_byte(st, 2)
          let lk = mc_unpack_byte(st, 1)
          let ql = mc_unpack_byte(st, 0)

          // Worker 1 (Producer) transitions
          if p1 == 0 {
            mc_enqueue_step(mc, st, ACT_W1_REQ, mc_pack4(1, p2, lk, ql))
          }
          if p1 == 1 && lk == 0 {
            mc_enqueue_step(mc, st, ACT_W1_ENTER, mc_pack4(2, p2, 1, ql))
          }
          if p1 == 2 {
            let nq = if ql < 2 { ql + 1 } else { ql }
            mc_enqueue_step(mc, st, ACT_W1_PRODUCE_REL, mc_pack4(0, p2, 0, nq))
          }

          // Worker 2 (Consumer) transitions
          if p2 == 0 {
            mc_enqueue_step(mc, st, ACT_W2_REQ, mc_pack4(p1, 1, lk, ql))
          }
          if p2 == 1 && lk == 0 {
            mc_enqueue_step(mc, st, ACT_W2_ENTER, mc_pack4(p1, 2, 2, ql))
          }
          if inject_bug != 0 && p2 == 1 && lk == 1 {
            // Buggy transition: ignores lock held by W1 and enters CRIT anyway!
            mc_enqueue_step(mc, st, ACT_W2_BUGGY_ENTER, mc_pack4(p1, 2, lk, ql))
          }
          if p2 == 2 {
            let nq = if ql > 0 { ql - 1 } else { 0 }
            mc_enqueue_step(mc, st, ACT_W2_CONSUME_REL, mc_pack4(p1, 0, 0, nq))
          }
        }

        if bad_found != 0 {
          let tlen = mc_trace_len(mc, bad_state)
          // Shortest path: w1_req -> w1_enter -> w2_req -> w2_buggy_enter (length 4)
          // or w1_req -> w2_req -> w1_enter -> w2_buggy_enter (length 4)
          geis tlen == 4
          let printed = mc_print_trace(mc, bad_state)
          geis printed == 4
        } else {
          geis mc_explored(mc) >= 15
          geis mc_dedup_hits(mc) > 0
          geis mc_truncated(mc) == 0
        }

        let viols = mc_stats(mc)
        mc_free(mc)
        return viols
      }

      //@needs io, heap
      fn main() -> Int {
        let v_sound = run_protocol(0)
        geis v_sound == 0
        let v_buggy = run_protocol(1)
        geis v_buggy == 1
        return 0
      }
    `;

    const libs = ['vec', 'hashmap', 'io', 'model_check'].map(stdlibPath);
    const r4 = buildAndRun(rc4Exe, 'mc_mutex_rc4', mcSrc, libs);
    const rOpt = buildAndRun(rc4optExe, 'mc_mutex_rc4opt', mcSrc, libs);

    assert.equal(r4.status, 0, `rc4_3 model_check failed:\n${r4.stdout}\n${r4.stderr}`);
    assert.equal(rOpt.status, 0, `rc4opt_3 model_check failed:\n${rOpt.stdout}\n${rOpt.stderr}`);
    assert.equal(rOpt.stdout, r4.stdout, 'rc4_3 and rc4opt_3 model_check outputs must match identically');

    assert.match(r4.stdout, /MC PASS exhaustive explored=\d+ states=\d+ transitions=\d+ dedup=\d+ max_depth=\d+ violations=0/);
    assert.match(r4.stdout, /MC COUNTEREXAMPLE length=4/);
    assert.match(r4.stdout, /\(w2_buggy_enter\) -> state=\d+ \[VIOLATION\]/);
    assert.match(r4.stdout, /MC FAIL explored=\d+ states=\d+ transitions=\d+ dedup=\d+ max_depth=\d+ violations=1/);

    const ecRes = runEffectCheck(['--json', ...libs.flatMap(l => ['--lib', l]), r4.srcPath]);
    assert.equal(ecRes.status, 0, ecRes.stdout);
  });

  test('10. Spell-syntax token-bucket model checker: exhaustive sound proof, depth-bounded mode & shortest overflow trace', () => {
    const spellMcSrc = `
      system
      rune CAP: Int = 3
      rune ACT_REFILL: Int = 1
      rune ACT_TAKE1: Int = 2
      rune ACT_BURST2: Int = 3

      //@invokes io, heap
      art check_bucket(buggy: Int, max_d: Int) -> Int {
        bind mc = invoke mc_new(256, max_d)
        invoke mc_register_action(mc, ACT_REFILL, "refill")
        invoke mc_register_action(mc, ACT_TAKE1, "take1")
        invoke mc_register_action(mc, ACT_BURST2, "burst2")
        invoke mc_push_init(mc, 0)

        bind mut bad_seen = 0
        bind mut bad_st = 0

        while invoke mc_has_next(mc) != 0 && bad_seen == 0 {
          bind tok = invoke mc_pop_state(mc)
          if tok < 0 || tok > CAP {
            invoke mc_record_violation(mc, tok, 1)
            set bad_seen = 1
            set bad_st = tok
            break
          }
          if buggy == 0 {
            geis tok >= 0 && tok <= CAP
          }
          if buggy != 0 {
            // Bug: refills without clamping to CAP
            invoke mc_enqueue_step(mc, tok, ACT_REFILL, tok + 1)
          } else if tok < CAP {
            invoke mc_enqueue_step(mc, tok, ACT_REFILL, tok + 1)
          }
          if tok >= 1 {
            invoke mc_enqueue_step(mc, tok, ACT_TAKE1, tok - 1)
          }
          if tok >= 2 {
            invoke mc_enqueue_step(mc, tok, ACT_BURST2, tok - 2)
          }
        }

        if bad_seen != 0 {
          bind l = invoke mc_print_trace(mc, bad_st)
          geis l == 4
        }
        bind viols = invoke mc_stats(mc)
        invoke mc_free(mc)
        return viols
      }

      //@invokes io, heap
      art main() -> Int {
        bind v1 = invoke check_bucket(0, -1)
        geis v1 == 0
        bind v2 = invoke check_bucket(0, 2)
        geis v2 == 0
        bind v3 = invoke check_bucket(1, 10)
        geis v3 == 1
        return 0
      }
    `;

    const libs = ['vec', 'hashmap', 'io', 'model_check'].map(stdlibPath);
    const r4 = buildAndRun(rc4Exe, 'mc_spell_rc4', spellMcSrc, libs);
    const rOpt = buildAndRun(rc4optExe, 'mc_spell_rc4opt', spellMcSrc, libs);

    assert.equal(r4.status, 0, `spell mc rc4 failed:\n${r4.stdout}\n${r4.stderr}`);
    assert.equal(rOpt.status, 0, `spell mc rc4opt failed:\n${rOpt.stdout}\n${rOpt.stderr}`);
    assert.equal(rOpt.stdout, r4.stdout);

    assert.match(r4.stdout, /MC PASS exhaustive explored=4 states=4 .* violations=0/);
    assert.match(r4.stdout, /MC BOUNDED explored=3 states=3 .* violations=0 truncated=1/);
    assert.match(r4.stdout, /MC COUNTEREXAMPLE length=4/);
    assert.match(r4.stdout, /step 4: action=1 \(refill\) -> state=4 \[VIOLATION\]/);

    const ecRes = runEffectCheck(['--json', ...libs.flatMap(l => ['--lib', l]), r4.srcPath]);
    assert.equal(ecRes.status, 0, ecRes.stdout);
  });
});
