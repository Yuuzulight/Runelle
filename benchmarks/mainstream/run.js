#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  REPO_ROOT,
  buildToolEnv,
  assertSupportedDarwinArm64Host,
  collectEnvironment,
  runMeasured,
  sha256,
} = require('./lib/env');
const {
  aggregateRecords,
  writeJsonl,
  writeSummaryCsv,
  writeSummaryMarkdown,
} = require('./lib/stats');
const { emitPure } = require('../../compiler/pure');
const w3Corpus = require('./workloads/w3-digits-stats/corpus');
const w4Cases = require('./workloads/w4-checked-int/cases');

const HARNESS_DIR = __dirname;
const WORKLOADS_DIR = path.join(HARNESS_DIR, 'workloads');
const CLI_PATH = path.join(REPO_ROOT, 'cli.js');
const BUILD_WASM_SCRIPT = path.join(HARNESS_DIR, 'lib', 'build-wasm.js');

const ALL_ARMS = [
  'runelle-node',
  'runelle-arm64-clang',
  'runelle-wasm',
  'node',
  'python3',
  'c-clang-o2',
  'rust-release',
];

const ALL_WORKLOADS = ['w1-greet', 'w2-intersect', 'w3-digits-stats', 'w4-checked-int'];

function parseArgs(argv) {
  const opts = {
    verifyOnly: false,
    trials: 25,
    warmup: 5,
    coldBuilds: 3,
    skipColdBuild: false,
    skipVerify: false,
    workloads: [...ALL_WORKLOADS],
    arms: [...ALL_ARMS],
    outDir: path.join(HARNESS_DIR, 'results'),
    checkIdle: false,
    maxLoad: 4.0,
    requireAc: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--verify-only') opts.verifyOnly = true;
    else if (arg === '--trials') opts.trials = Number(argv[++i]);
    else if (arg === '--warmup') opts.warmup = Number(argv[++i]);
    else if (arg === '--cold-builds') opts.coldBuilds = Number(argv[++i]);
    else if (arg === '--skip-cold-build') opts.skipColdBuild = true;
    else if (arg === '--skip-verify') opts.skipVerify = true;
    else if (arg === '--workload') opts.workloads = argv[++i].split(',').filter(Boolean);
    else if (arg === '--arm') opts.arms = argv[++i].split(',').filter(Boolean);
    else if (arg === '--out-dir') opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--check-idle') opts.checkIdle = true;
    else if (arg === '--max-load') opts.maxLoad = Number(argv[++i]);
    else if (arg === '--require-ac') opts.requireAc = true;
    else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  if (!Number.isInteger(opts.trials) || opts.trials < 1) throw new Error('Invalid --trials');
  if (!Number.isInteger(opts.warmup) || opts.warmup < 0) throw new Error('Invalid --warmup');
  if (!Number.isInteger(opts.coldBuilds) || opts.coldBuilds < 1) throw new Error('Invalid --cold-builds');
  for (const w of opts.workloads) {
    if (!ALL_WORKLOADS.includes(w)) throw new Error('Unknown workload: ' + w);
  }
  for (const a of opts.arms) {
    if (!ALL_ARMS.includes(a)) throw new Error('Unknown arm: ' + a);
  }
  return opts;
}

function printUsage() {
  console.log(`Usage: node benchmarks/mainstream/run.js [options]

Options:
  --verify-only         Run all correctness & failure-mode checks without timed loops
  --trials N            Timed trials per arm per mode (default: 25)
  --warmup W            Discarded warmup runs per arm per mode (default: 5)
  --cold-builds B       Clean cold builds per compiled target (default: 3)
  --skip-cold-build     Skip cold_build measurements
  --skip-verify         Skip pre-run verification gate in timed mode
  --workload LIST       Comma-separated subset of: ${ALL_WORKLOADS.join(',')}
  --arm LIST            Comma-separated subset of: ${ALL_ARMS.join(',')}
  --out-dir DIR         Output directory for results-arm64.jsonl and summaries
  --check-idle          Abort timed run if 1-minute load average exceeds --max-load
  --max-load NUM        Load threshold for --check-idle (default: 4.0)
  --require-ac          Abort timed run if not drawing from AC Power
`);
}

function buildC(srcPath, outPath, env, useTimeL = false) {
  return runMeasured(
    'clang',
    ['-O2', '-Wall', '-Wextra', '-Werror', '-std=c11', srcPath, '-o', outPath],
    { env, useTimeL }
  );
}

function buildRust(crateDir, binName, buildDir, env, useTimeL = false) {
  const stagedCrate = path.join(buildDir, 'crate');
  const targetDir = path.join(buildDir, 'target');
  fs.mkdirSync(path.join(stagedCrate, 'src'), { recursive: true });
  fs.copyFileSync(path.join(crateDir, 'Cargo.toml'), path.join(stagedCrate, 'Cargo.toml'));
  fs.copyFileSync(path.join(crateDir, 'src', 'main.rs'), path.join(stagedCrate, 'src', 'main.rs'));
  const res = runMeasured(
    'cargo',
    [
      'build',
      '--release',
      '--offline',
      '--manifest-path',
      path.join(stagedCrate, 'Cargo.toml'),
      '--target-dir',
      targetDir,
    ],
    { env, useTimeL, timeout: 180000 }
  );
  return { res, binPath: path.join(targetDir, 'release', binName) };
}

function buildRunelleArm64(runellePath, outPath, env, useTimeL = false) {
  return runMeasured(process.execPath, [CLI_PATH, 'build', runellePath, outPath], {
    env,
    useTimeL,
    timeout: 180000,
  });
}

function buildRunelleWasm(runellePath, outPath, env, useTimeL = false) {
  return runMeasured(process.execPath, [BUILD_WASM_SCRIPT, runellePath, outPath], {
    env,
    useTimeL,
    timeout: 180000,
  });
}

function assertBuildOk(res, label) {
  assert.equal(res.signal, null, `${label}: terminated by signal ${res.signal}`);
  assert.equal(res.exitCode, 0, `${label}: expected exit 0, got ${res.exitCode} (stderr=${res.stderr.trim()})`);
}

function assertOk(res, expectedStdout, label) {
  assert.equal(res.signal, null, `${label}: terminated by signal ${res.signal}`);
  assert.equal(res.exitCode, 0, `${label}: expected exit 0, got ${res.exitCode} (stderr=${res.stderr.trim()})`);
  assert.ok(
    typeof expectedStdout === 'string' && expectedStdout.trim().length > 0,
    `${label}: expectedStdout must be non-empty`
  );
  assert.equal(res.stdout, expectedStdout + '\n', `${label}: exact stdout mismatch`);
}

function assertFail(res, expectedCode, label, expectedExitCode = 1) {
  assert.equal(res.signal, null, `${label}: terminated by signal ${res.signal}`);
  assert.equal(
    res.exitCode,
    expectedExitCode,
    `${label}: expected exact exit ${expectedExitCode}, got ${res.exitCode} (stdout=${JSON.stringify(res.stdout)} stderr=${JSON.stringify(res.stderr)})`
  );
  assert.equal(res.stdout, '', `${label}: expected strictly empty stdout on failure`);
  assert.ok(
    typeof expectedCode === 'string' && expectedCode.trim().length > 0,
    `${label}: expected fault token must be non-empty`
  );
  assert.equal(res.stderr, expectedCode + '\n', `${label}: exact stderr fault token mismatch`);
}

function verifyW1(selectedArms, env, receipts) {
  const dir = path.join(WORKLOADS_DIR, 'w1-greet');
  const armCommands = {
    'runelle-node': [process.execPath, [path.join(dir, 'runelle-node.js')]],
    node: [process.execPath, [path.join(dir, 'node.js')]],
    python3: ['python3', [path.join(dir, 'python3.py')]],
  };

  for (const arm of selectedArms) {
    if (!armCommands[arm]) {
      receipts.push({
        workload: 'w1-greet',
        arm,
        status: 'unsupported',
        checks: 0,
        note: 'Host-job workflow compares JS/Python host runtimes only',
      });
      continue;
    }
    const [cmd, baseArgs] = armCommands[arm];
    let checks = 0;

    if (arm === 'runelle-node') {
      const cliRes = runMeasured(
        process.execPath,
        [CLI_PATH, 'run', path.join(REPO_ROOT, 'example.runelle')],
        { env, useTimeL: false }
      );
      assertOk(cliRes, 'Hello, Runelle!', 'w1-greet cli.js example.runelle');
      checks++;
    }

    assertOk(
      runMeasured(cmd, [...baseArgs, '--mode', 'single', '--case', 'ok'], { env, useTimeL: false }),
      'Hello, Runelle!',
      `w1-greet ${arm} ok`
    );
    checks++;

    for (const [caseName, faultCode] of [
      ['denied', 'Denied'],
      ['missing', 'Missing'],
      ['limit', 'Limit'],
    ]) {
      assertFail(
        runMeasured(cmd, [...baseArgs, '--mode', 'single', '--case', caseName], { env, useTimeL: false }),
        faultCode,
        `w1-greet ${arm} ${caseName}`
      );
      checks++;
    }

    assertOk(
      runMeasured(cmd, [...baseArgs, '--mode', 'loop', '--iters', '10'], { env, useTimeL: false }),
      'Hello, Runelle!',
      `w1-greet ${arm} loop(10)`
    );
    checks++;

    receipts.push({
      workload: 'w1-greet',
      arm,
      status: 'passed',
      checks,
      note: 'exact stdout, denied/missing/limit fail-closed, loop replay',
    });
  }
}

function verifyW2(selectedArms, env, receipts) {
  const dir = path.join(WORKLOADS_DIR, 'w2-intersect');
  const armCommands = {
    'runelle-node': [process.execPath, [path.join(dir, 'runelle-node.js')]],
    node: [process.execPath, [path.join(dir, 'node.js')]],
    python3: ['python3', [path.join(dir, 'python3.py')]],
  };

  let referenceStdout = null;
  for (const arm of selectedArms) {
    if (!armCommands[arm]) {
      receipts.push({
        workload: 'w2-intersect',
        arm,
        status: 'unsupported',
        checks: 0,
        note: 'Host-job workflow compares JS/Python host runtimes only',
      });
      continue;
    }
    const [cmd, baseArgs] = armCommands[arm];
    const res = runMeasured(cmd, [...baseArgs, '--order', 'both', '--iters', '1'], {
      env,
      useTimeL: false,
    });
    assert.equal(res.signal, null, `w2-intersect ${arm}: terminated by signal ${res.signal}`);
    assert.equal(res.exitCode, 0, `w2-intersect ${arm}: exit=${res.exitCode} stderr=${res.stderr}`);
    assert.ok(res.stdout.endsWith('\n'), `w2-intersect ${arm}: stdout must end with newline`);
    const lines = res.stdout.slice(0, -1).split('\n');
    assert.equal(lines.length, 30, `w2-intersect ${arm}: expected 30 lines (15 fwd + 15 rev)`);
    assert.ok(lines.includes('forward:auth_revoked_midflight:fault:Denied'), `${arm} revocation fwd`);
    assert.ok(lines.includes('reversed:auth_revoked_midflight:fault:Denied'), `${arm} revocation rev`);
    assert.ok(lines.includes('forward:logical_clock_expired:fault:Deadline'), `${arm} expiry fwd`);
    assert.ok(lines.includes('reversed:logical_clock_expired:fault:Deadline'), `${arm} expiry rev`);
    if (referenceStdout === null) referenceStdout = res.stdout;
    else assert.equal(res.stdout, referenceStdout, `w2-intersect ${arm}: output diverged from reference`);

    receipts.push({
      workload: 'w2-intersect',
      arm,
      status: 'passed',
      checks: 30,
      note: '15 cases forward + 15 reversed, revocation/expiry, accounting clean',
    });
  }
}

function verifyW3(selectedArms, env, scratchDir, receipts) {
  const dir = path.join(WORKLOADS_DIR, 'w3-digits-stats');
  const fixturesDir = path.join(scratchDir, 'w3-fixtures');
  const fixtures = w3Corpus.writeFixtures(fixturesDir);

  const compiled = {};
  if (selectedArms.includes('c-clang-o2')) {
    const out = path.join(scratchDir, 'w3-digits-c');
    const buildRes = buildC(path.join(dir, 'digits_stats.c'), out, env, false);
    assertBuildOk(buildRes, 'w3 c-clang-o2 build');
    compiled['c-clang-o2'] = out;
  }
  if (selectedArms.includes('rust-release')) {
    const { res, binPath } = buildRust(
      path.join(dir, 'rust'),
      'digits_stats',
      path.join(scratchDir, 'w3-rust-build'),
      env,
      false
    );
    assertBuildOk(res, 'w3 rust-release build');
    compiled['rust-release'] = binPath;
  }

  // Verify live scalar compiler refusals for Runelle native/wasm arms on W3.
  const digitsSource = fs.readFileSync(path.join(REPO_ROOT, 'examples/statistics/digits.runelle'), 'utf8');
  let refusedModules = false;
  let refusedBytes = false;
  try {
    emitPure(digitsSource);
  } catch (err) {
    refusedModules = err.detail?.code === 'UnsupportedModules';
  }
  try {
    emitPure('program input Bytes return length(input())');
  } catch (err) {
    refusedBytes = err.detail?.code === 'UnsupportedBytes';
  }
  assert.ok(refusedModules, 'Expected emitPure(digits.runelle) to throw UnsupportedModules');
  assert.ok(refusedBytes, 'Expected emitPure(Bytes) to throw UnsupportedBytes');

  const armCommands = {
    'runelle-node': [process.execPath, [path.join(dir, 'runelle-node.js')]],
    node: [process.execPath, [path.join(dir, 'node.js')]],
    python3: ['python3', [path.join(dir, 'python3.py')]],
    'c-clang-o2': compiled['c-clang-o2'] ? [compiled['c-clang-o2'], []] : null,
    'rust-release': compiled['rust-release'] ? [compiled['rust-release'], []] : null,
  };

  for (const arm of selectedArms) {
    if (arm === 'runelle-arm64-clang' || arm === 'runelle-wasm') {
      receipts.push({
        workload: 'w3-digits-stats',
        arm,
        status: 'unsupported',
        checks: 2,
        note: 'Pinned scalar compiler refuses modules/bytes (UnsupportedModules/UnsupportedBytes)',
      });
      continue;
    }
    const [cmd, baseArgs] = armCommands[arm];
    let checks = 0;

    if (arm === 'runelle-node') {
      const sampleItem = fixtures.find(f => f.id === 'sample_txt');
      const rejectItem = fixtures.find(f => f.id === 'reject_257_bytes');
      const cliOk = runMeasured(
        process.execPath,
        [
          CLI_PATH,
          'run-modules',
          path.join(REPO_ROOT, 'examples/statistics/digits.runelle'),
          '--input',
          sampleItem.filePath,
          path.join(REPO_ROOT, 'stdlib/ascii.runelle'),
          path.join(REPO_ROOT, 'stdlib/bounds.runelle'),
        ],
        { env, useTimeL: false }
      );
      assertOk(cliOk, 'bytes=10 digits=4 digitSum=12', 'w3 cli.js run-modules sample.txt');
      checks++;

      const cliRej = runMeasured(
        process.execPath,
        [
          CLI_PATH,
          'run-modules',
          path.join(REPO_ROOT, 'examples/statistics/digits.runelle'),
          '--input',
          rejectItem.filePath,
          path.join(REPO_ROOT, 'stdlib/ascii.runelle'),
          path.join(REPO_ROOT, 'stdlib/bounds.runelle'),
        ],
        { env, useTimeL: false }
      );
      assertFail(cliRej, 'InputLimit', 'w3 cli.js run-modules reject_257');
      checks++;
    }

    for (const item of fixtures) {
      const res = runMeasured(cmd, [...baseArgs, '--input', item.filePath], { env, useTimeL: false });
      if (item.expected.status === 'ok') {
        assertOk(res, item.expected.stdout, `w3 ${arm} ${item.id}`);
      } else {
        assertFail(res, item.expected.code, `w3 ${arm} ${item.id}`);
      }
      checks++;
    }

    const boundary256 = fixtures.find(f => f.id === 'boundary_256_nines');
    const batchRes = runMeasured(
      cmd,
      [...baseArgs, '--input', boundary256.filePath, '--repeat', '5'],
      { env, useTimeL: false }
    );
    assertOk(batchRes, boundary256.expected.stdout, `w3 ${arm} repeat(5)`);
    checks++;

    receipts.push({
      workload: 'w3-digits-stats',
      arm,
      status: 'passed',
      checks,
      note: 'empty/ASCII/UTF-8/binary/256B exact, 257B InputLimit rejected, multi-batch ok',
    });
  }

  return { fixtures, compiled };
}

function verifyW4(selectedArms, env, scratchDir, receipts) {
  const dir = path.join(WORKLOADS_DIR, 'w4-checked-int');
  const compiled = {};

  if (selectedArms.includes('c-clang-o2')) {
    const out = path.join(scratchDir, 'w4-checked-c');
    const buildRes = buildC(path.join(dir, 'checked_int.c'), out, env, false);
    assertBuildOk(buildRes, 'w4 c-clang-o2 build');
    compiled['c-clang-o2'] = out;
  }

  if (selectedArms.includes('rust-release')) {
    const { res, binPath } = buildRust(
      path.join(dir, 'rust'),
      'checked_int',
      path.join(scratchDir, 'w4-rust-build'),
      env,
      false
    );
    assertBuildOk(res, 'w4 rust-release build');
    compiled['rust-release'] = binPath;
  }

  const runelleNativeBins = {};
  if (selectedArms.includes('runelle-arm64-clang')) {
    const binDir = path.join(scratchDir, 'w4-runelle-arm64');
    fs.mkdirSync(binDir, { recursive: true });
    for (const item of w4Cases.CASES) {
      const out = path.join(binDir, item.id);
      const res = buildRunelleArm64(item.programPath, out, env, false);
      assertBuildOk(res, `w4 runelle-arm64-clang build ${item.id}`);
      runelleNativeBins[item.id] = out;
    }
    const lipo = runMeasured('/usr/bin/lipo', ['-archs', runelleNativeBins.valid], {
      env,
      useTimeL: false,
    });
    assertOk(lipo, 'arm64', 'w4 runelle-arm64-clang lipo -archs');
    compiled['runelle-arm64-clang'] = runelleNativeBins.valid;
  }

  const runelleWasmMods = {};
  if (selectedArms.includes('runelle-wasm')) {
    const wasmDir = path.join(scratchDir, 'w4-runelle-wasm');
    fs.mkdirSync(wasmDir, { recursive: true });
    for (const item of w4Cases.CASES) {
      const out = path.join(wasmDir, item.id + '.wasm');
      const res = buildRunelleWasm(item.programPath, out, env, false);
      assertBuildOk(res, `w4 runelle-wasm build ${item.id}`);
      runelleWasmMods[item.id] = out;
    }
    compiled['runelle-wasm'] = runelleWasmMods.valid;
  }

  const cliArms = {
    'runelle-node': [process.execPath, [path.join(dir, 'runelle-node.js')]],
    node: [process.execPath, [path.join(dir, 'node.js')]],
    python3: ['python3', [path.join(dir, 'python3.py')]],
    'c-clang-o2': compiled['c-clang-o2'] ? [compiled['c-clang-o2'], []] : null,
    'rust-release': compiled['rust-release'] ? [compiled['rust-release'], []] : null,
  };

  for (const arm of selectedArms) {
    let checks = 0;

    if (arm === 'runelle-node') {
      const validCase = w4Cases.CASES.find(c => c.id === 'valid');
      const cliOk = runMeasured(process.execPath, [CLI_PATH, 'run', validCase.programPath], {
        env,
        useTimeL: false,
      });
      assertOk(cliOk, '8184', 'w4 cli.js run valid.runelle');
      checks++;
    }

    if (arm === 'runelle-arm64-clang') {
      for (const item of w4Cases.CASES) {
        const res = runMeasured(runelleNativeBins[item.id], [], { env, useTimeL: false });
        if (item.expected.status === 'ok') {
          assertOk(res, item.expected.value, `w4 runelle-arm64-clang ${item.id}`);
        } else {
          assertFail(res, item.expected.code, `w4 runelle-arm64-clang ${item.id}`);
        }
        checks++;
      }
      receipts.push({
        workload: 'w4-checked-int',
        arm,
        status: 'passed',
        checks: checks + 1,
        note: 'arm64 Mach-O (cli.js build), exact INT32 bounds, Overflow/Division fail-closed',
      });
      continue;
    }

    if (arm === 'runelle-wasm') {
      for (const item of w4Cases.CASES) {
        const res = runMeasured(
          'wasmtime',
          ['run', '--invoke', 'execute', runelleWasmMods[item.id]],
          { env, useTimeL: false }
        );
        const expected =
          item.expected.status === 'ok' ? item.expected.value : item.expected.wasmSentinel;
        assertOk(res, expected, `w4 runelle-wasm ${item.id}`);
        checks++;
      }
      receipts.push({
        workload: 'w4-checked-int',
        arm,
        status: 'passed',
        checks,
        note: 'wasm32 via wasmtime --invoke execute, exact values & i64 fault sentinels (2147483648/2147483649)',
      });
      continue;
    }

    const [cmd, baseArgs] = cliArms[arm];
    for (const item of w4Cases.CASES) {
      const res = runMeasured(cmd, [...baseArgs, '--case', item.id], { env, useTimeL: false });
      if (item.expected.status === 'ok') {
        assertOk(res, item.expected.value, `w4 ${arm} ${item.id}`);
      } else {
        assertFail(res, item.expected.code, `w4 ${arm} ${item.id}`);
      }
      checks++;
    }

    receipts.push({
      workload: 'w4-checked-int',
      arm,
      status: 'passed',
      checks,
      note: 'exact loop & INT32_MIN/MAX bounds, Overflow/Division fail-closed',
    });
  }

  return { compiled };
}

function makeRecord(manifest, fields) {
  return {
    platform: manifest.platform,
    commit_sha: manifest.commit_sha,
    run_timestamp_utc: manifest.run_timestamp_utc,
    tool_versions: manifest.tool_versions,
    power_state: manifest.power_state,
    load_avg: manifest.load_avg,
    workload_id: fields.workload_id,
    arm: fields.arm,
    mode: fields.mode,
    measurement_scope: fields.measurement_scope ?? 'process_end_to_end',
    time_wrapper: fields.time_wrapper ?? 'none',
    trial_index: fields.trial_index,
    order_pass: fields.order_pass,
    wall_ms: fields.wall_ms ?? null,
    peak_rss_bytes: fields.peak_rss_bytes ?? null,
    exit_code: fields.exit_code ?? null,
    signal: fields.signal ?? null,
    output_sha256: fields.output_sha256 ?? null,
    status: fields.status,
    units: fields.units ?? null,
    unit_label: fields.unit_label ?? null,
    detail: fields.detail ?? '',
  };
}

function runInterleavedTrials({
  manifest,
  workloadId,
  mode,
  armSpecs,
  warmup,
  trials,
  env,
  records,
}) {
  const supported = armSpecs.filter(s => s.supported);
  const unsupported = armSpecs.filter(s => !s.supported);

  for (const spec of unsupported) {
    records.push(
      makeRecord(manifest, {
        workload_id: workloadId,
        arm: spec.arm,
        mode,
        measurement_scope: 'process_end_to_end',
        time_wrapper: 'none',
        trial_index: 0,
        order_pass: 'none',
        status: 'unsupported',
        detail: spec.reason,
      })
    );
  }

  if (supported.length === 0) return;

  // Discarded warmups
  for (let w = 0; w < warmup; w++) {
    const ordered = w % 2 === 0 ? supported : [...supported].reverse();
    for (const spec of ordered) {
      const res = runMeasured(spec.cmd, spec.args, { env, useTimeL: false });
      assertOk(res, spec.expectedStdout, `${workloadId} ${mode} warmup ${spec.arm}`);
    }
  }

  // Timed trials interleaved forward / reversed (each trial spawns a fresh child process)
  for (let t = 0; t < trials; t++) {
    const orderPass = t % 2 === 0 ? 'forward' : 'reversed';
    const ordered = orderPass === 'forward' ? supported : [...supported].reverse();
    for (const spec of ordered) {
      const res = runMeasured(spec.cmd, spec.args, { env, useTimeL: true });
      const ok =
        res.signal === null &&
        res.exitCode === 0 &&
        typeof spec.expectedStdout === 'string' &&
        spec.expectedStdout.trim().length > 0 &&
        res.stdout === spec.expectedStdout + '\n';
      records.push(
        makeRecord(manifest, {
          workload_id: workloadId,
          arm: spec.arm,
          mode,
          measurement_scope: res.measurementScope,
          time_wrapper: res.timeWrapper,
          trial_index: t,
          order_pass: orderPass,
          wall_ms: Number(res.wallMs.toFixed(4)),
          peak_rss_bytes: res.peakRssBytes,
          exit_code: res.exitCode,
          signal: res.signal,
          output_sha256: res.outputSha256,
          status: ok ? 'ok' : 'failed',
          units: spec.units ?? null,
          unit_label: spec.unitLabel ?? null,
          detail: ok
            ? spec.note || ''
            : `exit=${res.exitCode} signal=${res.signal} stderr=${res.stderr.trim().slice(0, 120)}`,
        })
      );
    }
  }
}

function runColdBuilds({ manifest, opts, env, scratchDir, records }) {
  const specs = [];
  if (opts.workloads.includes('w3-digits-stats')) {
    const w3Dir = path.join(WORKLOADS_DIR, 'w3-digits-stats');
    if (opts.arms.includes('c-clang-o2')) {
      specs.push({
        workload_id: 'w3-digits-stats',
        arm: 'c-clang-o2',
        build: dir => buildC(path.join(w3Dir, 'digits_stats.c'), path.join(dir, 'bin'), env, true),
        note: 'clang -O2 -std=c11',
      });
    }
    if (opts.arms.includes('rust-release')) {
      specs.push({
        workload_id: 'w3-digits-stats',
        arm: 'rust-release',
        build: dir => buildRust(path.join(w3Dir, 'rust'), 'digits_stats', dir, env, true).res,
        note: 'cargo build --release --offline',
      });
    }
  }
  if (opts.workloads.includes('w4-checked-int')) {
    const w4Dir = path.join(WORKLOADS_DIR, 'w4-checked-int');
    const validProg = w4Cases.CASES.find(c => c.id === 'valid').programPath;
    if (opts.arms.includes('c-clang-o2')) {
      specs.push({
        workload_id: 'w4-checked-int',
        arm: 'c-clang-o2',
        build: dir => buildC(path.join(w4Dir, 'checked_int.c'), path.join(dir, 'bin'), env, true),
        note: 'clang -O2 -std=c11',
      });
    }
    if (opts.arms.includes('rust-release')) {
      specs.push({
        workload_id: 'w4-checked-int',
        arm: 'rust-release',
        build: dir => buildRust(path.join(w4Dir, 'rust'), 'checked_int', dir, env, true).res,
        note: 'cargo build --release --offline',
      });
    }
    if (opts.arms.includes('runelle-arm64-clang')) {
      specs.push({
        workload_id: 'w4-checked-int',
        arm: 'runelle-arm64-clang',
        build: dir => buildRunelleArm64(validProg, path.join(dir, 'app'), env, true),
        note: 'cli.js build (emitPure + rustc aarch64-apple-darwin)',
      });
    }
    if (opts.arms.includes('runelle-wasm')) {
      specs.push({
        workload_id: 'w4-checked-int',
        arm: 'runelle-wasm',
        build: dir => buildRunelleWasm(validProg, path.join(dir, 'app.wasm'), env, true),
        note: 'emitPure + rustc wasm32-unknown-unknown cdylib',
      });
    }
  }

  for (let b = 0; b < opts.coldBuilds; b++) {
    const orderPass = b % 2 === 0 ? 'forward' : 'reversed';
    const ordered = orderPass === 'forward' ? specs : [...specs].reverse();
    for (const spec of ordered) {
      const buildDir = fs.mkdtempSync(path.join(scratchDir, `cold-${spec.workload_id}-${spec.arm}-`));
      try {
        const res = spec.build(buildDir);
        const ok = res.signal === null && res.exitCode === 0;
        records.push(
          makeRecord(manifest, {
            workload_id: spec.workload_id,
            arm: spec.arm,
            mode: 'cold_build',
            measurement_scope: res.measurementScope,
            time_wrapper: res.timeWrapper,
            trial_index: b,
            order_pass: orderPass,
            wall_ms: Number(res.wallMs.toFixed(4)),
            peak_rss_bytes: res.peakRssBytes,
            exit_code: res.exitCode,
            signal: res.signal,
            output_sha256: sha256(res.stdout),
            status: ok ? 'ok' : 'failed',
            detail: ok
              ? spec.note
              : `exit=${res.exitCode} signal=${res.signal} stderr=${res.stderr.trim().slice(0, 120)}`,
          })
        );
      } finally {
        fs.rmSync(buildDir, { recursive: true, force: true });
      }
    }
  }
}

function printVerifyReceipts(manifest, receipts) {
  console.log(`=== Mainstream Benchmark Verification (${manifest.platform}) ===`);
  console.log(`Commit: ${manifest.commit_sha}`);
  console.log(`OS/Arch: ${manifest.os_version} (${manifest.arch}) | CPU: ${manifest.cpu_brand}`);
  console.log(
    `Tools: node=${manifest.tool_versions.node} | python3=${manifest.tool_versions.python3} | clang=${manifest.tool_versions.clang}`
  );
  console.log(
    `       rustc=${manifest.tool_versions.rustc} | cargo=${manifest.tool_versions.cargo} | wasmtime=${manifest.tool_versions.wasmtime}`
  );
  console.log('');
  console.log(
    '| Workload | Arm | Status | Checks | Notes |'
  );
  console.log('| --- | --- | --- | ---: | --- |');
  for (const r of receipts) {
    console.log(`| ${r.workload} | ${r.arm} | ${r.status} | ${r.checks} | ${r.note} |`);
  }
  const passed = receipts.filter(r => r.status === 'passed').length;
  const unsupported = receipts.filter(r => r.status === 'unsupported').length;
  const totalChecks = receipts.reduce((acc, r) => acc + r.checks, 0);
  console.log('');
  console.log(
    `VERIFICATION PASSED: ${passed} supported arms passed (${totalChecks} checks), ${unsupported} unsupported arms explicitly labeled.`
  );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const env = buildToolEnv();
  const manifest = collectEnvironment(env);
  assertSupportedDarwinArm64Host(manifest);

  if (!opts.verifyOnly) {
    if (opts.requireAc && manifest.power_state !== 'AC Power') {
      throw new Error(`Timed run requires AC Power, got: ${manifest.power_state}`);
    }
    if (opts.checkIdle && manifest.load_avg.m1 > opts.maxLoad) {
      throw new Error(
        `Timed run aborted: 1-minute load average ${manifest.load_avg.m1} exceeds --max-load ${opts.maxLoad}`
      );
    }
  }

  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-bench-mainstream-'));
  try {
    const receipts = [];
    let w3State = null;
    let w4State = null;

    if (opts.verifyOnly || !opts.skipVerify) {
      if (opts.workloads.includes('w1-greet')) verifyW1(opts.arms, env, receipts);
      if (opts.workloads.includes('w2-intersect')) verifyW2(opts.arms, env, receipts);
      if (opts.workloads.includes('w3-digits-stats')) {
        w3State = verifyW3(opts.arms, env, scratchDir, receipts);
      }
      if (opts.workloads.includes('w4-checked-int')) {
        w4State = verifyW4(opts.arms, env, scratchDir, receipts);
      }
      printVerifyReceipts(manifest, receipts);
    }

    if (opts.verifyOnly) return;

    // Ensure compiled artifacts exist if --skip-verify was passed.
    if (opts.workloads.includes('w3-digits-stats') && !w3State) {
      w3State = verifyW3(opts.arms, env, scratchDir, []);
    }
    if (opts.workloads.includes('w4-checked-int') && !w4State) {
      w4State = verifyW4(opts.arms, env, scratchDir, []);
    }

    const records = [];

    if (!opts.skipColdBuild) {
      runColdBuilds({ manifest, opts, env, scratchDir, records });
    }

    if (opts.workloads.includes('w1-greet')) {
      const dir = path.join(WORKLOADS_DIR, 'w1-greet');
      const makeSpecs = (mode, iters) => {
        const prefix = iters === 1 ? 'single process' : `process startup + ${iters} repeats`;
        return opts.arms.map(arm => {
          if (arm === 'runelle-node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'runelle-node.js'), '--mode', mode, '--iters', String(iters)],
              expectedStdout: 'Hello, Runelle!',
              units: iters,
              unitLabel: 'ops/s',
              note: `${prefix} (includes Node VM + Runelle runner)`,
            };
          }
          if (arm === 'node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'node.js'), '--mode', mode, '--iters', String(iters)],
              expectedStdout: 'Hello, Runelle!',
              units: iters,
              unitLabel: 'ops/s',
              note: `${prefix} (includes Node VM)`,
            };
          }
          if (arm === 'python3') {
            return {
              arm,
              supported: true,
              cmd: 'python3',
              args: [path.join(dir, 'python3.py'), '--mode', mode, '--iters', String(iters)],
              expectedStdout: 'Hello, Runelle!',
              units: iters,
              unitLabel: 'ops/s',
              note: `${prefix} (includes Python 3 VM)`,
            };
          }
          return {
            arm,
            supported: false,
            reason: 'Host-job workflow compares JS/Python host runtimes only',
          };
        });
      };

      runInterleavedTrials({
        manifest,
        workloadId: 'w1-greet',
        mode: 'cold_exec',
        armSpecs: makeSpecs('single', 1),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
      runInterleavedTrials({
        manifest,
        workloadId: 'w1-greet',
        mode: 'batch_end_to_end',
        armSpecs: makeSpecs('loop', 200),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
    }

    if (opts.workloads.includes('w2-intersect')) {
      const dir = path.join(WORKLOADS_DIR, 'w2-intersect');
      const refRes = runMeasured(
        process.execPath,
        [path.join(dir, 'node.js'), '--order', 'both', '--iters', '1'],
        { env, useTimeL: false }
      );
      assert.equal(refRes.signal, null, 'w2-intersect reference signal');
      assert.equal(refRes.exitCode, 0, 'w2-intersect reference exit');
      assert.ok(refRes.stdout.endsWith('\n'), 'w2-intersect reference newline');
      const refOut = refRes.stdout.slice(0, -1);

      const makeSpecs = iters => {
        const units = iters * 30;
        const prefix = iters === 1 ? 'single process (30 cases)' : `process startup + ${iters}x30 cases`;
        return opts.arms.map(arm => {
          if (arm === 'runelle-node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'runelle-node.js'), '--order', 'both', '--iters', String(iters)],
              expectedStdout: refOut,
              units,
              unitLabel: 'cases/s',
              note: `${prefix} (includes Node VM + Runelle runner)`,
            };
          }
          if (arm === 'node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'node.js'), '--order', 'both', '--iters', String(iters)],
              expectedStdout: refOut,
              units,
              unitLabel: 'cases/s',
              note: `${prefix} (includes Node VM)`,
            };
          }
          if (arm === 'python3') {
            return {
              arm,
              supported: true,
              cmd: 'python3',
              args: [path.join(dir, 'python3.py'), '--order', 'both', '--iters', String(iters)],
              expectedStdout: refOut,
              units,
              unitLabel: 'cases/s',
              note: `${prefix} (includes Python 3 VM)`,
            };
          }
          return {
            arm,
            supported: false,
            reason: 'Host-job workflow compares JS/Python host runtimes only',
          };
        });
      };

      runInterleavedTrials({
        manifest,
        workloadId: 'w2-intersect',
        mode: 'cold_exec',
        armSpecs: makeSpecs(1),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
      runInterleavedTrials({
        manifest,
        workloadId: 'w2-intersect',
        mode: 'batch_end_to_end',
        armSpecs: makeSpecs(10),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
    }

    if (opts.workloads.includes('w3-digits-stats')) {
      const dir = path.join(WORKLOADS_DIR, 'w3-digits-stats');
      const boundary256 = w3State.fixtures.find(f => f.id === 'boundary_256_nines');
      const makeSpecs = repeat => {
        const bytesTotal = 256 * repeat;
        const prefix = repeat === 1 ? 'single process' : `process startup + ${repeat} repeats`;
        return opts.arms.map(arm => {
          if (arm === 'runelle-node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [
                path.join(dir, 'runelle-node.js'),
                '--input',
                boundary256.filePath,
                '--repeat',
                String(repeat),
              ],
              expectedStdout: boundary256.expected.stdout,
              units: bytesTotal,
              unitLabel: 'B/s',
              note: `${prefix} (includes Node VM + Runelle pure interpreter)`,
            };
          }
          if (arm === 'node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [
                path.join(dir, 'node.js'),
                '--input',
                boundary256.filePath,
                '--repeat',
                String(repeat),
              ],
              expectedStdout: boundary256.expected.stdout,
              units: bytesTotal,
              unitLabel: 'B/s',
              note: `${prefix} (includes Node VM)`,
            };
          }
          if (arm === 'python3') {
            return {
              arm,
              supported: true,
              cmd: 'python3',
              args: [
                path.join(dir, 'python3.py'),
                '--input',
                boundary256.filePath,
                '--repeat',
                String(repeat),
              ],
              expectedStdout: boundary256.expected.stdout,
              units: bytesTotal,
              unitLabel: 'B/s',
              note: `${prefix} (includes Python 3 VM)`,
            };
          }
          if (arm === 'c-clang-o2') {
            return {
              arm,
              supported: true,
              cmd: w3State.compiled['c-clang-o2'],
              args: ['--input', boundary256.filePath, '--repeat', String(repeat)],
              expectedStdout: boundary256.expected.stdout,
              units: bytesTotal,
              unitLabel: 'B/s',
              note: `${prefix} (native arm64 Mach-O, clang -O2)`,
            };
          }
          if (arm === 'rust-release') {
            return {
              arm,
              supported: true,
              cmd: w3State.compiled['rust-release'],
              args: ['--input', boundary256.filePath, '--repeat', String(repeat)],
              expectedStdout: boundary256.expected.stdout,
              units: bytesTotal,
              unitLabel: 'B/s',
              note: `${prefix} (native arm64 Mach-O, cargo --release)`,
            };
          }
          return {
            arm,
            supported: false,
            reason: 'Pinned scalar compiler refuses modules/bytes (UnsupportedModules/UnsupportedBytes)',
          };
        });
      };

      runInterleavedTrials({
        manifest,
        workloadId: 'w3-digits-stats',
        mode: 'cold_exec',
        armSpecs: makeSpecs(1),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
      runInterleavedTrials({
        manifest,
        workloadId: 'w3-digits-stats',
        mode: 'batch_end_to_end',
        armSpecs: makeSpecs(200),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
    }

    if (opts.workloads.includes('w4-checked-int')) {
      const dir = path.join(WORKLOADS_DIR, 'w4-checked-int');
      const makeColdSpecs = () =>
        opts.arms.map(arm => {
          if (arm === 'runelle-node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'runelle-node.js'), '--case', 'valid', '--repeat', '1'],
              expectedStdout: '8184',
              units: 350,
              unitLabel: 'steps/s',
              note: 'single process (includes Node VM + Runelle pure interpreter)',
            };
          }
          if (arm === 'runelle-arm64-clang') {
            return {
              arm,
              supported: true,
              cmd: w4State.compiled['runelle-arm64-clang'],
              args: [],
              expectedStdout: '8184',
              units: 350,
              unitLabel: 'steps/s',
              note: 'single process (native arm64 Mach-O, cli.js build / emitPure)',
            };
          }
          if (arm === 'runelle-wasm') {
            return {
              arm,
              supported: true,
              cmd: 'wasmtime',
              args: ['run', '--invoke', 'execute', w4State.compiled['runelle-wasm']],
              expectedStdout: '8184',
              units: 350,
              unitLabel: 'steps/s',
              note: 'single process (includes wasmtime CLI startup)',
            };
          }
          if (arm === 'node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'node.js'), '--case', 'valid', '--repeat', '1'],
              expectedStdout: '8184',
              units: 350,
              unitLabel: 'steps/s',
              note: 'single process (includes Node VM)',
            };
          }
          if (arm === 'python3') {
            return {
              arm,
              supported: true,
              cmd: 'python3',
              args: [path.join(dir, 'python3.py'), '--case', 'valid', '--repeat', '1'],
              expectedStdout: '8184',
              units: 350,
              unitLabel: 'steps/s',
              note: 'single process (includes Python 3 VM)',
            };
          }
          if (arm === 'c-clang-o2') {
            return {
              arm,
              supported: true,
              cmd: w4State.compiled['c-clang-o2'],
              args: ['--case', 'valid', '--repeat', '1'],
              expectedStdout: '8184',
              units: 350,
              unitLabel: 'steps/s',
              note: 'single process (native arm64 Mach-O, clang -O2)',
            };
          }
          if (arm === 'rust-release') {
            return {
              arm,
              supported: true,
              cmd: w4State.compiled['rust-release'],
              args: ['--case', 'valid', '--repeat', '1'],
              expectedStdout: '8184',
              units: 350,
              unitLabel: 'steps/s',
              note: 'single process (native arm64 Mach-O, cargo --release)',
            };
          }
          return { arm, supported: false, reason: 'Unknown arm' };
        });

      const makeBatchSpecs = repeat =>
        opts.arms.map(arm => {
          const stepsTotal = 350 * repeat;
          if (arm === 'runelle-arm64-clang' || arm === 'runelle-wasm') {
            return {
              arm,
              supported: false,
              reason: 'missing loop driver (single-shot cli.js build / wasmtime --invoke CLI; see cold_exec)',
            };
          }
          if (arm === 'runelle-node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'runelle-node.js'), '--case', 'valid', '--repeat', String(repeat)],
              expectedStdout: '8184',
              units: stepsTotal,
              unitLabel: 'steps/s',
              note: `process startup + ${repeat} repeats (includes Node VM + pre-parsed Runelle evaluate)`,
            };
          }
          if (arm === 'node') {
            return {
              arm,
              supported: true,
              cmd: process.execPath,
              args: [path.join(dir, 'node.js'), '--case', 'valid', '--repeat', String(repeat)],
              expectedStdout: '8184',
              units: stepsTotal,
              unitLabel: 'steps/s',
              note: `process startup + ${repeat} repeats (includes Node VM)`,
            };
          }
          if (arm === 'python3') {
            return {
              arm,
              supported: true,
              cmd: 'python3',
              args: [path.join(dir, 'python3.py'), '--case', 'valid', '--repeat', String(repeat)],
              expectedStdout: '8184',
              units: stepsTotal,
              unitLabel: 'steps/s',
              note: `process startup + ${repeat} repeats (includes Python 3 VM)`,
            };
          }
          if (arm === 'c-clang-o2') {
            return {
              arm,
              supported: true,
              cmd: w4State.compiled['c-clang-o2'],
              args: ['--case', 'valid', '--repeat', String(repeat)],
              expectedStdout: '8184',
              units: stepsTotal,
              unitLabel: 'steps/s',
              note: `process startup + ${repeat} repeats (native arm64 Mach-O, clang -O2)`,
            };
          }
          if (arm === 'rust-release') {
            return {
              arm,
              supported: true,
              cmd: w4State.compiled['rust-release'],
              args: ['--case', 'valid', '--repeat', String(repeat)],
              expectedStdout: '8184',
              units: stepsTotal,
              unitLabel: 'steps/s',
              note: `process startup + ${repeat} repeats (native arm64 Mach-O, cargo --release)`,
            };
          }
          return { arm, supported: false, reason: 'Unknown arm' };
        });

      runInterleavedTrials({
        manifest,
        workloadId: 'w4-checked-int',
        mode: 'cold_exec',
        armSpecs: makeColdSpecs(),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
      runInterleavedTrials({
        manifest,
        workloadId: 'w4-checked-int',
        mode: 'batch_end_to_end',
        armSpecs: makeBatchSpecs(200),
        warmup: opts.warmup,
        trials: opts.trials,
        env,
        records,
      });
    }

    const summaries = aggregateRecords(records);
    const jsonlPath = path.join(opts.outDir, 'results-arm64.jsonl');
    const mdPath = path.join(opts.outDir, 'summary-arm64.md');
    const csvPath = path.join(opts.outDir, 'summary-arm64.csv');
    writeJsonl(jsonlPath, records);
    writeSummaryMarkdown(mdPath, manifest, summaries);
    writeSummaryCsv(csvPath, summaries);

    console.log('');
    console.log(`Wrote raw trials: ${jsonlPath}`);
    console.log(`Wrote markdown:   ${mdPath}`);
    console.log(`Wrote CSV:        ${csvPath}`);

    const failedCount = records.filter(r => r.status === 'failed').length;
    if (failedCount > 0) {
      console.error(`Benchmark completed with ${failedCount} failed trial(s).`);
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(err.stack || err.message);
  process.exitCode = 1;
}
