'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const FUZZ_SCRIPT = path.join(REPO_ROOT, 'tools', 'verify', 'stage6-fuzz.js');
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';

test('Stage-6 hardening fuzzer: differential oracle, 4-target determinism, adversarial parser & trap matrix', { skip: SKIP, timeout: 60000 }, async (t) => {
  const t0 = process.hrtime.bigint();
  const res = spawnSync(process.execPath, [FUZZ_SCRIPT, '--quick', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 45000,
    maxBuffer: 8 << 20,
  });
  const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;

  assert.equal(res.signal, null, `stage6-fuzz killed by signal ${res.signal}`);
  assert.equal(res.status, 0, `stage6-fuzz failed (${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);

  const summary = JSON.parse(res.stdout);
  assert.equal(summary.schema, 'runelle.stage6.fuzz.v1');
  assert.equal(summary.ok, true);

  await t.test('1. Differential execution oracle (>=30 randomized programs, 0 mismatches, 0 vheap leaks)', () => {
    assert.ok(summary.differential.total >= 30, `expected >=30 differential cases, got ${summary.differential.total}`);
    assert.equal(summary.differential.failed, 0, `differential failures: ${JSON.stringify(summary.differential.failures)}`);
    assert.equal(summary.differential.passed, summary.differential.total);
    assert.ok(Object.keys(summary.differential.families).length >= 12, 'expected >=12 distinct Stage-6 feature families');
  });

  await t.test('2. 4-target bit-identical determinism prover (x64-elf, win64-coff, arm64-elf === arm64-macho .text)', () => {
    assert.equal(summary.determinism.passed, true, `determinism failures: ${JSON.stringify(summary.determinism.failures)}`);
    assert.equal(summary.determinism.targetsChecked, 4);
    assert.ok(summary.determinism.doubleCompiles >= 24, `expected >=24 double-compiles, got ${summary.determinism.doubleCompiles}`);
    assert.ok(summary.determinism.arm64TextPairs >= 6, `expected >=6 ARM64 .text identity proofs, got ${summary.determinism.arm64TextPairs}`);
  });

  await t.test('3. Adversarial parser & typechecker fuzzer (>=80 inputs, 0 crashes)', () => {
    assert.ok(summary.adversarial_parser.total >= 80, `expected >=80 adversarial inputs, got ${summary.adversarial_parser.total}`);
    assert.equal(summary.adversarial_parser.crashes, 0, `parser crashes: ${JSON.stringify(summary.adversarial_parser.crashDetails)}`);
    assert.equal(summary.adversarial_parser.semanticMisses, 0, `semantic misses: ${JSON.stringify(summary.adversarial_parser.semanticMissDetails)}`);
    assert.equal(summary.adversarial_parser.passed, true);
  });

  await t.test('4. Memory-safety & runtime trap matrix (exact exit 2 & exit 3)', () => {
    assert.ok(summary.trap_matrix.total >= 14, `expected >=14 trap matrix cases, got ${summary.trap_matrix.total}`);
    assert.equal(summary.trap_matrix.failed, 0, `trap failures: ${JSON.stringify(summary.trap_matrix.failures)}`);
    assert.equal(summary.trap_matrix.passed, summary.trap_matrix.total);
    assert.ok(summary.trap_matrix.exit2Count >= 10, 'expected >=10 exit-2 safety traps');
    assert.ok(summary.trap_matrix.exit3Count >= 3, 'expected >=3 exit-3 arithmetic traps');
  });

  await t.test('5. Fast runtime budget (<15s in --quick mode) & source hygiene', () => {
    if (fs.existsSync('/tmp/rc6_shared/rc6_3')) {
      assert.ok(wallMs < 15000, `expected --quick run < 15000ms, got ${wallMs.toFixed(1)}ms`);
    }
    const fuzzSrc = fs.readFileSync(FUZZ_SCRIPT, 'utf8');
    const testSrc = fs.readFileSync(__filename, 'utf8');
    const forbiddenRe = new RegExp('bl' + 'ood', 'i');
    const homeRe = new RegExp('/home/' + 'antigravity');
    const r4Re = new RegExp('r4' + '_');
    assert.doesNotMatch(fuzzSrc, forbiddenRe);
    assert.doesNotMatch(testSrc, forbiddenRe);
    assert.doesNotMatch(fuzzSrc, homeRe);
    assert.doesNotMatch(testSrc, homeRe);
    assert.doesNotMatch(fuzzSrc, r4Re);
    assert.doesNotMatch(testSrc, r4Re);
  });

  t.diagnostic(
    `stage6-fuzz --quick PASS in ${wallMs.toFixed(0)}ms: diff=${summary.differential.passed}/${summary.differential.total}, ` +
    `det=${summary.determinism.doubleCompiles}x4T/${summary.determinism.arm64TextPairs}arm64, ` +
    `adv=${summary.adversarial_parser.total} (0 crashes), traps=${summary.trap_matrix.passed}/${summary.trap_matrix.total}`
  );
});
