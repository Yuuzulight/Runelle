'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { enhanceReport } = require('./tools/enhance');
const { run } = require('./runelle/pure');
const { lower, verify } = require('./compiler/scalar');
const { fromScalarIR } = require('./ir/schema');
const { optimizeModule } = require('./ir/optimizer');
const { validateModule } = require('./ir/validator');
const { evaluateModule } = require('./ir/evaluator');

const fixtures = [
  ['program return add(mul(6,7),0)', 42],
  ['system return if true { eq(add(1,2),3) } else { eq(div(1,0),0) }', true],
  ['program return if false { add(2147483647,1) } else { 7 }', 7],
  ['program return div(0,0)', 'Division'],
  ['program return div(-2147483648,-1)', 'Overflow'],
  ['program return add(div(0,0),add(2147483647,1))', 'Division'],
  ['program return add(add(2147483647,1),div(0,0))', 'Overflow'],
  ['program fn step(x:Int,i:Int)->Int { return add(x,i) } return repeat(5,1,step)', 11],
  ['program fn step(x:Int,i:Int)->Int { return x } return repeat(10001,div(1,0),step)', 'Division'],
  ['program fn step(x:Int,i:Int)->Int { return x } return repeat(10001,1,step)', 'Limit'],
  ['program fn step(x:Int,i:Int)->Int { return x } return repeat(10000,1,step)', 'Limit'],
  ['program fn inc(x:Int)->Int requires false { return add(x,1) } return inc(4)', 5],
];

test('closed scalar report preserves typed values, first faults and checked fuel', () => {
  for (const [source, expected] of fixtures) {
    const report = enhanceReport(source);
    assert.deepEqual(report, enhanceReport(source));
    assert.equal(report.reportVersion, 'runelle-enhance-report/1');
    assert.equal(report.sourceSha256, createHash('sha256').update(source).digest('hex'));
    assert.equal(report.scope, 'closed-scalar-entry');
    assert.equal(report.irVersion, 'runelle-typed-ir/1');
    assert.equal(report.maxRounds, 8);
    assert.equal(report.equivalentAtCheckedFuels, true);
    assert.equal(report.formalProof, false);
    assert.equal(report.emittedArtifact, false);
    assert.equal(report.measuredPerformance, false);
    assert.equal(report.checkedFuels[0], 0);
    assert.equal(report.checkedFuels.at(-1), 10000);
    assert.ok(report.checkedFuels.length <= 23);
    if (typeof expected === 'string') {
      assert.throws(() => run(source), e => e.detail?.code === expected);
      assert.equal(report.defaultOutcome.ok, false);
      assert.equal(report.defaultOutcome.fault, expected);
    } else {
      assert.equal(run(source), expected);
      assert.equal(report.defaultOutcome.ok, true);
      assert.equal(report.defaultOutcome.value, expected);
      assert.equal(report.defaultOutcome.returnType, typeof expected === 'boolean' ? 'Bool' : 'Int');
    }
    assert.equal(report.defaultOutcome.fuelUsed + report.defaultOutcome.fuelRemaining, 10000);
    const lowered = lower(source);
    verify(lowered);
    const before = fromScalarIR(lowered);
    validateModule(before);
    const { module: after } = optimizeModule(before, { maxRounds: 8 });
    validateModule(after);
    for (const fuel of new Set([...report.checkedFuels, ...Array.from({length: 40}, (_, i) => i)]))
      assert.deepEqual(evaluateModule(before, { fuel }), evaluateModule(after, { fuel }), source + ' fuel=' + fuel);
  }
  const report = enhanceReport(fixtures[0][0]);
  assert.ok(report.stats.constantsFolded > 0);
  assert.ok(enhanceReport(fixtures[1][0]).stats.branchesEliminated > 0);
});

test('legacy behavior and unsupported features remain rejected', () => {
  const rejected = [
    ['program input Bytes return byte(input(),0)', 'UnsupportedBytes'],
    ['system rune n:Int = 3; return n', 'UnsupportedConstants'],
    ['system strings return "x"', 'UnsupportedStrings'],
    ['system form P(x:Int) return generate P(3).x', 'UnsupportedData'],
    ['domain maths export art x()->Int { return 3 }', 'UnsupportedModules'],
    ['system access maths.x return x()', 'UnsupportedModules'],
    [fs.readFileSync(path.join(__dirname, 'examples/system/earliest.runelle'), 'utf8'), 'UnsupportedTraits'],
    [fs.readFileSync(path.join(__dirname, 'example.runelle'), 'utf8'), 'UnsupportedJob'],
    ['program return 0' + ' '.repeat(8192), 'Source'],
    ['program return add(true,1)', 'Type'],
    ['program fn unknown()->Int { return bad() } return unknown()', 'Unknown'],
  ];
  for (const [source, code] of rejected) {
    // The parser owns its existing fault codes and source position.
    assert.throws(() => enhanceReport(source), e => e.detail?.code === code || e.message === code, source);
  }
});

test('CLI report is deterministic, read-only, fixed-option and explicitly opt-in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-enhance-test-'));
  try {
    const source = path.join(dir, 'source.runelle');
    fs.writeFileSync(source, fixtures[0][0]);
    const cli = path.join(__dirname, 'cli.js');
    const invoke = (...args) => spawnSync(process.execPath, [
      '--permission', '--allow-fs-read=' + __dirname, '--allow-fs-read=' + source, cli, ...args,
    ], { cwd: dir, encoding: 'utf8', timeout: 15000 });
    const text = invoke('enhance', source, '--report');
    assert.equal(text.status, 0, text.stderr);
    assert.equal(text.stderr, '');
    const report = JSON.parse(text.stdout);
    assert.deepEqual(report, enhanceReport(fixtures[0][0]));
    const json = invoke('--format=json', 'enhance', source, '--report');
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), {
      schemaVersion: '1.0', command: 'enhance', ok: true, exitCode: 0, result: report,
    });
    assert.equal(invoke('enhance', source, '--report').stdout, text.stdout);
    for (const args of [
      ['enhance', source],
      ['enhance', source, '--report', '--report'],
      ['enhance', source, '--report', '--target', 'native'],
      ['enhance', source, '--report', '--out', 'artifact'],
      ['enhance', source, '--report', '--max-rounds', '999999'],
      ['enhance', source, '--report', '--fuel', '100000'],
      ['enhance', source, '--report', 'extra.runelle'],
      ['enhance', '--report'],
    ]) {
      const failure = invoke('--format=json', ...args);
      assert.equal(failure.status, 1, failure.stdout);
      assert.equal(JSON.parse(failure.stdout).diagnostic.code, 'Usage');
    }
    assert.equal(invoke('check', source).stdout.trim(), 'OK');
    assert.equal(invoke('run', source).stdout.trim(), '42');
    assert.deepEqual(fs.readdirSync(dir), ['source.runelle']);
    assert.equal(fs.readFileSync(source, 'utf8'), fixtures[0][0]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('minimal installed CLI rejects experimental report without importing unavailable code at startup', () => {
  // On macOS /var can alias /private/var. Node resolves cwd-relative reads
  // against the real cwd, so allow exactly that canonical temp directory.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-enhance-minimal-')));
  try {
    fs.copyFileSync(path.join(__dirname, 'cli.js'), path.join(dir, 'cli.js'));
    fs.cpSync(path.join(__dirname, 'runelle'), path.join(dir, 'runelle'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'source.runelle'), fixtures[0][0]);
    const invoke = (...args) => spawnSync(process.execPath, [
      '--permission', '--allow-fs-read=' + dir, path.join(dir, 'cli.js'), ...args,
    ], { cwd: dir, encoding: 'utf8', timeout: 15000 });
    const ordinary = invoke('run', 'source.runelle');
    assert.equal(ordinary.status, 0, ordinary.stderr);
    assert.equal(ordinary.stderr, '');
    assert.equal(ordinary.stdout.trim(), '42');
    const response = invoke('enhance', 'source.runelle', '--report', '--format=json');
    assert.equal(response.status, 1, response.stderr);
    assert.equal(response.stderr, '');
    assert.equal(JSON.parse(response.stdout).diagnostic.code, 'UnsupportedEnhance');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
