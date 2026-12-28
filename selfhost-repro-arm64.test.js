'use strict';
// Native Darwin arm64 self-host completeness and reproducible 3-stage build test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  COMPILER_SRC,
  linkedDylibs,
  packageRawArm64,
  runReproCheck,
  runSync,
  sha256,
} = require('./bootstrap/darwin/arm64/repro-check');
const { verifyLedger } = require('./bootstrap/provenance');

assert.equal(process.platform, 'darwin', 'This test requires Darwin');
assert.equal(process.arch, 'arm64', 'This test requires native arm64');

const validCases = [
  {
    name: 'direct-root-add',
    source: 'system return add(21,21)',
    status: 42,
  },
  {
    name: 'binary-io-roundtrip',
    source: 'system art main()->Int{put(0,read()) while lt(sub(0,1),get(0)) { write(get(0)) put(0,read()) } return eq(read(),-1)}',
    input: '0080ff0d0a1a7f',
    output: '0080ff0d0a1a7f',
    status: 1,
  },
  {
    name: 'cells-boundary',
    source: 'system art main()->Int{write(get(0)) put(1048575,-42) return add(84,get(1048575))}',
    output: '00',
    status: 42,
  },
  {
    name: 'int-min-full-32bit',
    source: 'system art putw(v:Int)->Int{write(band(v,255)) write(band(shr(v,8),255)) write(band(shr(v,16),255)) write(shr(v,24)) return 0} art main()->Int{bind x=sub(-2147483647,1) putw(x) return eq(x,-2147483648)}',
    output: '00000080',
    status: 1,
  },
  {
    name: 'int-max-full-32bit',
    source: 'system art putw(v:Int)->Int{write(band(v,255)) write(band(shr(v,8),255)) write(band(shr(v,16),255)) write(shr(v,24)) return 0} art main()->Int{bind x=add(2147483646,1) putw(x) return eq(x,2147483647)}',
    output: 'ffffff7f',
    status: 1,
  },
  {
    name: 'logical-shr-low-five-bits',
    source: 'system art main()->Int{write(shr(-2147483648,24)) return shr(256,33)}',
    output: '80',
    status: 128,
  },
  {
    name: 'overflow-add-int-max',
    source: 'system art main()->Int{write(65) return add(2147483647,1)}',
    output: '41',
    status: 3,
  },
  {
    name: 'overflow-sub-int-min',
    source: 'system art main()->Int{write(65) return sub(-2147483648,1)}',
    output: '41',
    status: 3,
  },
  {
    name: 'overflow-mul-65536',
    source: 'system art main()->Int{write(65) return mul(65536,65536)}',
    output: '41',
    status: 3,
  },
  {
    name: 'overflow-mul-int-min-neg1',
    source: 'system art main()->Int{write(65) return mul(-2147483648,-1)}',
    output: '41',
    status: 3,
  },
  {
    name: 'overflow-negate-int-min',
    source: 'system art main()->Int{write(65) return sub(0,-2147483648)}',
    output: '41',
    status: 3,
  },
  {
    name: 'bounds-get-high',
    source: 'system art main()->Int{write(65) return get(1048576)}',
    output: '41',
    status: 2,
  },
  {
    name: 'bounds-get-negative',
    source: 'system art main()->Int{write(65) return get(-1)}',
    output: '41',
    status: 2,
  },
  {
    name: 'bounds-put-high',
    source: 'system art main()->Int{write(65) return put(1048576,1)}',
    output: '41',
    status: 2,
  },
  {
    name: 'bounds-write-high',
    source: 'system art main()->Int{write(65) return write(256)}',
    output: '41',
    status: 2,
  },
  {
    name: 'bounds-write-negative',
    source: 'system art main()->Int{write(65) return write(-1)}',
    output: '41',
    status: 2,
  },
  {
    name: 'abort-zero-maps-to-one',
    source: 'system art main()->Int{return abort(0)}',
    status: 1,
  },
  {
    name: 'abort-nonzero-preserves-stdout',
    source: 'system art main()->Int{write(255) return abort(37)}',
    output: 'ff',
    status: 37,
  },
  {
    name: 'call-depth-512-ok',
    source: 'system art dive(n:Int)->Int{if n {put(0,dive(sub(n,1)))} else {put(0,42)} return get(0)} return dive(511)',
    status: 42,
  },
  {
    name: 'call-depth-513-traps',
    source: 'system art dive(n:Int)->Int{if n {dive(sub(n,1))} else {} return 42} return dive(512)',
    status: 5,
  },
  {
    name: 'loop-limit-within-budget',
    source: 'system limit 2 art main()->Int{while read(){write(65)} return 42}',
    input: '010100',
    output: '4141',
    status: 42,
  },
  {
    name: 'loop-limit-exhausted',
    source: 'system limit 1 art main()->Int{while read(){write(65)} return 42}',
    input: '010100',
    output: '41',
    status: 6,
  },
  {
    name: 'params-four-nested',
    source: 'system art diff(x:Int,y:Int)->Int{return sub(x,y)} art mix(a:Int,b:Int,c:Int,d:Int)->Int{return diff(diff(a,b),diff(c,d))} return mix(60,10,12,4)',
    status: 42,
  },
  {
    name: 'locals-sixteen-and-reuse',
    source: 'system art main()->Int{bind a=1 bind b=2 bind c=3 bind d=4 bind e=5 bind f=6 bind g=7 bind h=8 bind i=9 bind j=10 bind k=11 bind l=12 bind m=13 bind n=14 bind o=15 if 1 {bind p=16 write(p)} else {bind p=0} bind q=sub(add(o,n),add(m,0)) return add(add(a,b),add(q,23))}',
    output: '10',
    status: 42,
  },
  {
    name: 'paired-form-return-and-int-bounds',
    source: 'system form Pair(lo:Int,hi:Int) art make()->Pair{return generate Pair(-2147483648,2147483647)} art putw(v:Int)->Int{write(band(v,255)) write(band(shr(v,8),255)) write(band(shr(v,16),255)) write(shr(v,24)) return 0} art emitp(p:Pair)->Int{putw(p.lo) putw(p.hi) return 42} return emitp(make())',
    output: '00000080ffffff7f',
    status: 42,
  },
  {
    name: 'classic-program-dialect',
    source: 'program fn step(x:Int)->Int{return add(x,1)} return step(41)',
    status: 42,
  },
];

const deep129 = 'system return ' + 'add(0,'.repeat(129) + '0' + ')'.repeat(129);
const invalidCases = [
  ['literal-above-int-max', 'system return 2147483648'],
  ['literal-below-int-min', 'system return -2147483649'],
  ['missing-brace', 'system art main()->Int{return write(42)'],
  ['trailing-semicolon', 'system art main()->Int{return write(42);}'],
  ['wrong-arity', 'system art id(x:Int)->Int{return x} return id(1,2)'],
  ['unknown-identifier', 'system return missing()'],
  ['five-params', 'system art f(a:Int,b:Int,c:Int,d:Int,e:Int)->Int{return a} return 0'],
  ['duplicate-param', 'system art f(x:Int,x:Int)->Int{return x} return f(1,2)'],
  ['comparison-in-int-helper', 'system art f()->Int{return eq(1,1)} return f()'],
  ['seventeen-locals', 'system art main()->Int{bind a=1 bind b=1 bind c=1 bind d=1 bind e=1 bind f=1 bind g=1 bind h=1 bind i=1 bind j=1 bind k=1 bind l=1 bind m=1 bind n=1 bind o=1 bind p=1 bind q=1 return q}'],
  ['negative-limit', 'system limit -1 return 42'],
  ['parse-depth-129', deep129],
];

let validPassed = 0;
let invalidPassed = 0;
let tamperPassed = 0;
let depChecksPassed = 0;

const { report, canonicalLedger, cleanedDir } = runReproCheck({
  onBuilt({ workDir, stage2Path, stage3Path, stage2Bin, stage3Bin, report: built }) {
    // 1. Reproducibility, Mach-O pre-link validation, and provenance ledger verification
    assert.equal(built.comparison.rawBlobEqual, true, 'stage2.bin and stage3.bin must match byte-for-byte');
    assert.equal(built.comparison.machoObjectEqual, true, 'stage2.o and stage3.o Mach-O objects must match');
    assert.equal(built.comparison.machoTextSectionEqual, true, 'stage2 and stage3 __TEXT,__text must match');
    assert.equal(built.comparison.machoBinaryEqual, true, 'stage2 and stage3 Mach-O binaries must match');
    assert.equal(built.comparison.uuidEqual, true, 'stage2 and stage3 LC_UUID must match');
    assert.equal(built.prelink.validated, true, 'Mach-O pre-link validation must succeed');
    assert.equal(built.prelink.objects.length, 5, 'Expected 5 validated Mach-O objects');
    assert.equal(built.provenance.verified, true, 'Provenance ledger must be verified');
    assert.equal(built.provenance.ledger.verification['darwin-arm64'].status, 'verified');
    assert.equal(built.provenance.ledger.verification['darwin-x86_64'].status, 'unverified');
    assert.equal(built.provenance.ledger.verification['windows-x64-msvc'].status, 'unverified');

    // 2. Zero Node/Rust runtime dependencies on stage2, stage3, and compiled output
    assert.deepEqual(built.stage2.dylibs, ['/usr/lib/libSystem.B.dylib']);
    assert.deepEqual(built.stage3.dylibs, ['/usr/lib/libSystem.B.dylib']);
    depChecksPassed += 2;

    const strippedEnv = { PATH: '/usr/bin:/bin' };
    const standaloneSrc = Buffer.from('system art main()->Int{write(42) return 7}', 'latin1');
    const standaloneRaw = runSync(stage3Path, [], {
      input: standaloneSrc,
      env: strippedEnv,
      expectedStatus: 0,
    }).stdout;
    const standaloneExe = path.join(workDir, 'standalone-minimal-path');
    packageRawArm64(standaloneRaw, standaloneExe);
    assert.deepEqual(linkedDylibs(standaloneExe), ['/usr/lib/libSystem.B.dylib']);
    const standaloneRun = runSync(standaloneExe, [], {
      env: strippedEnv,
      expectedStatus: 7,
    });
    assert.equal(standaloneRun.stdout.toString('hex'), '2a');
    depChecksPassed += 2;

    // 3. Valid conformance suite compiled by BOTH stage2 and stage3
    for (const [idx, c] of validCases.entries()) {
      const srcBuf = Buffer.from(c.source, 'latin1');
      const raw2 = runSync(stage2Path, [], { input: srcBuf, expectedStatus: 0 }).stdout;
      const raw3 = runSync(stage3Path, [], { input: srcBuf, expectedStatus: 0 }).stdout;
      assert.ok(raw2.equals(raw3), 'stage2 and stage3 diverged on case ' + c.name);
      const exe = path.join(workDir, 'valid-' + idx);
      packageRawArm64(raw3, exe);
      const execRes = runSync(exe, [], {
        input: Buffer.from(c.input || '', 'hex'),
        env: strippedEnv,
        expectedStatus: c.status & 255,
      });
      assert.equal(execRes.stdout.toString('hex'), c.output || '', 'stdout mismatch for ' + c.name);
      validPassed++;
    }

    // 4. Invalid / negative input rejection on BOTH stage2 and stage3
    for (const [name, source] of invalidCases) {
      const srcBuf = Buffer.from(source, 'latin1');
      for (const [label, compiler] of [['stage2', stage2Path], ['stage3', stage3Path]]) {
        const res = runSync(compiler, [], { input: srcBuf, expectedStatus: 2 });
        assert.equal(res.stdout.length, 0, label + ' emitted bytes for invalid case ' + name);
      }
      invalidPassed++;
    }

    // 5. Negative / tamper checks
    // 5a. Bit-flip tamper check on raw A64 blob SHA-256
    const flipped = Buffer.from(stage3Bin);
    flipped[0] ^= 0x01;
    assert.notEqual(sha256(flipped), sha256(stage2Bin), 'Tampered blob must produce a distinct SHA-256');
    tamperPassed++;

    // 5b. Compiler mutation check: change overflow abort code in check() from 3 to 4
    const compilerSource = fs.readFileSync(COMPILER_SRC, 'latin1');
    const targetNeedle = 'art check()->Int {\n  put(6,1409286279) imm()\n  put(6,1384120416) imm()';
    const mutatedNeedle = 'art check()->Int {\n  put(6,1409286279) imm()\n  put(6,1384120448) imm()';
    assert.ok(compilerSource.includes(targetNeedle), 'Expected overflow abort immediate in check()');
    const mutatedSource = Buffer.from(compilerSource.replace(targetNeedle, mutatedNeedle), 'latin1');
    const mutantRaw = runSync(stage3Path, [], { input: mutatedSource, expectedStatus: 0 }).stdout;
    assert.notEqual(sha256(mutantRaw), sha256(stage3Bin), 'Mutated compiler blob must differ from stage3');
    const mutantExe = path.join(workDir, 'mutant-compiler');
    packageRawArm64(mutantRaw, mutantExe);

    const overflowProg = Buffer.from('system art main()->Int{write(65) return add(2147483647,1)}', 'latin1');
    const mutantTargetRaw = runSync(mutantExe, [], { input: overflowProg, expectedStatus: 0 }).stdout;
    const mutantTargetExe = path.join(workDir, 'mutant-overflow');
    packageRawArm64(mutantTargetRaw, mutantTargetExe);
    const mutantRun = runSync(mutantTargetExe, [], { env: strippedEnv, expectedStatus: 4 });
    assert.equal(mutantRun.stdout.toString('hex'), '41');
    tamperPassed++;
  },
});

// 6. Verify canonical provenance ledger round-trip and temp directory cleanup after runReproCheck exits
assert.equal(verifyLedger(Buffer.from(canonicalLedger, 'utf8'), { requireCanonical: true }).ok, true);
assert.equal(fs.existsSync(cleanedDir), false, 'Temp directory was not cleaned up on exit');

// 7. Verify CLI execution, canonical --ledger-out output, and path hygiene (zero host home/workspace/temp paths in output)
const ledgerTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-repro-ledger-'));
let cliOut;
try {
  const ledgerPath = path.join(ledgerTmp, 'ledger.json');
  const cliRes = runSync(process.execPath, [
    path.join('bootstrap', 'darwin', 'arm64', 'repro-check.js'),
    '--json',
    '--ledger-out',
    ledgerPath,
  ], { expectedStatus: 0 });
  cliOut = cliRes.stdout.toString('utf8');
  const rawLedger = fs.readFileSync(ledgerPath);
  assert.equal(rawLedger.toString('utf8'), canonicalLedger, '--ledger-out must match canonical serialized ledger verbatim');
  assert.equal(verifyLedger(rawLedger, { requireCanonical: true }).ok, true);
  const provCli = runSync(process.execPath, ['cli.js', 'provenance', 'verify', ledgerPath, '--require-canonical'], {
    expectedStatus: 0,
  });
  assert.match(provCli.stdout.toString('utf8'), /^OK [0-9a-f]{64}\n$/);
} finally {
  fs.rmSync(ledgerTmp, { recursive: true, force: true });
}
assert.equal(cliOut.includes(os.homedir()), false, 'CLI output must not leak home directory path');
assert.equal(cliOut.includes(process.cwd()), false, 'CLI output must not leak workspace path');
assert.equal(cliOut.includes(os.tmpdir()), false, 'CLI output must not leak tmp directory path');
const cliJson = JSON.parse(cliOut);
assert.equal(cliJson.stage2.rawSha256, report.stage2.rawSha256);
assert.equal(cliJson.stage3.rawSha256, report.stage3.rawSha256);
assert.equal(cliJson.stage2.macho.binarySha256, report.stage2.macho.binarySha256);
assert.equal(cliJson.stage3.macho.binarySha256, report.stage3.macho.binarySha256);
assert.equal(cliJson.comparison.rawBlobEqual, true);
assert.equal(cliJson.comparison.machoObjectEqual, true);
assert.equal(cliJson.comparison.machoTextSectionEqual, true);
assert.equal(cliJson.comparison.machoBinaryEqual, true);
assert.equal(cliJson.prelink.validated, true);
assert.equal(cliJson.provenance.verified, true);
assert.equal(cliJson.provenance.ledger.verification['darwin-arm64'].status, 'verified');

console.log('Darwin arm64 self-host reproducibility checks passed:');
console.log('  stage2/stage3 raw A64 SHA256:  ', report.stage2.rawSha256);
console.log('  stage2/stage3 __text SHA256:   ', report.stage2.macho.textSha256);
console.log('  stage2/stage3 Mach-O SHA256:   ', report.stage2.macho.binarySha256);
console.log('  valid cases:', validPassed, '| invalid cases:', invalidPassed, '| tamper checks:', tamperPassed, '| dependency checks:', depChecksPassed);
