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

  // Explicit platform verification labels default to unverified unless evidence is supplied.
  assert.equal(ledgerA.verification['darwin-arm64'].status, 'unverified');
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

test('rejects missing stage inputs, mismatched outputs, and tampered buffers with fake digest properties', () => {
  const input = sampleLedgerInput();
  const ledger = buildLedger(input);
  const canonical = serializeLedger(ledger);

  function rehash(obj) {
    const core = { ...obj };
    delete core.ledgerSha256;
    obj.ledgerSha256 = sha256Hex(canonicalizeJson(core));
    return JSON.stringify(obj);
  }

  // 1. Missing stage input (undeclared source or stage output).
  const missingStageInput = JSON.parse(canonical);
  missingStageInput.stages[0].inputs = ['bootstrap/compiler.runelle', 'bootstrap/nonexistent.runelle'];
  reject('StageReference', () => verifyLedger(rehash(missingStageInput)));

  // 2. Forward/cyclic stage input referencing a later stage's output.
  const forwardStageInput = JSON.parse(canonical);
  forwardStageInput.stages[0].inputs = ['bootstrap/compiler.runelle', 'build/stage1.obj'];
  reject('StageReference', () => verifyLedger(rehash(forwardStageInput)));

  // 3. Mismatched artifact output path vs stage.output.
  const mismatchedOutput = JSON.parse(canonical);
  mismatchedOutput.stages[1].output = 'build/other.obj';
  reject('StageReference', () => verifyLedger(rehash(mismatchedOutput)));

  // 4. Stage output missing from artifacts entirely.
  const missingArtifact = JSON.parse(canonical);
  missingArtifact.artifacts = [missingArtifact.artifacts[0]];
  reject('StageReference', () => verifyLedger(rehash(missingArtifact)));

  // 5. Stage output colliding with a declared source path.
  const sourceCollision = JSON.parse(canonical);
  sourceCollision.stages[1].output = 'bootstrap/pack.runelle';
  reject('StageReference', () => verifyLedger(rehash(sourceCollision)));

  // 6. Tampered Buffer carrying fake .sha256 and .bytes properties must ALWAYS hash actual bytes.
  const stage1Entry = ledger.artifacts.find(a => a.path === 'build/stage1.bin');
  const forgedBuf = Buffer.from([0xff, 0xee, 0xdd]);
  forgedBuf.sha256 = stage1Entry.sha256;
  forgedBuf.bytes = stage1Entry.bytes;
  const forgedMap = new Map(input.fileMap);
  forgedMap.set('build/stage1.bin', forgedBuf);
  reject('FileDigestMismatch', () => verifyLedger(canonical, { files: forgedMap }));

  // Same check for a raw Uint8Array with fake .sha256/.bytes properties.
  const forgedU8 = new Uint8Array([0xaa, 0xbb]);
  forgedU8.sha256 = stage1Entry.sha256;
  forgedU8.bytes = stage1Entry.bytes;
  const forgedObj = Object.fromEntries(input.fileMap);
  forgedObj['build/stage1.bin'] = forgedU8;
  reject('FileDigestMismatch', () => verifyLedger(canonical, { files: forgedObj }));
});

test('rejects fractional/unsafe byte counts and returns structured fail-closed errors on malformed bindings', () => {
  const input = sampleLedgerInput();
  const ledger = buildLedger(input);
  const canonical = serializeLedger(ledger);
  const stage1Entry = ledger.artifacts.find(a => a.path === 'build/stage1.bin');

  // 1. Fractional JSON numbers (including .0, .5, scientific notation, -0, unsafe integers) fail closed.
  const target = `"bytes":${stage1Entry.bytes}`;
  assert.ok(canonical.includes(target));
  for (const badNum of [`${stage1Entry.bytes}.0`, `${stage1Entry.bytes}.5`, '6e0', '-0', '9007199254740993']) {
    const mutated = canonical.replace(target, `"bytes":${badNum}`);
    const res = checkLedger(mutated);
    assert.equal(res.ok, false, `expected failure for bytes=${badNum}`);
    assert.equal(res.code, 'InvalidSchema');
  }

  // 2. buildLedger rejects fractional byte counts directly.
  reject('InvalidSchema', () => buildLedger({
    sources: [{ path: 'src/a.js', sha256: 'a'.repeat(64), bytes: 4.5 }],
    stages: [{ name: 's0', path: 'src/a.js', sha256: 'a'.repeat(64), bytes: 4, inputs: ['src/a.js'], output: 'out/b.bin' }],
    artifacts: [{ path: 'out/b.bin', kind: 'raw-x64', stage: 's0', sha256: 'b'.repeat(64), bytes: 4 }],
  }));

  // 3. Malformed file bindings return structured errors instead of throwing raw RangeError/ENOENT.
  const malformedBindings = [
    { sha256: 'not-valid-hex', bytes: stage1Entry.bytes },
    { sha256: 'abcd', bytes: stage1Entry.bytes },
    { sha256: stage1Entry.sha256, bytes: 6.5 },
    { sha256: stage1Entry.sha256, bytes: -1 },
    { sha256: stage1Entry.sha256, bytes: Number.MAX_SAFE_INTEGER + 1 },
    12345,
    null,
    ['not', 'a', 'buffer'],
    new Uint16Array([1, 2]),
  ];
  for (const bad of malformedBindings) {
    const badFiles = new Map(input.fileMap);
    badFiles.set('build/stage1.bin', bad);
    const res = checkLedger(canonical, { files: badFiles });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'FileDigestMismatch');
  }

  // Throwing getter on files object fails closed cleanly.
  const hostileFiles = Object.fromEntries(input.fileMap);
  Object.defineProperty(hostileFiles, 'build/stage1.bin', {
    enumerable: true,
    get() { throw new Error('getter explosion'); },
  });
  const hostileRes = checkLedger(canonical, { files: hostileFiles });
  assert.equal(hostileRes.ok, false);
  assert.equal(hostileRes.code, 'FileDigestMismatch');

  // Throwing buffer getter on Buffer and Uint8Array byte bindings fails closed with FileDigestMismatch,
  // including when the getter throws a forged ProvenanceError.
  for (const makeView of [
    () => Buffer.from(input.fileMap.get('build/stage1.bin')),
    () => new Uint8Array(input.fileMap.get('build/stage1.bin')),
  ]) {
    for (const makeErr of [
      () => new Error('buffer getter explosion'),
      () => new ProvenanceError('InvalidPath', 'forged error'),
    ]) {
      const throwingBufferView = makeView();
      Object.defineProperty(throwingBufferView, 'buffer', {
        get() { throw makeErr(); },
      });
      const throwingBufFiles = new Map(input.fileMap);
      throwingBufFiles.set('build/stage1.bin', throwingBufferView);
      const throwingBufRes = checkLedger(canonical, { files: throwingBufFiles });
      assert.equal(throwingBufRes.ok, false);
      assert.equal(throwingBufRes.code, 'FileDigestMismatch');
    }

    for (const makeErr of [
      () => new Error('byteLength getter explosion'),
      () => new ProvenanceError('InvalidPath', 'forged error'),
    ]) {
      const throwingLenView = makeView();
      Object.defineProperty(throwingLenView, 'byteLength', {
        get() { throw makeErr(); },
      });
      const throwingLenFiles = new Map(input.fileMap);
      throwingLenFiles.set('build/stage1.bin', throwingLenView);
      const throwingLenRes = checkLedger(canonical, { files: throwingLenFiles });
      assert.equal(throwingLenRes.ok, false);
      assert.equal(throwingLenRes.code, 'FileDigestMismatch');
    }
  }

  // Invalid options.files container returns structured InvalidSchema.
  for (const badContainer of [null, 42, 'bad', [], Buffer.from('x')]) {
    const res = checkLedger(canonical, { files: badContainer });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'InvalidSchema');
  }

  // Nonexistent rootDir and missing files on disk return structured errors, never raw ENOENT.
  const missingDirRes = checkLedger(canonical, {
    rootDir: path.join(os.tmpdir(), 'runelle-prov-does-not-exist-999999'),
  });
  assert.equal(missingDirRes.ok, false);
  assert.equal(missingDirRes.code, 'InvalidPath');

  const emptyTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-prov-empty-'));
  try {
    const missingFileRes = checkLedger(canonical, { rootDir: emptyTmp });
    assert.equal(missingFileRes.ok, false);
    assert.equal(missingFileRes.code, 'FileDigestMismatch');
  } finally {
    fs.rmSync(emptyTmp, { recursive: true, force: true });
  }
});

test('regression RC-P1: defaults darwin-arm64 to unverified and rejects self-producing stages', () => {
  // 1. Omitting verification leaves all targets unverified (never auto-claims darwin-arm64 verified).
  const unverifiedLedger = buildLedger({
    sources: [{ path: 'src/in.runelle', content: 'program return 1' }],
    stages: [{ name: 'cc', path: 'tools/cc.js', content: 'tool', inputs: ['src/in.runelle'], output: 'out/a.bin' }],
    artifacts: [{ path: 'out/a.bin', kind: 'raw-a64', stage: 'cc', content: 'bin' }],
  });
  assert.equal(unverifiedLedger.verification['darwin-arm64'].status, 'unverified');
  assert.equal(unverifiedLedger.verification['darwin-x86_64'].status, 'unverified');
  assert.equal(unverifiedLedger.verification['windows-x64-msvc'].status, 'unverified');

  // Explicit verification evidence can mark darwin-arm64 verified while other targets remain unverified.
  const verifiedLedger = buildLedger({
    sources: [{ path: 'src/in.runelle', content: 'program return 1' }],
    stages: [{ name: 'cc', path: 'tools/cc.js', content: 'tool', inputs: ['src/in.runelle'], output: 'out/a.bin' }],
    artifacts: [{ path: 'out/a.bin', kind: 'raw-a64', stage: 'cc', content: 'bin' }],
    verification: {
      'darwin-arm64': { status: 'verified', scope: 'darwin-arm64-selfhost-and-prelink' },
      'darwin-x86_64': { status: 'unverified', scope: 'cross-arch-native-execution' },
      'windows-x64-msvc': { status: 'unverified', scope: 'native-link-and-runtime-execution' },
    },
  });
  assert.equal(verifiedLedger.verification['darwin-arm64'].status, 'verified');
  assert.equal(verifiedLedger.verification['darwin-x86_64'].status, 'unverified');
  assert.equal(verifiedLedger.verification['windows-x64-msvc'].status, 'unverified');

  // 2. Reject any stage whose path equals its own output (both buildLedger and verifyLedger).
  reject('StageReference', () => buildLedger({
    sources: [{ path: 'src', content: 'x' }],
    stages: [{ name: 'cc', path: 'out', content: 'z', inputs: ['src'], output: 'out' }],
    artifacts: [{ path: 'out', kind: 'exe', stage: 'cc', content: 'z' }],
  }));

  const forgedCore = {
    artifacts: [{ bytes: 1, kind: 'exe', path: 'out', sha256: sha256Hex('z'), stage: 'cc' }],
    schema: SCHEMA_VERSION,
    sources: [{ bytes: 1, path: 'src', sha256: sha256Hex('x') }],
    stages: [{ bytes: 1, inputs: ['src'], name: 'cc', output: 'out', path: 'out', sha256: sha256Hex('z') }],
    verification: defaultVerification(),
  };
  const forgedLedger = { ...forgedCore, ledgerSha256: sha256Hex(canonicalizeJson(forgedCore)) };
  reject('StageReference', () => verifyLedger(JSON.stringify(forgedLedger), { files: { src: 'x', out: 'z' } }));

  // 3. Reject a later stage outputting a path already used as an earlier stage executable.
  reject('StageReference', () => buildLedger({
    sources: [{ path: 'src', content: 'x' }],
    stages: [
      { name: 's0', path: 'bin/cc', content: 'z', inputs: ['src'], output: 'out/a' },
      { name: 's1', path: 'tools/gen', content: 'g', inputs: ['out/a'], output: 'bin/cc' },
    ],
    artifacts: [
      { path: 'bin/cc', kind: 'exe', stage: 's1', content: 'z' },
      { path: 'out/a', kind: 'raw', stage: 's0', content: 'a' },
    ],
  }));
});
