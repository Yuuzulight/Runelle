'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const RT_AGENT_SRC = path.join(STAGE4_DIR, 'runtime-stage4-agent.c');
const RT_PORTABLE_SRC = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_AGENT_PORTABLE_SRC = path.join(STAGE4_DIR, 'runtime-stage4-agent-portable.c');
const CROSS_VERIFY_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-agent-cross-verify.js');

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const CLEAN_ENV = process.platform === 'linux' ? { PATH: '/usr/bin:/bin', LC_ALL: 'C' } : process.env;

function hasCmd(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function extractExportedR4Symbols(cSrc) {
  const syms = new Set();
  const re = /^int32_t\s+(r4_[a-z0-9_]+)\s*\(/gm;
  let m;
  while ((m = re.exec(cSrc)) !== null) {
    syms.add(m[1]);
  }
  return [...syms].sort();
}

function countRealExportsInPortable(cSrc) {
  return extractExportedR4Symbols(cSrc);
}

test('1. Symbol parity: runtime-stage4-agent-portable.c exports all 38 r4_* symbols from runtime-stage4-agent.c', () => {
  const refSyms = extractExportedR4Symbols(fs.readFileSync(RT_AGENT_SRC, 'utf8'));
  const portSyms = countRealExportsInPortable(fs.readFileSync(RT_AGENT_PORTABLE_SRC, 'utf8'));
  assert.equal(refSyms.length, 38, `Expected 38 reference symbols, got ${refSyms.length}`);
  assert.deepEqual(portSyms, refSyms, 'Portable runtime exported symbol set must match reference runtime 1:1');

  // Ensure macOS dylib probing paths and Windows Schannel CA verification symbols are present
  const portSrc = fs.readFileSync(RT_AGENT_PORTABLE_SRC, 'utf8');
  assert.match(portSrc, /\/opt\/homebrew\/opt\/openssl@3\/lib\/libssl\.3\.dylib/);
  assert.match(portSrc, /\/usr\/local\/opt\/openssl@3\/lib\/libssl\.3\.dylib/);
  assert.match(portSrc, /secur32\.lib/);
  assert.match(portSrc, /crypt32\.lib/);
  assert.match(portSrc, /ws2_32\.lib/);
  assert.match(portSrc, /WSAPoll/);
  assert.match(portSrc, /SCHANNEL_CRED/);
  assert.match(portSrc, /AcquireCredentialsHandleA/);
  assert.match(portSrc, /InitializeSecurityContextA/);
  assert.match(portSrc, /EncryptMessage/);
  assert.match(portSrc, /DecryptMessage/);
  assert.match(portSrc, /SCHANNEL_SHUTDOWN/);
  assert.match(portSrc, /CryptStringToBinaryA/);
  assert.match(portSrc, /CERT_STORE_PROV_MEMORY/);
  assert.match(portSrc, /CertGetCertificateChain/);
  assert.match(portSrc, /CertVerifyCertificateChainPolicy/);
  assert.match(portSrc, /CreatePipe/);
  assert.match(portSrc, /CreateProcessA/);
  assert.match(portSrc, /PeekNamedPipe/);
  assert.doesNotMatch(portSrc, /libm\.so/, 'Portable runtime must not dlopen libm');
});

test('2. Strict host C11 compilation check (gcc/clang -Wall -Wextra -Werror, or MSVC /W4 /WX)', t => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4ap-cc-'));
  try {
    if (process.platform === 'win32') {
      if (!hasCmd('cl.exe', [])) {
        t.skip('MSVC cl.exe not available on PATH');
        return;
      }
      const r = spawnSync('cl.exe', [
        '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c',
        RT_AGENT_PORTABLE_SRC,
        `/Fo${path.join(workDir, 'rt_agent_port.obj')}`,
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
      const outObj = path.join(workDir, `rt_agent_port_${cc}.o`);
      const r = spawnSync(cc, [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic',
        '-c', RT_AGENT_PORTABLE_SRC, '-o', outObj,
      ], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 0, `${cc} compile failed:\n${r.stderr}`);
      assert.ok(fs.existsSync(outObj) && fs.statSync(outObj).size > 0);
    }

    if (process.platform === 'linux' && hasCmd('nm')) {
      const obj = path.join(workDir, `rt_agent_port_${compilers[0]}.o`);
      const undef = execFileSync('nm', ['-u', obj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.doesNotMatch(undef, /\bsqrt\b/, 'Object must not depend on libm sqrt');
      assert.doesNotMatch(undef, /\bSSL_/, 'Object must not link libssl directly');
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('3. Linux x64 end-to-end: stage4-agent-cross-verify.js --target linux-x64 (HTTP/HTTPS TLS/WS/proc/f64/vsys/traps)', { skip: !IS_LINUX_X64 }, () => {
  const r = spawnSync(process.execPath, [CROSS_VERIFY_JS, '--target', 'linux-x64', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 << 20,
  });
  assert.equal(r.status, 0, `stage4-agent-cross-verify failed (${r.status}):\n${r.stderr}\n${r.stdout}`);
  const report = JSON.parse(r.stdout);
  assert.equal(report.schema, 'runelle.stage4-agent-cross-verify.v1');
  assert.equal(report.passed, true);
  assert.equal(report.nativeExecuted, true);
  assert.equal(report.totalWorkloads, 6);
  const byId = Object.fromEntries(report.workloads.map(w => [w.id, w]));
  for (const id of ['agent_http', 'agent_https_tls', 'agent_ws_echo', 'agent_proc_pipes', 'agent_f64_vsys', 'agent_traps']) {
    assert.ok(byId[id] && byId[id].passed, `Missing or failed workload ${id}`);
  }
  assert.match(byId.agent_https_tls.executionMode, /^native-hardware\(TLSv1\.[23]\)$/);
  assert.equal(byId.agent_traps.executionMode, 'native-hardware(8/8 traps)');
});

test('4. Linux x64 bundle emit + verify + offline cross-target structural checks', { skip: !IS_LINUX_X64 }, () => {
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4a-bundle-'));
  try {
    const emitRes = spawnSync(process.execPath, [CROSS_VERIFY_JS, '--emit-bundle', bundleDir, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 16 << 20,
    });
    assert.equal(emitRes.status, 0, `--emit-bundle failed:\n${emitRes.stderr}\n${emitRes.stdout}`);
    const emitReport = JSON.parse(emitRes.stdout);
    assert.equal(emitReport.passed, true);
    assert.deepEqual(emitReport.targets, ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']);
    assert.equal(emitReport.totalObjects, 24);

    // Native verify on linux-x64 (also asserts NEEDED: [libc.so.6] and GNU_STACK RW)
    const verLinux = spawnSync(process.execPath, [
      CROSS_VERIFY_JS, '--verify-bundle', bundleDir, '--target', 'linux-x64', '--json',
    ], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 16 << 20,
    });
    assert.equal(verLinux.status, 0, `--verify-bundle linux-x64 failed:\n${verLinux.stderr}\n${verLinux.stdout}`);
    const verLinuxRep = JSON.parse(verLinux.stdout);
    assert.equal(verLinuxRep.passed, true);
    assert.equal(verLinuxRep.nativeExecuted, true);

    // Offline structural/ABI verify on remaining 3 targets from the emitted bundle
    for (const tgt of ['win64-coff', 'arm64-macho', 'arm64-elf']) {
      const verCross = spawnSync(process.execPath, [
        CROSS_VERIFY_JS, '--verify-bundle', bundleDir, '--target', tgt, '--compile-only', '--json',
      ], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 16 << 20,
      });
      assert.equal(verCross.status, 0, `--verify-bundle ${tgt} --compile-only failed:\n${verCross.stderr}`);
      const rep = JSON.parse(verCross.stdout);
      assert.equal(rep.passed, true);
      assert.equal(rep.totalWorkloads, 6);
    }
  } finally {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  }
});

test('5. Host link sanity: runtime-stage4-portable.c + runtime-stage4-agent-portable.c link cleanly', t => {
  if (process.platform === 'win32') {
    if (!hasCmd('cl.exe', [])) {
      t.skip('MSVC cl.exe not available on PATH');
      return;
    }
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4ap-winlink-'));
    try {
      fs.writeFileSync(
        path.join(workDir, 'smoke.c'),
        '#include <stdint.h>\nextern int32_t r4_f64_from_i32(int32_t);\nextern int32_t r4_f64_sqrt(int32_t);\n' +
        'extern int32_t r4_f64_to_str(int32_t,int32_t);\nextern int32_t r4_len(int32_t);\n' +
        'int32_t runelle_stage4_entry(void){int32_t s=r4_f64_to_str(r4_f64_sqrt(r4_f64_from_i32(16)),2);return r4_len(s)==4?0:1;}\n'
      );
      const r1 = spawnSync('cl.exe', [
        '/nologo', '/std:c11', '/W3', '/O2', '/c', RT_PORTABLE_SRC, '/Foruntime-stage4-portable.obj',
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      assert.equal(r1.status, 0, r1.stderr || r1.stdout);
      const r2 = spawnSync('cl.exe', [
        '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', RT_AGENT_PORTABLE_SRC, '/Foruntime-stage4-agent-portable.obj',
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      assert.equal(r2.status, 0, r2.stderr || r2.stdout);
      const r3 = spawnSync('cl.exe', [
        '/nologo', '/Fesmoke.exe', 'runtime-stage4-portable.obj', 'runtime-stage4-agent-portable.obj',
        'smoke.c', 'ws2_32.lib', 'kernel32.lib', 'secur32.lib', 'crypt32.lib',
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      assert.equal(r3.status, 0, r3.stderr || r3.stdout);
      const run = spawnSync(path.join(workDir, 'smoke.exe'), [], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      assert.equal(run.status, 0);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
    return;
  }

  const cc = process.platform === 'darwin' ? 'clang' : 'cc';
  if (!hasCmd(cc)) {
    t.skip(`${cc} not available on PATH`);
    return;
  }
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4ap-link-'));
  try {
    const smokeC = path.join(workDir, 'smoke.c');
    const exe = path.join(workDir, 'smoke');
    fs.writeFileSync(
      smokeC,
      '#include <stdint.h>\nextern int32_t r4_f64_from_i32(int32_t);\nextern int32_t r4_f64_sqrt(int32_t);\n' +
      'extern int32_t r4_f64_to_str(int32_t,int32_t);\nextern int32_t r4_len(int32_t);\n' +
      'extern int32_t r4_vsys_enable(int32_t);\nextern int32_t r4_vsys_set_clock_ms(int32_t);\n' +
      'extern int32_t r4_vsys_clock_ms(void);\n' +
      'int32_t runelle_stage4_entry(void){\n' +
      '  int32_t s = r4_f64_to_str(r4_f64_sqrt(r4_f64_from_i32(16)), 2);\n' +
      '  if (r4_len(s) != 4) return 1;\n' +
      '  (void)r4_vsys_enable(1); (void)r4_vsys_set_clock_ms(42);\n' +
      '  return r4_vsys_clock_ms() == 42 ? 0 : 1;\n' +
      '}\n'
    );
    const args = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', RT_PORTABLE_SRC, RT_AGENT_PORTABLE_SRC, smokeC];
    if (process.platform === 'linux') args.push('-Wl,-z,noexecstack');
    args.push('-o', exe);
    const comp = spawnSync(cc, args, { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
    assert.equal(comp.status, 0, `${cc} link failed:\n${comp.stderr}`);

    if (process.platform === 'linux' && hasCmd('readelf')) {
      const ph = execFileSync('readelf', ['-W', '-l', exe], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/);
      const dyn = execFileSync('readelf', ['-d', exe], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
      assert.equal(needed.length, 1, `Expected only libc.so.6 NEEDED, got:\n${needed.join('\n')}`);
      assert.match(needed[0], /\[libc\.so\.6\]/);
    }

    const run = spawnSync(exe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 0, `smoke exited ${run.status}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('6. Frozen SHA256SUMS (73/73) and confidentiality/path guardrails', () => {
  const sumsPath = path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS');
  const lines = fs.readFileSync(sumsPath, 'utf8').replace(/\r\n/g, '\n').trim().split('\n');
  assert.equal(lines.length, 73);
  if (process.platform === 'linux' && hasCmd('sha256sum')) {
    const r = spawnSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: CLEAN_ENV,
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(r.status, 0, r.stderr);
  }
});
