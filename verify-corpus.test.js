'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay, replayReport, replayJson, parseEvidence } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;
const EVIDENCE_LIMIT = 262144;
const CANONICAL_SCOPE = 'annotated function only; no root or caller guarantee';
const CONTRACT_SOURCE = fs.readFileSync(path.join(__dirname, 'contract.runelle'), 'utf8');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-verify-corpus-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCli(args) {
  return spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
}

function cliVerifySource(dir, source, name = 'case.runelle') {
  const file = path.join(dir, name);
  fs.writeFileSync(file, source, 'utf8');
  return runCli(['verify', file]);
}

function cliReplayRaw(dir, source, evidenceContent, sourceName = 'case.runelle', evidenceName = 'evidence.json') {
  const srcFile = path.join(dir, sourceName);
  const evFile = path.join(dir, evidenceName);
  fs.writeFileSync(srcFile, source, 'utf8');
  if (Buffer.isBuffer(evidenceContent)) fs.writeFileSync(evFile, evidenceContent);
  else fs.writeFileSync(evFile, evidenceContent, 'utf8');
  return runCli(['replay', srcFile, evFile]);
}

function scalar(clauses, body, params = 'x:Int', ret = 'Int', root = '0') {
  return `program fn f(${params}) -> ${ret} ${clauses} { return ${body} } return ${root}`;
}

function assertFaultCode(fn, code) {
  assert.throws(fn, err => (err.detail?.code || err.code || err.message) === code, `expected ${code}`);
}

test('vacuous requires always yield unknown and reject forged proved trees', () => {
  const cases = [
    ['literal false', scalar('requires false ensures false', 'div(1,0)'), 'Inconsistent'],
    ['contradictory order', scalar('requires lt(x,0) requires lt(0,x) ensures false', 'x'), 'Inconsistent'],
    ['contradictory equality', scalar('requires eq(x,1) requires eq(x,2) ensures false', 'x'), 'Inconsistent'],
    ['below INT_MIN', scalar('requires lt(x,-2147483648) ensures false', 'x'), 'Inconsistent'],
    ['above INT_MAX', scalar('requires lt(2147483647,x) ensures false', 'x'), 'Inconsistent'],
    ['contradictory Bool', scalar('requires b requires not(b) ensures false', 'b', 'b:Bool', 'Bool', 'false'), 'Inconsistent'],
    ['zero-arg vacuous', scalar('requires false ensures false', 'div(1,0)', '', 'Int', '0'), 'Inconsistent'],
    ['multi-param vacuous', scalar('requires lt(x,0) requires lt(0,x) requires eq(y,0) ensures false', 'div(1,0)', 'x:Int, y:Int'), 'Inconsistent'],
    ['irreflexive relational', scalar('requires lt(x,x) ensures false', 'x'), 'Mixed'],
  ];

  withTempDir(dir => {
    for (const [label, source, expectedReason] of cases) {
      const report = verify(source);
      assert.equal(report.length, 1, label);
      assert.equal(report[0].status, 'unknown', label);
      assert.equal(report[0].reason, expectedReason, label);
      assert.deepEqual(replay(source, report), ['unknown'], label);

      const cliOut = cliVerifySource(dir, source);
      assert.equal(cliOut.status, 1, `${label}: cli.js verify must exit 1`);
      const parsed = JSON.parse(cliOut.stdout);
      assert.equal(parsed[0].status, 'unknown', label);

      // Replaying an unknown report also exits 1 and strips unchecked reasons.
      const replayUnknown = cliReplayRaw(dir, source, JSON.stringify(parsed));
      assert.equal(replayUnknown.status, 1, `${label}: cli.js replay unknown must exit 1`);
      assert.deepEqual(JSON.parse(replayUnknown.stdout), [{
        name: 'f',
        obligations: parsed[0].obligations,
        scope: CANONICAL_SCOPE,
        status: 'unknown',
      }], label);

      // Forged proved trees (all excluded, safe, or split into excluded leaves) must fail closed.
      const forgedTrees = ['excluded', 'safe'];
      if (source.includes('x:Int')) {
        forgedTrees.push([0, 0, 'excluded', 'excluded']);
        forgedTrees.push([0, -1, 'excluded', [0, 0, 'excluded', 'excluded']]);
      }
      for (const tree of forgedTrees) {
        const forged = [{ name: 'f', obligations: parsed[0].obligations, status: 'proved', tree }];
        assert.throws(() => replay(source, forged), /InvalidCertificate/, `${label}: forged tree`);
        const cliForged = cliReplayRaw(dir, source, JSON.stringify(forged));
        assert.equal(cliForged.status, 1, `${label}: cli forged tree must exit 1`);
        assert.equal(cliForged.stdout, '', `${label}: cli forged tree must not emit stdout`);
        assert.match(cliForged.stderr, /InvalidCertificate/, label);
      }
    }
  });
});

test('faulting guards for signed 32-bit overflow, division by zero, and INT_MIN / -1', () => {
  // Faulting requires must block proof (unknown) and never certify or refute.
  const faultingRequires = [
    ['add overflow in requires', scalar('requires eq(add(2147483647,1),0) ensures true', 'x'), 'PossibleOverflow'],
    ['sub overflow in requires', scalar('requires eq(sub(-2147483648,1),0) ensures true', 'x'), 'PossibleOverflow'],
    ['negate INT_MIN in requires', scalar('requires eq(sub(0,x),0) ensures true', 'x'), 'PossibleOverflow'],
    ['mul overflow in requires', scalar('requires eq(mul(65536,65536),0) ensures true', 'x'), 'PossibleOverflow'],
    ['div by zero in requires', scalar('requires eq(div(1,0),0) ensures true', 'x'), 'PossibleDivision'],
    ['INT_MIN / -1 in requires', scalar('requires eq(div(-2147483648,-1),0) ensures true', 'x'), 'PossibleOverflow'],
    ['masked faulting second requires after false', scalar('requires false requires eq(add(2147483647,1),0) ensures true', 'x'), 'PossibleOverflow'],
    ['masked div by zero in second requires', scalar('requires lt(0,x) requires eq(div(10,x),1) ensures true', 'x'), 'PossibleDivision'],
  ];

  withTempDir(dir => {
    for (const [label, source, reason] of faultingRequires) {
      const report = verify(source);
      assert.equal(report[0].status, 'unknown', label);
      assert.equal(report[0].reason, reason, label);
      assert.equal(cliVerifySource(dir, source).status, 1, label);

      // Even claiming a box is excluded cannot bypass a faulting requires clause.
      const forged = [{ name: 'f', obligations: report[0].obligations, status: 'proved', tree: 'excluded' }];
      assert.throws(() => replay(source, forged), /InvalidCertificate/, label);
    }

    // Faulting bodies must be concretely refuted with exact stage and fault.
    const faultingBodies = [
      ['add overflow at INT_MAX', scalar('ensures true', 'add(x,1)'), [INT_MAX], 'body', 'Overflow'],
      ['sub overflow at INT_MIN', scalar('ensures true', 'sub(x,1)'), [INT_MIN], 'body', 'Overflow'],
      ['negate INT_MIN overflow', scalar('ensures true', 'sub(0,x)'), [INT_MIN], 'body', 'Overflow'],
      ['mul overflow constant', scalar('ensures true', 'mul(65536,65536)'), [INT_MIN], 'body', 'Overflow'],
      ['mul INT_MIN * -1', scalar('ensures true', 'mul(x,-1)'), [INT_MIN], 'body', 'Overflow'],
      ['div by literal zero', scalar('ensures true', 'div(1,0)'), [INT_MIN], 'body', 'Division'],
      ['zero div by zero', scalar('ensures true', 'div(0,0)'), [INT_MIN], 'body', 'Division'],
      ['div by zero at endpoint x=0', scalar('requires lt(x,1) ensures true', 'div(10,x)'), [0], 'body', 'Division'],
      ['INT_MIN / -1', scalar('ensures true', 'div(x,-1)'), [INT_MIN], 'body', 'Overflow'],
      ['left-to-right division before overflow', scalar('ensures true', 'add(div(1,0),add(2147483647,1))'), [INT_MIN], 'body', 'Division'],
      ['left-to-right overflow before division', scalar('ensures true', 'add(add(2147483647,1),div(1,0))'), [INT_MIN], 'body', 'Overflow'],
    ];

    for (const [label, source, inputs, stage, fault] of faultingBodies) {
      const report = verify(source);
      assert.equal(report[0].status, 'refuted', label);
      assert.deepEqual(report[0].witness, { inputs, stage, fault }, label);
      assert.deepEqual(replay(source, report), ['refuted'], label);
      assert.equal(cliVerifySource(dir, source).status, 1, label);
    }

    // Faulting ensures clauses (including second clause ensures-1) must report exact stage and fault.
    const faultingEnsures = [
      ['add overflow in ensures-0', scalar('ensures eq(add(result,1),0)', '2147483647'), 'ensures-0', 'Overflow'],
      ['sub overflow in ensures-0', scalar('ensures eq(sub(result,1),0)', '-2147483648'), 'ensures-0', 'Overflow'],
      ['div by zero in ensures-0', scalar('ensures eq(div(1,0),0)', 'x'), 'ensures-0', 'Division'],
      ['INT_MIN / -1 in ensures-0', scalar('ensures eq(div(result,-1),0)', '-2147483648'), 'ensures-0', 'Overflow'],
      ['INT_MIN / -1 in ensures-1', scalar('ensures true ensures eq(div(x,-1),0)', '0'), 'ensures-1', 'Overflow'],
      ['div by zero in ensures-1', scalar('ensures eq(result,0) ensures eq(div(1,0),0)', '0'), 'ensures-1', 'Division'],
    ];

    for (const [label, source, stage, fault] of faultingEnsures) {
      const report = verify(source);
      assert.equal(report[0].status, 'refuted', label);
      assert.equal(report[0].witness.stage, stage, label);
      assert.equal(report[0].witness.fault, fault, label);
      assert.deepEqual(replay(source, report), ['refuted'], label);
    }

    // Properly guarded INT_MIN / -1 and truncating division toward zero must prove.
    const guardedSafe = [
      scalar('requires lt(-2147483648,x) ensures true', 'div(x,-1)'),
      scalar('requires lt(-2147483648,x) ensures true', 'sub(0,x)'),
      scalar('requires eq(x,-7) ensures eq(result,-3)', 'div(x,2)'),
      scalar('requires eq(x,7) ensures eq(result,-3)', 'div(x,-2)'),
      scalar('requires eq(x,-7) ensures eq(result,3)', 'div(x,-2)'),
      scalar('requires eq(x,-1) ensures eq(result,0)', 'div(x,2)'),
    ];
    for (const source of guardedSafe) {
      const report = verify(source);
      assert.equal(report[0].status, 'proved');
      assert.deepEqual(replay(source, report), ['proved']);
      assert.equal(cliVerifySource(dir, source).status, 0);
    }
  });
});

test('fuel exhaustion in requires, body, and ensures with independent clause budgets', () => {
  const stepHelper = 'fn s(x:Int,i:Int)->Int { return x } ';
  const callChain = [
    'fn c0()->Int { return 1 }',
    ...Array.from({ length: 14 }, (_, i) => `fn c${i + 1}()->Int { return add(c${i}(),c${i}()) }`),
  ].join(' ') + ' ';

  // Body repeat fuel exhaustion (9998, 10000, negative count) and seed fault precedence.
  for (const count of [9998, 10000, -1]) {
    const src = `program ${stepHelper} fn f()->Int ensures true { return repeat(${count},0,s) } return 0`;
    const report = verify(src);
    assert.equal(report[0].status, 'refuted');
    assert.deepEqual(report[0].witness, { inputs: [], stage: 'body', fault: 'Limit' });
    assert.deepEqual(replay(src, report), ['refuted']);
  }

  // Seed expression evaluates before count range check.
  const seedBeforeRange = `program ${stepHelper} fn f()->Int ensures true { return repeat(10001,div(1,0),s) } return 0`;
  const seedReport = verify(seedBeforeRange);
  assert.equal(seedReport[0].status, 'refuted');
  assert.deepEqual(seedReport[0].witness, { inputs: [], stage: 'body', fault: 'Division' });

  // Fuel exhaustion in requires blocks proof as unknown (never proved or refuted).
  const reqRepeatFuel = `program ${stepHelper} fn f()->Int requires eq(repeat(9998,0,s),0) ensures true { return 0 } return 0`;
  const reqRepeatReport = verify(reqRepeatFuel);
  assert.equal(reqRepeatReport[0].status, 'unknown');
  assert.equal(reqRepeatReport[0].reason, 'Unsupported-repeat');
  // Forged refutation for a faulting requires must fail closed.
  assert.throws(() => replay(reqRepeatFuel, [{
    name: 'f',
    obligations: reqRepeatReport[0].obligations,
    status: 'refuted',
    witness: { inputs: [], stage: 'requires', fault: 'Limit' },
  }]), /InvalidCertificate/);

  // Fuel exhaustion in ensures-0 and ensures-1.
  const ensRepeatFuel = `program ${stepHelper} fn f()->Int ensures eq(repeat(9998,0,s),0) { return 0 } return 0`;
  const ensRepeatReport = verify(ensRepeatFuel);
  assert.equal(ensRepeatReport[0].status, 'refuted');
  assert.deepEqual(ensRepeatReport[0].witness, { inputs: [], stage: 'ensures-0', fault: 'Limit' });
  assert.deepEqual(replay(ensRepeatFuel, ensRepeatReport), ['refuted']);

  // Independent 10,000-unit budgets: body consumes exact 10,000, ensures-0 gets fresh 10,000.
  const budgetTightFail = `program ${stepHelper} fn f()->Int ensures eq(repeat(9996,0,s),0) { return repeat(9997,0,s) } return 0`;
  const budgetFailReport = verify(budgetTightFail);
  assert.equal(budgetFailReport[0].status, 'refuted');
  assert.deepEqual(budgetFailReport[0].witness, { inputs: [], stage: 'ensures-0', fault: 'Limit' });
  assert.deepEqual(replay(budgetTightFail, budgetFailReport), ['refuted']);

  const budgetTightOk = `program ${stepHelper} fn f()->Int ensures eq(repeat(9995,0,s),0) { return repeat(9997,0,s) } return 0`;
  const budgetOkReport = verify(budgetTightOk);
  assert.equal(budgetOkReport[0].status, 'unknown');
  assert.equal(budgetOkReport[0].reason, 'Unsupported-repeat');

  // Two-postcondition (ensures-0 + ensures-1) independent 10,000-unit fuel accounting:
  // body spends exact 10,000 (repeat 9997), ensures-0 spends exact 10,000 (eq + repeat 9995),
  // and ensures-1 starts with its own fresh 10,000-unit budget.
  const twoEnsuresFail = `program ${stepHelper} fn f()->Int ensures eq(repeat(9995,0,s),0) ensures eq(repeat(9996,0,s),0) { return repeat(9997,0,s) } return 0`;
  const twoEnsuresFailReport = verify(twoEnsuresFail);
  assert.equal(twoEnsuresFailReport[0].status, 'refuted');
  assert.deepEqual(twoEnsuresFailReport[0].witness, { inputs: [], stage: 'ensures-1', fault: 'Limit' });
  assert.deepEqual(replay(twoEnsuresFail, twoEnsuresFailReport), ['refuted']);

  const twoEnsuresOk = `program ${stepHelper} fn f()->Int ensures eq(repeat(9995,0,s),0) ensures eq(repeat(9995,0,s),0) { return repeat(9997,0,s) } return 0`;
  const twoEnsuresOkReport = verify(twoEnsuresOk);
  assert.equal(twoEnsuresOkReport[0].status, 'unknown');
  assert.equal(twoEnsuresOkReport[0].reason, 'Unsupported-repeat');

  const twoEnsuresFalse = `program ${stepHelper} fn f()->Int ensures eq(repeat(9995,0,s),0) ensures eq(repeat(9995,0,s),1) { return repeat(9997,0,s) } return 0`;
  const twoEnsuresFalseReport = verify(twoEnsuresFalse);
  assert.equal(twoEnsuresFalseReport[0].status, 'refuted');
  assert.deepEqual(twoEnsuresFalseReport[0].witness, { inputs: [], stage: 'ensures-1', value: 0 });
  assert.deepEqual(replay(twoEnsuresFalse, twoEnsuresFalseReport), ['refuted']);

  // Call-graph fuel exhaustion without repeat (2^14 binary call tree exceeds 10,000 visits).
  const callBody = `program ${callChain} fn f()->Int ensures true { return c14() } return 0`;
  assert.deepEqual(verify(callBody)[0].witness, { inputs: [], stage: 'body', fault: 'Limit' });

  const callEnsures = `program ${callChain} fn f()->Int ensures eq(c14(),0) { return 0 } return 0`;
  assert.deepEqual(verify(callEnsures)[0].witness, { inputs: [], stage: 'ensures-0', fault: 'Limit' });

  const callRequires = `program ${callChain} fn f()->Int requires eq(c14(),0) ensures true { return 0 } return 0`;
  const callReqReport = verify(callRequires);
  assert.equal(callReqReport[0].status, 'unknown');
  assert.equal(callReqReport[0].reason, 'Unsupported-call');
});

test('tampered evidence JSON fails closed in cli.js replay', () => {
  const overflowSrc = scalar('ensures true', 'add(x,1)');
  const falseEnsuresSrc = scalar('ensures false', '0');
  const boolBadSrc = 'program fn f(b:Bool)->Bool ensures result { return false } return false';
  const twoFnSrc = 'program fn f(x:Int)->Int requires lt(x,10) ensures lt(result,11) { return add(x,1) } ' +
    'fn g(x:Int)->Int requires lt(x,5) ensures lt(result,6) { return add(x,1) } return 0';

  const validProof = verify(CONTRACT_SOURCE);
  const validRefutation = verify(overflowSrc);
  const validValueRefutation = verify(falseEnsuresSrc);
  const validBoolRefutation = verify(boolBadSrc);
  const validTwoFn = verify(twoFnSrc);

  withTempDir(dir => {
    // Baseline clean replay succeeds with exit 0 and canonical output.
    const baseline = cliReplayRaw(dir, CONTRACT_SOURCE, JSON.stringify(validProof));
    assert.equal(baseline.status, 0, baseline.stderr);

    // Untrusted extra top-level report fields are stripped from canonical output (never echoed).
    const withExtraTop = [{ ...validProof[0], hash: 'forged', schemaVersion: 99, root: 'proved', scope: 'all' }];
    const stripped = cliReplayRaw(dir, CONTRACT_SOURCE, JSON.stringify(withExtraTop));
    assert.equal(stripped.status, 0, stripped.stderr);
    assert.equal(stripped.stdout, baseline.stdout);

    // Modified status, name, obligations, tree, and missing required fields on proved certificate.
    const badProofPayloads = [
      ['status proved -> unknown', [{ ...validProof[0], status: 'unknown' }], false],
      ['status proved -> refuted without witness', [{ ...validProof[0], status: 'refuted' }], true],
      ['status proved -> bogus string', [{ ...validProof[0], status: 'verified' }], true],
      ['status proved -> uppercase PROVED', [{ ...validProof[0], status: 'PROVED' }], true],
      ['missing status', [{ name: validProof[0].name, obligations: validProof[0].obligations, tree: validProof[0].tree }], true],
      ['missing name', [{ obligations: validProof[0].obligations, status: 'proved', tree: validProof[0].tree }], true],
      ['wrong name', [{ ...validProof[0], name: 'other' }], true],
      ['missing obligations', [{ name: validProof[0].name, status: 'proved', tree: validProof[0].tree }], true],
      ['modified obligations version', [{ ...validProof[0], obligations: ['consistent-v2', 'requires-total', 'body-safe-within-fuel', 'ensures-0'] }], true],
      ['truncated obligations', [{ ...validProof[0], obligations: ['consistent'] }], true],
      ['missing tree', [{ name: validProof[0].name, obligations: validProof[0].obligations, status: 'proved' }], true],
      ['tree claims safe on full domain', [{ ...validProof[0], tree: 'safe' }], true],
      ['tree cut at INT_MAX', [{ ...validProof[0], tree: [0, INT_MAX, 'safe', 'excluded'] }], true],
      ['tree cut below INT_MIN', [{ ...validProof[0], tree: [0, INT_MIN - 1, 'excluded', 'safe'] }], true],
      ['tree float cut', [{ ...validProof[0], tree: [0, 99.5, 'safe', 'excluded'] }], true],
      ['tree out-of-bounds param index', [{ ...validProof[0], tree: [1, 99, 'safe', 'excluded'] }], true],
      ['tree negative param index', [{ ...validProof[0], tree: [-1, 99, 'safe', 'excluded'] }], true],
      ['tree tuple wrong length 3', [{ ...validProof[0], tree: [0, 99, 'safe'] }], true],
      ['tree tuple wrong length 5', [{ ...validProof[0], tree: [0, 99, 'safe', 'excluded', 'extra'] }], true],
      ['tree non-array object', [{ ...validProof[0], tree: { 0: 0, 1: 99, 2: 'safe', 3: 'excluded', length: 4 } }], true],
      ['wrong schema envelope object', { schemaVersion: 2, reports: validProof }, true],
      ['wrong hash envelope object', { hash: '0000', evidence: validProof }, true],
      ['empty array', [], true],
      ['null evidence', null, true],
      ['duplicate report entry', [validProof[0], validProof[0]], true],
    ];

    for (const [label, payload, expectReject] of badProofPayloads) {
      const out = cliReplayRaw(dir, CONTRACT_SOURCE, JSON.stringify(payload));
      assert.equal(out.status, 1, `${label}: must exit 1`);
      if (expectReject) {
        assert.equal(out.stdout, '', `${label}: must not emit report on InvalidCertificate`);
        assert.match(out.stderr, /InvalidCertificate/, label);
      } else {
        assert.equal(JSON.parse(out.stdout)[0].status, 'unknown', label);
      }
    }

    // Swapped multi-function report order must fail closed.
    const swapped = cliReplayRaw(dir, twoFnSrc, JSON.stringify([validTwoFn[1], validTwoFn[0]]));
    assert.equal(swapped.status, 1);
    assert.equal(swapped.stdout, '');
    assert.match(swapped.stderr, /InvalidCertificate/);

    // Exceeding max tree depth (> 32) and max node budget (> 511) must fail closed.
    const trivialSrc = scalar('ensures true', '0');
    const trivialProof = verify(trivialSrc)[0];
    let deepTree = 'safe';
    for (let d = 32; d >= 0; d--) deepTree = [0, d, 'safe', deepTree];
    const deepOut = cliReplayRaw(dir, trivialSrc, JSON.stringify([{ ...trivialProof, tree: deepTree }]));
    assert.equal(deepOut.status, 1);
    assert.match(deepOut.stderr, /InvalidCertificate/);

    function buildBalancedTree(lo, hi, leaves) {
      if (leaves === 1) return 'safe';
      const leftLeaves = Math.floor(leaves / 2);
      const mid = lo + leftLeaves - 1;
      return [0, mid, buildBalancedTree(lo, mid, leftLeaves), buildBalancedTree(mid + 1, hi, leaves - leftLeaves)];
    }
    // 257 leaves -> 513 total nodes (> 511 limit), depth 9 (<= 32).
    const wideTree = buildBalancedTree(INT_MIN, INT_MAX, 257);
    const wideOut = cliReplayRaw(dir, trivialSrc, JSON.stringify([{ ...trivialProof, tree: wideTree }]));
    assert.equal(wideOut.status, 1);
    assert.match(wideOut.stderr, /InvalidCertificate/);

    // Tampered witness / counterexample fields on refuted certificates.
    const badWitnessPayloads = [
      ['refuted -> proved forged', overflowSrc, [{ ...validRefutation[0], status: 'proved', tree: 'safe' }]],
      ['missing witness', overflowSrc, [{ name: 'f', obligations: validRefutation[0].obligations, status: 'refuted' }]],
      ['non-faulting input', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [0], stage: 'body', fault: 'Overflow' } }]],
      ['input > INT_MAX', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [INT_MAX + 1], stage: 'body', fault: 'Overflow' } }]],
      ['input < INT_MIN', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [INT_MIN - 1], stage: 'body', fault: 'Overflow' } }]],
      ['float input', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [1.5], stage: 'body', fault: 'Overflow' } }]],
      ['wrong arity', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [INT_MAX, 0], stage: 'body', fault: 'Overflow' } }]],
      ['wrong fault code', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [INT_MAX], stage: 'body', fault: 'Division' } }]],
      ['wrong stage', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [INT_MAX], stage: 'ensures-0', fault: 'Overflow' } }]],
      ['missing fault field', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [INT_MAX], stage: 'body' } }]],
      ['missing stage field', overflowSrc, [{ ...validRefutation[0], witness: { inputs: [INT_MAX], fault: 'Overflow' } }]],
      ['missing inputs field', overflowSrc, [{ ...validRefutation[0], witness: { stage: 'body', fault: 'Overflow' } }]],
      ['extra unchecked witness field', overflowSrc, [{ ...validRefutation[0], witness: { ...validRefutation[0].witness, extra: true } }]],
      ['extra hash in witness', overflowSrc, [{ ...validRefutation[0], witness: { ...validRefutation[0].witness, hash: 'deadbeef' } }]],
      ['extra schemaVersion in witness', overflowSrc, [{ ...validRefutation[0], witness: { ...validRefutation[0].witness, schemaVersion: 2 } }]],
      ['wrong counterexample value', falseEnsuresSrc, [{ ...validValueRefutation[0], witness: { inputs: [INT_MIN], stage: 'ensures-0', value: 1 } }]],
      ['bool witness uses false instead of 0', boolBadSrc, [{ ...validBoolRefutation[0], witness: { inputs: [0], stage: 'ensures-0', value: false } }]],
      ['bool witness input out of range 2', boolBadSrc, [{ ...validBoolRefutation[0], witness: { inputs: [2], stage: 'ensures-0', value: 0 } }]],
      ['bool witness input true instead of 1', boolBadSrc, [{ ...validBoolRefutation[0], witness: { inputs: [true], stage: 'ensures-0', value: 0 } }]],
    ];

    for (const [label, src, payload] of badWitnessPayloads) {
      const out = cliReplayRaw(dir, src, JSON.stringify(payload));
      assert.equal(out.status, 1, `${label}: must exit 1`);
      assert.equal(out.stdout, '', `${label}: must not emit stdout`);
      assert.match(out.stderr, /InvalidCertificate/, label);
    }

    // Extra __proto__ inside witness JSON must also fail closed.
    const protoWitnessJson = JSON.stringify(validRefutation).replace(
      '"fault":"Overflow"',
      '"fault":"Overflow","__proto__":{"polluted":1}'
    );
    const protoOut = cliReplayRaw(dir, overflowSrc, protoWitnessJson);
    assert.equal(protoOut.status, 1);
    assert.equal(protoOut.stdout, '');
    assert.match(protoOut.stderr, /InvalidCertificate/);
  });
});

test('duplicate keys, malformed JSON, invalid UTF-8, and oversized evidence fail closed', () => {
  const validProofJson = JSON.stringify(verify(CONTRACT_SOURCE));
  const overflowSrc = scalar('ensures true', 'add(x,1)');
  const validRefutationJson = JSON.stringify(verify(overflowSrc));

  withTempDir(dir => {
    // Valid evidence with leading UTF-8 BOM succeeds.
    const withBom = cliReplayRaw(dir, CONTRACT_SOURCE, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validProofJson, 'utf8')]));
    assert.equal(withBom.status, 0, withBom.stderr);

    // Duplicate keys in JSON (including Unicode-escaped keys and nested witness keys) must fail closed.
    const duplicateKeyPayloads = [
      ['duplicate status unknown/proved', CONTRACT_SOURCE, validProofJson.replace('"status":"proved"', '"status":"unknown","status":"proved"')],
      ['duplicate unicode-escaped status', CONTRACT_SOURCE, validProofJson.replace('"status":"proved"', '"status":"unknown","\\u0073tatus":"proved"')],
      ['duplicate name', CONTRACT_SOURCE, validProofJson.replace('"name":"increment"', '"name":"fake","name":"increment"')],
      ['duplicate obligations', CONTRACT_SOURCE, validProofJson.replace('"obligations":[', '"obligations":[],"obligations":[')],
      ['duplicate tree', CONTRACT_SOURCE, validProofJson.replace('"tree":[', '"tree":"safe","tree":[')],
      ['duplicate extra key', CONTRACT_SOURCE, validProofJson.replace('"status":"proved"', '"x":1,"x":2,"status":"proved"')],
      ['duplicate __proto__ key', CONTRACT_SOURCE, validProofJson.replace('"status":"proved"', '"__proto__":1,"__proto__":2,"status":"proved"')],
      ['duplicate nested witness key', overflowSrc, validRefutationJson.replace('"inputs":[2147483647]', '"inputs":[0],"inputs":[2147483647]')],
      ['BOM + duplicate status', CONTRACT_SOURCE, '\uFEFF' + validProofJson.replace('"status":"proved"', '"status":"unknown","status":"proved"')],
    ];

    for (const [label, src, raw] of duplicateKeyPayloads) {
      assert.throws(() => parseEvidence(raw), /InvalidCertificate/, `${label}: parseEvidence must reject`);
      assert.throws(() => replayJson(src, raw), /InvalidCertificate/, `${label}: replayJson must reject`);
      const out = cliReplayRaw(dir, src, raw);
      assert.equal(out.status, 1, `${label}: duplicate JSON key must fail closed with exit 1`);
      assert.equal(out.stdout, '', `${label}: must not emit report`);
      assert.match(out.stderr, /InvalidCertificate/, label);
    }

    // Valid nested objects sharing the same key across distinct object scopes are accepted.
    assert.deepEqual(parseEvidence('[{"a":{"a":1}},{"a":{"a":2}}]'), [{ a: { a: 1 } }, { a: { a: 2 } }]);
    assert.deepEqual(parseEvidence('{"k":"escaped \\" and \\\\","other":1}'), { k: 'escaped " and \\', other: 1 });
    assert.throws(() => parseEvidence('{"k":"escaped \\" and \\\\","k":2}'), /InvalidCertificate/);
    assert.throws(() => parseEvidence(null), /InvalidCertificate/);
    assert.throws(() => parseEvidence('{"a":}'), SyntaxError);

    // Malformed JSON payloads must fail closed with exit 1 and empty stdout.
    const trailingCommaObject = validProofJson.replace(/\}\]/, ',}]');
    assert.ok(trailingCommaObject.endsWith(',}]') && !trailingCommaObject.includes(',,'));
    const trailingCommaStatusObject = '[{"name":"increment","obligations":["consistent","requires-total","body-safe-within-fuel","ensures-0"],"tree":[0,2147483646,[0,99,"safe","safe"],"excluded"],"status":"proved",}]';
    assert.ok(trailingCommaStatusObject.endsWith('"status":"proved",}]') && !trailingCommaStatusObject.includes(',,'));
    const malformedPayloads = [
      ['empty', ''],
      ['whitespace only', '   \n\t  '],
      ['truncated', validProofJson.slice(0, -3)],
      ['trailing comma in array', validProofJson.replace('}]', '},]')],
      ['trailing comma in object', trailingCommaObject],
      ['trailing comma after status in object', trailingCommaStatusObject],
      ['comment prefix', '/* ok */ ' + validProofJson],
      ['trailing garbage', validProofJson + ' {}'],
      ['NaN literal', '[{"name":"increment","status":NaN}]'],
      ['Infinity literal', '[{"name":"increment","status":Infinity}]'],
      ['unescaped control char', validProofJson.replace('increment', 'inc\x00rement')],
      ['double BOM', '\uFEFF\uFEFF' + validProofJson],
    ];

    for (const [label, raw] of malformedPayloads) {
      const out = cliReplayRaw(dir, CONTRACT_SOURCE, raw);
      assert.equal(out.status, 1, `${label}: malformed JSON must exit 1`);
      assert.equal(out.stdout, '', `${label}: must not emit stdout`);
      assert.ok(out.stderr.trim().length > 0, `${label}: must report error on stderr`);
    }

    // Invalid UTF-8 byte sequences must fail closed with InvalidUtf8.
    const badUtf8Payloads = [
      ['standalone 0xff', Buffer.from([0xff])],
      ['invalid 2-byte sequence', Buffer.concat([Buffer.from(validProofJson), Buffer.from([0xc3, 0x28])])],
      ['overlong slash', Buffer.from([0x5b, 0xc0, 0xaf, 0x5d])],
      ['truncated 3-byte sequence', Buffer.from([0x5b, 0xe2, 0x82])],
      ['UTF-8 encoded surrogate', Buffer.from([0x5b, 0xed, 0xa0, 0x80, 0x5d])],
    ];

    for (const [label, bytes] of badUtf8Payloads) {
      const out = cliReplayRaw(dir, CONTRACT_SOURCE, bytes);
      assert.equal(out.status, 1, `${label}: invalid UTF-8 must exit 1`);
      assert.equal(out.stdout, '', `${label}: must not emit stdout`);
      assert.equal(out.stderr.trim(), 'InvalidUtf8', label);
    }

    // Size boundary: exact 262,144 bytes succeeds; 262,145 bytes fails with Source.
    const exactBytes = Buffer.from(validProofJson + ' '.repeat(EVIDENCE_LIMIT - Buffer.byteLength(validProofJson, 'utf8')), 'utf8');
    assert.equal(exactBytes.length, EVIDENCE_LIMIT);
    const exactOut = cliReplayRaw(dir, CONTRACT_SOURCE, exactBytes);
    assert.equal(exactOut.status, 0, `exact 262,144-byte evidence should succeed: ${exactOut.stderr}`);

    for (const overSize of [EVIDENCE_LIMIT + 1, 300000]) {
      const overBytes = Buffer.from(validProofJson + ' '.repeat(overSize - Buffer.byteLength(validProofJson, 'utf8')), 'utf8');
      assert.equal(overBytes.length, overSize);
      const overOut = cliReplayRaw(dir, CONTRACT_SOURCE, overBytes);
      assert.equal(overOut.status, 1, `${overSize} bytes must exit 1`);
      assert.equal(overOut.stdout, '', `${overSize} bytes must not emit stdout`);
      assert.equal(overOut.stderr.trim(), 'Source', `${overSize} bytes must fail with Source`);
    }
  });
});

test('cross-target and dialect scalar equivalence: INT_MIN/INT_MAX, lazy if, classic vs system', () => {
  // INT_MIN / INT_MAX boundary contracts and truncating division.
  const boundaryCases = [
    [scalar('requires eq(x,-2147483648) ensures eq(result,-2147483648)', 'add(x,0)', 'x:Int', 'Int', 'f(-2147483648)'), INT_MIN],
    [scalar('requires eq(x,2147483647) ensures eq(result,2147483647)', 'sub(x,0)', 'x:Int', 'Int', 'f(2147483647)'), INT_MAX],
    [scalar('requires eq(x,-2147483648) ensures eq(result,-1)', 'div(x,2147483647)', 'x:Int', 'Int', 'f(-2147483648)'), -1],
    [scalar('requires eq(x,-2147483648) ensures eq(result,-1073741824)', 'div(x,2)', 'x:Int', 'Int', 'f(-2147483648)'), -1073741824],
    [scalar('requires eq(x,-2147483648) ensures eq(result,0)', 'add(add(x,2147483647),1)', 'x:Int', 'Int', 'f(-2147483648)'), 0],
  ];

  for (const [source, expected] of boundaryCases) {
    assert.equal(run(source), expected);
    const report = verify(source);
    assert.equal(report[0].status, 'proved');
    assert.deepEqual(replay(source, report), ['proved']);
    assert.ok(emitPure(source).includes('pub extern "C" fn execute'));
  }

  // Lazy if short-circuiting over faulting or unsupported dead branches.
  const lazyCases = [
    [scalar('ensures eq(result,1)', 'if true { 1 } else { div(1,0) }', 'x:Int', 'Int', 'f(0)'), 1, true],
    [scalar('ensures eq(result,-2147483648)', 'if false { add(2147483647,1) } else { -2147483648 }', 'x:Int', 'Int', 'f(0)'), INT_MIN, true],
    [scalar('ensures true', 'if eq(x,0) { 0 } else { div(10,x) }', 'x:Int', 'Int', 'f(0)'), 0, true],
    [scalar('ensures true', 'if eq(x,-2147483648) { 0 } else { div(x,-1) }', 'x:Int', 'Int', 'f(-2147483648)'), 0, true],
    ['program fn s(x:Int,i:Int)->Int { return x } fn f()->Int ensures eq(result,42) { return if false { repeat(9998,0,s) } else { 42 } } return f()', 42, true],
    ['program fn s(x:Int,i:Int)->Int { return x } fn f()->Int ensures eq(result,7) { return if true { 7 } else { s(1,2) } } return f()', 7, true],
    [scalar('requires if lt(x,1) { false } else { lt(0,div(10,x)) } requires lt(x,11) ensures lt(0,x)', 'x', 'x:Int', 'Int', 'f(5)'), 5, false],
  ];

  for (const [source, expected, bodyHasIf] of lazyCases) {
    assert.equal(run(source), expected);
    const report = verify(source);
    assert.equal(report[0].status, 'proved');
    assert.deepEqual(replay(source, report), ['proved']);
    const rust = emitPure(source);
    assert.equal(rust.includes('if ('), bodyHasIf);
  }

  // Mixed-status multi-function report must exit 1 in both verify and replay.
  withTempDir(dir => {
    const mixed = 'program fn ok(x:Int)->Int requires lt(x,10) ensures lt(result,11) { return add(x,1) } ' +
      'fn bad(x:Int)->Int ensures true { return add(x,1) } return 0';
    const vOut = cliVerifySource(dir, mixed, 'mixed.runelle');
    assert.equal(vOut.status, 1);
    const vParsed = JSON.parse(vOut.stdout);
    assert.deepEqual(vParsed.map(item => item.status), ['proved', 'refuted']);
    const rOut = cliReplayRaw(dir, mixed, vOut.stdout, 'mixed.runelle', 'mixed.json');
    assert.equal(rOut.status, 1);
    assert.deepEqual(JSON.parse(rOut.stdout).map(item => item.status), ['proved', 'refuted']);
  });

  // Classic (program/fn) vs themed (system/art) equivalence across run, verify, replay, emitPure, and CLI.
  const dialectPairs = [
    [
      'proved lazy if + INT_MIN',
      'program fn f(x:Int)->Int ensures eq(result,-2147483648) { return if false { div(1,0) } else { -2147483648 } } return f(0)',
      'system art f(x:Int)->Int ensures eq(result,-2147483648) { return if false { div(1,0) } else { -2147483648 } } return f(0)',
      'proved',
      INT_MIN,
    ],
    [
      'proved guarded INT_MIN / -1 via lazy if',
      'program fn f(x:Int)->Int ensures true { return if eq(x,-2147483648) { 0 } else { div(x,-1) } } return f(-2147483648)',
      'system art f(x:Int)->Int ensures true { return if eq(x,-2147483648) { 0 } else { div(x,-1) } } return f(-2147483648)',
      'proved',
      0,
    ],
    [
      'proved Bool contract',
      'program fn f(b:Bool)->Bool ensures result { return if b { b } else { not(b) } } return f(false)',
      'system art f(b:Bool)->Bool ensures result { return if b { b } else { not(b) } } return f(false)',
      'proved',
      true,
    ],
    [
      'refuted INT_MAX overflow',
      'program fn f(x:Int)->Int ensures true { return add(x,1) } return 0',
      'system art f(x:Int)->Int ensures true { return add(x,1) } return 0',
      'refuted',
      0,
    ],
  ];

  withTempDir(dir => {
    for (const [label, classic, themed, status, expectedValue] of dialectPairs) {
      assert.equal(run(classic), expectedValue, label);
      assert.equal(run(themed), expectedValue, label);
      assert.equal(emitPure(classic), emitPure(themed), `${label}: Rust emission must match`);

      const classicReport = verify(classic);
      const themedReport = verify(themed);
      assert.deepEqual(classicReport, themedReport, `${label}: verify reports must match`);
      assert.equal(classicReport[0].status, status, label);
      assert.deepEqual(replayReport(classic, classicReport), replayReport(themed, themedReport), label);

      const cliClassic = cliVerifySource(dir, classic, 'classic.runelle');
      const cliThemed = cliVerifySource(dir, themed, 'themed.runelle');
      assert.equal(cliClassic.status, status === 'proved' ? 0 : 1, label);
      assert.equal(cliThemed.status, cliClassic.status, label);
      assert.equal(cliThemed.stdout, cliClassic.stdout, label);

      const replayClassic = cliReplayRaw(dir, classic, cliClassic.stdout, 'classic.runelle', 'ev-c.json');
      const replayThemed = cliReplayRaw(dir, themed, cliThemed.stdout, 'themed.runelle', 'ev-t.json');
      assert.equal(replayThemed.status, replayClassic.status, label);
      assert.equal(replayThemed.stdout, replayClassic.stdout, label);
    }
  });
});

test('explicit Unsupported* rejection gates, ScalarRoot, and themed requires rejection', () => {
  const classicJob = fs.readFileSync(path.join(__dirname, 'example.runelle'), 'utf8');
  const themedJob = fs.readFileSync(path.join(__dirname, 'examples/system/greet.runelle'), 'utf8');

  const cliRejections = [
    ['classic host job', classicJob, 'UnsupportedJob', false],
    ['themed host job', themedJob, 'UnsupportedJob', false],
    ['host job with leading fn', 'fn pass(t:Owned<PrivateText>)->Owned<PrivateText>{return move t} ' + classicJob, 'UnsupportedJob', false],
    ['classic module', 'module m export fn f(x:Int)->Int { return x }', 'UnsupportedModules', true],
    ['themed domain', 'domain m export art f(x:Int)->Int { return x }', 'UnsupportedModules', true],
    ['classic import', 'program import m.f fn g(x:Int)->Int ensures true { return x } return 0', 'UnsupportedModules', true],
    ['themed access', 'system access m.f art g(x:Int)->Int ensures true { return x } return 0', 'UnsupportedModules', true],
    ['classic const', 'program const C:Int = 1; fn f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedConstants', true],
    ['themed rune', 'system rune C:Int = 1; art f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedConstants', true],
    ['classic strings', 'program strings fn f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedStrings', true],
    ['themed strings', 'system strings art f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedStrings', true],
    ['generics', 'program fn id<T>(x:T)->T { return x } fn f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedGenerics', true],
    ['traits classic', 'program trait Eq { fn same(Self,Self)->Bool } fn f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedTraits', true],
    ['traits system', 'system trait Eq { art same(Self,Self)->Bool } art f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedTraits', true],
    ['data struct', 'program struct P(x:Int) fn f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedData', true],
    ['data form', 'system form P(x:Int) art f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedData', true],
    ['collection', 'program collection Items(Int,4) fn f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedCollection', true],
    ['bytes input', 'program input Bytes fn f(x:Int)->Int ensures true { return x } return 0', 'UnsupportedBytes', true],
    ['ScalarRoot struct', 'program struct P(x:Int) fn f(x:Int)->Int ensures true { return x } return P(1)', 'ScalarRoot', true],
    ['ScalarRoot bytes', 'program input Bytes fn f(x:Int)->Int ensures true { return x } return input()', 'ScalarRoot', true],
    ['ScalarRoot collection', 'program collection Items(Int,4) fn f(x:Int)->Int ensures true { return x } return Items()', 'ScalarRoot', true],
    ['themed requires on art', 'system art f(x:Int)->Int requires lt(x,10) { return add(x,1) } return 0', 'Reserved', true],
    ['themed requires on fn', 'system fn f(x:Int)->Int requires true { return x } return 0', 'Reserved', true],
    ['themed authority', 'system art authority()->Int ensures true { return 0 } return 0', 'Reserved', true],
  ];

  withTempDir(dir => {
    for (const [label, source, code, checkDirect] of cliRejections) {
      const cliVerify = cliVerifySource(dir, source);
      assert.equal(cliVerify.status, 1, `${label}: cli verify must exit 1`);
      assert.equal(cliVerify.stdout, '', `${label}: cli verify must not emit stdout`);
      assert.equal(cliVerify.stderr.trim(), code, `${label}: cli verify error code`);

      const cliReplay = cliReplayRaw(dir, source, '[]');
      assert.equal(cliReplay.status, 1, `${label}: cli replay must exit 1`);
      assert.equal(cliReplay.stdout, '', `${label}: cli replay must not emit stdout`);
      assert.equal(cliReplay.stderr.trim(), code, `${label}: cli replay error code`);

      if (checkDirect) {
        assertFaultCode(() => verify(source), code);
        assertFaultCode(() => replay(source, []), code);
        assertFaultCode(() => emitPure(source), code);
      }
    }
  });
});

function detectCompiledToolchain() {
  const probe = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  if (probe('rustc', ['--version']).status !== 0) {
    return { rustc: false, wasm32: false, wasmtime: false };
  }
  const targetDir = probe('rustc', ['--print', 'target-libdir', '--target', 'wasm32-unknown-unknown']);
  const libdir = targetDir.status === 0 ? targetDir.stdout.trim() : '';
  const wasm32 = Boolean(libdir && fs.existsSync(libdir) && fs.readdirSync(libdir).some(f => f.startsWith('libcore')));
  const wasmtime = probe('wasmtime', ['--version']).status === 0;
  return { rustc: true, wasm32, wasmtime };
}

test('compiled WebAssembly (rustc + wasmtime) and native execution parity', t => {
  const tools = detectCompiledToolchain();
  if (!tools.rustc) {
    t.skip('rustc toolchain absent');
    return;
  }

  const faultRaw = { Overflow: 2147483648n, Division: 2147483649n, Limit: 2147483650n };
  const parityCases = [
    {
      label: 'proved INT_MIN truncating division',
      source: scalar('requires eq(x,-2147483648) ensures eq(result,-1073741824)', 'div(x,2)', 'x:Int', 'Int', 'f(-2147483648)'),
      expected: -1073741824,
      status: 'proved',
    },
    {
      label: 'proved lazy if guarded INT_MIN / -1 (classic vs themed)',
      source: 'program fn f(x:Int)->Int ensures true { return if eq(x,-2147483648) { 0 } else { div(x,-1) } } return f(-2147483648)',
      themed: 'system art f(x:Int)->Int ensures true { return if eq(x,-2147483648) { 0 } else { div(x,-1) } } return f(-2147483648)',
      expected: 0,
      status: 'proved',
    },
    {
      label: 'refuted INT_MIN / -1 overflow fault parity',
      source: scalar('ensures true', 'div(x,-1)', 'x:Int', 'Int', 'f(-2147483648)'),
      expected: 'Overflow',
      status: 'refuted',
    },
    {
      label: 'refuted repeat(9998) fuel Limit fault parity',
      source: 'program fn s(x:Int,i:Int)->Int { return x } fn f()->Int ensures true { return repeat(9998,0,s) } return f()',
      expected: 'Limit',
      status: 'refuted',
    },
  ];

  const nativeName = process.platform === 'win32' ? 'pure.exe' : 'pure';
  const baseFlags = ['--edition=2021', '-Dwarnings', '-Ccodegen-units=1'];

  withTempDir(dir => {
    let executedTargets = 0;
    for (const item of parityCases) {
      if (typeof item.expected === 'string') {
        assertFaultCode(() => run(item.source), item.expected);
      } else {
        assert.equal(run(item.source), item.expected, item.label);
      }
      const report = verify(item.source);
      assert.equal(report[0].status, item.status, item.label);
      assert.deepEqual(replay(item.source, report), [item.status], item.label);

      const rust = emitPure(item.source);
      if (item.themed) {
        assert.equal(run(item.themed), item.expected, `${item.label}: themed run`);
        assert.equal(emitPure(item.themed), rust, `${item.label}: themed Rust emission`);
      }

      const rawExpected = typeof item.expected === 'string' ? faultRaw[item.expected] : BigInt(item.expected);
      const rsPath = path.join(dir, 'pure.rs');
      const nativePath = path.join(dir, nativeName);
      const wasmPath = path.join(dir, 'pure.wasm');
      fs.writeFileSync(rsPath, rust, 'utf8');

      const nativeCompile = spawnSync('rustc', [...baseFlags, '-o', nativePath, rsPath], {
        cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30000,
      });
      assert.equal(nativeCompile.status, 0, `${item.label}: rustc native failed: ${nativeCompile.stderr}`);
      const nativeRun = spawnSync(nativePath, [], {
        cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 10000,
      });
      assert.equal(nativeRun.status, 0, `${item.label}: native execution failed: ${nativeRun.stderr}`);
      assert.equal(BigInt(nativeRun.stdout.trim()), rawExpected, `${item.label}: native parity`);
      executedTargets++;

      if (tools.wasm32) {
        const wasmCompile = spawnSync('rustc', [
          ...baseFlags, '--target=wasm32-unknown-unknown', '--crate-type=cdylib',
          '-Clink-arg=--threads=1', '-Cpanic=abort', '-o', wasmPath, rsPath,
        ], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
        assert.equal(wasmCompile.status, 0, `${item.label}: rustc wasm32 failed: ${wasmCompile.stderr}`);

        const mod = new WebAssembly.Module(fs.readFileSync(wasmPath));
        assert.deepEqual(WebAssembly.Module.imports(mod), [], `${item.label}: wasm zero imports`);
        const instance = new WebAssembly.Instance(mod);
        assert.equal(instance.exports.execute(), rawExpected, `${item.label}: V8 WebAssembly parity`);
        executedTargets++;

        if (tools.wasmtime) {
          const wtRun = spawnSync('wasmtime', ['--invoke', 'execute', wasmPath], {
            cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000,
          });
          assert.equal(wtRun.status, 0, `${item.label}: wasmtime failed: ${wtRun.stderr}`);
          assert.equal(BigInt(wtRun.stdout.trim()), rawExpected, `${item.label}: wasmtime parity`);
          executedTargets++;
        }
      }
    }
    assert.ok(executedTargets >= parityCases.length, 'expected compiled target execution');
  });
});
