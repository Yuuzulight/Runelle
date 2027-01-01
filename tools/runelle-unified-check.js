#!/usr/bin/env node
'use strict';

// One-shot unified standalone verifier for draft/runelle-unified-candidate.
// Verifies ALL integrated standalone Runelle subsystems end-to-end without
// weakening any test or pin, enforces zero cross-worktree references and
// honest host reporting (gpuVerified: false without CUDA hardware), and
// exits non-zero if any subsystem fails.
//
// Usage:
//   node tools/runelle-unified-check.js [--json] [--out <report.json>] [--include-qualify]

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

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

function checkNoCrossWorktreeRefs() {
  const start = Date.now();
  const needles = [
    'runelle-' + 'worktrees',
    '/home/' + 'antigravity',
  ];
  const res = spawnSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'buffer',
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error || res.status !== 0) {
    return {
      id: 'no-worktree-refs',
      label: 'Zero cross-worktree/home references across tracked files',
      command: 'git ls-files (scan for cross-worktree/home paths)',
      ok: false,
      exitCode: res.status,
      durationMs: Date.now() - start,
      testsPassed: null,
      testsTotal: null,
      testsFailed: null,
      note: res.error ? res.error.message : `git ls-files exited ${res.status}`,
    };
  }
  const files = res.stdout.toString('utf8').split('\0').filter(Boolean);
  const hits = [];
  for (const rel of files) {
    if (rel === 'tools/runelle-unified-check.js') continue;
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const buf = fs.readFileSync(full);
    if (needles.some(n => buf.includes(n))) hits.push(rel);
  }
  return {
    id: 'no-worktree-refs',
    label: 'Zero cross-worktree/home references across tracked files',
    command: 'git ls-files (scan for cross-worktree/home paths)',
    ok: hits.length === 0,
    exitCode: hits.length === 0 ? 0 : 1,
    durationMs: Date.now() - start,
    testsPassed: hits.length === 0 ? 1 : 0,
    testsTotal: 1,
    testsFailed: hits.length,
    note: hits.length === 0
      ? `0 cross-worktree/home refs across ${files.length} tracked files`
      : `found cross-worktree/home refs in: ${hits.join(', ')}`,
  };
}

function prepareStage6SharedCompiler() {
  const start = Date.now();
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    return {
      id: 'stage6-shared-compiler',
      label: 'Shared Stage-6 rc6_3 + runtime-stage6-vheap.o cache (/tmp/rc6_shared)',
      command: 'internal prepareStage6SharedCompiler',
      ok: true,
      exitCode: 0,
      durationMs: Date.now() - start,
      testsPassed: 1,
      testsTotal: 1,
      testsFailed: 0,
      note: `skipped on ${process.platform}/${process.arch}`,
    };
  }
  const sharedDir = '/tmp/rc6_shared';
  const sharedRc6 = path.join(sharedDir, 'rc6_3');
  const sharedRt6 = path.join(sharedDir, 'runtime-stage6-vheap.o');
  const stampPath = path.join(sharedDir, 'source.sha256');
  const stage4Dir = path.join(ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
  const stage6Dir = path.join(ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
  const rt4Src = path.join(stage4Dir, 'runtime-stage4.c');
  const rc4OptSrc = path.join(stage4Dir, 'runellec4-opt.runelle');
  const rt6Src = path.join(stage6Dir, 'runtime-stage6-vheap.c');
  const rc6SsaSrc = path.join(stage6Dir, 'runellec6-ssa.runelle');
  const rc6SelfSrc = path.join(stage6Dir, 'runellec6-selfhost.runelle');

  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(rc6SsaSrc));
  h.update(fs.readFileSync(rc6SelfSrc));
  h.update(fs.readFileSync(rt6Src));
  h.update('linux-rc6-section-gc-services-v1');
  const wantStamp = h.digest('hex');

  try {
    if (
      fs.existsSync(sharedRc6) &&
      fs.existsSync(sharedRt6) &&
      fs.existsSync(stampPath) &&
      fs.readFileSync(stampPath, 'utf8').trim() === wantStamp
    ) {
      return {
        id: 'stage6-shared-compiler',
        label: 'Shared Stage-6 rc6_3 + runtime-stage6-vheap.o cache (/tmp/rc6_shared)',
        command: 'internal prepareStage6SharedCompiler',
        ok: true,
        exitCode: 0,
        durationMs: Date.now() - start,
        testsPassed: 1,
        testsTotal: 1,
        testsFailed: 0,
        note: `reused verified /tmp/rc6_shared/rc6_3 (${wantStamp.slice(0, 12)})`,
      };
    }

    const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
    const { bootstrapStage4Compilers } = require(path.join(ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-rc6-shared-'));
    try {
      const rt4Obj = path.join(tmp, 'runtime-stage4.o');
      const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
      execFileSync('gcc', ['-std=c11', '-O2', '-c', rt4Src, '-o', rt4Obj], { env: cleanEnv, timeout: 30000 });
      execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-ffunction-sections', '-fdata-sections', '-c', rt6Src, '-o', rt6Obj], {
        env: cleanEnv,
        timeout: 30000,
      });

      const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
      const rc4 = boot['linux-x64'];
      const c4 = (comp, srcBuf, outObj) => {
        const r = spawnSync(comp, [], { input: srcBuf, env: cleanEnv, maxBuffer: 64 << 20, timeout: 60000 });
        if (r.status !== 0) throw new Error(`${path.basename(comp)} failed: ${r.stderr ? r.stderr.toString() : r.status}`);
        fs.writeFileSync(outObj, r.stdout);
      };
      const rc4OptBuf = fs.readFileSync(rc4OptSrc);
      for (let i = 1; i <= 3; i++) {
        const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
        const obj = path.join(tmp, `rc4opt_${i}.o`);
        c4(prev, rc4OptBuf, obj);
        execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', obj, rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], {
          env: cleanEnv,
          timeout: 30000,
        });
      }
      c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(rc6SsaSrc), path.join(tmp, 's0.o'));
      const s0 = path.join(tmp, 's0');
      execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], {
        env: cleanEnv,
        timeout: 30000,
      });

      for (let i = 1; i <= 3; i++) {
        const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
        const obj = path.join(tmp, `rc6_${i}.o`);
        const r = spawnSync(prev, [rc6SelfSrc, '-o', obj], { env: cleanEnv, maxBuffer: 64 << 20, timeout: 60000 });
        if (r.status !== 0) throw new Error(`rc6_${i} failed: ${r.stderr ? r.stderr.toString() : r.status}`);
        execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', obj, rt6Obj, '-Wl,--gc-sections,-u,r6_svc_push,-u,r6_svc_get,-u,r6_svc_pop', '-o', path.join(tmp, `rc6_${i}`)], {
          env: cleanEnv,
          timeout: 30000,
        });
      }
      const b2 = fs.readFileSync(path.join(tmp, 'rc6_2.o'));
      const b3 = fs.readFileSync(path.join(tmp, 'rc6_3.o'));
      if (!b2.equals(b3)) throw new Error('rc6_2.o !== rc6_3.o fixed-point mismatch');

      fs.mkdirSync(sharedDir, { recursive: true });
      const rtTmp = `${sharedRt6}.${process.pid}.tmp`;
      fs.copyFileSync(rt6Obj, rtTmp);
      fs.chmodSync(rtTmp, 0o444);
      fs.renameSync(rtTmp, sharedRt6);

      const binTmp = `${sharedRc6}.${process.pid}.tmp`;
      fs.copyFileSync(path.join(tmp, 'rc6_3'), binTmp);
      fs.chmodSync(binTmp, 0o555);
      fs.renameSync(binTmp, sharedRc6);

      const stampTmp = `${stampPath}.${process.pid}.tmp`;
      fs.writeFileSync(stampTmp, `${wantStamp}\n`);
      fs.renameSync(stampTmp, stampPath);

      const binSize = fs.statSync(sharedRc6).size;
      return {
        id: 'stage6-shared-compiler',
        label: 'Shared Stage-6 rc6_3 + runtime-stage6-vheap.o cache (/tmp/rc6_shared)',
        command: 'internal prepareStage6SharedCompiler',
        ok: true,
        exitCode: 0,
        durationMs: Date.now() - start,
        testsPassed: 1,
        testsTotal: 1,
        testsFailed: 0,
        note: `built rc6_3=${binSize}B (rc6_2.o===rc6_3.o, ${wantStamp.slice(0, 12)})`,
      };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } catch (err) {
    return {
      id: 'stage6-shared-compiler',
      label: 'Shared Stage-6 rc6_3 + runtime-stage6-vheap.o cache (/tmp/rc6_shared)',
      command: 'internal prepareStage6SharedCompiler',
      ok: false,
      exitCode: 1,
      durationMs: Date.now() - start,
      testsPassed: 0,
      testsTotal: 1,
      testsFailed: 1,
      note: err instanceof Error ? err.message : String(err),
    };
  }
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
    const lines = (stderr || stdout).trim().split('\n').map(l => l.trimEnd()).filter(Boolean);
    const matches = lines.filter(l => /not ok|error:|AssertionError|ERR_|ENOENT|FAIL/i.test(l));
    const chosen = matches.length > 0 ? matches.slice(0, 8) : lines.slice(-8);
    note = chosen.join(' | ') || `exit ${res.status}`;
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

  const moduleBytesTests = listTestFiles('compiler/experimental/module-bytes')
    .filter(rel => rel !== 'compiler/experimental/module-bytes/dwarf-x64.test.js');
  const debuggerTests = listTestFiles('tools/debugger');
  const lspTests = listTestFiles('tools/lsp');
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
      label: `compiler/experimental/module-bytes (${moduleBytesTests.length} test files incl. opt-v4)`,
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', ...moduleBytesTests],
      timeoutMs: 180000,
    },
    {
      id: 'bench-stdlib',
      label: 'compiler/experimental/module-bytes/bench-stdlib/bench-stdlib.test.js',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'compiler/experimental/module-bytes/bench-stdlib/bench-stdlib.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'module-bytes-proof',
      label: 'compiler/experimental/module-bytes/proof.js (1,723 3-way observations)',
      bin: process.execPath,
      args: ['compiler/experimental/module-bytes/proof.js'],
      timeoutMs: 120000,
      postCheck: ({ stdout }) => {
        const lastLine = stdout.trim().split('\n').slice(-1)[0] || '';
        return { ok: lastLine.length > 0, note: lastLine || 'completed' };
      },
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
      id: 'verify-runellec-full',
      label: 'bootstrap/linux/x64/verify-runellec-full.js (30,006 Mode B obs, 9/9 stdlib, 11/11 faults)',
      bin: process.execPath,
      args: ['bootstrap/linux/x64/verify-runellec-full.js'],
      timeoutMs: 120000,
      postCheck: ({ stdout }) => {
        let parsed = null;
        try { parsed = JSON.parse(stdout); } catch { return { ok: false, note: 'invalid JSON output' }; }
        const s = parsed.summary || {};
        const j = s.jsonStatic || {};
        const p = s.parcelStatic || {};
        const ok = Boolean(
          s.overallPassed &&
          s.sourceWithinLimit &&
          s.bootstrapFixedPoint &&
          s.stdlibPassed === '9/9' &&
          s.faultProgramsPassed === '11/11' &&
          j.idiv === 0 &&
          j.call === 0 &&
          p.idiv === 0 &&
          p.call === 0
        );
        return {
          ok,
          note: `overall=${s.overallPassed} stdlib=${s.stdlibPassed} faults=${s.faultProgramsPassed} obs=${s.totalModeBObservations} json=${j.textBytes}B(idiv=${j.idiv},call=${j.call},jo=${j.jo}) parcel=${p.textBytes}B`,
        };
      },
    },
    {
      id: 'selfhost-arm64',
      label: 'bootstrap/linux/x64/runellec-arm64.test.js (self-hosted Mach-O + ELF64 + AArch64 emulator)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'bootstrap/linux/x64/runellec-arm64.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'selfhost-win64',
      label: 'bootstrap/linux/x64/runellec-win64.test.js (self-hosted Win64 PE/COFF + MS-ABI shim)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'bootstrap/linux/x64/runellec-win64.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'selfhost-simd',
      label: 'bootstrap/linux/x64/runellec-simd.test.js (self-hosted AVX2 ELF64 + 29,383 C assertions)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'bootstrap/linux/x64/runellec-simd.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'selfhost-tools',
      label: 'bootstrap/linux/x64/runelle-tools-selfhost.test.js (self-hosted fmt, check, standalone CLI)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'bootstrap/linux/x64/runelle-tools-selfhost.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'bridge',
      label: 'compiler/experimental/bridge/bridge.test.js',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'compiler/experimental/bridge/bridge.test.js'],
      timeoutMs: 60000,
    },
    {
      id: 'stage4-selfhost',
      label: 'bootstrap/linux/x64/stage4/stage4-selfhost.test.js (Stage-4 compiler + runtime + 7 stdlib modules)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'bootstrap/linux/x64/stage4/stage4-selfhost.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'stage4-cross',
      label: 'bootstrap/linux/x64/stage4/stage4-cross.test.js (Stage-4 Win64 PE/COFF + ARM64 Mach-O/ELF64 + portable runtime)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'bootstrap/linux/x64/stage4/stage4-cross.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-dwarf',
      label: 'bootstrap/linux/x64/stage4/stage4-dwarf.test.js (Stage-4 native DWARF v4 debug info + gdb/readelf/addr2line)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'bootstrap/linux/x64/stage4/stage4-dwarf.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-opt',
      label: 'bootstrap/linux/x64/stage4/stage4-opt.test.js (Stage-4 optimizing native x64 compiler + fixed-point parity)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'bootstrap/linux/x64/stage4/stage4-opt.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-pkg-stdlib',
      label: 'bootstrap/linux/x64/stage4/stage4-pkg-stdlib.test.js (Stage-4 pkg manager + standalone CLI + buf/path/hash/json_dom)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'bootstrap/linux/x64/stage4/stage4-pkg-stdlib.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'dwarf-debug',
      label: `Native DWARF v4 debug info + tools/debugger (${debuggerTests.length + 1} test files)`,
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'compiler/experimental/module-bytes/dwarf-x64.test.js', ...debuggerTests],
      timeoutMs: 120000,
    },
    {
      id: 'lsp-production',
      label: `Production LSP 3.17 + formatter (${lspTests.length + 1} test files)`,
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', ...lspTests, 'tools/format/document.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'spec-abi-v1',
      label: 'tests/spec-abi-v1.test.js (Language Spec v1.0 Freeze + Native Binary ABI v1.0)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'tests/spec-abi-v1.test.js'],
      timeoutMs: 60000,
    },
    {
      id: 'ci-and-colab',
      label: 'tests/ci-and-colab.test.js (Cross-OS CI Matrix + RTX 5080 Workflow + Colab Notebook)',
      bin: process.execPath,
      args: ['--test', '--test-reporter=tap', 'tests/ci-and-colab.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'stage4-agent-web',
      label: 'bootstrap/linux/x64/stage4/stage4-agent-web.test.js (TLS/HTTP/SSE/WebSocket/CDP/MCP/HTML/f64/vsys)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'bootstrap/linux/x64/stage4/stage4-agent-web.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-effects-verify',
      label: 'tests/stage4-effects-verify.test.js (Capability/Effect verifier + prop_test + model_check)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage4-effects-verify.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'fast-incremental',
      label: 'tools/incremental/incremental.test.js (Content-addressed AST store + sub-100ms incremental checker)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tools/incremental/incremental.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'stage4-apps',
      label: 'apps/stage4/stage4-apps.test.js (Native rgrep, rjq, rkv CLI apps + SHA-256 WAL + benchmarks)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'apps/stage4/stage4-apps.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'agent-ergonomics',
      label: 'tests/agent-ergonomics.test.js (SKILL.md + AGENT_GUIDE.md catalog + live compiled snippets)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/agent-ergonomics.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-portable-agent',
      label: 'tests/stage4-portable-agent.test.js (Portable C11 agent/TLS/Schannel/Win32/f64/vsys runtime)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage4-portable-agent.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-concurrency',
      label: 'tests/stage4-concurrency.test.js (Portable OS threads, atomics, mutexes, MPMC channels, worker pool)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage4-concurrency.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'runellec-ptx',
      label: 'tests/runellec-ptx.test.js (Pure-Runelle native PTX 8.0+ backend + semantic ISA simulator)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/runellec-ptx.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'package-registry',
      label: 'tests/package-registry.test.js (Self-hosted content-addressed Ed25519 package registry)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/package-registry.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage5-fast-mt',
      label: 'tests/stage5-fast-mt.test.js (Stage-5 fast runtime, SSE2 f64, 64-shard MT heap)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage5-fast-mt.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-opt-cross',
      label: 'tests/stage4-opt-cross.test.js (Stage-4 optimizing Win64 PE/COFF + ARM64 ELF64/Mach-O backends)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage4-opt-cross.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage4-lang-powerups',
      label: 'tests/stage4-lang-powerups.test.js (Stage-4.5 generics/?/closures + portable epoll/kqueue/WSAPoll event loop)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage4-lang-powerups.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'lsp-stage4',
      label: 'tests/lsp-stage4.test.js (Stage-4 + Spell LSP 3.17 diagnostics, effects, completion, quick fixes)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/lsp-stage4.test.js'],
      timeoutMs: 120000,
    },
    {
      id: 'stage4-cli-dist',
      label: 'tests/stage4-cli-dist.test.js (Zero-Node native runelle CLI + reproducible release packaging + installers)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage4-cli-dist.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'flagship-apps',
      label: 'apps/stage4/flagship-apps.test.js (rmcp_daemon, rtensor_cli, rtensor_spell flagship apps + benchmarks)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'apps/stage4/flagship-apps.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage5-v2-beat-cr',
      label: 'tests/stage5-v2-beat-cr.test.js (Stage-5 v2 range analysis, loop versioning, XMM hoisting, ARM64/Win64 opt)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage5-v2-beat-cr.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'zero-node-toolchain',
      label: 'tests/zero-node-toolchain.test.js (Zero-Node native runelle-lsp & Ed25519 runelle-registry)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/zero-node-toolchain.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage5-unified-stdlib',
      label: 'tests/stage5-unified-stdlib.test.js (runellec5-unified driver + regex/crypto/compress/toml_csv/btree_db/args)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage5-unified-stdlib.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'rllm',
      label: 'tests/rllm.test.js (Pure-Runelle GGUF v3 Q8_0 Transformer engine + dlopen CUDA runtime + PTX)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/rllm.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'native-gui-bindgen',
      label: 'tests/native-gui-bindgen.test.js (Cross-platform 2D GUI/PCM audio runtime + pure-Runelle C bindgen)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/native-gui-bindgen.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage5-sys64-mmap',
      label: 'tests/stage5-sys64-mmap.test.js (Checked i64/u64, strict f32/f16/bf16/FWHT256, mmap, pread/pwrite, 1 GiB arena)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage5-sys64-mmap.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage5-durable-cdylib-wasm',
      label: 'tests/stage5-durable-cdylib-wasm.test.js (Durable runtime, BLAKE3, DST/HLC/Bloom, C-ABI cdylib, zero-import wasm32)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage5-durable-cdylib-wasm.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'spirv-and-cuda-async',
      label: 'tests/spirv-and-cuda-async.test.js (Pure-Runelle SPIR-V 1.0 compiler, CUDA async/graph runtime, aq4/fwht256 PTX)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/spirv-and-cuda-async.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage5-media-graphics-udp',
      label: 'tests/stage5-media-graphics-udp.test.js (UDP event loop, GUI flags/BGRA, PNG/Canvas2D/Math3D/DSP/IPC stdlib)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage5-media-graphics-udp.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage5-sandbox-url-sys',
      label: 'tests/stage5-sandbox-url-sys.test.js (Process-tree sandbox, sys telemetry, url_policy & utf8 stdlib)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage5-sandbox-url-sys.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage6-prototype',
      label: 'tests/stage6-prototype.test.js (Stage-6a 64-bit SSA IR, vheap, .rmi incremental, 456B static ELF64)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage6-prototype.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage6b-full-foundation',
      label: 'tests/stage6b-full-foundation.test.js (Pure Stage-6b self-host, block-param SSA CFG, SIMD, services, 4 targets)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage6b-full-foundation.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage6c-lang-parity',
      label: 'tests/stage6c-lang-parity.test.js (Stage-6c enums/match/?, strings/tether/ptr_*, generics/traits/grant, closures, sret, escape/refinement)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage6c-lang-parity.test.js'],
      timeoutMs: 180000,
    },
    {
      id: 'stage6d-mt-stdlib',
      label: 'tests/stage6d-mt-stdlib.test.js (Stage-6d 64-shard MT vheap, TLS regions/services, threads/atomics/mutex/chan, 14-module stdlib/stage6)',
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/stage6d-mt-stdlib.test.js'],
      timeoutMs: 240000,
    },
  ];

  const STAGE6_CORE_FILES = new Set([
    'tests/stage6-prototype.test.js',
    'tests/stage6b-full-foundation.test.js',
    'tests/stage6c-lang-parity.test.js',
    'tests/stage6d-mt-stdlib.test.js',
  ]);
  const STAGE6_TOOLING_FILES = new Set([
    'tests/stage6-cli-incremental.test.js',
    'tests/stage6-tooling-migrate.test.js',
    'tests/stage6-release-pack.test.js',
    'tests/stage6-native-tools.test.js',
    'tests/stage6-native-doc-inspect.test.js',
    'tests/stage6-native-eval.test.js',
    'tests/stage6-fmt-testrunner.test.js',
    'tests/stage6-examples-bench.test.js',
    'tests/stage6-hardening-fuzz.test.js',
    'tests/stage6-stdlib-catalog.test.js',
  ]);
  const allStage6Extra = listTestFiles('tests').filter(
    rel => path.basename(rel).startsWith('stage6-') && !STAGE6_CORE_FILES.has(rel)
  );
  const stage6ToolingTests = allStage6Extra.filter(rel => STAGE6_TOOLING_FILES.has(rel));
  const stage6StdlibTests = allStage6Extra.filter(rel => !STAGE6_TOOLING_FILES.has(rel));

  if (stage6ToolingTests.length > 0) {
    checks.push({
      id: 'stage6-tooling-cli-pack',
      label: `Stage-6 tooling, native CLIs, release packaging, fuzzer, benchmarks & 94-module catalog (${stage6ToolingTests.length} suites)`,
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', ...stage6ToolingTests],
      timeoutMs: 300000,
    });
  }
  if (stage6StdlibTests.length > 0) {
    checks.push({
      id: 'stage6-stdlib-suite',
      label: `Stage-6 native stdlib/stage6 expansion suite (${stage6StdlibTests.length} suites covering all 94 modules)`,
      bin: process.execPath,
      args: ['--test', '--test-concurrency=1', '--test-reporter=tap', ...stage6StdlibTests],
      timeoutMs: 300000,
    });
  }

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
  const logResult = res => {
    if (!jsonOnly) {
      const status = res.ok ? 'PASS' : 'FAIL';
      const sec = (res.durationMs / 1000).toFixed(2);
      console.log(`[${status}] ${res.id.padEnd(22)} ${sec.padStart(6)}s | ${res.note}`);
    }
  };

  for (const spec of checks) {
    const res = runCheck(spec);
    results.push(res);
    logResult(res);
    if (spec.id === 'sha256sums') {
      const refRes = checkNoCrossWorktreeRefs();
      results.push(refRes);
      logResult(refRes);
    }
    if (spec.id === 'stage6d-mt-stdlib') {
      const sharedRes = prepareStage6SharedCompiler();
      results.push(sharedRes);
      logResult(sharedRes);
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
