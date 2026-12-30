#!/usr/bin/env node
'use strict';

// One-shot unified standalone verifier for draft/runelle-unified-candidate.
// Runs all integrated standalone subsystems sequentially without weakening any
// test or pin, enforces honest host reporting (gpuVerified: false without CUDA
// hardware), and exits non-zero if any subsystem fails.
//
// Usage:
//   node tools/runelle-unified-check.js [--json] [--out <report.json>] [--include-qualify]

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EXPECTED_SHA256_PINS = 73;
const RUNELLEC_MAX_BYTES = 65536;

function parseArgs(argv) {
  let jsonOnly = false;
  let outPath = null;
  let includeQualify = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') jsonOnly = true;
    else if (arg === '--include-qualify') includeQualify = true;
    else if (arg === '--out' && argv[i + 1]) outPath = path.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { jsonOnly, outPath, includeQualify };
}

function parseTapCounts(text) {
  const get = key => {
    const m = new RegExp(`^# ${key} (\\d+)$`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  return {
    tests: get('tests'),
    pass: get('pass'),
    fail: get('fail'),
    skipped: get('skipped'),
  };
}

function gitShortHead() {
  const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 5000,
  });
  return res.status === 0 ? res.stdout.trim() : 'unknown';
}

function listTestFiles(relDir) {
  const full = path.join(ROOT, relDir);
  return fs.readdirSync(full)
    .filter(name => name.endsWith('.test.js'))
    .sort()
    .map(name => path.join(relDir, name));
}

function runCheck({ id, label, bin, args, timeoutMs = 120000, postCheck = null }) {
  const start = Date.now();
  const res = spawnSync(bin, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const durationMs = Date.now() - start;
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  const timedOut = Boolean(res.error && res.error.code === 'ETIMEDOUT');
  const tap = args.includes('--test') ? parseTapCounts(stdout) : null;

  let ok = !res.error && res.status === 0 && (!tap || tap.fail === 0);
  let note = '';
  if (timedOut) {
    note = `timed out after ${timeoutMs}ms`;
  } else if (res.error) {
    note = res.error.message;
  } else if (ok && postCheck) {
    const extra = postCheck({ stdout, stderr, tap });
    if (!extra.ok) ok = false;
    if (extra.note) note = extra.note;
  } else if (!ok) {
    const firstErr = (stderr || stdout).trim().split('\n').slice(0, 8).join(' | ');
    note = firstErr || `exit ${res.status}`;
  } else if (tap && tap.pass !== null) {
    note = `${tap.pass}/${tap.tests} tests passed${tap.skipped ? ` (${tap.skipped} skipped)` : ''}`;
  }

  return {
    id,
    label,
    command: [bin === process.execPath ? 'node' : bin, ...args].join(' '),
    ok,
    exitCode: res.status,
    durationMs,
    testsPassed: tap ? tap.pass : null,
    testsTotal: tap ? tap.tests : null,
    testsFailed: tap ? tap.fail : null,
    note,
  };
}

function main() {
  const { jsonOnly, outPath, includeQualify } = parseArgs(process.argv.slice(2));
  const totalStart = Date.now();

  const shaPath = path.join(ROOT, 'tools/macos/SHA256SUMS');
  const shaLines = fs.readFileSync(shaPath, 'utf8').trimEnd().split('\n').filter(Boolean);
  const runellecPath = path.join(ROOT, 'bootstrap/linux/x64/runellec.runelle');
  const runellecSourceBytes = fs.statSync(runellecPath).size;

  const moduleBytesTests = listTestFiles('compiler/experimental/module-bytes');
  const checks = [
    {
      id: 'sha256sums',
      label: 'tools/macos/SHA256SUMS pins (73/73)',
      bin: 'sha256sum',
      args: ['--quiet', '-c', 'tools/macos/SHA256SUMS'],
      timeoutMs: 30000,
      postCheck: () => ({
        ok: shaLines.length === EXPECTED_SHA256_PINS,
        note: `${shaLines.length}/${EXPECTED_SHA256_PINS} pinned files intact`,
      }),
    },
    {
      id: 'statistics-stage',
      label: 'tools/statistics/stage.test.js',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'tools/statistics/stage.test.js'],
      timeoutMs: 60000,
    },
    {
      id: 'module-bytes',
      label: `compiler/experimental/module-bytes (${moduleBytesTests.length} test files)`,
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', ...moduleBytesTests],
      timeoutMs: 180000,
    },
    {
      id: 'stdlib-proof',
      label: 'compiler/experimental/module-bytes/stdlib-proof.js (9/9 stdlib)',
      bin: process.execPath,
      args: ['compiler/experimental/module-bytes/stdlib-proof.js'],
      timeoutMs: 120000,
      postCheck: ({ stdout }) => {
        const line = stdout.trim().split('\n').find(l => l.startsWith('TOTAL:')) || '';
        const ok = /TOTAL:\s*9\/9\s+stdlib modules verified/.test(line);
        return { ok, note: line || 'missing TOTAL 9/9 line' };
      },
    },
    {
      id: 'simd-x64',
      label: 'compiler/experimental/simd-x64/simd-x64.test.js (AVX2 ELF64)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'compiler/experimental/simd-x64/simd-x64.test.js'],
      timeoutMs: 60000,
    },
    {
      id: 'runelle-native',
      label: 'tools/runelle-native.test.js (CLI + opt-v1/v2/v3 + extended + simd-build)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'tools/runelle-native.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'cuda-suite',
      label: 'CUDA kit + cuda-add + cuda-row-sum + float32-dot (host oracle, gpuVerified: false)',
      bin: process.execPath,
      args: [
        '--test',
        '--test-reporter=tap',
        'compiler/cuda-add/add.test.js',
        'compiler/cuda-row-sum/row-sum.test.js',
        'tools/float32-dot/dot.test.js',
        'compiler/cuda-kit/cuda-kit.test.js',
      ],
      timeoutMs: 120000,
      postCheck: ({ tap }) => ({
        ok: Boolean(tap && tap.fail === 0 && tap.pass >= 21),
        note: `${tap ? `${tap.pass}/${tap.tests}` : '0/0'} host-oracle tests passed (gpuVerified: false)`,
      }),
    },
    {
      id: 'bootstrap-linux-x64',
      label: 'bootstrap/linux/x64 (3-stage repro + self-hosted runellec)',
      bin: process.execPath,
      args: [
        '--test',
        '--test-reporter=tap',
        'bootstrap/linux/x64/selfhost-repro-linux-x64.test.js',
        'bootstrap/linux/x64/runellec-selfhost.test.js',
      ],
      timeoutMs: 120000,
      postCheck: ({ tap }) => {
        const withinCap = runellecSourceBytes <= RUNELLEC_MAX_BYTES;
        return {
          ok: withinCap && Boolean(tap && tap.fail === 0 && tap.pass === 2),
          note: `${tap ? `${tap.pass}/${tap.tests}` : '0/0'} passed; runellec.runelle=${runellecSourceBytes}B <= ${RUNELLEC_MAX_BYTES}B`,
        };
      },
    },
    {
      id: 'bridge',
      label: 'compiler/experimental/bridge/bridge.test.js',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'compiler/experimental/bridge/bridge.test.js'],
      timeoutMs: 60000,
    },
  ];

  if (includeQualify) {
    checks.push({
      id: 'qualify-standalone',
      label: 'tools/qualify-standalone.js (full repository test sweep)',
      bin: process.execPath,
      args: ['tools/qualify-standalone.js'],
      timeoutMs: 300000,
    });
  }

  const results = [];
  for (const spec of checks) {
    const res = runCheck(spec);
    results.push(res);
    if (!jsonOnly) {
      const status = res.ok ? 'PASS' : 'FAIL';
      const sec = (res.durationMs / 1000).toFixed(2);
      console.log(`[${status}] ${res.id.padEnd(20)} ${sec.padStart(6)}s | ${res.note}`);
    }
  }

  const passedSubsystems = results.filter(r => r.ok).length;
  const allPassed = passedSubsystems === results.length;
  const report = {
    schema: 'runelle.unified-check.v1',
    timestamp: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    gitHead: gitShortHead(),
    sha256Pins: shaLines.length,
    gpuVerified: false,
    runellecSourceBytes,
    allPassed,
    passedSubsystems,
    totalSubsystems: results.length,
    totalDurationMs: Date.now() - totalStart,
    subsystems: results,
  };

  if (outPath) {
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  }
  if (jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\nUNIFIED CHECK: ${passedSubsystems}/${results.length} subsystems passed in ${(report.totalDurationMs / 1000).toFixed(2)}s (gpuVerified: false, SHA256SUMS: ${shaLines.length}/${EXPECTED_SHA256_PINS})`);
  }
  process.exit(allPassed ? 0 : 1);
}

main();
