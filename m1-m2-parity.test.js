'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getEventListeners } = require('node:events');
const { createRunner } = require('./runelle');
const { check, Fault } = require('./runelle/check');
const { verify } = require('./runelle/verify');
const { replayReport } = require('./runelle/replay');
const { emitRust } = require('./compiler/aot');
const { emitPure } = require('./compiler/pure');
const { cases: scalarCases, invalid: scalarInvalid } = require('./compiler/scalar-cases');

const root = __dirname;
const readFixture = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const exampleSource = readFixture('example.runelle');
const compareSource = readFixture('compiler/compare.runelle');
const parallelSource = readFixture('compiler/parallel.runelle');
const readsSource = readFixture('compiler/reads.runelle');
const terminalSource = readFixture('compiler/terminal.runelle');
const contractSource = readFixture('contract.runelle');

const validHost = {
  authorize: () => true,
  note: { read: () => 'ok' },
  page: { backend: 'Folio', snapshot: () => 'page' },
  compareDouble: (a, b) => ({ text: a + ':' + b, tokens: 1 }),
  completion: () => true,
};

const knownFaults = new Set([
  'Source', 'Syntax', 'Unit', 'Grant', 'Type', 'OWN02', 'Duplicate', 'Conflict',
  'Reserved', 'Limit', 'Denied', 'Deadline', 'Cancelled', 'Missing', 'Protocol',
  'Engine', 'Unavailable',
]);

function assertSanitizedError(error, expectedCode, forbidden = []) {
  assert.ok(error && typeof error === 'object');
  assert.equal(error.code, expectedCode);
  assert.ok(knownFaults.has(error.code), 'unknown fault code: ' + error.code);
  assert.equal('stack' in error, false);
  assert.equal('message' in error, false);
  assert.equal('cause' in error, false);
  const serialized = JSON.stringify(error);
  for (const leak of [root, os.homedir(), os.tmpdir(), ...forbidden]) {
    assert.equal(serialized.includes(leak), false, 'leaked host detail in error');
  }
}

async function assertCleanReuse(runner, source = exampleSource, expected = 'ok') {
  const reuse = await runner.run(source);
  await reuse.drained;
  assert.equal(reuse.error, undefined);
  assert.equal(reuse.value, expected);
  assert.equal(reuse.stats.charged, 0);
}

test('M1 grants and policy boundary assertions (busy=0, unknown=0, remaining=0)', async () => {
  let authorizeCalls = 0;
  let unknownCount = 0;
  const staticRunner = createRunner({
    ...validHost,
    authorize() {
      authorizeCalls++;
      return true;
    },
  });

  // Unknown grant, duplicate grant param name, duplicate operation, and function/grant collision.
  const duplicateParam = exampleSource.replace(
    'input: Host.Read<Text>',
    'input: Host.Read<Text>, input: Host.Read<Snapshot>',
  );
  const duplicateOp = exampleSource.replace(
    'input: Host.Read<Text>',
    'input: Host.Read<Text>, extra: Host.Read<Text>',
  );
  const fnCollision = 'fn input(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x }\n' + exampleSource;
  for (const [program, code] of [
    [exampleSource.replace('Host.Read<Text>', 'Host.Write<Text>'), 'Grant'],
    [exampleSource.replace('Host.Read<Text>', 'Host.Read<UnknownTarget>'), 'Grant'],
    [duplicateParam, 'Grant'],
    [duplicateOp, 'Grant'],
    [fnCollision, 'Grant'],
  ]) {
    const out = await staticRunner.run(program);
    if (!knownFaults.has(out.error?.code)) unknownCount++;
    assertSanitizedError(out.error, code);
  }
  assert.equal(authorizeCalls, 0);
  assert.equal(unknownCount, 0);

  // Non-boolean truthy authorize values must fail closed.
  for (const truthy of [1, 'true', {}, []]) {
    let adapterCalls = 0;
    const runner = createRunner({
      authorize: () => truthy,
      note: { read() { adapterCalls++; return 'bad'; } },
    });
    const out = await runner.run(exampleSource);
    await out.drained;
    assertSanitizedError(out.error, 'Denied');
    assert.equal(adapterCalls, 0);
    assert.deepEqual(out.stats, { calls: 0, peak: 0, charged: 0 });
  }

  // Missing or non-function adapter methods fail closed with zero remaining charges.
  for (const broken of [
    { note: {} },
    { note: null },
    { note: { read: 'not-a-fn' } },
  ]) {
    const runner = createRunner({ authorize: () => true, ...broken });
    const out = await runner.run(exampleSource);
    await out.drained;
    assertSanitizedError(out.error, 'Denied');
    assert.deepEqual(out.stats, { calls: 0, peak: 0, charged: 0 });
  }

  // Throwing authorize sanitizes stack/path leaks and releases runner lease.
  let shouldThrow = true;
  const secretPath = path.join(root, 'private-policy-secret.js');
  const throwingAuth = createRunner({
    ...validHost,
    authorize() {
      if (shouldThrow) throw new Error('policy boom at ' + secretPath);
      return true;
    },
  });
  const authOut = await throwingAuth.run(exampleSource);
  await authOut.drained;
  assertSanitizedError(authOut.error, 'Engine', ['policy boom', secretPath]);
  assert.equal(authOut.stats.charged, 0);
  shouldThrow = false;
  await assertCleanReuse(throwingAuth);

  // Legacy grant aliases: Folio attestation check + sanitized throwing backend getter.
  const legacyCompare = compareSource
    .replace('Host.Read<Snapshot>', 'Arcana.Read<Folio,Fixture>')
    .replace('Host.Read<Text>', 'Elysia.Read<OneSummary>')
    .replace('Host.Transform<Compare>', 'Aether.Local<Compare>')
    .replace('Host.Notify<Completion>', 'Sylphira.Cue<Completion>');
  let backendMode = 'wrong';
  let snapshotCalls = 0;
  const legacyRunner = createRunner({
    ...validHost,
    page: {
      get backend() {
        if (backendMode === 'throw') throw new Error('backend leak ' + secretPath);
        return backendMode === 'folio' ? 'Folio' : 'Other';
      },
      snapshot() {
        snapshotCalls++;
        return 'page';
      },
    },
  });
  const wrongBackend = await legacyRunner.run(legacyCompare);
  await wrongBackend.drained;
  assertSanitizedError(wrongBackend.error, 'Denied');
  assert.equal(snapshotCalls, 0);
  assert.equal(wrongBackend.stats.charged, 0);

  backendMode = 'throw';
  const brokenBackend = await legacyRunner.run(legacyCompare);
  await brokenBackend.drained;
  assertSanitizedError(brokenBackend.error, 'Engine', ['backend leak', secretPath]);
  assert.equal(snapshotCalls, 0);
  assert.equal(brokenBackend.stats.charged, 0);

  backendMode = 'folio';
  await assertCleanReuse(legacyRunner, legacyCompare, 'page:ok');
  assert.equal(snapshotCalls, 1);
});

test('M1 quota, unit, UTF-8, and adapter protocol boundaries', async () => {
  // Invalid runner limits throw TypeError naming the invalid key.
  for (const key of ['live', 'calls', 'tokens', 'elapsed']) {
    for (const bad of [-1, NaN, Infinity, -Infinity, 1.5, '10', Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => createRunner({ ...validHost, limits: { [key]: bad } }), {
        name: 'TypeError',
        message: key,
      });
    }
  }

  // Zero host limits enforce exact boundaries; tokens=0 allows 0-token jobs.
  const zeroTokensRunner = createRunner({ ...validHost, limits: { tokens: 0 } });
  await assertCleanReuse(zeroTokensRunner, exampleSource, 'ok');
  const blockedTokens = await zeroTokensRunner.run(compareSource);
  assertSanitizedError(blockedTokens.error, 'Limit');

  for (const [limits, code] of [
    [{ live: 0 }, 'Limit'],
    [{ calls: 0 }, 'Limit'],
    [{ elapsed: 0 }, 'Deadline'],
  ]) {
    const out = await createRunner({ ...validHost, limits }).run(exampleSource);
    await out.drained;
    assertSanitizedError(out.error, code);
    if (out.stats) assert.equal(out.stats.charged, 0);
  }

  // Non-string sources and exact 8192/8193 source length cap.
  const runner = createRunner(validHost);
  for (const nonString of [null, undefined, 42, {}]) {
    const out = await runner.run(nonString);
    assertSanitizedError(out.error, 'Source');
  }
  const exact8192 = exampleSource.padEnd(8192, ' ');
  assert.equal(exact8192.length, 8192);
  await assertCleanReuse(runner, exact8192, 'ok');
  assertSanitizedError((await runner.run(exact8192 + ' ')).error, 'Source');

  // Unit & cap boundaries.
  for (const [from, to, code] of [
    ['64B', '0B', 'Limit'],
    ['64B', '1GB', 'Unit'],
    ['2s', '0ms', 'Limit'],
    ['2s', '1m', 'Unit'],
  ]) {
    assertSanitizedError((await runner.run(exampleSource.replaceAll(from, to))).error, code);
  }
  const maxLiveOk = exampleSource.replaceAll('64B', '2097152B');
  await assertCleanReuse(runner, maxLiveOk, 'ok');
  assertSanitizedError((await runner.run(exampleSource.replaceAll('64B', '2097153B'))).error, 'Limit');

  // Exact 4-byte UTF-8 boundary with emoji.
  const emoji = '\u{1F642}';
  assert.equal(Buffer.byteLength(emoji, 'utf8'), 4);
  const emojiRunner = createRunner({ ...validHost, note: { read: () => emoji } });
  const tooSmall = await emojiRunner.run(exampleSource.replaceAll('64B', '3B'));
  await tooSmall.drained;
  assertSanitizedError(tooSmall.error, 'Limit');
  assert.deepEqual(tooSmall.stats, { calls: 1, peak: 3, charged: 0 });
  const exactFit = await emojiRunner.run(exampleSource.replaceAll('64B', '4B'));
  await exactFit.drained;
  assert.equal(exactFit.value, emoji);
  assert.deepEqual(exactFit.stats, { calls: 1, peak: 4, charged: 0 });

  // Adapter protocol validation for read, compareDouble, and completion.
  for (const [override, src, code] of [
    [{ note: { read: () => null } }, exampleSource, 'Missing'],
    [{ note: { read: () => 42 } }, exampleSource, 'Protocol'],
    [{ compareDouble: () => ({ text: 'ok', tokens: -1 }) }, compareSource, 'Protocol'],
    [{ compareDouble: () => ({ text: 'ok', tokens: NaN }) }, compareSource, 'Protocol'],
    [{ compareDouble: () => ({ text: 'ok', tokens: 1.5 }) }, compareSource, 'Protocol'],
    [{ compareDouble: () => ({ text: 'ok', tokens: Infinity }) }, compareSource, 'Protocol'],
    [{ compareDouble: () => ({ text: 'ok' }) }, compareSource, 'Protocol'],
    [{ compareDouble: () => ({ text: 123, tokens: 1 }) }, compareSource, 'Protocol'],
    [{ compareDouble: () => ({ text: 'ok', tokens: 129 }) }, compareSource, 'Limit'],
    [{ completion: () => false }, compareSource, 'Protocol'],
    [{ completion: () => 1 }, compareSource, 'Protocol'],
    [{ completion: () => undefined }, compareSource, 'Protocol'],
  ]) {
    const out = await createRunner({ ...validHost, ...override }).run(src);
    await out.drained;
    assertSanitizedError(out.error, code);
    assert.equal(out.stats.charged, 0);
  }
});

test('M1 pre-aborted signal, non-finite clocks, sanitized faults, and cleanup', async () => {
  // Pre-aborted signal before run: zero calls, zero listeners, busy=0, remaining=0.
  let reads = 0;
  const preAbortRunner = createRunner({
    ...validHost,
    note: { read() { reads++; return 'ok'; } },
  });
  const preAborted = new AbortController();
  preAborted.abort();
  const cancelled = await preAbortRunner.run(exampleSource, { signal: preAborted.signal });
  await cancelled.drained;
  assertSanitizedError(cancelled.error, 'Cancelled');
  assert.equal(reads, 0);
  assert.equal(cancelled.stats.charged, 0);
  assert.equal(getEventListeners(preAborted.signal, 'abort').length, 0);
  await assertCleanReuse(preAbortRunner);
  assert.equal(reads, 1);

  // Non-finite clock values across setup and mid-dispatch ticks roll back cleanly.
  for (const badClock of [NaN, Infinity, -Infinity, '0', undefined]) {
    for (const badTick of [1, 2, 3, 4]) {
      let ticks = 0;
      const controller = new AbortController();
      const clockRunner = createRunner({
        ...validHost,
        now: () => (++ticks === badTick ? badClock : 0),
      });
      const out = await clockRunner.run(exampleSource, { signal: controller.signal });
      await out.drained;
      assertSanitizedError(out.error, 'Engine');
      if (out.stats) assert.equal(out.stats.charged, 0);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
      await assertCleanReuse(clockRunner);
    }
  }

  // Raw adapter errors (sync, async, and parallel) never leak messages, stacks, or host paths.
  const secretMarker = path.join(root, 'secret-adapter-stack.js:99');
  for (const [src, override] of [
    [exampleSource, { note: { read() { throw new Error('sync secret ' + secretMarker); } } }],
    [exampleSource, { note: { read: () => Promise.reject(new Error('async secret ' + secretMarker)) } }],
    [parallelSource, {
      page: { snapshot: () => Promise.reject(new Error('parallel secret ' + secretMarker)) },
      note: { read: () => Promise.resolve('ok') },
    }],
  ]) {
    let failNow = true;
    const runner = createRunner({
      ...validHost,
      ...(failNow ? override : {}),
    });
    const out = await runner.run(src);
    await out.drained;
    assertSanitizedError(out.error, 'Engine', ['secret', secretMarker]);
    assert.equal(out.stats.charged, 0);
  }

  // Safe Fault codes propagate; non-allowlisted Fault codes sanitize to Engine.
  for (const safeCode of ['Denied', 'Missing', 'Limit', 'Protocol', 'Unavailable']) {
    const out = await createRunner({
      ...validHost,
      note: { read() { throw new Fault(safeCode); } },
    }).run(exampleSource);
    await out.drained;
    assertSanitizedError(out.error, safeCode);
    assert.equal(out.stats.charged, 0);
  }
  for (const unsafeCode of ['CustomSecret', 'Cancelled', 'Source']) {
    const out = await createRunner({
      ...validHost,
      note: { read() { throw new Fault(unsafeCode); } },
    }).run(exampleSource);
    await out.drained;
    assertSanitizedError(out.error, 'Engine', [unsafeCode]);
    assert.equal(out.stats.charged, 0);
  }
});

test('M1 CLI check/run stdin, file fixtures, and error sanitization', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-m1-cli-'));
  const realDir = fs.realpathSync(dir);
  function runCli(args, { input = '', permission = false } = {}) {
    const nodeArgs = permission
      ? ['--permission', '--allow-fs-read=.', 'cli.js', ...args]
      : ['cli.js', ...args];
    const res = spawnSync(process.execPath, nodeArgs, {
      cwd: root,
      input,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    if (res.error) throw res.error;
    return res;
  }
  function assertCleanStderr(stderr) {
    assert.equal(/\n\s+at\s+/.test(stderr), false, 'raw stack trace leaked: ' + stderr);
    for (const hostPath of [root, dir, realDir, os.homedir()]) {
      assert.equal(stderr.includes(hostPath), false, 'host path leaked: ' + stderr);
    }
  }

  try {
    // Valid file & stdin-piped invocations (exit 0).
    for (const [args, stdin, expectedOut] of [
      [['check', 'example.runelle'], '', 'OK\n'],
      [['run', 'example.runelle'], '', 'Hello, Runelle!\n'],
      [['check', 'example.runelle'], 'piped stdin must not alter file check\n', 'OK\n'],
      [['run', 'example.runelle'], 'piped stdin must not alter file run\n', 'Hello, Runelle!\n'],
      [['inspect', 'example.runelle'], '', 'OK\n'],
      [['invoke', 'example.runelle'], '', 'Hello, Runelle!\n'],
      [['check', 'compiler/compare.runelle'], '', 'OK\n'],
      [['check', 'compiler/parallel.runelle'], '', 'OK\n'],
      [['check', 'sum.runelle'], '', 'OK\n'],
      [['run', 'sum.runelle'], '', '10\n'],
    ]) {
      const res = runCli(args, { input: stdin, permission: true });
      assert.equal(res.status, 0, args.join(' ') + ': ' + res.stderr);
      assert.equal(res.stdout, expectedOut);
      assert.equal(res.stderr, '');
    }

    // Temp file fixtures: valid, static failures, runtime denial, oversized, invalid UTF-8, bad JSON.
    const validFile = path.join(dir, 'valid.runelle');
    fs.writeFileSync(validFile, exampleSource);
    const badTypeFile = path.join(dir, 'bad-type.runelle');
    fs.writeFileSync(badTypeFile, exampleSource.replace('move greeting', 'move unknown'));
    const own02File = path.join(dir, 'own02.runelle');
    fs.writeFileSync(own02File, exampleSource.replace('return', 'drop greeting return'));
    const oversizedFile = path.join(dir, 'oversized.runelle');
    fs.writeFileSync(oversizedFile, ' '.repeat(32769));
    const invalidUtf8File = path.join(dir, 'invalid-utf8.runelle');
    fs.writeFileSync(invalidUtf8File, Buffer.from([0x6a, 0x6f, 0x62, 0xc3, 0x28]));
    const badJsonFile = path.join(dir, 'bad.json');
    fs.writeFileSync(badJsonFile, '{not-json');
    const missingFile = path.join(dir, 'does-not-exist.runelle');

    const okTemp = runCli(['run', validFile]);
    assert.equal(okTemp.status, 0);
    assert.equal(okTemp.stdout, 'Hello, Runelle!\n');
    assert.equal(okTemp.stderr, '');

    const errorCases = [
      [['check', badTypeFile], '', false, 'Type\n'],
      [['run', badTypeFile], '', false, 'Type\n'],
      [['check', own02File], '', false, 'OWN02\n'],
      [['run', 'compiler/compare.runelle'], '', true, 'Denied\n'],
      [['run', 'compiler/parallel.runelle'], '', true, 'Denied\n'],
      [['check', oversizedFile], '', false, 'Source\n'],
      [['check', invalidUtf8File], '', false, 'InvalidUtf8\n'],
      [['check', dir], '', false, 'File\n'],
      [['check', missingFile], '', false, 'ENOENT\n'],
      [['check', validFile], '', true, 'ERR_ACCESS_DENIED\n'],
      [['badmode', 'example.runelle'], '', true, /^Usage: /],
      [[], '', true, /^Usage: /],
      [['replay', 'contract.runelle', badJsonFile], '', false, /^Expected /],
    ];
    if (process.platform !== 'win32' && fs.existsSync('/dev/stdin')) {
      errorCases.push([['run', '/dev/stdin'], exampleSource, false, 'File\n']);
    }

    for (const [args, input, permission, expectedErr] of errorCases) {
      const res = runCli(args, { input, permission });
      assert.equal(res.status, 1, args.join(' '));
      assert.equal(res.stdout, '');
      assertCleanStderr(res.stderr);
      if (typeof expectedErr === 'string') assert.equal(res.stderr, expectedErr);
      else assert.match(res.stderr, expectedErr);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M2 deterministic codegen invariants and contract replay (unknown=0)', () => {
  // Deterministic Rust emission across LF, CRLF, whitespace, and art/bind aliases.
  for (const [name, source] of [
    ['example', exampleSource],
    ['compare', compareSource],
    ['parallel', parallelSource],
    ['reads', readsSource],
    ['terminal', terminalSource],
  ]) {
    const emitted = emitRust(source);
    assert.equal(emitRust(source), emitted, name + ' repeat emit');
    assert.equal(emitRust(source.replace(/\r?\n/g, '\r\n')), emitted, name + ' CRLF');
    assert.equal(emitRust(source.replaceAll('fn ', 'art ').replaceAll('let ', 'bind ')), emitted, name + ' aliases');
    assert.ok(emitted.startsWith('#![no_std]\n#![forbid(unsafe_code)]\n'), name + ' no_std/forbid unsafe');
    for (const hostPath of [root, os.homedir(), os.tmpdir()]) {
      assert.equal(emitted.includes(hostPath), false, name + ' host path leak');
    }
  }

  // Deterministic scalar Rust emission across all 27 cases + 8 invalid rejections.
  assert.equal(scalarCases.length, 27);
  for (const [text] of scalarCases) {
    const src = text.startsWith('program') ? text : 'program ' + text;
    const emitted = emitPure(src);
    assert.equal(emitPure(src), emitted);
    assert.ok(emitted.includes('pub extern "C" fn execute()->i64'));
  }
  for (const [bad, code] of scalarInvalid) {
    assert.throws(() => emitPure('program ' + bad), e => e.detail?.code === code && e.detail.line === 1);
  }

  // Contract proof + replay: zero unknown entries.
  const report = verify(contractSource);
  assert.ok(report.length > 0);
  const replayed = replayReport(contractSource, report);
  assert.equal(replayed.filter(item => item.status === 'unknown').length, 0);
  assert.equal(replayed.every(item => item.status === 'proved'), true);
  assert.throws(() => replayReport(contractSource, [{ ...report[0], tree: 'safe' }]), /InvalidCertificate/);
});

test('regression RC-P0: Linux/cross-platform test discovery, serial CI config, and release docs hygiene', () => {
  const { discoverTestFiles } = require('./tools/verify-m1-m2-parity');
  const { createHash } = require('node:crypto');

  // 1. Platform-scoped test discovery excludes selfhost-repro-arm64.test.js off Darwin arm64.
  for (const host of [
    { platform: 'linux', arch: 'x64' },
    { platform: 'win32', arch: 'x64' },
    { platform: 'darwin', arch: 'x64' },
  ]) {
    const files = discoverTestFiles(root, host);
    assert.ok(files.length > 30, `expected full test list for ${host.platform}/${host.arch}`);
    assert.equal(files.includes('selfhost-repro-arm64.test.js'), false,
      `selfhost-repro-arm64.test.js must be excluded on ${host.platform}/${host.arch}`);
  }
  const arm64Files = discoverTestFiles(root, { platform: 'darwin', arch: 'arm64' });
  assert.equal(arm64Files.includes('selfhost-repro-arm64.test.js'), true);

  // 2. Every node --test invocation in .github/workflows/ci.yml uses --test-concurrency=1.
  const ciYml = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  const nodeTestLines = ciYml.split(/\r?\n/).filter(line => /\bnode\s+--test\b/.test(line));
  assert.ok(nodeTestLines.length >= 4, 'expected node --test across all 4 CI jobs');
  for (const line of nodeTestLines) {
    assert.match(line, /--test-concurrency=1/, `CI line missing --test-concurrency=1: ${line}`);
  }

  // 3. Release hygiene across shipped docs and macOS SHA256SUMS.
  const macReadme = fs.readFileSync(path.join(root, 'tools/macos/README.md'), 'utf8');
  assert.match(macReadme, /^## Native Mac verification$/m);
  assert.equal(/^## Verification for /m.test(macReadme), false);
  const rootReadme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.equal(/node-[a-z]+\/runelle/i.test(rootReadme), false);
  assert.equal(/node-[a-z]+\/test/i.test(rootReadme), false);
  const migrationDoc = fs.readFileSync(path.join(root, 'MIGRATION_AND_VERSIONING.md'), 'utf8');
  assert.equal(/^- \[ \]/m.test(migrationDoc), false);
  for (const docName of ['SPEC_1_0.md', 'COMPATIBILITY_1_0.md', 'MIGRATION_AND_VERSIONING.md']) {
    const text = fs.readFileSync(path.join(root, docName), 'utf8');
    assert.equal(/\bdraft\b/i.test(text), false, `${docName} must not contain stale Draft status`);
  }

  const sumsRaw = fs.readFileSync(path.join(root, 'tools/macos/SHA256SUMS'), 'utf8').trim();
  const entries = sumsRaw.split(/\r?\n/).map(line => {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert.ok(m, `malformed SHA256SUMS line: ${line}`);
    return { sha: m[1], rel: m[2] };
  });
  const rels = new Set(entries.map(e => e.rel));
  assert.equal(rels.has('bootstrap/darwin/arm64/compiler.runelle'), true);
  assert.equal(rels.has('bootstrap/darwin/arm64/repro-check.js'), true);
  for (const { sha, rel } of entries) {
    const actual = createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
    assert.equal(actual, sha, `SHA256SUMS mismatch for ${rel}`);
  }

  // 4. Root .gitattributes enforces LF line endings for Windows checkout compatibility.
  const gitattrs = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8');
  for (const pattern of [
    '*.runelle text eol=lf',
    '*.js text eol=lf',
    '*.json text eol=lf',
    '*.md text eol=lf',
    '*.sh text eol=lf',
    '*.yml text eol=lf',
    'tools/macos/SHA256SUMS text eol=lf',
    'bootstrap/darwin/.gitattributes text eol=lf',
  ]) {
    assert.equal(gitattrs.includes(pattern), true, `.gitattributes missing rule: ${pattern}`);
  }
});
