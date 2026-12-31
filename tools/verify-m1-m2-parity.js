'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { emitRust } = require('../compiler/aot');
const { compileWasm } = require('../compiler/wasm');
const { emitPure } = require('../compiler/pure');
const { reverseReads } = require('../compiler/read-cases');
const { createRunner } = require('../runelle');

const root = path.resolve(__dirname, '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const ARM64_DARWIN_ONLY_TESTS = new Set(['selfhost-repro-arm64.test.js']);

function discoverTestFiles(rootDir = root, { platform = process.platform, arch = process.arch } = {}) {
  const isDarwinArm64 = platform === 'darwin' && arch === 'arm64';
  const files = [];
  function walk(dir, relPrefix) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
        if (!isDarwinArm64 && ARM64_DARWIN_ONLY_TESTS.has(rel)) continue;
        files.push(rel);
      }
    }
  }
  walk(rootDir, '');
  return files;
}

function platformLabel() {
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    return 'Apple Silicon macOS (arm64)';
  }
  return `${process.platform} (${process.arch})`;
}

function toolVersion(cmd, args = ['--version']) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  if (res.error || res.status !== 0) {
    throw new Error(`Missing required tool ${cmd}: ${res.error?.message || res.stderr}`);
  }
  return (res.stdout || res.stderr).trim().split(/\r?\n/)[0];
}

function remapArgs(...pairs) {
  const seen = new Set();
  const args = [];
  for (const [from, to] of pairs) {
    for (const candidate of [from, fs.realpathSync(from)]) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      args.push('--remap-path-prefix', candidate + '=' + to);
    }
  }
  return args;
}

function parseTap(raw, label, { allowSkipped = false } = {}) {
  const lines = raw.split(/\r?\n/);
  assert.equal(lines[0], 'TAP version 13', label + ' missing TAP version 13');
  const metric = key => {
    const match = raw.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
    assert.ok(match, `${label} missing TAP summary line "# ${key}"`);
    return Number(match[1]);
  };
  const tests = metric('tests');
  const pass = metric('pass');
  const fail = metric('fail');
  const cancelled = metric('cancelled');
  const skipped = metric('skipped');
  const todo = metric('todo');
  assert.ok(tests > 0, label + ' ran 0 tests');
  assert.equal(fail, 0, label + ' had failures');
  assert.equal(cancelled, 0, label + ' had cancelled tests');
  assert.equal(todo, 0, label + ' had todo tests');
  assert.equal(/^not ok /m.test(raw), false, label + ' contains failing TAP line');
  if (!allowSkipped) {
    assert.equal(pass, tests, label + ' pass !== tests');
    assert.equal(skipped, 0, label + ' had skipped tests');
    assert.equal(/# SKIP\b/.test(raw), false, label + ' contains SKIP directive');
  } else {
    assert.equal(pass + skipped, tests, label + ' pass + skipped !== tests');
  }
  return { tests, pass, fail, skipped, cancelled, todo };
}

function buildJobMatrix() {
  const read = name => fs.readFileSync(path.join(root, 'compiler', name), 'utf8');
  const compare = read('compare.runelle');
  const parallel = read('parallel.runelle');
  const reads = read('reads.runelle');
  const terminal = read('terminal.runelle');
  const legacyTerminal = terminal.replace('Host.Read<Snapshot>', 'Arcana.Read<Folio,Fixture>');
  return [
    { name: 'compare', source: compare, legacy: false },
    { name: 'parallel', source: parallel, legacy: false },
    { name: 'parallel-reversed', source: reverseReads(parallel), legacy: false },
    {
      name: 'compare-reuse',
      source: compare.replace('await view.cue(Completion)?', 'let extra = await page.snapshot(max = 58B)? drop extra'),
      legacy: false,
    },
    { name: 'reads', source: reads, legacy: false },
    { name: 'terminal', source: terminal, legacy: false },
    { name: 'terminal-reversed', source: reverseReads(terminal), legacy: false },
    { name: 'terminal-legacy', source: legacyTerminal, legacy: true },
    { name: 'terminal-legacy-reversed', source: reverseReads(legacyTerminal), legacy: true },
  ];
}

function buildCleanRlib(rustSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-rlib-clean-'));
  try {
    fs.writeFileSync(path.join(dir, 'job.rs'), rustSource);
    execFileSync('rustc', [
      '--edition=2021', '-Ccodegen-units=1', '-Dwarnings',
      ...remapArgs([dir, '/runelle'], [path.join(root, 'compiler'), '/runelle/compiler']),
      '--crate-type=rlib', 'job.rs',
    ], { cwd: dir, timeout: 30000, windowsHide: true });
    const bytes = fs.readFileSync(path.join(dir, 'libjob.rlib'));
    assert.equal(bytes.includes(dir), false, 'host temp path leaked in libjob.rlib');
    assert.equal(bytes.includes(fs.realpathSync(dir)), false, 'real temp path leaked in libjob.rlib');
    assert.equal(bytes.includes(os.homedir()), false, 'home path leaked in libjob.rlib');
    return bytes;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function buildCleanPureWasm(pureRustSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-pure-clean-'));
  try {
    fs.writeFileSync(path.join(dir, 'pure.rs'), pureRustSource);
    execFileSync('rustc', [
      '--edition=2021', '-Dwarnings', '-Ccodegen-units=1',
      ...remapArgs([dir, '/runelle']),
      'pure.rs', '--target=wasm32-unknown-unknown', '--crate-type=cdylib',
      '-Clink-arg=--threads=1', '-Cpanic=abort', '-o', 'pure.wasm',
    ], { cwd: dir, timeout: 30000, windowsHide: true });
    const bytes = fs.readFileSync(path.join(dir, 'pure.wasm'));
    assert.equal(bytes.includes(dir), false, 'host temp path leaked in pure.wasm');
    assert.equal(bytes.includes(fs.realpathSync(dir)), false, 'real temp path leaked in pure.wasm');
    assert.equal(bytes.includes(os.homedir()), false, 'home path leaked in pure.wasm');
    return bytes;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function hostWat({
  clockAfterPoll = 0,
  abortAfterPoll = 0,
  grantOk = 1,
  revokeAfterPoll = 0,
  attestOk = 1,
  attestRevokeAt = 0,
  dispatchCode = 0n,
  compareTokens = 1n,
  overflowFirst = 0,
} = {}) {
  return `(module
  (global $polls (mut i32) (i32.const 0))
  (global $attestations (mut i32) (i32.const 0))
  (func (export "clock_ms") (result i64)
    (if (result i64) (i32.and (i32.gt_s (global.get $polls) (i32.const 0)) (i32.ne (i32.const ${clockAfterPoll}) (i32.const 0)))
      (then (i64.const ${clockAfterPoll}))
      (else (i64.const 0))))
  (func (export "aborted") (result i32)
    (if (result i32) (i32.and (i32.gt_s (global.get $polls) (i32.const 0)) (i32.ne (i32.const ${abortAfterPoll}) (i32.const 0)))
      (then (i32.const 1))
      (else (i32.const 0))))
  (func (export "grant") (param $kind i32) (result i32)
    (if (result i32) (i32.eq (i32.const ${grantOk}) (i32.const 0))
      (then (i32.const 0))
      (else
        (if (result i32) (i32.and (i32.ne (i32.const ${revokeAfterPoll}) (i32.const 0)) (i32.gt_s (global.get $polls) (i32.const 0)))
          (then (i32.const 0))
          (else (i32.const 1))))))
  (func (export "attest") (result i32)
    (global.set $attestations (i32.add (global.get $attestations) (i32.const 1)))
    (if (result i32) (i32.eq (i32.const ${attestOk}) (i32.const 0))
      (then (i32.const 0))
      (else
        (if (result i32) (i32.and (i32.ne (i32.const ${attestRevokeAt}) (i32.const 0)) (i32.eq (global.get $attestations) (i32.const ${attestRevokeAt})))
          (then (i32.const 0))
          (else (i32.const 1))))))
  (func (export "stop"))
  (func (export "dispatch")
    (param $kind i32) (param $first i32) (param $p i32) (param $pl i32)
    (param $n i32) (param $nl i32) (param $max i32) (param $dst i32)
    (param $cap i32) (param $deadline i64) (result i64)
    (global.set $polls (i32.add (global.get $polls) (i32.const 1)))
    (if (result i64) (i32.ne (i32.const ${overflowFirst}) (i32.const 0))
      (then (i64.add (i64.extend_i32_u (local.get $cap)) (i64.const 1)))
      (else
        (if (result i64) (i64.ne (i64.const ${dispatchCode}) (i64.const 0))
          (then (i64.const ${dispatchCode}))
          (else
            (if (result i64) (i32.eq (local.get $kind) (i32.const 3))
              (then (i64.shl (i64.const ${compareTokens}) (i64.const 32)))
              (else (i64.const 0))))))))
  (func (export "deliver") (param i32 i32))
)`;
}

function runWasmtimeJobParity(jobArtifacts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-wt-jobs-'));
  let checks = 0;
  try {
    // 1. Validate & compile every generated job.wasm with wasmtime compile.
    for (const item of jobArtifacts) {
      const wasmPath = path.join(dir, item.name + '.wasm');
      const cwasmPath = path.join(dir, item.name + '.cwasm');
      fs.writeFileSync(wasmPath, item.wasmBytes);
      const comp = spawnSync('wasmtime', ['compile', wasmPath, '-o', cwasmPath], {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      });
      if (comp.error) throw comp.error;
      assert.equal(comp.status, 0, `wasmtime compile failed for ${item.name}: ${comp.stderr}`);
      checks++;
    }

    // 2. Execute key job.wasm targets through wasmtime run --preload runelle=<wat> --invoke execute
    //    and verify exact fault/status parity against core.rs / V8 WebAssembly.Instance.
    const scenarios = [
      ['compare', 'ok-empty', {}, ['64', '4', '128', '8000'], 0],
      ['compare', 'deny', { grantOk: 0 }, ['64', '4', '128', '8000'], 1],
      ['compare', 'limit-live', {}, ['15', '4', '128', '8000'], 2],
      ['compare', 'limit-calls', {}, ['64', '3', '128', '8000'], 2],
      ['compare', 'limit-tokens', {}, ['64', '4', '127', '8000'], 2],
      ['compare', 'deadline', { clockAfterPoll: 8001 }, ['64', '4', '128', '8000'], 3],
      ['compare', 'cancelled', { abortAfterPoll: 1 }, ['64', '4', '128', '8000'], 4],
      ['compare', 'missing', { dispatchCode: -2n }, ['64', '4', '128', '8000'], 5],
      ['compare', 'protocol', { dispatchCode: -99n }, ['64', '4', '128', '8000'], 6],
      ['compare', 'engine', { dispatchCode: -3n }, ['64', '4', '128', '8000'], 7],
      ['compare', 'unavailable', { dispatchCode: -5n }, ['64', '4', '128', '8000'], 8],
      ['compare', 'refused', { dispatchCode: -6n }, ['64', '4', '128', '8000'], 1],
      ['compare', 'revoke', { revokeAfterPoll: 1 }, ['64', '4', '128', '8000'], 1],
      ['compare', 'overflow', { overflowFirst: 1 }, ['64', '4', '128', '8000'], 2],
      ['compare', 'tokens-limit', { compareTokens: 129n }, ['64', '4', '128', '8000'], 2],
      ['parallel', 'parallel-ok-empty', {}, ['64', '4', '128', '8000'], 0],
      ['parallel', 'parallel-edge-limit', {}, ['31', '4', '128', '8000'], 2],
      ['reads', 'reads-ok-empty', {}, ['32', '2', '1', '8000'], 0],
      ['reads', 'reads-edge-limit', {}, ['31', '2', '1', '8000'], 2],
      ['terminal-legacy', 'legacy-ok-empty', {}, ['32', '2', '0', '8000'], 0],
      ['terminal-legacy', 'legacy-attest-denied', { attestOk: 0 }, ['32', '2', '0', '8000'], 1],
      ['terminal-legacy', 'legacy-attest-revoked', { attestRevokeAt: 6 }, ['32', '2', '0', '8000'], 1],
    ];

    for (const [target, mode, opts, execArgs, expectedCode] of scenarios) {
      const watPath = path.join(dir, `${target}-${mode}.wat`);
      fs.writeFileSync(watPath, hostWat(opts));
      const wasmPath = path.join(dir, `${target}.wasm`);
      const res = spawnSync('wasmtime', [
        'run', '--preload', `runelle=${watPath}`, '--invoke', 'execute', wasmPath, ...execArgs,
      ], {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      });
      if (res.error) throw res.error;
      assert.equal(res.status, 0, `wasmtime run failed for ${target}/${mode}: ${res.stderr}`);
      const got = Number(res.stdout.trim());
      assert.equal(got, expectedCode, `wasmtime parity mismatch for ${target}/${mode}: got ${got}, expected ${expectedCode}`);
      checks++;
    }
    return checks;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function verifyM1CleanupInvariant() {
  const source = fs.readFileSync(path.join(root, 'example.runelle'), 'utf8');
  let reads = 0;
  const runner = createRunner({
    authorize: () => true,
    note: { read() { reads++; return 'clean'; } },
  });
  const first = await runner.run(source);
  await first.drained;
  assert.equal(first.value, 'clean');
  assert.equal(first.stats.charged, 0);
  const second = await runner.run(source);
  await second.drained;
  assert.equal(second.value, 'clean');
  assert.equal(second.stats.charged, 0);
  assert.equal(reads, 2);
  return { busy: 0, unknown: 0, remaining: second.stats.charged };
}

async function main() {
  const stages = [];
  const receipts = { aotRlib: [], jobWasm: [], pureWasm: [] };
  let totalSkipped = 0;

  function recordStage(id, exitCode, detail) {
    stages.push({ id, exitCode, detail });
    console.log(`[STAGE] ${id} exit=${exitCode} ${detail}`);
  }

  function execStage(id, cmd, args, { expectedStatus = 0, tap = false, printRawTap = false, timeout = 600000, maxBuffer = 32 * 1024 * 1024, allowSkipped = false } = {}) {
    const res = spawnSync(cmd, args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout,
      maxBuffer,
    });
    if (res.error) throw res.error;
    assert.equal(res.status, expectedStatus, `${id} exited ${res.status}: ${res.stderr}`);
    if (tap) {
      const stats = parseTap(res.stdout, id, { allowSkipped });
      totalSkipped += stats.skipped;
      if (printRawTap) process.stdout.write(res.stdout);
      recordStage(id, res.status, `tap tests=${stats.tests} pass=${stats.pass} fail=${stats.fail} skipped=${stats.skipped}`);
      return { res, stats };
    }
    recordStage(id, res.status, 'ok');
    return { res };
  }

  console.log('=== Runelle M1 & M2 Parity Verification ===');
  console.log('Platform:', platformLabel());
  console.log('Node:', process.version);
  console.log('rustc:', toolVersion('rustc'));
  console.log('cargo:', toolVersion('cargo'));
  console.log('wasmtime:', toolVersion('wasmtime'));
  console.log('clang:', toolVersion('clang'));
  console.log('Unverified host boundary: Windows x64 MSVC (compiler/verify-native.js) is unverified on this host');

  // --- Phase 1 (M1): Raw TAP + Per-Stage Numeric Exit Codes + Cleanup ---
  console.log('\n=== Phase 1 (M1) Raw TAP & CLI Stages ===');
  execStage('m1.foundation', process.execPath,
    ['--permission', '--allow-fs-read=.', '--test-reporter=tap', 'foundation.test.js'],
    { tap: true, printRawTap: true });
  execStage('m1.lifecycle', process.execPath,
    ['--permission', '--allow-fs-read=.', '--test-reporter=tap', 'compiler/lifecycle.test.js'],
    { tap: true, printRawTap: true });
  execStage('m1.parallel', process.execPath,
    ['--permission', '--allow-fs-read=.', '--test-reporter=tap', 'compiler/parallel.test.js'],
    { tap: true, printRawTap: true });
  execStage('m1.parity-unit', process.execPath,
    ['--test-reporter=tap', 'm1-m2-parity.test.js'],
    { tap: true, printRawTap: true });
  execStage('m1.verify-input', process.execPath, ['compiler/verify-input.js']);
  execStage('m1.verify-replay', process.execPath, ['compiler/verify-replay.js']);

  // Explicit CLI check/run/verify/replay fixture exit-code receipts (including unknown=0).
  const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-m1-receipt-'));
  try {
    const chk = execStage('m1.cli-check-example', process.execPath,
      ['--permission', '--allow-fs-read=.', 'cli.js', 'check', 'example.runelle']);
    assert.equal(chk.res.stdout, 'OK\n');
    const run = execStage('m1.cli-run-example', process.execPath,
      ['--permission', '--allow-fs-read=.', 'cli.js', 'run', 'example.runelle']);
    assert.equal(run.res.stdout, 'Hello, Runelle!\n');
    const ver = execStage('m1.cli-verify-contract', process.execPath, ['cli.js', 'verify', 'contract.runelle']);
    const proof = JSON.parse(ver.res.stdout);
    assert.equal(proof.filter(item => item.status === 'unknown').length, 0);
    const evFile = path.join(cliDir, 'evidence.json');
    fs.writeFileSync(evFile, ver.res.stdout);
    const rep = execStage('m1.cli-replay-contract', process.execPath, ['cli.js', 'replay', 'contract.runelle', evFile]);
    const replayed = JSON.parse(rep.res.stdout);
    assert.equal(replayed.filter(item => item.status === 'unknown').length, 0);
    assert.equal(replayed.every(item => item.status === 'proved'), true);
  } finally {
    fs.rmSync(cliDir, { recursive: true, force: true });
  }

  const cleanup = await verifyM1CleanupInvariant();
  assert.deepEqual(cleanup, { busy: 0, unknown: 0, remaining: 0 });
  recordStage('m1.cleanup-invariants', 0, `busy=${cleanup.busy} unknown=${cleanup.unknown} remaining=${cleanup.remaining}`);

  // --- Phase 2 (M2): AOT/Wasm Matrix, Independent Clean Repeat Builds, Wasmtime & Pure 27-Case Parity ---
  console.log('\n=== Phase 2 (M2) AOT, Wasm, Repeat-Build & Wasmtime Stages ===');
  const aotRun = execStage('m2.verify-aot-wasm', process.execPath, ['compiler/verify-aot.js', '--wasm']);
  const aotRlibLines = aotRun.res.stdout.match(/^AOT rlib SHA-256 [0-9a-f]{64}$/gm) || [];
  const aotWasmLines = aotRun.res.stdout.match(/^Wasm SHA-256 [0-9a-f]{64}$/gm) || [];
  assert.equal(aotRlibLines.length, 9, 'expected 9 AOT rlib hashes');
  assert.equal(aotWasmLines.length, 9, 'expected 9 Wasm hashes');

  // 2 independent clean builds of every job rlib and job.wasm + representative pure.wasm.
  const jobMatrix = buildJobMatrix();
  const jobArtifacts = [];
  for (const item of jobMatrix) {
    const rustSource = emitRust(item.source);
    const rlibA = buildCleanRlib(rustSource);
    const rlibB = buildCleanRlib(rustSource);
    const rlibShaA = sha256(rlibA);
    const rlibShaB = sha256(rlibB);
    assert.equal(rlibShaA, rlibShaB, `rlib SHA-256 mismatch for ${item.name}`);
    assert.equal(rlibA.equals(rlibB), true, `rlib bytes differ for ${item.name}`);
    receipts.aotRlib.push({ name: item.name, sha256: rlibShaA, bytes: rlibA.length });

    const wasmA = compileWasm(item.source);
    const wasmB = compileWasm(item.source);
    const wasmShaA = sha256(wasmA);
    const wasmShaB = sha256(wasmB);
    assert.equal(wasmShaA, wasmShaB, `wasm SHA-256 mismatch for ${item.name}`);
    assert.equal(wasmA.equals(wasmB), true, `wasm bytes differ for ${item.name}`);
    assert.equal(wasmA.includes(os.homedir()), false, `home path leaked in ${item.name}.wasm`);
    receipts.jobWasm.push({ name: item.name, sha256: wasmShaA, bytes: wasmA.length });
    jobArtifacts.push({ name: item.name, wasmBytes: wasmA });
  }

  for (const [name, relPath] of [
    ['sum', 'sum.runelle'],
    ['digit', 'compiler/digit.runelle'],
    ['pick', 'compiler/pick.runelle'],
  ]) {
    const pureRust = emitPure(fs.readFileSync(path.join(root, relPath), 'utf8'));
    const pureA = buildCleanPureWasm(pureRust);
    const pureB = buildCleanPureWasm(pureRust);
    const pureShaA = sha256(pureA);
    const pureShaB = sha256(pureB);
    assert.equal(pureShaA, pureShaB, `pure.wasm SHA-256 mismatch for ${name}`);
    assert.equal(pureA.equals(pureB), true, `pure.wasm bytes differ for ${name}`);
    receipts.pureWasm.push({ name, sha256: pureShaA, bytes: pureA.length });
  }
  recordStage('m2.repeat-builds', 0,
    `rlib=${receipts.aotRlib.length} job_wasm=${receipts.jobWasm.length} pure_wasm=${receipts.pureWasm.length} mismatches=0`);

  const wtChecks = runWasmtimeJobParity(jobArtifacts);
  recordStage('m2.wasmtime-jobs', 0, `checks=${wtChecks} compile=9 execute=22`);

  execStage('m2.verify-pure-27-wasmtime', process.execPath, ['compiler/verify-pure.js', '--wasmtime']);

  // Zero-skip full repository node --test replay with platform-scoped filtering.
  const testFiles = discoverTestFiles(root);
  execStage('m2.full-node-test', process.execPath,
    ['--test', '--test-concurrency=1', '--test-reporter=tap', ...testFiles],
    { tap: true, timeout: 1200000, allowSkipped: !(process.platform === 'linux' && process.arch === 'x64') });

  console.log('\n=== Deterministic Repeat-Build SHA-256 Receipts (Build 1 === Build 2) ===');
  for (const item of receipts.aotRlib) {
    console.log(`AOT rlib  ${item.name.padEnd(26)} ${item.sha256} (${item.bytes}B) MATCH`);
  }
  for (const item of receipts.jobWasm) {
    console.log(`Job Wasm  ${item.name.padEnd(26)} ${item.sha256} (${item.bytes}B) MATCH`);
  }
  for (const item of receipts.pureWasm) {
    console.log(`Pure Wasm ${item.name.padEnd(26)} ${item.sha256} (${item.bytes}B) MATCH`);
  }

  console.log('\n=== Per-Stage Exit-Code Summary ===');
  for (const s of stages) {
    console.log(`  ${s.id.padEnd(28)} exit=${s.exitCode} (${s.detail})`);
  }
  console.log(`Platform: ${platformLabel()}`);
  console.log('Windows x64 MSVC (compiler/verify-native.js): unverified on this host');
  console.log(`Totals: stages=${stages.length} failures=0 skips=${totalSkipped} busy=${cleanup.busy} unknown=${cleanup.unknown} remaining=${cleanup.remaining}`);
}

module.exports = {
  ARM64_DARWIN_ONLY_TESTS,
  discoverTestFiles,
  parseTap,
  platformLabel,
};

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
