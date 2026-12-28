'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parse, run } = require('./runelle/pure');

const ROOT = __dirname;
const CLI = path.join(ROOT, 'cli.js');
const MATH_PATH = path.join(ROOT, 'stdlib', 'math.runelle');
const JSON_PATH = path.join(ROOT, 'stdlib', 'json.runelle');
const MATH_SRC = fs.readFileSync(MATH_PATH, 'utf8');
const JSON_SRC = fs.readFileSync(JSON_PATH, 'utf8');

const JSON_VALIDATOR_ENTRY = [
  'program input Bytes',
  'import json.init_state',
  'import json.step_byte',
  'import json.finish_state',
  'fn step(s:Int,i:Int)->Int { return step_byte(s,byte(input(),i)) }',
  'return finish_state(repeat(length(input()),init_state(),step))',
].join('\n');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-diag-stdlib-'));
}

function runCli(args, extraAllowRead = []) {
  const perms = ['--permission', `--allow-fs-read=${ROOT}`];
  for (const p of extraAllowRead) perms.push(`--allow-fs-read=${p}`);
  return spawnSync(process.execPath, [...perms, CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

function parseJsonStdout(res) {
  assert.equal(res.stderr, '', `expected empty stderr in --format json mode, got: ${res.stderr}`);
  assert.ok(res.stdout.endsWith('\n'), 'expected trailing newline in JSON stdout');
  const lines = res.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 1, `expected single-line JSON, got ${lines.length} lines`);
  return JSON.parse(lines[0]);
}

function assertEnvelopeBase(obj, command, ok, exitCode) {
  assert.equal(obj.schemaVersion, '1.0');
  assert.equal(obj.command, command);
  assert.equal(obj.ok, ok);
  assert.equal(obj.exitCode, exitCode);
  if (ok) {
    assert.equal('diagnostic' in obj, false);
    assert.equal('result' in obj, true);
  } else {
    assert.equal('diagnostic' in obj, true);
    assert.equal(typeof obj.diagnostic.code, 'string');
    assert.ok(obj.diagnostic.code.length > 0);
    assert.equal(typeof obj.diagnostic.message, 'string');
    assert.ok(obj.diagnostic.message.length > 0);
  }
}

test('default CLI output remains backwards-compatible across all commands', () => {
  const dir = makeTempDir();
  try {
    // check & inspect
    for (const verb of ['check', 'inspect']) {
      const res = runCli([verb, 'example.runelle']);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stdout, 'OK\n');
      assert.equal(res.stderr, '');
    }
    // run & invoke (host job + pure scalar + byte input)
    for (const [args, expected] of [
      [['run', 'example.runelle'], 'Hello, Runelle!\n'],
      [['invoke', 'example.runelle'], 'Hello, Runelle!\n'],
      [['run', 'sum.runelle'], '10\n'],
      [['invoke', 'examples/system/earliest.runelle'], '42\n'],
      [['run', 'scan.runelle', 'digits.txt'], '5\n'],
      [['check-modules', 'examples/modules/main.runelle', 'examples/modules/scoring.runelle', 'examples/modules/arithmetic.runelle'], 'OK\n'],
      [['run-modules', 'examples/modules/main.runelle', 'examples/modules/scoring.runelle', 'examples/modules/arithmetic.runelle'], '41\n'],
      [['run-modules', 'examples/statistics/digits.runelle', '--input', 'examples/statistics/sample.txt', 'stdlib/ascii.runelle', 'stdlib/bounds.runelle'], 'bytes=10 digits=4 digitSum=12\n'],
      [['--format', 'text', 'run', 'sum.runelle'], '10\n'],
      [['run', '--format=text', 'sum.runelle'], '10\n'],
    ]) {
      const res = runCli(args);
      assert.equal(res.status, 0, `args=${JSON.stringify(args)} stderr=${res.stderr}`);
      assert.equal(res.stdout, expected);
      assert.equal(res.stderr, '');
    }

    // verify & replay default output
    const verified = runCli(['verify', 'contract.runelle']);
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(verified.stderr, '');
    const report = JSON.parse(verified.stdout);
    assert.equal(Array.isArray(report), true);
    assert.equal(report[0].status, 'proved');

    const evidenceFile = path.join(dir, 'evidence.json');
    fs.writeFileSync(evidenceFile, verified.stdout);
    const replayed = runCli(['replay', 'contract.runelle', evidenceFile], [dir]);
    assert.equal(replayed.status, 0, replayed.stderr);
    assert.equal(replayed.stderr, '');
    const replayReport = JSON.parse(replayed.stdout);
    assert.equal(replayReport[0].status, 'proved');

    // Default error formatting preserved verbatim
    const missingMod = runCli(['check-modules', 'examples/modules/main.runelle', 'examples/modules/scoring.runelle']);
    assert.equal(missingMod.status, 1);
    assert.equal(missingMod.stdout, '');
    assert.equal(missingMod.stderr, 'MissingModule scoring line 2 arithmetic.scale\n');

    const constErrFile = path.join(dir, 'const-overflow.runelle');
    fs.writeFileSync(constErrFile, 'program\nconst X:Int = add(2147483647,1);\nreturn X\n');
    const constErr = runCli(['check', constErrFile], [dir]);
    assert.equal(constErr.status, 1);
    assert.equal(constErr.stdout, '');
    assert.equal(constErr.stderr, 'ConstantOverflow line 2\n');

    const bigInput = path.join(dir, 'too-big.bin');
    fs.writeFileSync(bigInput, Buffer.alloc(257, 65));
    const overRes = runCli(['run', 'scan.runelle', bigInput], [dir]);
    assert.equal(overRes.status, 1);
    assert.equal(overRes.stdout, '');
    assert.equal(overRes.stderr, 'InputLimit\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--format json succeeds deterministically across all commands and flag placements', () => {
  const dir = makeTempDir();
  try {
    const cases = [
      [['--format', 'json', 'check', 'example.runelle'], 'check', 'OK'],
      [['check', '--format=json', 'sum.runelle'], 'check', 'OK'],
      [['inspect', 'examples/system/earliest.runelle', '--format', 'json'], 'check', 'OK'],
      [['--format', 'json', 'run', 'example.runelle'], 'run', 'Hello, Runelle!'],
      [['invoke', '--format', 'json', 'sum.runelle'], 'run', 10],
      [['run', 'scan.runelle', 'digits.txt', '--format=json'], 'run', 5],
      [['check-modules', '--format', 'json', 'examples/modules/main.runelle', 'examples/modules/scoring.runelle', 'examples/modules/arithmetic.runelle'], 'check-modules', 'OK'],
      [['--format=json', 'run-modules', 'examples/modules/main.runelle', 'examples/modules/scoring.runelle', 'examples/modules/arithmetic.runelle'], 'run-modules', 41],
      [['run-modules', 'examples/statistics/digits.runelle', '--input', 'examples/statistics/sample.txt', 'stdlib/ascii.runelle', 'stdlib/bounds.runelle', '--format', 'json'], 'run-modules', 'bytes=10 digits=4 digitSum=12'],
    ];
    for (const [args, command, expectedResult] of cases) {
      const res = runCli(args);
      assert.equal(res.status, 0, `args=${JSON.stringify(args)} stdout=${res.stdout} stderr=${res.stderr}`);
      const obj = parseJsonStdout(res);
      assertEnvelopeBase(obj, command, true, 0);
      assert.deepEqual(obj.result, expectedResult);
    }

    // verify & replay with --format json
    const verRes = runCli(['verify', 'contract.runelle', '--format', 'json']);
    assert.equal(verRes.status, 0);
    const verObj = parseJsonStdout(verRes);
    assertEnvelopeBase(verObj, 'verify', true, 0);
    assert.equal(verObj.result[0].status, 'proved');

    const evidenceFile = path.join(dir, 'evidence.json');
    fs.writeFileSync(evidenceFile, JSON.stringify(verObj.result));
    const repRes = runCli(['--format', 'json', 'replay', 'contract.runelle', evidenceFile], [dir]);
    assert.equal(repRes.status, 0);
    const repObj = parseJsonStdout(repRes);
    assertEnvelopeBase(repObj, 'replay', true, 0);
    assert.equal(repObj.result[0].status, 'proved');

    // Determinism check: identical runs produce identical JSON bytes
    const a = runCli(['--format', 'json', 'verify', 'contract.runelle']);
    const b = runCli(['verify', 'contract.runelle', '--format=json']);
    assert.equal(a.stdout, b.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--format json emits structured diagnostics across all diagnostic domains', () => {
  const dir = makeTempDir();
  const write = (name, content) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, content);
    return p;
  };
  try {
    // 1. Syntax
    const synFile = write('syntax.runelle', 'program\nreturn add(1, )\n');
    const synRes = runCli(['--format', 'json', 'check', synFile], [dir]);
    assert.equal(synRes.status, 1);
    const synObj = parseJsonStdout(synRes);
    assertEnvelopeBase(synObj, 'check', false, 1);
    assert.equal(synObj.diagnostic.code, 'Syntax');
    assert.equal(synObj.diagnostic.line, 2);
    assert.equal('module' in synObj.diagnostic, false);
    assert.equal('reference' in synObj.diagnostic, false);

    // 2. Type
    const typeFile = write('type.runelle', 'program\nreturn add(1, true)');
    const typeObj = parseJsonStdout(runCli(['check', typeFile, '--format', 'json'], [dir]));
    assertEnvelopeBase(typeObj, 'check', false, 1);
    assert.equal(typeObj.diagnostic.code, 'Type');
    assert.equal(typeObj.diagnostic.line, 2);

    // 3. Ownership (OWN02 with droppedAt) & host job runtime Denied
    const baseJob = fs.readFileSync(path.join(ROOT, 'example.runelle'), 'utf8');
    const ownFile = write('own.runelle', baseJob.replace('return Ok', 'drop greeting\n  return Ok'));
    const ownRes = runCli(['--format', 'json', 'check', ownFile], [dir]);
    assert.equal(ownRes.status, 1);
    const ownObj = parseJsonStdout(ownRes);
    assertEnvelopeBase(ownObj, 'check', false, 1);
    assert.equal(ownObj.diagnostic.code, 'OWN02');
    assert.equal(typeof ownObj.diagnostic.line, 'number');
    assert.equal(typeof ownObj.diagnostic.droppedAt, 'number');

    const deniedJob = write('denied.runelle', baseJob
      .replace('Host.Read<Text>', 'Host.Read<Snapshot>')
      .replace('input.read(max = 64B)', 'input.snapshot(max = 64B)'));
    const deniedRes = runCli(['--format', 'json', 'run', deniedJob], [dir]);
    assert.equal(deniedRes.status, 1);
    const deniedObj = parseJsonStdout(deniedRes);
    assertEnvelopeBase(deniedObj, 'run', false, 1);
    assert.equal(deniedObj.diagnostic.code, 'Denied');
    assert.equal('line' in deniedObj.diagnostic, false);

    // 4. Module diagnostics (MissingModule, PrivateExport, UnusedModule, ModuleCycle, ExportType)
    const missRes = runCli(['--format', 'json', 'check-modules', 'examples/modules/main.runelle', 'examples/modules/scoring.runelle']);
    assert.equal(missRes.status, 1);
    const missObj = parseJsonStdout(missRes);
    assertEnvelopeBase(missObj, 'check-modules', false, 1);
    assert.equal(missObj.diagnostic.code, 'MissingModule');
    assert.equal(missObj.diagnostic.module, 'scoring');
    assert.equal(missObj.diagnostic.line, 2);
    assert.equal(missObj.diagnostic.reference, 'arithmetic.scale');
    assert.equal(missObj.diagnostic.message, 'MissingModule scoring line 2 arithmetic.scale');

    const privEntry = write('priv-entry.runelle', 'program\nimport arithmetic.twice\nreturn twice(1)\n');
    const privObj = parseJsonStdout(runCli(['--format', 'json', 'check-modules', privEntry, 'examples/modules/arithmetic.runelle'], [dir]));
    assertEnvelopeBase(privObj, 'check-modules', false, 1);
    assert.equal(privObj.diagnostic.code, 'PrivateExport');
    assert.equal(privObj.diagnostic.line, 2);
    assert.equal(privObj.diagnostic.reference, 'arithmetic.twice');

    const cycA = write('cyc-a.runelle', 'module a\nimport b.g\nexport fn f()->Int{return g()}\n');
    const cycB = write('cyc-b.runelle', 'module b\n\nimport a.f\nexport fn g()->Int{return f()}\n');
    const cycEntry = write('cyc-entry.runelle', 'program\nimport a.f\nreturn f()\n');
    const cycObj = parseJsonStdout(runCli(['--format', 'json', 'check-modules', cycEntry, cycA, cycB], [dir]));
    assertEnvelopeBase(cycObj, 'check-modules', false, 1);
    assert.equal(cycObj.diagnostic.code, 'ModuleCycle');
    assert.equal(cycObj.diagnostic.module, 'b');
    assert.equal(cycObj.diagnostic.line, 3);
    assert.equal(cycObj.diagnostic.reference, 'a.f');

    const badExportLib = write('bad-export.runelle', 'module bad\nstruct S(x:Int)\nexport fn f()->S{return S(1)}\n');
    const badExportEntry = write('bad-export-entry.runelle', 'program\nimport bad.f\nreturn 0\n');
    const badExportObj = parseJsonStdout(runCli(['--format', 'json', 'check-modules', badExportEntry, badExportLib], [dir]));
    assertEnvelopeBase(badExportObj, 'check-modules', false, 1);
    assert.equal(badExportObj.diagnostic.code, 'ExportType');
    assert.equal(badExportObj.diagnostic.module, 'bad');

    // 5. Constant diagnostics
    const constOv = write('const-ov.runelle', 'program\nconst X:Int = add(2147483647,1);\nreturn X\n');
    const constOvObj = parseJsonStdout(runCli(['--format', 'json', 'check', constOv], [dir]));
    assertEnvelopeBase(constOvObj, 'check', false, 1);
    assert.equal(constOvObj.diagnostic.code, 'ConstantOverflow');
    assert.equal(constOvObj.diagnostic.line, 2);
    assert.equal(constOvObj.diagnostic.message, 'ConstantOverflow line 2');

    const constCyc = write('const-cyc.runelle', 'program\nconst A:Int = B;\nconst B:Int = A;\nreturn A\n');
    const constCycObj = parseJsonStdout(runCli(['--format', 'json', 'check', constCyc], [dir]));
    assertEnvelopeBase(constCycObj, 'check', false, 1);
    assert.equal(constCycObj.diagnostic.code, 'ConstantCycle');
    assert.equal(constCycObj.diagnostic.line, 3);

    // 6. String diagnostics
    const strEsc = write('str-esc.runelle', 'program strings\nreturn "bad\\q"\n');
    const strEscObj = parseJsonStdout(runCli(['--format', 'json', 'check', strEsc], [dir]));
    assertEnvelopeBase(strEscObj, 'check', false, 1);
    assert.equal(strEscObj.diagnostic.code, 'StringEscape');
    assert.equal(strEscObj.diagnostic.line, 2);

    const strCtrl = write('str-ctrl.runelle', 'program strings\nreturn "bad\x01"\n');
    const strCtrlObj = parseJsonStdout(runCli(['--format', 'json', 'check', strCtrl], [dir]));
    assertEnvelopeBase(strCtrlObj, 'check', false, 1);
    assert.equal(strCtrlObj.diagnostic.code, 'StringControl');
    assert.equal(strCtrlObj.diagnostic.line, 2);

    // 7. Generic & Trait diagnostics
    const genArity = write('gen-arity.runelle', 'program\nfn id<T>(x:T)->T { return x }\nreturn id<Int,Bool>(1)\n');
    const genObj = parseJsonStdout(runCli(['--format', 'json', 'check', genArity], [dir]));
    assertEnvelopeBase(genObj, 'check', false, 1);
    assert.equal(genObj.diagnostic.code, 'GenericArity');
    assert.equal(genObj.diagnostic.line, 3);

    const traitMiss = write('trait-miss.runelle', [
      'program',
      'trait Ord { fn before(Self,Self)->Bool }',
      'fn pick<T:Ord>(a:T,b:T)->T { return if Ord.before(a,b) { a } else { b } }',
      'return pick<Int>(1,2)',
    ].join('\n'));
    const traitObj = parseJsonStdout(runCli(['--format', 'json', 'check', traitMiss], [dir]));
    assertEnvelopeBase(traitObj, 'check', false, 1);
    assert.equal(traitObj.diagnostic.code, 'MissingImplementation');
    assert.equal(traitObj.diagnostic.line, 4);

    // 8. Input limit & input contract diagnostics
    const bigBin = write('big.bin', Buffer.alloc(257, 48));
    const limRes = runCli(['--format', 'json', 'run', 'scan.runelle', bigBin], [dir]);
    assert.equal(limRes.status, 1);
    const limObj = parseJsonStdout(limRes);
    assertEnvelopeBase(limObj, 'run', false, 1);
    assert.equal(limObj.diagnostic.code, 'InputLimit');

    const unexpObj = parseJsonStdout(runCli(['--format', 'json', 'run', 'sum.runelle', 'digits.txt']));
    assertEnvelopeBase(unexpObj, 'run', false, 1);
    assert.equal(unexpObj.diagnostic.code, 'UnexpectedInput');

    const missInObj = parseJsonStdout(runCli(['--format', 'json', 'run', 'scan.runelle']));
    assertEnvelopeBase(missInObj, 'run', false, 1);
    assert.equal(missInObj.diagnostic.code, 'MissingInput');

    // 9. Verify & Replay diagnostics (NoContracts, UnsupportedModules, UnsupportedJob, ContractRefuted, ContractUnknown, InvalidCertificate, InvalidEvidence)
    const noConObj = parseJsonStdout(runCli(['--format', 'json', 'verify', 'sum.runelle']));
    assertEnvelopeBase(noConObj, 'verify', false, 1);
    assert.equal(noConObj.diagnostic.code, 'NoContracts');

    const unsupModObj = parseJsonStdout(runCli(['--format', 'json', 'verify', 'examples/modules/arithmetic.runelle']));
    assertEnvelopeBase(unsupModObj, 'verify', false, 1);
    assert.equal(unsupModObj.diagnostic.code, 'UnsupportedModules');

    const unsupJobObj = parseJsonStdout(runCli(['--format', 'json', 'verify', 'example.runelle']));
    assertEnvelopeBase(unsupJobObj, 'verify', false, 1);
    assert.equal(unsupJobObj.diagnostic.code, 'UnsupportedJob');

    const refProg = write('refuted.runelle', 'program fn f(x:Int)->Int ensures true { return add(x,1) } return 0\n');
    const refRes = runCli(['--format', 'json', 'verify', refProg], [dir]);
    assert.equal(refRes.status, 1);
    const refObj = parseJsonStdout(refRes);
    assertEnvelopeBase(refObj, 'verify', false, 1);
    assert.equal(refObj.diagnostic.code, 'ContractRefuted');
    assert.equal(refObj.result[0].status, 'refuted');
    assert.deepEqual(refObj.result[0].witness, { inputs: [2147483647], stage: 'body', fault: 'Overflow' });

    const refEv = write('ref-ev.json', JSON.stringify(refObj.result));
    const repRefRes = runCli(['--format', 'json', 'replay', refProg, refEv], [dir]);
    assert.equal(repRefRes.status, 1);
    const repRefObj = parseJsonStdout(repRefRes);
    assertEnvelopeBase(repRefObj, 'replay', false, 1);
    assert.equal(repRefObj.diagnostic.code, 'ContractRefuted');
    assert.equal(repRefObj.result[0].status, 'refuted');

    const unkProg = write('unknown.runelle', 'program fn f(x:Int)->Int ensures eq(result,x) { return x } return 0\n');
    const unkRes = runCli(['--format', 'json', 'verify', unkProg], [dir]);
    assert.equal(unkRes.status, 1);
    const unkObj = parseJsonStdout(unkRes);
    assertEnvelopeBase(unkObj, 'verify', false, 1);
    assert.equal(unkObj.diagnostic.code, 'ContractUnknown');
    assert.equal(unkObj.result[0].status, 'unknown');

    const badCert = write('bad-cert.json', '[]');
    const badCertObj = parseJsonStdout(runCli(['--format', 'json', 'replay', 'contract.runelle', badCert], [dir]));
    assertEnvelopeBase(badCertObj, 'replay', false, 1);
    assert.equal(badCertObj.diagnostic.code, 'InvalidCertificate');

    const badJson = write('bad-json.json', '{broken');
    const badJsonObj = parseJsonStdout(runCli(['--format', 'json', 'replay', 'contract.runelle', badJson], [dir]));
    assertEnvelopeBase(badJsonObj, 'replay', false, 1);
    assert.equal(badJsonObj.diagnostic.code, 'InvalidEvidence');

    // 10. Usage errors under --format json
    const emptyUsage = parseJsonStdout(runCli(['--format', 'json']));
    assertEnvelopeBase(emptyUsage, null, false, 1);
    assert.equal(emptyUsage.diagnostic.code, 'Usage');

    const badCmd = parseJsonStdout(runCli(['--format', 'json', 'bogus', 'sum.runelle']));
    assertEnvelopeBase(badCmd, 'bogus', false, 1);
    assert.equal(badCmd.diagnostic.code, 'Usage');

    const badInputFlag = parseJsonStdout(runCli(['--format', 'json', 'run-modules', 'examples/statistics/digits.runelle', '--input']));
    assertEnvelopeBase(badInputFlag, 'run-modules', false, 1);
    assert.equal(badInputFlag.diagnostic.code, 'Usage');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid --format values fail cleanly with exit 1', () => {
  for (const args of [
    ['--format', 'yaml', 'check', 'example.runelle'],
    ['--format=xml', 'check', 'example.runelle'],
    ['--format', '', 'check', 'example.runelle'],
    ['check', 'example.runelle', '--format'],
    ['--format', 'json', '--format', 'text', 'check', 'example.runelle'],
    ['--format=json', '--format=json', 'check', 'example.runelle'],
  ]) {
    const res = runCli(args);
    assert.equal(res.status, 1, `expected exit 1 for ${JSON.stringify(args)}`);
    assert.equal(res.stdout, '', `expected empty stdout for ${JSON.stringify(args)}`);
    assert.match(res.stderr, /^InvalidFormat/);
  }
});

test('stdlib/math.runelle checks cleanly via cli.js check-modules and passes all boundary cases', () => {
  const dir = makeTempDir();
  try {
    const allImportsEntry = path.join(dir, 'math-check.runelle');
    fs.writeFileSync(allImportsEntry, [
      'program',
      'import math.is_valid_range',
      'import math.min_int',
      'import math.max_int',
      'import math.abs_checked',
      'import math.sign_int',
      'import math.clamp_int',
      'import math.rem_int',
      'import math.gcd_int',
      'import math.pow_checked',
      'return if is_valid_range(-10,10) { add(min_int(-1,2),add(max_int(-1,2),add(abs_checked(-3),add(sign_int(4),add(clamp_int(5,0,3),add(rem_int(7,4),add(gcd_int(12,8),pow_checked(2,3)))))))) } else { 0 }',
    ].join('\n'));

    const textCheck = runCli(['check-modules', allImportsEntry, 'stdlib/math.runelle'], [dir]);
    assert.equal(textCheck.status, 0, textCheck.stderr);
    assert.equal(textCheck.stdout, 'OK\n');

    const jsonCheck = runCli(['--format', 'json', 'check-modules', allImportsEntry, 'stdlib/math.runelle'], [dir]);
    assert.equal(jsonCheck.status, 0, jsonCheck.stderr);
    const obj = parseJsonStdout(jsonCheck);
    assertEnvelopeBase(obj, 'check-modules', true, 0);
    assert.equal(obj.result, 'OK');

    const callMath = (fn, expr) => run(`program\nimport math.${fn}\nreturn ${expr}`, undefined, [MATH_SRC]);
    const expectFault = (fn, expr, code) =>
      assert.throws(() => callMath(fn, expr), e => e.detail?.code === code, `expected ${code} for ${expr}`);

    // min_int, max_int, sign_int, is_valid_range
    assert.equal(callMath('min_int', 'min_int(0,0)'), 0);
    assert.equal(callMath('min_int', 'min_int(-2147483648,2147483647)'), -2147483648);
    assert.equal(callMath('min_int', 'min_int(9,-4)'), -4);
    assert.equal(callMath('max_int', 'max_int(0,0)'), 0);
    assert.equal(callMath('max_int', 'max_int(-2147483648,2147483647)'), 2147483647);
    assert.equal(callMath('max_int', 'max_int(-9,-4)'), -4);
    assert.equal(callMath('sign_int', 'sign_int(0)'), 0);
    assert.equal(callMath('sign_int', 'sign_int(1)'), 1);
    assert.equal(callMath('sign_int', 'sign_int(-1)'), -1);
    assert.equal(callMath('sign_int', 'sign_int(2147483647)'), 1);
    assert.equal(callMath('sign_int', 'sign_int(-2147483648)'), -1);
    assert.equal(callMath('is_valid_range', 'is_valid_range(-2147483648,2147483647)'), true);
    assert.equal(callMath('is_valid_range', 'is_valid_range(5,5)'), true);
    assert.equal(callMath('is_valid_range', 'is_valid_range(6,5)'), false);

    // abs_checked including INT_MAX and INT_MIN overflow trap
    assert.equal(callMath('abs_checked', 'abs_checked(0)'), 0);
    assert.equal(callMath('abs_checked', 'abs_checked(42)'), 42);
    assert.equal(callMath('abs_checked', 'abs_checked(-42)'), 42);
    assert.equal(callMath('abs_checked', 'abs_checked(2147483647)'), 2147483647);
    assert.equal(callMath('abs_checked', 'abs_checked(-2147483647)'), 2147483647);
    expectFault('abs_checked', 'abs_checked(-2147483648)', 'Overflow');

    // clamp_int including bounds, INT_MIN..INT_MAX, and clamp inversion trap
    assert.equal(callMath('clamp_int', 'clamp_int(5,0,10)'), 5);
    assert.equal(callMath('clamp_int', 'clamp_int(-3,0,10)'), 0);
    assert.equal(callMath('clamp_int', 'clamp_int(15,0,10)'), 10);
    assert.equal(callMath('clamp_int', 'clamp_int(7,7,7)'), 7);
    assert.equal(callMath('clamp_int', 'clamp_int(0,-2147483648,2147483647)'), 0);
    assert.equal(callMath('clamp_int', 'clamp_int(-2147483648,-2147483648,2147483647)'), -2147483648);
    assert.equal(callMath('clamp_int', 'clamp_int(2147483647,-2147483648,2147483647)'), 2147483647);
    expectFault('clamp_int', 'clamp_int(5,10,0)', 'Limit');
    expectFault('clamp_int', 'clamp_int(0,2147483647,-2147483648)', 'Limit');

    // rem_int
    assert.equal(callMath('rem_int', 'rem_int(0,7)'), 0);
    assert.equal(callMath('rem_int', 'rem_int(17,5)'), 2);
    assert.equal(callMath('rem_int', 'rem_int(-17,5)'), -2);
    assert.equal(callMath('rem_int', 'rem_int(17,-5)'), 2);
    assert.equal(callMath('rem_int', 'rem_int(-2147483648,2)'), 0);
    assert.equal(callMath('rem_int', 'rem_int(-2147483648,3)'), -2);
    expectFault('rem_int', 'rem_int(5,0)', 'Division');
    expectFault('rem_int', 'rem_int(-2147483648,-1)', 'Overflow');

    // gcd_int including Fibonacci worst-case and INT_MIN overflow
    assert.equal(callMath('gcd_int', 'gcd_int(0,0)'), 0);
    assert.equal(callMath('gcd_int', 'gcd_int(0,42)'), 42);
    assert.equal(callMath('gcd_int', 'gcd_int(-42,0)'), 42);
    assert.equal(callMath('gcd_int', 'gcd_int(48,18)'), 6);
    assert.equal(callMath('gcd_int', 'gcd_int(-48,18)'), 6);
    assert.equal(callMath('gcd_int', 'gcd_int(1836311903,1134903170)'), 1);
    assert.equal(callMath('gcd_int', 'gcd_int(1134903170,1836311903)'), 1);
    assert.equal(callMath('gcd_int', 'gcd_int(2147483647,2147483647)'), 2147483647);
    expectFault('gcd_int', 'gcd_int(-2147483648,4)', 'Overflow');
    expectFault('gcd_int', 'gcd_int(4,-2147483648)', 'Overflow');

    // pow_checked including 0, negative base, INT_MIN, O(1) overflow, and negative exp Limit
    assert.equal(callMath('pow_checked', 'pow_checked(0,0)'), 1);
    assert.equal(callMath('pow_checked', 'pow_checked(0,2147483647)'), 0);
    assert.equal(callMath('pow_checked', 'pow_checked(1,2147483647)'), 1);
    assert.equal(callMath('pow_checked', 'pow_checked(-1,2147483647)'), -1);
    assert.equal(callMath('pow_checked', 'pow_checked(-1,2147483646)'), 1);
    assert.equal(callMath('pow_checked', 'pow_checked(2,30)'), 1073741824);
    assert.equal(callMath('pow_checked', 'pow_checked(-2,31)'), -2147483648);
    assert.equal(callMath('pow_checked', 'pow_checked(-2147483648,0)'), 1);
    assert.equal(callMath('pow_checked', 'pow_checked(-2147483648,1)'), -2147483648);
    expectFault('pow_checked', 'pow_checked(2,31)', 'Overflow');
    expectFault('pow_checked', 'pow_checked(-2,32)', 'Overflow');
    expectFault('pow_checked', 'pow_checked(2,2147483647)', 'Overflow');
    expectFault('pow_checked', 'pow_checked(-2147483648,2)', 'Overflow');
    expectFault('pow_checked', 'pow_checked(3,-1)', 'Limit');
    expectFault('pow_checked', 'pow_checked(1,-2147483648)', 'Limit');

    // Fuel bounds: bounded loop succeeds, unbounded overuse hits Limit deterministically
    const withinFuel = 'program\nimport math.gcd_int\nfn step(acc:Int,i:Int)->Int { return add(acc,gcd_int(48,18)) }\nreturn repeat(10,0,step)';
    assert.equal(run(withinFuel, undefined, [MATH_SRC]), 60);
    const overFuel = 'program\nimport math.gcd_int\nfn step(acc:Int,i:Int)->Int { return add(acc,gcd_int(1836311903,1134903170)) }\nreturn repeat(20,0,step)';
    assert.throws(() => run(overFuel, undefined, [MATH_SRC]), e => e.detail?.code === 'Limit');

    // End-to-end CLI --format json runtime Overflow trap via stdlib/math.runelle
    const trapEntry = path.join(dir, 'math-trap.runelle');
    fs.writeFileSync(trapEntry, 'program\nimport math.abs_checked\nreturn abs_checked(-2147483648)\n');
    const trapRes = runCli(['--format', 'json', 'run-modules', trapEntry, 'stdlib/math.runelle'], [dir]);
    assert.equal(trapRes.status, 1);
    const trapObj = parseJsonStdout(trapRes);
    assertEnvelopeBase(trapObj, 'run-modules', false, 1);
    assert.equal(trapObj.diagnostic.code, 'Overflow');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stdlib/json.runelle checks cleanly, enforces module boundary, and validates JSON strictly', () => {
  const dir = makeTempDir();
  try {
    // Verify all exports check cleanly through cli.js check-modules
    const allJsonEntry = path.join(dir, 'json-check.runelle');
    fs.writeFileSync(allJsonEntry, [
      'program',
      'import json.is_ws',
      'import json.is_digit',
      'import json.is_digit19',
      'import json.is_hex',
      'import json.is_control',
      'import json.is_escape_char',
      'import json.is_delim',
      'import json.is_value_start',
      'import json.max_depth',
      'import json.init_state',
      'import json.is_error',
      'import json.step_byte',
      'import json.finish_state',
      'return if is_ws(32) { if is_digit(48) { if is_digit19(49) { if is_hex(102) { if is_control(0) { if is_escape_char(117) { if is_delim(44) { if is_value_start(123) { if is_error(-1) { if finish_state(step_byte(init_state(),48)) { max_depth() } else { 0 } } else { 0 } } else { 0 } } else { 0 } } else { 0 } } else { 0 } } else { 0 } } else { 0 } } else { 0 } } else { 0 }',
    ].join('\n'));
    const chk = runCli(['--format', 'json', 'check-modules', allJsonEntry, 'stdlib/json.runelle'], [dir]);
    assert.equal(chk.status, 0, chk.stdout + chk.stderr);
    assertEnvelopeBase(parseJsonStdout(chk), 'check-modules', true, 0);

    // Documented module-boundary constraint: library cannot declare input Bytes or export non-Int/Bool
    assert.throws(
      () => parse('program import bad.f return f()', ['module bad input Bytes export fn f()->Int { return 0 }']),
      e => e.detail?.code === 'Syntax',
    );
    assert.throws(
      () => parse('program import bad.f return 0', ['module bad struct B(x:Int) export fn f()->B { return B(0) }']),
      e => e.detail?.code === 'ExportType',
    );

    // Byte-class predicates
    const callJson = (fn, expr) => run(`program\nimport json.${fn}\nreturn ${expr}`, undefined, [JSON_SRC]);
    assert.equal(callJson('max_depth', 'max_depth()'), 16);
    assert.equal(callJson('init_state', 'init_state()'), 1);
    assert.equal(callJson('is_error', 'is_error(-1)'), true);
    assert.equal(callJson('is_error', 'is_error(1)'), false);

    for (const [b, exp] of [[32, true], [9, true], [10, true], [13, true], [11, false], [12, false], [0, false], [65, false]])
      assert.equal(callJson('is_ws', `is_ws(${b})`), exp);
    for (const [b, exp] of [[47, false], [48, true], [57, true], [58, false]])
      assert.equal(callJson('is_digit', `is_digit(${b})`), exp);
    for (const [b, exp] of [[48, false], [49, true], [57, true], [58, false]])
      assert.equal(callJson('is_digit19', `is_digit19(${b})`), exp);
    for (const [b, exp] of [[48, true], [57, true], [65, true], [70, true], [71, false], [97, true], [102, true], [103, false]])
      assert.equal(callJson('is_hex', `is_hex(${b})`), exp);
    for (const [b, exp] of [[-1, false], [0, true], [31, true], [32, false], [127, false]])
      assert.equal(callJson('is_control', `is_control(${b})`), exp);
    for (const [b, exp] of [[34, true], [92, true], [47, true], [98, true], [102, true], [110, true], [114, true], [116, true], [117, true], [120, false]])
      assert.equal(callJson('is_escape_char', `is_escape_char(${b})`), exp);
    for (const [b, exp] of [[32, true], [44, true], [93, true], [125, true], [58, false], [91, false]])
      assert.equal(callJson('is_delim', `is_delim(${b})`), exp);
    for (const [b, exp] of [[34, true], [45, true], [48, true], [57, true], [91, true], [123, true], [116, true], [102, true], [110, true], [43, false], [46, false]])
      assert.equal(callJson('is_value_start', `is_value_start(${b})`), exp);

    // Out-of-range bytes and forged invalid states rejected cleanly
    assert.equal(callJson('step_byte', 'step_byte(1,-1)'), -1);
    assert.equal(callJson('step_byte', 'step_byte(1,256)'), -1);
    assert.equal(callJson('step_byte', 'step_byte(0,48)'), -1);
    assert.equal(callJson('step_byte', 'step_byte(131072,48)'), -1);
    assert.equal(callJson('step_byte', 'step_byte(262144,65)'), -1);
    assert.equal(callJson('step_byte', 'step_byte(393216,34)'), -1);
    assert.equal(callJson('finish_state', 'finish_state(-1)'), false);
    assert.equal(callJson('finish_state', 'finish_state(0)'), false);
    assert.equal(callJson('finish_state', 'finish_state(1)'), false);

    // Full input Bytes integration validator
    const validate = buf => run(JSON_VALIDATOR_ENTRY, typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf, [JSON_SRC]);

    const validInputs = [
      'null',
      'true',
      'false',
      '0',
      '-0',
      '42',
      '-9876543210',
      '0.0',
      '-0.125',
      '1e0',
      '1E+10',
      '-3.14159e-2',
      '""',
      '"hello world"',
      '"esc: \\" \\\\ \\/ \\b \\f \\n \\r \\t \\u0041 \\uabcd \\uFFFF"',
      ' \t\r\n { "k" : [ 1 , true , false , null , "" , { "n" : -0.5 } ] } \n\r\t ',
      '[]',
      '{}',
      '[[]]',
      '{"a":{},"b":[]}',
      '{"k\\u0020\\n":1}',
      '['.repeat(16) + ']'.repeat(16),
      '{"a":'.repeat(16) + '0' + '}'.repeat(16),
      '"' + 'a'.repeat(254) + '"',
    ];
    for (const s of validInputs) {
      assert.equal(validate(s), true, `expected valid JSON: ${JSON.stringify(s)}`);
    }

    const invalidInputs = [
      '',
      '   \t\r\n',
      '\x0btrue',
      '\x0c1',
      '01',
      '-01',
      '00',
      '+1',
      '-',
      '.5',
      '1.',
      '1.e5',
      '1e',
      '1e+',
      '1e-',
      'tru',
      'true1',
      'true false',
      'fals',
      'nul',
      'nullx',
      '123 456',
      '{}{}',
      '[] 1',
      '"unterminated',
      '"bad\\',
      '"bad\\x"',
      '"bad\\u12"',
      '"bad\\u123G"',
      '"raw\nnewline"',
      '"raw\ttab"',
      Buffer.from([34, 0, 34]),
      Buffer.from([34, 31, 34]),
      '[,]',
      '[1,]',
      '[1 2]',
      '{,}',
      '{"a":1,}',
      '{1:2}',
      '{"a"}',
      '{"a":}',
      '[}',
      '{]',
      ']',
      '}',
      '{"a":1',
      '[1,2',
      '['.repeat(17) + ']'.repeat(17),
      '{"a":'.repeat(17) + '0' + '}'.repeat(17),
      '['.repeat(8) + '{"a":'.repeat(9) + '1' + '}'.repeat(9) + ']'.repeat(8),
    ];
    for (const s of invalidInputs) {
      assert.equal(validate(s), false, `expected invalid JSON: ${Buffer.isBuffer(s) ? s.toString('hex') : JSON.stringify(s)}`);
    }

    // Oversized input (> 256 bytes) rejected with InputLimit
    assert.throws(() => validate(Buffer.alloc(257, 32)), e => e.detail?.code === 'InputLimit');

    // End-to-end CLI run-modules --input with --format json on valid, malformed, and oversized files
    const entryFile = path.join(dir, 'json-entry.runelle');
    fs.writeFileSync(entryFile, JSON_VALIDATOR_ENTRY);
    const validFile = path.join(dir, 'valid.json');
    fs.writeFileSync(validFile, '{"ok":true,"arr":[1,-2.5e+1,"hi\\n"]}');
    const badFile = path.join(dir, 'bad.json');
    fs.writeFileSync(badFile, '{"ok":true,}');
    const hugeFile = path.join(dir, 'huge.json');
    fs.writeFileSync(hugeFile, '"' + 'x'.repeat(255) + '"');

    const okCli = runCli(['--format', 'json', 'run-modules', entryFile, '--input', validFile, 'stdlib/json.runelle'], [dir]);
    assert.equal(okCli.status, 0, okCli.stdout + okCli.stderr);
    const okObj = parseJsonStdout(okCli);
    assertEnvelopeBase(okObj, 'run-modules', true, 0);
    assert.equal(okObj.result, true);

    const badCli = runCli(['--format', 'json', 'run-modules', entryFile, '--input', badFile, 'stdlib/json.runelle'], [dir]);
    assert.equal(badCli.status, 0, badCli.stdout + badCli.stderr);
    const badObj = parseJsonStdout(badCli);
    assertEnvelopeBase(badObj, 'run-modules', true, 0);
    assert.equal(badObj.result, false);

    const hugeCli = runCli(['--format', 'json', 'run-modules', entryFile, '--input', hugeFile, 'stdlib/json.runelle'], [dir]);
    assert.equal(hugeCli.status, 1);
    const hugeObj = parseJsonStdout(hugeCli);
    assertEnvelopeBase(hugeObj, 'run-modules', false, 1);
    assert.equal(hugeObj.diagnostic.code, 'InputLimit');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
