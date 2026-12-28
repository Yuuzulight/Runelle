'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  SCHEMA_VERSION,
  MAX_PAYLOAD_BYTES,
  ProvenanceError,
  sha256Hex,
  validateRelativePosixPath,
  parseStrictJson,
  canonicalizeJson,
  defaultVerification,
  hashFile,
  buildLedger,
  serializeLedger,
  verifyLedger,
  checkLedger,
} = require('./bootstrap/provenance');

function reject(code, action) {
  assert.throws(action, err => err instanceof ProvenanceError && err.code === code,
    `expected ProvenanceError(${code})`);
}

function sampleLedgerInput() {
  const compilerSrc = fs.readFileSync('bootstrap/compiler.runelle');
  const packSrc = fs.readFileSync('bootstrap/pack.runelle');
  const seedSrc = fs.readFileSync('bootstrap/seed.js');
  const fakeStage1 = Buffer.from([0xe9, 0x00, 0x00, 0x00, 0x00, 0xc3]);
  const fakeObj = Buffer.concat([Buffer.from([0x64, 0x86, 0x01, 0x00]), fakeStage1]);
  return {
    sources: [
      { path: 'bootstrap/pack.runelle', content: packSrc },
      { path: 'bootstrap/compiler.runelle', content: compilerSrc },
    ],
    stages: [
      {
        name: 'stage0-seed',
        path: 'bootstrap/seed.js',
        content: seedSrc,
        inputs: ['bootstrap/pack.runelle', 'bootstrap/compiler.runelle'],
        output: 'build/stage1.bin',
      },
      {
        name: 'stage1-pack',
        path: 'bootstrap/pack.runelle',
        content: packSrc,
        inputs: ['build/stage1.bin'],
        output: 'build/stage1.obj',
      },
    ],
    artifacts: [
      { path: 'build/stage1.obj', kind: 'coff-x64', stage: 'stage1-pack', content: fakeObj },
      { path: 'build/stage1.bin', kind: 'raw-x64', stage: 'stage0-seed', content: fakeStage1 },
    ],
    verification: defaultVerification(),
    fileMap: new Map([
      ['bootstrap/compiler.runelle', compilerSrc],
      ['bootstrap/pack.runelle', packSrc],
      ['bootstrap/seed.js', seedSrc],
      ['build/stage1.bin', fakeStage1],
      ['build/stage1.obj', fakeObj],
    ]),
  };
}

test('deterministic canonical ledger generation, round-trip and file digest verification', () => {
  const inputA = sampleLedgerInput();
  const inputB = sampleLedgerInput();
  // Reverse input arrays to verify canonical order independence.
  inputB.sources.reverse();
  inputB.artifacts.reverse();
  inputB.stages[0].inputs.reverse();

  const ledgerA = buildLedger(inputA);
  const ledgerB = buildLedger(inputB);
  const jsonA = serializeLedger(ledgerA);
  const jsonB = serializeLedger(ledgerB);

  assert.equal(jsonA, jsonB);
  assert.equal(ledgerA.schema, SCHEMA_VERSION);
  assert.equal(ledgerA.ledgerSha256, ledgerB.ledgerSha256);

  // Explicit platform verification labels.
  assert.equal(ledgerA.verification['darwin-arm64'].status, 'verified');
  assert.equal(ledgerA.verification['darwin-x86_64'].status, 'unverified');
  assert.equal(ledgerA.verification['windows-x64-msvc'].status, 'unverified');

  // Verify raw UTF-8 Buffer with canonical check and in-memory file binding.
  const res = verifyLedger(Buffer.from(jsonA, 'utf8'), {
    requireCanonical: true,
    files: inputA.fileMap,
  });
  assert.equal(res.ok, true);
  assert.equal(res.ledgerSha256, ledgerA.ledgerSha256);
  assert.equal(Object.getPrototypeOf(res.ledger), null);
  assert.ok(Object.isFrozen(res.ledger));

  // Verify sorted keys in canonical output.
  assert.deepEqual(Object.keys(JSON.parse(jsonA)), [
    'artifacts', 'ledgerSha256', 'schema', 'sources', 'stages', 'verification',
  ]);
  assert.deepEqual(ledgerA.sources.map(s => s.path), [
    'bootstrap/compiler.runelle',
    'bootstrap/pack.runelle',
  ]);
  assert.deepEqual(ledgerA.artifacts.map(a => a.path), [
    'build/stage1.bin',
    'build/stage1.obj',
  ]);
});

test('on-disk hashFile and rootDir verification detect file tampering and symlink escapes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-prov-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-out-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'out'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src/a.runelle'), 'program return 1\n');
    fs.writeFileSync(path.join(tmp, 'src/tool.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(tmp, 'out/a.bin'), Buffer.from([1, 2, 3, 4]));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(tmp, 'src/escape.txt'));

    const srcInfo = hashFile(tmp, 'src/a.runelle');
    const stageInfo = hashFile(tmp, 'src/tool.js');
    const outInfo = hashFile(tmp, 'out/a.bin');

    const ledger = buildLedger({
      sources: [srcInfo],
      stages: [{ ...stageInfo, name: 'compile', inputs: ['src/a.runelle'], output: 'out/a.bin' }],
      artifacts: [{ ...outInfo, kind: 'raw-x64', stage: 'compile' }],
    });
    const raw = Buffer.from(serializeLedger(ledger), 'utf8');
    assert.equal(verifyLedger(raw, { rootDir: tmp, requireCanonical: true }).ok, true);

    // Symlink escape outside rootDir fails closed.
    reject('InvalidPath', () => hashFile(tmp, 'src/escape.txt'));

    // Modify artifact on disk -> FileDigestMismatch.
    fs.writeFileSync(path.join(tmp, 'out/a.bin'), Buffer.from([1, 2, 3, 5]));
    reject('FileDigestMismatch', () => verifyLedger(raw, { rootDir: tmp }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('relative POSIX path validation rejects absolute, traversal, Windows, and control paths', () => {
  for (const good of ['a.js', 'bootstrap/compiler.runelle', 'dir/sub-1/file_2.obj']) {
    assert.equal(validateRelativePosixPath(good), good);
  }
  const badPaths = [
    '',
    ' ',
    ' a.js',
    'a.js ',
    '/etc/passwd',
    '/tmp/out.obj',
    '~/file.js',
    '../secret.js',
    'a/../b.js',
    './a.js',
    'a/./b.js',
    'a//b.js',
    'a/b/',
    'a\\b.js',
    'C:\\build\\out.obj',
    'C:/build/out.obj',
    'a\0b.js',
    'a\nb.js',
    'x'.repeat(257),
  ];
  for (const bad of badPaths) {
    reject('InvalidPath', () => validateRelativePosixPath(bad));
  }
});

test('tamper detection rejects modified digests, status flips, missing/extra fields, and forged hashes', () => {
  const input = sampleLedgerInput();
  const ledger = buildLedger(input);
  const canonical = serializeLedger(ledger);

  // 1. Tamper artifact SHA-256 without recomputing ledgerSha256 -> DigestMismatch.
  const modDigest = JSON.parse(canonical);
  modDigest.artifacts[0].sha256 = '0'.repeat(64);
  reject('DigestMismatch', () => verifyLedger(JSON.stringify(modDigest)));

  // 2. Flip windows-x64-msvc verification status from unverified to verified -> DigestMismatch.
  const flipStatus = JSON.parse(canonical);
  flipStatus.verification['windows-x64-msvc'].status = 'verified';
  reject('DigestMismatch', () => verifyLedger(JSON.stringify(flipStatus)));

  // 3. Invalid status value (even with recomputed ledgerSha256) -> InvalidStatus.
  const badStatus = JSON.parse(canonical);
  badStatus.verification['windows-x64-msvc'].status = 'passed';
  const badStatusCore = { ...badStatus };
  delete badStatusCore.ledgerSha256;
  badStatus.ledgerSha256 = sha256Hex(canonicalizeJson(badStatusCore));
  reject('InvalidStatus', () => verifyLedger(JSON.stringify(badStatus)));

  // 4. Missing required top-level field -> MissingField.
  const missingTop = JSON.parse(canonical);
  delete missingTop.verification;
  reject('MissingField', () => verifyLedger(JSON.stringify(missingTop)));

  // 5. Missing required target key -> MissingField.
  const missingTarget = JSON.parse(canonical);
  delete missingTarget.verification['darwin-x86_64'];
  reject('MissingField', () => verifyLedger(JSON.stringify(missingTarget)));

  // 6. Extra unchecked top-level field (e.g. timestamp) even with recomputed hash -> ExtraField.
  const extraTop = JSON.parse(canonical);
  extraTop.timestamp = '2026-12-28T00:00:00Z';
  const extraTopCore = { ...extraTop };
  delete extraTopCore.ledgerSha256;
  extraTop.ledgerSha256 = sha256Hex(canonicalizeJson(extraTopCore));
  reject('ExtraField', () => verifyLedger(JSON.stringify(extraTop)));

  // 7. Extra unchecked nested field inside artifact -> ExtraField.
  const extraNested = JSON.parse(canonical);
  extraNested.artifacts[0].hostPath = '/private/tmp/a.obj';
  reject('ExtraField', () => verifyLedger(JSON.stringify(extraNested)));

  // 8. Non-relative path injected with recomputed hash -> InvalidPath.
  const badPath = JSON.parse(canonical);
  badPath.sources[0].path = '../compiler.runelle';
  const badPathCore = { ...badPath };
  delete badPathCore.ledgerSha256;
  badPath.ledgerSha256 = sha256Hex(canonicalizeJson(badPathCore));
  reject('InvalidPath', () => verifyLedger(JSON.stringify(badPath)));

  // 9. Broken stage cross-reference -> StageReference.
  const badStageRef = JSON.parse(canonical);
  badStageRef.artifacts[0].stage = 'nonexistent-stage';
  reject('StageReference', () => verifyLedger(JSON.stringify(badStageRef)));

  // 10. Non-canonical formatting rejected when requireCanonical: true.
  const pretty = JSON.stringify(JSON.parse(canonical), null, 2);
  assert.equal(verifyLedger(pretty).ok, true);
  reject('NonCanonicalJson', () => verifyLedger(pretty, { requireCanonical: true }));

  // 11. In-memory file mismatch detected even when ledgerSha256 is valid.
  const tamperedFiles = new Map(input.fileMap);
  tamperedFiles.set('build/stage1.bin', Buffer.from([0x00]));
  reject('FileDigestMismatch', () => verifyLedger(canonical, { files: tamperedFiles }));
});

test('strict RFC 8259 JSON, recursive duplicate keys, invalid UTF-8 and oversized payload rejection', () => {
  // Top-level duplicate key.
  reject('DuplicateKey', () => parseStrictJson('{"a":1,"a":2}'));
  // Deeply nested duplicate key inside array/object.
  reject('DuplicateKey', () => parseStrictJson('{"outer":[{"inner":{"x":1,"y":2,"x":3}}]}'));
  // Escaped duplicate key (\u0061 == "a").
  reject('DuplicateKey', () => parseStrictJson('{"a":1,"\\u0061":2}'));
  // Real ledger with injected duplicate key.
  const valid = serializeLedger(buildLedger(sampleLedgerInput()));
  const dupLedger = valid.replace('"schema":"runelle.provenance.v1"', '"schema":"runelle.provenance.v1","schema":"runelle.provenance.v1"');
  reject('DuplicateKey', () => verifyLedger(dupLedger));

  // Malformed JSON cases.
  for (const bad of [
    '{a:1}',
    '{"a":1,}',
    '[1,]',
    '{"a":01}',
    '{"a":+1}',
    '{"a":.5}',
    '{"a":1.}',
    '{"a":NaN}',
    '{"a":"unterminated',
    '{"a":"\n"}',
    '{"a":1} trailing',
    '{"a":"\\x41"}',
  ]) {
    reject('MalformedJson', () => parseStrictJson(bad));
  }

  // Invalid UTF-8 sequences, BOM, lone surrogates.
  reject('EmptyPayload', () => verifyLedger(Buffer.alloc(0)));
  reject('InvalidUtf8', () => verifyLedger(Buffer.from([0xff, 0xfe, 0x00])));
  reject('InvalidUtf8', () => verifyLedger(Buffer.from([0xc3, 0x28])));
  reject('InvalidUtf8', () => verifyLedger(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(valid, 'utf8')])));
  reject('InvalidUtf8', () => parseStrictJson('{"s":"\\uD800"}'));
  reject('InvalidUtf8', () => parseStrictJson('{"s":"\\uDC00"}'));
  reject('InvalidUtf8', () => parseStrictJson('{"s":"\\uD800\\u0041"}'));
  // Valid surrogate pair parses cleanly.
  assert.equal(parseStrictJson('{"s":"\\uD83D\\uDE00"}').value.s, '\uD83D\uDE00');

  // Excessive nesting depth.
  reject('JsonDepth', () => parseStrictJson('['.repeat(33) + ']'.repeat(33)));

  // Oversized payload: both custom cap and hard default 1 MiB cap.
  reject('OversizedPayload', () => verifyLedger(Buffer.from(valid, 'utf8'), { maxBytes: 16 }));
  const over1MiB = Buffer.alloc(MAX_PAYLOAD_BYTES + 1, 0x20);
  reject('OversizedPayload', () => verifyLedger(over1MiB));

  // checkLedger non-throwing wrapper returns structured error code.
  const badCheck = checkLedger(Buffer.from([0xff]));
  assert.equal(badCheck.ok, false);
  assert.equal(badCheck.code, 'InvalidUtf8');
});
