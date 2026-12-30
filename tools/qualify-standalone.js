#!/usr/bin/env node
'use strict';

// Automated standalone qualification runner for Runelle.
// Runs all host-runnable test suites serially, verifies pinned manifests and
// standalone proof scripts, probes host prerequisites honestly, and emits a
// structured JSON summary without modifying or weakening any test or pin.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_TIMEOUT_MS = 300000;

function parseArgs(argv) {
  let outPath = null;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
    } else if (argv[i] === '--timeout-ms' && argv[i + 1]) {
      timeoutMs = Number(argv[++i]);
    }
  }
  return { outPath, timeoutMs };
}

function discoverTests(dir, relBase = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    const rel = relBase ? relBase + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      out.push(...discoverTests(full, rel));
    } else if (entry.isFile() && entry.name.endsWith('.test.js') && entry.name !== 'selfhost-repro-arm64.test.js') {
      out.push(rel);
    }
  }
  return out.sort();
}

function classifySubsystem(rel) {
  if (
    rel === 'spell-dialect.test.js' ||
    rel === 'ward-profile.test.js' ||
    rel === 'weave-profile.test.js' ||
    rel === 'system.test.js' ||
    rel === 'tools/format/spell.test.js'
  ) return 'spell-dialect';

  if (rel.startsWith('experiments/')) return 'sdl-experiments';

  if (
    rel.startsWith('tools/macos/') ||
    rel === 'compiler/windows-toolchain.test.js' ||
    rel.startsWith('compiler/experimental/form-win64') ||
    rel.startsWith('compiler/experimental/statistics-') ||
    rel.startsWith('tools/statistics/')
  ) return 'cross-platform-offline';

  if (
    rel.startsWith('tools/debugger/') ||
    rel.startsWith('tools/lsp/') ||
    rel.startsWith('tools/references/') ||
    rel.startsWith('tools/format/') ||
    rel.startsWith('tools/delimiters/')
  ) return 'debugger-lsp-format';

  if (
    rel.startsWith('compiler/experimental/module-bytes/') ||
    rel.startsWith('compiler/experimental/typed-slots/') ||
    rel.startsWith('compiler/experimental/typed-wasm/') ||
    rel === 'typed-ir-abi-diff.test.js' ||
    rel === 'compiler/scalar.test.js' ||
    rel.startsWith('compiler/opt/') ||
    rel.startsWith('compiler/bytes-')
  ) return 'typed-ir-wasm-bytes';

  if (
    rel.startsWith('cli-') ||
    rel === 'pkg.test.js' ||
    rel === 'prelink-validate.test.js' ||
    rel === 'provenance-ledger.test.js' ||
    rel === 'release-alias.test.js' ||
    rel === 'authority-marker.test.js' ||
    rel === 'enhance-report.test.js' ||
    rel === 'linux-core-prefix.test.js' ||
    rel === 'linux-native-cli.test.js' ||
    rel === 'linux-pkg-prefix.test.js' ||
    rel.startsWith('tools/offline-libraries/') ||
    rel.startsWith('tools/profiler/') ||
    rel.startsWith('tools/diagnostics/')
  ) return 'cli-pkg-provenance';

  if (
    rel.startsWith('runtime/') ||
    rel.startsWith('stdlib/') ||
    rel === 'stdlib.test.js' ||
    rel === 'strings.test.js' ||
    rel === 'collections.test.js' ||
    rel === 'data.test.js' ||
    rel === 'decimal.test.js' ||
    rel === 'bytes.test.js' ||
    rel === 'mana-pcm16.test.js' ||
    rel === 'sylphira-pixel.test.js' ||
    rel === 'statistics.test.js'
  ) return 'runtime-stdlib';

  return 'core-compiler-language';
}

function parseTapCounts(text) {
  const get = key => {
    const m = new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(text);
    return m ? Number(m[1]) : 0;
  };
  return {
    tests: get('tests'),
    pass: get('pass'),
    fail: get('fail'),
    cancelled: get('cancelled'),
    skipped: get('skipped'),
    todo: get('todo'),
  };
}

function cmdProbe(bin, args) {
  const res = spawnSync(bin, args, { cwd: ROOT, encoding: 'utf8', timeout: 10000 });
  if (res.error) return { ok: false, detail: res.error.code || res.error.message };
  if (res.status !== 0) return { ok: false, detail: (res.stderr || res.stdout || '').trim().split('\n')[0] || 'exit ' + res.status };
  return { ok: true, detail: (res.stdout || res.stderr || '').trim().split('\n')[0] };
}

function probeHost() {
  const sdlRuntime = cmdProbe('sh', ['-c', 'ldconfig -p 2>/dev/null | grep -i libSDL2-2.0.so.0 || true']);
  const sdlHeader = fs.existsSync('/usr/include/SDL2/SDL.h');
  const vendoredSdl = fs.existsSync(path.join(ROOT, 'experiments/sdl2-2.32.4/include/SDL.h'));
  const libclang19 = fs.existsSync('/usr/lib/x86_64-linux-gnu/libclang-19.so.19');
  const rustWasmCheck = cmdProbe('rustc', ['--target', 'wasm32-unknown-unknown', '--print', 'target-libdir']);
  const rustWasmStd = rustWasmCheck.ok && fs.existsSync(rustWasmCheck.detail) &&
    fs.readdirSync(rustWasmCheck.detail).some(f => f.startsWith('libstd-'));

  return {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    node: process.version,
    gcc: cmdProbe('gcc', ['--version']),
    clang: cmdProbe('clang', ['--version']),
    python3: cmdProbe('python3', ['--version']),
    rustc: cmdProbe('rustc', ['--version']),
    rustcWasm32Std: {
      ok: rustWasmStd,
      detail: rustWasmStd ? rustWasmCheck.detail : 'missing wasm32-unknown-unknown std target',
    },
    pkgConfigSdl2: cmdProbe('pkg-config', ['--modversion', 'sdl2']),
    sdl2SystemHeader: { ok: sdlHeader, detail: sdlHeader ? '/usr/include/SDL2/SDL.h' : 'libsdl2-dev not installed' },
    sdl2RuntimeLib: { ok: Boolean(sdlRuntime.ok && sdlRuntime.detail), detail: sdlRuntime.detail || 'libSDL2-2.0.so.0 not found' },
    sdl2VendoredHeaders: { ok: vendoredSdl, detail: vendoredSdl ? 'experiments/sdl2-2.32.4/include' : 'absent (not committed)' },
    libclang19: { ok: libclang19, detail: libclang19 ? '/usr/lib/x86_64-linux-gnu/libclang-19.so.19' : 'not installed' },
  };
}

function verifySha256Sums(relPath) {
  const full = path.join(ROOT, relPath);
  const lines = fs.readFileSync(full, 'utf8').trimEnd().split('\n');
  let ok = 0;
  const mismatched = [];
  for (const line of lines) {
    const m = /^([a-f0-9]{64})  (\S+)$/.exec(line);
    if (!m) {
      mismatched.push({ file: line, reason: 'bad format' });
      continue;
    }
    const target = path.join(ROOT, m[2]);
    if (!fs.existsSync(target)) {
      mismatched.push({ file: m[2], reason: 'missing' });
      continue;
    }
    const actual = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
    if (actual === m[1]) ok++;
    else mismatched.push({ file: m[2], expected: m[1], actual });
  }
  return {
    name: relPath,
    subsystem: 'cross-platform-offline',
    status: mismatched.length === 0 ? 'pass' : 'fail',
    total: lines.length,
    ok,
    mismatched,
  };
}

function runScriptCheck(name, subsystem, relScript, hostRequirement = null) {
  if (hostRequirement && !hostRequirement.ok) {
    return {
      name,
      subsystem,
      status: 'host-boundary',
      durationMs: 0,
      reason: hostRequirement.detail,
    };
  }
  const start = Date.now();
  const res = spawnSync(process.execPath, [path.join(ROOT, relScript)], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
  });
  const durationMs = Date.now() - start;
  const output = ((res.stdout || '') + (res.stderr || '')).trim();
  const ok = !res.error && res.status === 0;
  return {
    name,
    subsystem,
    status: ok ? 'pass' : 'fail',
    exitCode: res.status,
    durationMs,
    summary: ok ? output.split('\n').slice(-5) : output.split('\n').slice(0, 20),
  };
}

function runTestFile(rel, timeoutMs) {
  const start = Date.now();
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', rel], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const durationMs = Date.now() - start;
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  const combined = stdout + (stderr ? '\n' + stderr : '');
  const counts = parseTapCounts(stdout);
  const subsystem = classifySubsystem(rel);
  const timedOut = Boolean(res.error && res.error.code === 'ETIMEDOUT');
  const status = (!res.error && res.status === 0 && counts.fail === 0) ? 'pass' : (timedOut ? 'timeout' : 'fail');

  const record = {
    file: rel,
    subsystem,
    status,
    exitCode: res.status,
    durationMs,
    ...counts,
  };
  if (status !== 'pass') {
    record.errorSnippet = combined
      .split('\n')
      .filter(l => l.includes('not ok') || l.includes('Error') || l.includes('error') || l.includes('ASSERTION') || l.includes('actual') || l.includes('expected'))
      .slice(0, 12)
      .join('\n') || combined.slice(0, 600);
  }
  return record;
}

function main() {
  const { outPath, timeoutMs } = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  const host = probeHost();
  const gitCommit = cmdProbe('git', ['rev-parse', 'HEAD']).detail || 'unknown';
  const gitBranch = cmdProbe('git', ['branch', '--show-current']).detail || 'unknown';

  const testFiles = discoverTests(ROOT);
  const fileResults = [];
  const subsystems = {};

  for (const rel of testFiles) {
    const rec = runTestFile(rel, timeoutMs);
    fileResults.push(rec);
    const s = subsystems[rec.subsystem] ||= {
      files: 0,
      filesPassed: 0,
      filesFailed: 0,
      tests: 0,
      pass: 0,
      fail: 0,
      skipped: 0,
      todo: 0,
      durationMs: 0,
    };
    s.files++;
    if (rec.status === 'pass') s.filesPassed++;
    else s.filesFailed++;
    s.tests += rec.tests;
    s.pass += rec.pass;
    s.fail += rec.fail;
    s.skipped += rec.skipped;
    s.todo += rec.todo;
    s.durationMs += rec.durationMs;
    const mark = rec.status === 'pass' ? 'PASS' : rec.status.toUpperCase();
    process.stderr.write(`[${mark}] ${rel} (${rec.pass}/${rec.tests}, ${rec.durationMs}ms)\n`);
  }

  const checksums = verifySha256Sums('tools/macos/SHA256SUMS');
  const proofs = [
    runScriptCheck('module-bytes/proof.js', 'typed-ir-wasm-bytes', 'compiler/experimental/module-bytes/proof.js'),
    runScriptCheck('static-c/qualify.js', 'static-c', 'compiler/experimental/static-c/qualify.js'),
    runScriptCheck('typed-parity/proof.js', 'typed-ir-wasm-bytes', 'compiler/experimental/typed-parity/proof.js', host.rustcWasm32Std),
    {
      name: 'experiments/sdl-portability/linux.sh',
      subsystem: 'sdl-experiments',
      status: (host.sdl2SystemHeader.ok || host.sdl2VendoredHeaders.ok) && host.sdl2RuntimeLib.ok ? 'runnable' : 'host-boundary',
      durationMs: 0,
      reason: 'Requires SDL2 headers (libsdl2-dev or experiments/sdl2-2.32.4/include) and libSDL2-2.0.so.0',
    },
    {
      name: 'experiments/sdl-portability/cross.py',
      subsystem: 'sdl-experiments',
      status: host.sdl2VendoredHeaders.ok && host.libclang19.ok ? 'runnable' : 'host-boundary',
      durationMs: 0,
      reason: 'Requires experiments/sdl2-2.32.4/include and /usr/lib/x86_64-linux-gnu/libclang-19.so.19',
    },
    {
      name: 'selfhost-repro-arm64.test.js',
      subsystem: 'cross-platform-offline',
      status: process.platform === 'darwin' && process.arch === 'arm64' ? 'runnable' : 'host-boundary',
      durationMs: 0,
      reason: 'Requires macOS arm64 host (current: ' + process.platform + ' ' + process.arch + ')',
    },
  ];

  const totals = fileResults.reduce((acc, r) => {
    acc.files++;
    if (r.status === 'pass') acc.filesPassed++;
    else acc.filesFailed++;
    acc.tests += r.tests;
    acc.pass += r.pass;
    acc.fail += r.fail;
    acc.cancelled += r.cancelled;
    acc.skipped += r.skipped;
    acc.todo += r.todo;
    acc.durationMs += r.durationMs;
    return acc;
  }, { files: 0, filesPassed: 0, filesFailed: 0, tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, durationMs: 0 });

  const report = {
    schema: 'runelle-qualification-summary/1',
    startedAt,
    finishedAt: new Date().toISOString(),
    git: { branch: gitBranch, commit: gitCommit },
    host,
    totals,
    subsystems,
    checksums,
    proofs,
    failures: fileResults.filter(r => r.status !== 'pass'),
    files: fileResults,
  };

  const json = JSON.stringify(report, null, 2) + '\n';
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, json);
  }
  process.stdout.write(json);

  const proofFailed = proofs.some(p => p.status === 'fail');
  process.exitCode = (totals.filesFailed > 0 || checksums.status !== 'pass' || proofFailed) ? 1 : 0;
}

main();
