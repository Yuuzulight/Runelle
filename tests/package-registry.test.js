'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const REGISTRY_DIR = path.join(REPO_ROOT, 'tools', 'registry');
const SERVER_JS = path.join(REGISTRY_DIR, 'registry-server.js');
const CLI_JS = path.join(REGISTRY_DIR, 'registry-cli.js');
const DOC_MD = path.join(REPO_ROOT, 'docs', 'PACKAGE_REGISTRY.md');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE4_CLI_SH = path.join(STAGE4_DIR, 'runelle-stage4.sh');
const STAGE4_BUILD_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const PKG_SRC_PATH = path.join(STAGE4_DIR, 'runelle-pkg.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const {
  createRegistryServer,
  createBundle,
  extractBundle,
  renameWithRetrySync,
  sha256Hex,
  BUNDLE_FORMAT,
} = require(SERVER_JS);

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const HAS_SH = process.platform !== 'win32';

function normLf(s) {
  return s.replace(/\r\n/g, '\n');
}

function runCmdAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: 20000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve({ status: err ? err.code : 0, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runCli(args, opts = {}) {
  return runCmdAsync(process.execPath, [CLI_JS, ...args], opts);
}

function rawHttp(port, method, rawPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    if (body !== null) reqHeaders['Content-Length'] = Buffer.byteLength(body);
    const req = http.request(
      { host: '127.0.0.1', port, method, path: rawPath, headers: reqHeaders },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }));
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function startServer(dataDir, opts = {}) {
  const server = createRegistryServer({ dataDir, ...opts });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    port: addr.port,
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

function writeSamplePkg(dir, name, version, libBody) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'runelle.pkg'),
    `name = ${name}\nversion = ${version}\nlib src/lib.runelle\n`
  );
  fs.writeFileSync(path.join(dir, 'src', 'lib.runelle'), libBody);
}

test('registry guardrails and Windows-safe atomic rename retry', () => {
  const forbiddenRe = [
    /\/home\/[A-Za-z0-9_.-]+\//,
    new RegExp(['runelle', 'worktrees/'].join('-')),
  ];
  for (const f of [SERVER_JS, CLI_JS, DOC_MD, STAGE4_CLI_SH, __filename]) {
    assert.equal(fs.existsSync(f), true, `Missing deliverable: ${f}`);
    const content = normLf(fs.readFileSync(f, 'utf8'));
    for (const re of forbiddenRe) {
      assert.equal(re.test(content), false, `${f} contains forbidden path matching ${re}`);
    }
  }

  // Unit-test retry on transient Windows lock codes (EPERM, EACCES, EBUSY)
  const codes = ['EPERM', 'EACCES', 'EBUSY'];
  let calls = 0;
  let sleeps = 0;
  renameWithRetrySync('tmp', 'dst', {
    maxRetries: 5,
    baseDelayMs: 1,
    sleepFn: () => { sleeps++; },
    renameFn: () => {
      const idx = calls++;
      if (idx < codes.length) {
        const err = new Error('busy');
        err.code = codes[idx];
        throw err;
      }
    },
  });
  assert.equal(calls, 4);
  assert.equal(sleeps, 3);

  // Non-retryable error throws immediately
  assert.throws(() => {
    renameWithRetrySync('tmp', 'dst', {
      renameFn: () => {
        const err = new Error('missing');
        err.code = 'ENOENT';
        throw err;
      },
    });
  }, /missing/);
});

test('full registry lifecycle: keygen, signed publish, search, fetch, immutability, tamper, bad sig, yank, path traversal', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-reg-test-'));
  const srv = await startServer(path.join(tmp, 'data'));
  const strictSrv = await startServer(path.join(tmp, 'data-strict'), { requireSignature: true });

  try {
    // 1. Health & empty index
    const health = await rawHttp(srv.port, 'GET', '/v1/health');
    assert.equal(health.statusCode, 200);
    const hJson = JSON.parse(health.body.toString('utf8'));
    assert.equal(hJson.ok, true);
    assert.equal(hJson.packages, 0);

    const idx0 = await rawHttp(srv.port, 'GET', '/v1/index');
    assert.equal(idx0.statusCode, 200);
    assert.deepEqual(JSON.parse(idx0.body.toString('utf8')).packages, []);

    // 2. Keygen (primary + rogue keypair)
    const keysDir = path.join(tmp, 'keys');
    const kg1 = await runCli(['keygen', '--out', keysDir, '--name', 'author']);
    assert.equal(kg1.status, 0, kg1.stderr);
    const k1 = JSON.parse(kg1.stdout);
    assert.match(k1.keyId, /^[0-9a-f]{16}$/);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(k1.privateKeyPath).mode & 0o777;
      assert.equal(mode, 0o600, 'private key must be mode 0600 on POSIX');
    }

    const kg2 = await runCli(['keygen', '--out', keysDir, '--name', 'rogue']);
    assert.equal(kg2.status, 0, kg2.stderr);
    const k2 = JSON.parse(kg2.stdout);

    // 3. Deterministic canonical bundle + signed publish v1.0.0 & v1.1.0
    const pkgDir1 = path.join(tmp, 'math_lib_1');
    writeSamplePkg(pkgDir1, 'math_lib', '1.0.0', 'module math_lib\nexport fn triple(x: Int) -> Int { return x * 3 }\n');
    const bA = createBundle(pkgDir1);
    const bB = createBundle(pkgDir1);
    assert.equal(bA.sha256, bB.sha256, 'bundle creation must be deterministic');

    const pub1 = await runCli([
      'publish',
      '--registry', srv.url,
      '--dir', pkgDir1,
      '--key', k1.privateKeyPath,
      '--pub', k1.publicKeyPath,
      '--description', 'Checked integer math helpers',
      '--keywords', 'math,i32',
    ]);
    assert.equal(pub1.status, 0, pub1.stderr);
    const pub1Res = JSON.parse(pub1.stdout);
    assert.equal(pub1Res.signed, true);
    assert.equal(pub1Res.keyId, k1.keyId);
    assert.equal(pub1Res.sha256, bA.sha256);

    const pkgDir2 = path.join(tmp, 'math_lib_2');
    writeSamplePkg(pkgDir2, 'math_lib', '1.1.0', 'module math_lib\nexport fn triple(x: Int) -> Int { return x + x + x }\n');
    const pub2 = await runCli([
      'publish', '--registry', srv.url, '--dir', pkgDir2, '--key', k1.privateKeyPath,
    ]);
    assert.equal(pub2.status, 0, pub2.stderr);

    // 4. Search & package metadata
    const srch = await runCli(['search', '--registry', srv.url, '--query', 'MATH']);
    assert.equal(srch.status, 0, srch.stderr);
    const srchJson = JSON.parse(srch.stdout);
    assert.equal(srchJson.results.length, 1);
    assert.equal(srchJson.results[0].name, 'math_lib');
    assert.equal(srchJson.results[0].latest, '1.1.0');

    // 5. Fetch & integrity + Ed25519 verification
    const fetchedDir = path.join(tmp, 'fetched_1_0_0');
    const f1 = await runCli([
      'fetch',
      '--registry', srv.url,
      '--name', 'math_lib',
      '--version', '1.0.0',
      '--pub', k1.publicKeyPath,
      '--expected-sha256', bA.sha256,
      '--out', fetchedDir,
    ]);
    assert.equal(f1.status, 0, f1.stderr);
    assert.equal(
      normLf(fs.readFileSync(path.join(fetchedDir, 'src', 'lib.runelle'), 'utf8')),
      normLf(fs.readFileSync(path.join(pkgDir1, 'src', 'lib.runelle'), 'utf8'))
    );

    // Verify wrong public key is rejected on fetch
    const fBadKey = await runCli([
      'fetch',
      '--registry', srv.url,
      '--name', 'math_lib',
      '--version', '1.0.0',
      '--pub', k2.publicKeyPath,
      '--out', path.join(tmp, 'fetched_bad_key'),
    ]);
    assert.notEqual(fBadKey.status, 0, 'fetch must reject wrong --pub key');

    // 6. Verify CLI helper (`verify --dir`)
    const verDir = await runCli(['verify', '--dir', pkgDir1]);
    assert.equal(verDir.status, 0, verDir.stderr);
    assert.equal(JSON.parse(verDir.stdout).sha256, bA.sha256);

    // 7. Immutable 409 conflict on duplicate version
    const dup = await runCli([
      'publish', '--registry', srv.url, '--dir', pkgDir1, '--key', k1.privateKeyPath,
    ]);
    assert.notEqual(dup.status, 0);
    assert.match(dup.stderr, /409/);

    // 8. Tampered archive / SHA-256 mismatch rejection on PUT
    const pkgDirTamper = path.join(tmp, 'tamper_pkg');
    writeSamplePkg(pkgDirTamper, 'tamper_pkg', '0.1.0', 'module tamper_pkg\n');
    const bT = createBundle(pkgDirTamper);
    const badShaPut = await rawHttp(srv.port, 'PUT', '/v1/packages/tamper_pkg/0.1.0', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archive: bT.canonicalJson, sha256: '0'.repeat(64) }),
    });
    assert.equal(badShaPut.statusCode, 400);
    assert.match(badShaPut.body.toString('utf8'), /sha256_mismatch/);

    // Tampered file hash inside bundle
    const corruptBundle = JSON.parse(bT.canonicalJson);
    corruptBundle.files[0].contentBase64 = Buffer.from('corrupted', 'utf8').toString('base64');
    const corruptStr = JSON.stringify(corruptBundle);
    const badFileHashPut = await rawHttp(srv.port, 'PUT', '/v1/packages/tamper_pkg/0.1.0', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archive: corruptStr, sha256: sha256Hex(Buffer.from(corruptStr, 'utf8')) }),
    });
    assert.equal(badFileHashPut.statusCode, 400);
    assert.match(badFileHashPut.body.toString('utf8'), /invalid_bundle/);

    // 9. Bad Ed25519 signature, wrong owner key, and unsigned on strict server
    const priv1 = crypto.createPrivateKey(fs.readFileSync(k1.privateKeyPath, 'utf8'));
    const pub1Der = crypto.createPublicKey(priv1).export({ format: 'der', type: 'spki' }).toString('base64');
    const badSig = crypto.sign(null, Buffer.from('different bytes', 'utf8'), priv1).toString('base64');
    const badSigPut = await rawHttp(srv.port, 'PUT', '/v1/packages/tamper_pkg/0.1.0', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        archive: bT.canonicalJson,
        sha256: bT.sha256,
        signature: badSig,
        publicKey: pub1Der,
      }),
    });
    assert.equal(badSigPut.statusCode, 403);
    assert.match(badSigPut.body.toString('utf8'), /invalid_signature/);

    // Wrong owner key on existing signed package math_lib@1.2.0
    const pkgDir3 = path.join(tmp, 'math_lib_3');
    writeSamplePkg(pkgDir3, 'math_lib', '1.2.0', 'module math_lib\nexport fn triple(x: Int) -> Int { return 0 }\n');
    const roguePub = await runCli([
      'publish', '--registry', srv.url, '--dir', pkgDir3, '--key', k2.privateKeyPath,
    ]);
    assert.notEqual(roguePub.status, 0);
    assert.match(roguePub.stderr, /403/);

    // Unsigned publish rejected on requireSignature server (401)
    const unsignedStrict = await rawHttp(strictSrv.port, 'PUT', '/v1/packages/tamper_pkg/0.1.0', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archive: bT.canonicalJson, sha256: bT.sha256 }),
    });
    assert.equal(unsignedStrict.statusCode, 401);

    // 10. Yank behavior (auth enforcement, latest skips yanked, default fetch refuses, --allow-yanked succeeds, still 409 immutable)
    const unsignedYankOwned = await rawHttp(srv.port, 'POST', '/v1/packages/math_lib/1.1.0/yank', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'unauthorized' }),
    });
    assert.equal(unsignedYankOwned.statusCode, 403, 'unsigned yank of signed owner-pinned package must return 403');
    assert.match(unsignedYankOwned.body.toString('utf8'), /owner_key_required/);

    const unsignedUnyankOwned = await rawHttp(srv.port, 'POST', '/v1/packages/math_lib/1.1.0/yank', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unyank: true }),
    });
    assert.equal(unsignedUnyankOwned.statusCode, 403, 'unsigned unyank of signed owner-pinned package must return 403');

    const trustedSrv = await startServer(path.join(tmp, 'data-trusted'), {
      trustedKeys: [fs.readFileSync(k1.publicKeyPath, 'utf8')],
    });
    try {
      const pubTrusted = await runCli([
        'publish', '--registry', trustedSrv.url, '--dir', pkgDir1, '--key', k1.privateKeyPath,
      ]);
      assert.equal(pubTrusted.status, 0, pubTrusted.stderr);
      const unsignedTrustedYank = await rawHttp(trustedSrv.port, 'POST', '/v1/packages/math_lib/1.0.0/yank', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'missing sig' }),
      });
      assert.equal(unsignedTrustedYank.statusCode, 401, 'unsigned yank on --trusted-key server must return 401');
      assert.match(unsignedTrustedYank.body.toString('utf8'), /signature_required/);
      const rogueTrustedYank = await runCli([
        'yank', '--registry', trustedSrv.url, '--name', 'math_lib', '--version', '1.0.0', '--key', k2.privateKeyPath,
      ]);
      assert.notEqual(rogueTrustedYank.status, 0, 'rogue-key yank on --trusted-key server must fail');
      assert.match(rogueTrustedYank.stderr, /403/);
      const okTrustedYank = await runCli([
        'yank', '--registry', trustedSrv.url, '--name', 'math_lib', '--version', '1.0.0', '--key', k1.privateKeyPath,
      ]);
      assert.equal(okTrustedYank.status, 0, okTrustedYank.stderr);
    } finally {
      await trustedSrv.close();
    }

    const yankRes = await runCli([
      'yank', '--registry', srv.url, '--name', 'math_lib', '--version', '1.1.0',
      '--key', k1.privateKeyPath, '--reason', 'regression',
    ]);
    assert.equal(yankRes.status, 0, yankRes.stderr);
    assert.equal(JSON.parse(yankRes.stdout).latest, '1.0.0');

    const fYankedRefused = await runCli([
      'fetch', '--registry', srv.url, '--name', 'math_lib', '--version', '1.1.0',
      '--out', path.join(tmp, 'yanked_refused'),
    ]);
    assert.notEqual(fYankedRefused.status, 0);
    assert.match(fYankedRefused.stderr, /yanked/i);

    const fYankedAllowed = await runCli([
      'fetch', '--registry', srv.url, '--name', 'math_lib', '--version', '1.1.0',
      '--allow-yanked', '--out', path.join(tmp, 'yanked_ok'),
    ]);
    assert.equal(fYankedAllowed.status, 0, fYankedAllowed.stderr);

    const dupYanked = await runCli([
      'publish', '--registry', srv.url, '--dir', pkgDir2, '--key', k1.privateKeyPath,
    ]);
    assert.notEqual(dupYanked.status, 0);
    assert.match(dupYanked.stderr, /409/);

    // 11. Path-traversal, invalid semver/package-name, and prototype-chain lookup rejections
    const badGets = [
      '/v1/packages/../secret',
      '/v1/packages/%2e%2e/secret',
      '/v1/packages/foo%2fbar',
      '/v1/packages/foo\\bar',
      '/v1/packages/bad.name/1.0.0/archive',
      '/v1/packages/valid_name/not-semver/archive',
    ];
    for (const p of badGets) {
      const r = await rawHttp(srv.port, 'GET', p);
      assert.equal(r.statusCode, 400, `Expected 400 for unsafe GET path ${p}, got ${r.statusCode}`);
    }
    for (const p of ['/v1/packages/bad.name/1.0.0', '/v1/packages/valid_name/not-semver']) {
      const r = await rawHttp(srv.port, 'PUT', p, {
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(r.statusCode, 400, `Expected 400 for invalid PUT path ${p}, got ${r.statusCode}`);
    }

    // Prototype-chain package names must not resolve or crash with 500
    for (const protoName of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
      const rPkg = await rawHttp(srv.port, 'GET', `/v1/packages/${protoName}`);
      assert.equal(rPkg.statusCode, 404, `Expected 404 for GET /v1/packages/${protoName}, got ${rPkg.statusCode}`);
      const rArch = await rawHttp(srv.port, 'GET', `/v1/packages/${protoName}/1.0.0/archive`);
      assert.equal(rArch.statusCode, 404, `Expected 404 for GET archive ${protoName}, got ${rArch.statusCode}`);
      const rYank = await rawHttp(srv.port, 'POST', `/v1/packages/${protoName}/1.0.0/yank`, {
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(rYank.statusCode, 404, `Expected 404 for POST yank ${protoName}, got ${rYank.statusCode}`);
    }
    const rProto = await rawHttp(srv.port, 'GET', '/v1/packages/__proto__');
    assert.equal(rProto.statusCode, 400, 'leading-underscore __proto__ must be rejected with 400');
    const ctorDir = path.join(tmp, 'ctor_pkg');
    writeSamplePkg(ctorDir, 'constructor', '1.0.0', 'module ctor_mod\n');
    const bCtor = createBundle(ctorDir);
    const ctorPut = await rawHttp(srv.port, 'PUT', '/v1/packages/constructor/1.0.0', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archive: bCtor.canonicalJson, sha256: bCtor.sha256 }),
    });
    assert.equal(ctorPut.statusCode, 201, `PUT constructor/1.0.0 must succeed cleanly without 500, got ${ctorPut.statusCode}: ${ctorPut.body.toString()}`);
    const ctorDup = await rawHttp(srv.port, 'PUT', '/v1/packages/constructor/1.0.0', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archive: bCtor.canonicalJson, sha256: bCtor.sha256 }),
    });
    assert.equal(ctorDup.statusCode, 409, 'duplicate constructor/1.0.0 must return 409');
    const ctorGet = await rawHttp(srv.port, 'GET', '/v1/packages/constructor');
    assert.equal(ctorGet.statusCode, 200);
    assert.equal(JSON.parse(ctorGet.body.toString('utf8')).name, 'constructor');

    // Malicious bundle containing ../escape.runelle rejected on both server and extractBundle
    const evilContent = Buffer.from('evil', 'utf8');
    const evilBundle = JSON.stringify({
      format: BUNDLE_FORMAT,
      name: 'evil_pkg',
      version: '0.1.0',
      files: [
        { path: '../escape.runelle', sha256: sha256Hex(evilContent), contentBase64: evilContent.toString('base64') },
        { path: 'runelle.pkg', sha256: sha256Hex(evilContent), contentBase64: evilContent.toString('base64') },
      ],
    });
    assert.throws(() => extractBundle(Buffer.from(evilBundle, 'utf8'), path.join(tmp, 'evil_out')), /unsafe path/);
    const evilPut = await rawHttp(srv.port, 'PUT', '/v1/packages/evil_pkg/0.1.0', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archive: evilBundle, sha256: sha256Hex(Buffer.from(evilBundle, 'utf8')) }),
    });
    assert.equal(evilPut.statusCode, 400);

    // 12. runelle-stage4.sh delegates search/fetch cleanly
    if (HAS_SH) {
      const shSrch = await runCmdAsync('/bin/sh', [STAGE4_CLI_SH, 'search', '--registry', srv.url, '--query', 'math']);
      assert.equal(shSrch.status, 0, shSrch.stderr);
      assert.equal(JSON.parse(shSrch.stdout).results[0].name, 'math_lib');
    }
  } finally {
    await srv.close();
    await strictSrv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fetched registry dependency compiles & runs natively via zero-Node Stage-4 toolchain (Linux x64)', { skip: !IS_LINUX_X64 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-reg-s4-'));
  const srv = await startServer(path.join(tmp, 'reg-data'));
  try {
    const cleanEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmp };
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    const poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    // Bootstrap rc4_3 + runelle-pkg natively
    const seedDir = path.join(tmp, 'rc3-seed');
    fs.mkdirSync(seedDir);
    fs.writeFileSync(
      path.join(seedDir, 'entry.S'),
      fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm')
    );
    fs.writeFileSync(path.join(seedDir, 'runtime.c'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c')));
    const entryObj = path.join(seedDir, 'entry.o');
    const runtimeObj = path.join(seedDir, 'runtime.o');
    const rt4Obj = path.join(seedDir, 'runtime-stage4.o');
    execFileSync('cc', [
      '-c', 'entry.S', '-D__exit=_exit',
      ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
      '-o', entryObj,
    ], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
    execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj], { cwd: seedDir, env: cleanEnv, timeout: 15000 });

    const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
    const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
    const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
    fs.writeFileSync(path.join(seedDir, 'seed.js'), fs.readFileSync(path.join(BOOT_DIR, 'seed.js')));
    fs.writeFileSync(path.join(seedDir, 'hist.runelle'), histSrc);
    execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: seedDir, timeout: 15000 });

    const mustRun = (exe, input) => {
      const r = spawnSync('/usr/bin/setpriv', ['--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe], {
        cwd: seedDir, env: cleanEnv, input, maxBuffer: 32 << 20, timeout: 20000,
      });
      assert.equal(r.status, 0, `${exe}: ${r.stderr.toString()}`);
      return r.stdout;
    };
    const wrapLink = (name, raw) => {
      fs.writeFileSync(path.join(seedDir, `${name}.raw`), raw);
      execFileSync('as', ['--64', '-o', `${name}.o`], {
        cwd: seedDir, env: cleanEnv,
        input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
        timeout: 15000,
      });
      execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
        cwd: seedDir, env: cleanEnv, timeout: 15000,
      });
      return path.join(seedDir, name);
    };
    const s0 = wrapLink('s0', fs.readFileSync(path.join(seedDir, 'seed.bin')));
    const hist = wrapLink('hist', mustRun(s0, histSrc));
    const s1 = wrapLink('s1', mustRun(hist, snapSrc));
    const s3 = wrapLink('s3', mustRun(s1, snapSrc));
    const rc1 = wrapLink('rc1', mustRun(s3, rc3Src));
    fs.writeFileSync(path.join(seedDir, 'rc2.o'), mustRun(rc1, rc3Src));
    execFileSync('cc', [runtimeObj, entryObj, 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
    fs.writeFileSync(path.join(seedDir, 'rc3.o'), mustRun(path.join(seedDir, 'rc2'), rc3Src));
    execFileSync('cc', [runtimeObj, entryObj, 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: seedDir, env: cleanEnv, timeout: 15000 });

    const s4Dir = path.join(tmp, 's4');
    execFileSync('/bin/sh', [
      STAGE4_BUILD_SH, 'bootstrap',
      '--runellec3', path.join(seedDir, 'rc3'),
      '--entry-obj', entryObj,
      '--runtime-obj', rt4Obj,
      '--out-dir', s4Dir,
    ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
    const rc4Exe = path.join(s4Dir, 'rc4_3');

    const rtCliObj = path.join(seedDir, 'runtime-stage4-cli.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4-cli.c'), '-o', rtCliObj], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
    const pkgExe = path.join(tmp, 'runelle-pkg');
    const stdlibMods = ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'hash']
      .flatMap(m => ['--lib', path.join(STDLIB_S4_DIR, `${m}.runelle`)]);
    execFileSync('/bin/sh', [
      STAGE4_BUILD_SH, 'build', '--rc4', rc4Exe, '--runtime-obj', rt4Obj, '--extra-obj', rtCliObj, ...stdlibMods, PKG_SRC_PATH, '-o', pkgExe,
    ], { cwd: tmp, env: poisonEnv, timeout: 20000 });

    // Publish signed Stage-4 library package via registry-cli
    const keysDir = path.join(tmp, 'keys');
    const kg = await runCli(['keygen', '--out', keysDir, '--name', 'pub']);
    assert.equal(kg.status, 0, kg.stderr);
    const k = JSON.parse(kg.stdout);
    const libDir = path.join(tmp, 'dep_src');
    writeSamplePkg(libDir, 'reg_math', '1.0.0', 'module reg_math\nexport fn square_plus_one(x: Int) -> Int { return x * x + 1 }\n');
    const pub = await runCli(['publish', '--registry', srv.url, '--dir', libDir, '--key', k.privateKeyPath]);
    assert.equal(pub.status, 0, pub.stderr);

    // Fetch into consumer project via runelle-stage4.sh fetch (uses node)
    const appDir = path.join(tmp, 'consumer');
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    const fetchedDep = path.join(appDir, 'deps', 'reg_math');
    const fetchRes = await runCmdAsync('/bin/sh', [
      STAGE4_CLI_SH, 'fetch',
      '--registry', srv.url,
      '--name', 'reg_math',
      '--version', '1.0.0',
      '--pub', k.publicKeyPath,
      '--out', fetchedDep,
    ]);
    assert.equal(fetchRes.status, 0, fetchRes.stderr);

    fs.writeFileSync(
      path.join(appDir, 'runelle.pkg'),
      'name = consumer\nversion = 0.1.0\nentry = src/main.runelle\ndep reg_math deps/reg_math\n'
    );
    fs.writeFileSync(
      path.join(appDir, 'src', 'main.runelle'),
      'program\nextern fn r4_print_h(h: Int) -> Int\nfn main() -> Int {\n  let v = square_plus_one(6)\n  geis v == 37\n  r4_print_h("REG_DEP_OK\\n")\n  return 0\n}\n'
    );

    // Lock, verify-lock, build, and run ENTIRELY under poisoned node/rustc/as!
    const s4Args = ['--rc4', rc4Exe, '--runtime-obj', rt4Obj, '--pkg-bin', pkgExe];
    for (const step of [['lock', appDir], ['verify-lock', appDir]]) {
      const r = spawnSync('/bin/sh', [STAGE4_CLI_SH, ...s4Args, ...step], { env: poisonEnv, encoding: 'utf8', timeout: 20000 });
      assert.equal(r.status, 0, `${step.join(' ')}: ${r.stderr}`);
    }
    const runRes = spawnSync('/bin/sh', [STAGE4_CLI_SH, ...s4Args, 'run', appDir], { env: poisonEnv, encoding: 'utf8', timeout: 20000 });
    assert.equal(runRes.status, 0, `run failed: ${runRes.stderr}`);
    assert.equal(normLf(runRes.stdout).trim(), 'REG_DEP_OK');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
