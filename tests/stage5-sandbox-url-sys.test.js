'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_SRC = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_SANDBOX_SRC = path.join(STAGE4_DIR, 'runtime-stage4-sandbox.c');
const EFFECT_CHECK = path.join(REPO_ROOT, 'tools', 'verify', 'effect-check.js');
const CROSS_VERIFY_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-sandbox-cross-verify.js');
const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const CLEAN_ENV = process.platform === 'linux' ? { PATH: '/usr/bin:/bin', LC_ALL: 'C' } : process.env;

const EXPECTED_RT_EXPORTS = [
  'r4_sb_run',
  'r4_sys_arch_id',
  'r4_sys_cpu_count',
  'r4_sys_is_dir',
  'r4_sys_list_dir',
  'r4_sys_mem_avail_mb',
  'r4_sys_mem_total_mb',
  'r4_sys_os_id',
  'r4_sys_pid',
  'r4_sys_stat_size',
].sort();

function hasCmd(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function extractExportedSymbols(cSrc) {
  const syms = new Set();
  const re = /^int32_t\s+(r4_(?:sb|sys)_[a-z0-9_]+)\s*\(/gm;
  let m;
  while ((m = re.exec(cSrc)) !== null) {
    syms.add(m[1]);
  }
  return [...syms].sort();
}

test('1. Symbol parity, platform guards, export uniqueness & hygiene across sandbox/url_policy/utf8', () => {
  const rtSrc = fs.readFileSync(RT_SANDBOX_SRC, 'utf8');
  assert.deepEqual(extractExportedSymbols(rtSrc), EXPECTED_RT_EXPORTS);

  // Platform-specific sandboxing primitives present
  assert.match(rtSrc, /PR_SET_NO_NEW_PRIVS/);
  assert.match(rtSrc, /RLIMIT_AS/);
  assert.match(rtSrc, /RLIMIT_DATA/);
  assert.match(rtSrc, /RLIMIT_CORE/);
  assert.match(rtSrc, /setsid\s*\(/);
  assert.match(rtSrc, /execve\s*\(/);
  assert.match(rtSrc, /kill\s*\(-pid,\s*SIGKILL\)/);
  assert.match(rtSrc, /CreateJobObjectA/);
  assert.match(rtSrc, /JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/);
  assert.match(rtSrc, /JobMemoryLimit/);
  assert.match(rtSrc, /CREATE_SUSPENDED/);
  assert.match(rtSrc, /AssignProcessToJobObject/);
  assert.match(rtSrc, /ResumeThread/);
  assert.match(rtSrc, /TerminateJobObject/);
  assert.match(rtSrc, /#if defined\(__linux__\)/);
  assert.match(rtSrc, /#elif defined\(__APPLE__\)/);
  assert.match(rtSrc, /#if defined\(_WIN32\)/);

  // Zero forbidden words or hardcoded host paths across all new deliverables
  const files = [
    RT_SANDBOX_SRC,
    path.join(STDLIB_S4_DIR, 'sandbox.runelle'),
    path.join(STDLIB_S4_DIR, 'url_policy.runelle'),
    path.join(STDLIB_S4_DIR, 'utf8.runelle'),
    CROSS_VERIFY_JS,
    path.join(STAGE4_DIR, 'STAGE4_SANDBOX_URL_SYS.md'),
  ];
  const forbidden = ['blo' + 'od', 'anom' + 'alyco', 'jkin' + 'drix', 'rat' + 'tle', 'runelle-' + 'worktrees/'];
  for (const fp of files) {
    const txt = fs.readFileSync(fp, 'utf8');
    const low = txt.toLowerCase();
    for (const w of forbidden) {
      assert.equal(low.includes(w), false, `Forbidden token '${w}' in ${path.basename(fp)}`);
    }
    assert.equal(/\/home\/[a-z0-9_-]+\//i.test(txt), false, `Hardcoded /home/<user>/ path in ${path.basename(fp)}`);
  }

  // Zero export collisions across ALL stdlib/stage4/*.runelle
  const seen = new Map();
  for (const name of fs.readdirSync(STDLIB_S4_DIR)) {
    if (!name.endsWith('.runelle')) continue;
    const txt = fs.readFileSync(path.join(STDLIB_S4_DIR, name), 'utf8');
    const re = /^\s*export\s+(?:fn|const|struct|enum|art|form|aspect)\s+([A-Za-z0-9_]+)/gm;
    let m;
    while ((m = re.exec(txt)) !== null) {
      const sym = m[1];
      assert.equal(seen.has(sym), false, `Duplicate export '${sym}' in ${name} and ${seen.get(sym)}`);
      seen.set(sym, name);
    }
  }
});

test('2. Strict host C11 compilation check (gcc/clang -Wall -Wextra -Werror -Wpedantic, or MSVC /W4 /WX)', t => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4sb-cc-'));
  try {
    if (process.platform === 'win32') {
      if (!hasCmd('cl.exe', [])) {
        t.skip('MSVC cl.exe not available on PATH');
        return;
      }
      const r = spawnSync('cl.exe', [
        '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c',
        RT_SANDBOX_SRC,
        `/Fo${path.join(workDir, 'rt_sb.obj')}`,
      ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      assert.equal(r.status, 0, `MSVC /W4 /WX compile failed:\n${r.stdout}\n${r.stderr}`);
      return;
    }

    const compilers = [];
    if (hasCmd('gcc')) compilers.push('gcc');
    if (hasCmd('clang')) compilers.push('clang');
    if (compilers.length === 0) {
      t.skip('Neither gcc nor clang found on PATH');
      return;
    }
    for (const cc of compilers) {
      const outObj = path.join(workDir, `rt_sb_${cc}.o`);
      const r = spawnSync(cc, [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic',
        '-c', RT_SANDBOX_SRC, '-o', outObj,
      ], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 0, `${cc} compile failed:\n${r.stderr}`);
      assert.ok(fs.existsSync(outObj) && fs.statSync(outObj).size > 0);
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('3. Pure-Runelle stdlib effect-check: url_policy.runelle and utf8.runelle have 0 violations', () => {
  const r = spawnSync(process.execPath, [
    EFFECT_CHECK,
    path.join(STDLIB_S4_DIR, 'url_policy.runelle'),
    path.join(STDLIB_S4_DIR, 'utf8.runelle'),
    '--json',
  ], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `effect-check failed: ${r.stderr || r.stdout}`);
  const report = JSON.parse(r.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.summary.parseErrorsCount, 0);
  assert.equal(report.summary.violationsCount, 0);
  assert.deepEqual(report.summary.capabilitiesUsed, ['heap']);
});

test('4. Linux x64 end-to-end: stage4-sandbox-cross-verify.js --target linux-x64', { skip: !IS_LINUX_X64 }, () => {
  const r = spawnSync(process.execPath, [CROSS_VERIFY_JS, '--target', 'linux-x64', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 << 20,
  });
  assert.equal(r.status, 0, `cross-verify failed:\n${r.stdout}\n${r.stderr}`);
  const report = JSON.parse(r.stdout);
  assert.equal(report.passed, true);
  assert.equal(report.nativeExecuted, true);
  assert.equal(report.totalWorkloads, 8);
});

test('5. Linux x64 independent grandchild PID reaping, RLIMIT_AS & Spell compatibility', { skip: !IS_LINUX_X64 }, () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4sb-reap-'));
  try {
    const compilers = bootstrapStage4Compilers(workDir, ['linux-x64']);
    const rtPortObj = path.join(workDir, 'rt_port.o');
    const rtSbObj = path.join(workDir, 'rt_sb.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT_PORTABLE_SRC, '-o', rtPortObj], { env: CLEAN_ENV });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT_SANDBOX_SRC, '-o', rtSbObj], { env: CLEAN_ENV });

    const pidFile = path.join(workDir, 'grandchild.pid');
    const reapSrc = [
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'sandbox.runelle'), 'utf8'),
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'url_policy.runelle'), 'utf8'),
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'utf8.runelle'), 'utf8'),
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'mem.runelle'), 'utf8'),
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'io.runelle'), 'utf8'),
      `
system
art main() -> Int {
  let mut args = sb_nul_new()
  args = sb_nul_push(args, "-c")
  args = sb_nul_push(args, "sleep 30 & echo $! > grandchild.pid; wait")
  let env = sb_nul_new()
  let lim = sb_limits_new(220, 64, 4096)
  let out_h = alloc(0)
  let err_h = alloc(0)
  let rc = sb_run("/bin/sh", args, env, ".", lim, out_h, err_h)
  geis rc == SB_ERR_TIMEOUT

  // Spell compatibility smoke checks on url_policy + utf8
  let pol = policy_new(0)
  geis policy_check_url(pol, "https://example.com/ok") == 1
  geis policy_check_url(pol, "http://127.0.0.1/") == 0
  policy_free(pol)
  geis utf8_char_count("h\\xc3\\xa9") == 2

  free(out_h)
  free(err_h)
  sb_limits_free(lim)
  sb_nul_free(env)
  sb_nul_free(args)
  io_println("GRANDCHILD_AND_SPELL_OK")
  return 0
}
`,
    ].join('\n');

    const objPath = path.join(workDir, 'reap.o');
    const cr = spawnSync(compilers['linux-x64'], [], { input: reapSrc, env: compilers.poisonEnv, maxBuffer: 16 << 20 });
    assert.equal(cr.status, 0, `compile failed: ${cr.stderr.toString()}`);
    fs.writeFileSync(objPath, cr.stdout);

    const exePath = path.join(workDir, 'reap');
    execFileSync('cc', [rtPortObj, rtSbObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], { env: CLEAN_ENV });

    const er = spawnSync(exePath, [], { cwd: workDir, env: CLEAN_ENV, encoding: 'utf8', timeout: 10000 });
    assert.equal(er.status, 0, `reap exe failed (${er.status}): ${er.stderr}`);
    assert.equal(er.stdout, 'GRANDCHILD_AND_SPELL_OK\n');

    assert.ok(fs.existsSync(pidFile), 'grandchild.pid was not created');
    const gpid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    assert.ok(Number.isInteger(gpid) && gpid > 0, `invalid grandchild pid: ${gpid}`);

    let alive = true;
    for (let i = 0; i < 10; i++) {
      try {
        process.kill(gpid, 0);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
      } catch (err) {
        if (err && err.code === 'ESRCH') {
          alive = false;
          break;
        }
        throw err;
      }
    }
    if (alive) {
      try { process.kill(gpid, 'SIGKILL'); } catch { /* ignore */ }
    }
    assert.equal(alive, false, `Grandchild sleep PID ${gpid} survived sandbox timeout!`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('6. 4-target cross-OS bundle emit & verify (linux-x64 native, 3 others structural/ABI)', { skip: !IS_LINUX_X64 }, () => {
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4sb-bundle-'));
  try {
    const emit = spawnSync(process.execPath, [CROSS_VERIFY_JS, '--emit-bundle', bundleDir, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 16 << 20,
    });
    assert.equal(emit.status, 0, `emit-bundle failed:\n${emit.stdout}\n${emit.stderr}`);
    const emitReport = JSON.parse(emit.stdout);
    assert.equal(emitReport.passed, true);
    assert.equal(emitReport.targets.length, 4);
    assert.equal(emitReport.totalObjects, 32);

    for (const tgt of ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']) {
      const args = [CROSS_VERIFY_JS, '--verify-bundle', bundleDir, '--target', tgt, '--json'];
      if (tgt !== 'linux-x64') args.push('--compile-only');
      const ver = spawnSync(process.execPath, args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120000,
        maxBuffer: 16 << 20,
      });
      assert.equal(ver.status, 0, `verify-bundle ${tgt} failed:\n${ver.stdout}\n${ver.stderr}`);
      const vr = JSON.parse(ver.stdout);
      assert.equal(vr.passed, true);
      assert.equal(vr.totalWorkloads, 8);
      if (tgt === 'linux-x64') assert.equal(vr.nativeExecuted, true);
    }
  } finally {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  }
});
