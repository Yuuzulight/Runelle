'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PkgFault, semver, manifest, lockfile, runner } = require('./pkg');

function expectPkgFault(fn, code) {
  assert.throws(fn, err => err instanceof PkgFault && err.code === code && err.detail?.code === code,
    `expected PkgFault(${code})`);
}

function writeFiles(baseDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(baseDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

// =========================================================================
// 1. Manifest Schema & Validator Tests
// =========================================================================
{
  const validText = JSON.stringify({
    version: '1.2.0',
    schemaVersion: 1,
    name: 'demo-app',
    entry: 'src/main.runelle',
    modules: ['src/b.runelle', 'src/a.runelle'],
    stdlib: ['math', 'bounds'],
    dependencies: {
      zeta: '^1.0.0',
      alpha: '>=1.2.0 <2.0.0',
    },
  });
  const m = manifest.parseManifest(validText);
  assert.equal(m.name, 'demo-app');
  assert.equal(m.offline, true);
  assert.deepEqual(m.modules, ['src/a.runelle', 'src/b.runelle']);
  assert.deepEqual(m.stdlib, ['bounds', 'math']);

  // Canonical serialization is deterministic regardless of key order
  const formatted1 = manifest.formatManifest(m);
  const formatted2 = manifest.formatManifest(manifest.parseManifest(formatted1));
  assert.equal(formatted1, formatted2);

  // Duplicate JSON keys rejected via bounded JSON parser
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"a","name":"b","version":"1.0.0"}'), 'ManifestJson');

  // Unknown fields, invalid version, invalid names, path traversal
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","extra":1}'), 'ManifestSchema');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":2,"name":"app","version":"1.0.0"}'), 'ManifestSchema');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"../evil","version":"1.0.0"}'), 'ManifestSchema');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0"}'), 'SemverFormat');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","entry":"../escape.runelle"}'), 'ManifestPath');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","entry":"/abs/main.runelle"}'), 'ManifestPath');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","entry":"main.js"}'), 'ManifestPath');

  // Network-disallowed rejections in manifest
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","offline":false}'), 'NetworkDisallowed');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","registry":"https://example.invalid"}'), 'NetworkDisallowed');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","dependencies":{"foo":"https://example.invalid/foo.tgz"}}'), 'NetworkDisallowed');
  expectPkgFault(() => manifest.parseManifest('{"schemaVersion":1,"name":"app","version":"1.0.0","dependencies":{"foo":"git+ssh://example.invalid/foo.git"}}'), 'NetworkDisallowed');
}

// =========================================================================
// 2. SemVer Parser, Comparator & Deterministic Graph Resolver Tests
// =========================================================================
{
  // SemVer 2.0.0 ordering
  const ordered = [
    '0.0.1',
    '0.1.0',
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '1.0.1',
    '2.0.0',
  ];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.equal(semver.compareVersion(ordered[i], ordered[i + 1]), -1);
    assert.equal(semver.compareVersion(ordered[i + 1], ordered[i]), 1);
  }
  assert.equal(semver.compareVersion('1.0.0+build.1', '1.0.0+build.2'), 0);
  expectPkgFault(() => semver.parseVersion('01.0.0'), 'SemverFormat');
  expectPkgFault(() => semver.parseVersion('1.0.0-01'), 'SemverFormat');

  // Constraint satisfaction
  assert.equal(semver.satisfies('1.5.2', '^1.2.3'), true);
  assert.equal(semver.satisfies('2.0.0', '^1.2.3'), false);
  assert.equal(semver.satisfies('0.2.9', '^0.2.3'), true);
  assert.equal(semver.satisfies('0.3.0', '^0.2.3'), false);
  assert.equal(semver.satisfies('0.0.3', '^0.0.3'), true);
  assert.equal(semver.satisfies('0.0.4', '^0.0.3'), false);
  assert.equal(semver.satisfies('1.2.9', '~1.2.3'), true);
  assert.equal(semver.satisfies('1.3.0', '~1.2.3'), false);
  assert.equal(semver.satisfies('1.5.0-alpha.1', '^1.0.0'), false);
  assert.equal(semver.satisfies('1.0.0-alpha.2', '>=1.0.0-alpha.1 <1.0.0'), true);
  expectPkgFault(() => semver.parseConstraint('*'), 'SemverConstraint');
  expectPkgFault(() => semver.parseConstraint('1.0.0 || 2.0.0'), 'SemverConstraint');
  expectPkgFault(() => semver.parseConstraint('https://example.invalid/pkg'), 'NetworkDisallowed');

  // Diamond constraint intersection + deterministic topological order
  const root = { name: 'app', version: '1.0.0', dependencies: { beta: '^1.0.0', alpha: '^1.0.0' } };
  const catalog = {
    alpha: [{ name: 'alpha', version: '1.0.0', dependencies: { core: '^1.0.0' } }],
    beta: [{ name: 'beta', version: '1.0.0', dependencies: { core: '>=1.0.0 <1.3.0' } }],
    core: [
      { name: 'core', version: '1.5.0', dependencies: {} },
      { name: 'core', version: '1.2.0', dependencies: {} },
      { name: 'core', version: '1.1.0', dependencies: {} },
    ],
  };
  const resolved1 = semver.resolveGraph({ root, catalog });
  const resolved2 = semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } },
    catalog: {
      core: [...catalog.core].reverse(),
      beta: catalog.beta,
      alpha: catalog.alpha,
    },
  });
  assert.deepEqual(resolved1.order, ['core', 'alpha', 'beta', 'app']);
  assert.deepEqual(resolved1.order, resolved2.order);
  assert.equal(resolved1.byName.get('core').version, '1.2.0');

  // Conflict detection
  expectPkgFault(() => semver.resolveGraph({
    root,
    catalog: {
      alpha: [{ name: 'alpha', version: '1.0.0', dependencies: { core: '^1.0.0' } }],
      beta: [{ name: 'beta', version: '1.0.0', dependencies: { core: '^2.0.0' } }],
      core: [
        { name: 'core', version: '1.2.0', dependencies: {} },
        { name: 'core', version: '2.1.0', dependencies: {} },
      ],
    },
  }), 'VersionConflict');

  // Missing dependency detection
  expectPkgFault(() => semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { ghost: '^1.0.0' } },
    catalog: {},
  }), 'MissingDependency');

  // Cycle detection: direct self-cycle, root cycle, and transitive cycle
  expectPkgFault(() => semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { app: '^1.0.0' } },
    catalog: {},
  }), 'DependencyCycle');

  expectPkgFault(() => semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0' } },
    catalog: {
      a: [{ name: 'a', version: '1.0.0', dependencies: { app: '^1.0.0' } }],
    },
  }), 'DependencyCycle');

  let cycleErr;
  try {
    semver.resolveGraph({
      root: { name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0' } },
      catalog: {
        a: [{ name: 'a', version: '1.0.0', dependencies: { b: '^1.0.0' } }],
        b: [{ name: 'b', version: '1.0.0', dependencies: { c: '^1.0.0' } }],
        c: [{ name: 'c', version: '1.0.0', dependencies: { a: '^1.0.0' } }],
      },
    });
  } catch (err) {
    cycleErr = err;
  }
  assert.ok(cycleErr instanceof PkgFault && cycleErr.code === 'DependencyCycle');
  assert.deepEqual(cycleErr.detail.cycle, ['a', 'b', 'c', 'a']);
}

// =========================================================================
// 3. Offline Lockfile & Build/Check/Run Runner Tests (Positive & Negative)
// =========================================================================
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-pkg-test-'));
try {
  const storeDir = path.join(tmpRoot, 'store');
  const appDir = path.join(tmpRoot, 'app');
  const localStdlibDir = path.join(tmpRoot, 'stdlib-copy');

  // Copy local stdlib files into temp copy so we can also test stdlib tamper detection safely
  writeFiles(localStdlibDir, {
    'bounds.runelle': fs.readFileSync(path.join(__dirname, 'stdlib', 'bounds.runelle'), 'utf8'),
    'math.runelle': fs.readFileSync(path.join(__dirname, 'stdlib', 'math.runelle'), 'utf8'),
  });

  // Offline package store:
  //   scale@1.0.0 and scale@1.2.0 (depends on math stdlib)
  //   metrics@1.0.0 (depends on scale ^1.0.0)
  writeFiles(path.join(storeDir, 'scale@1.0.0'), {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1,
      name: 'scale',
      version: '1.0.0',
      modules: ['src/scale.runelle'],
      stdlib: ['math'],
      dependencies: {},
    }, null, 2),
    'src/scale.runelle': [
      'module scale',
      'import math.clamp',
      'export fn norm(x:Int)->Int { return clamp(x, 0, 50) }',
    ].join('\n') + '\n',
  });

  writeFiles(path.join(storeDir, 'scale@1.2.0'), {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1,
      name: 'scale',
      version: '1.2.0',
      modules: ['src/scale.runelle'],
      stdlib: ['math'],
      dependencies: {},
    }, null, 2),
    'src/scale.runelle': [
      'module scale',
      'import math.clamp',
      'import math.gcd',
      'export fn norm(x:Int)->Int { return clamp(x, 0, 100) }',
      'export fn common(a:Int, b:Int)->Int { return gcd(a, b) }',
    ].join('\n') + '\n',
  });

  writeFiles(path.join(storeDir, 'metrics@1.0.0'), {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1,
      name: 'metrics',
      version: '1.0.0',
      modules: ['src/metrics.runelle'],
      dependencies: { scale: '^1.0.0' },
    }, null, 2),
    'src/metrics.runelle': [
      'module metrics',
      'import scale.norm',
      'import scale.common',
      'export fn score(a:Int, b:Int)->Int { return add(norm(a), common(a, b)) }',
    ].join('\n') + '\n',
  });

  // Root application package depending on metrics ^1.0.0 and local bounds stdlib
  writeFiles(appDir, {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1,
      name: 'demo-app',
      version: '0.1.0',
      offline: true,
      entry: 'src/main.runelle',
      stdlib: ['bounds'],
      dependencies: { metrics: '^1.0.0' },
    }, null, 2),
    'src/main.runelle': [
      'program',
      'import metrics.score',
      'import bounds.inRange',
      'return if inRange(score(120, 48), 0, 200) { score(120, 48) } else { -1 }',
    ].join('\n') + '\n',
  });

  // Positive: generate canonical lockfile twice -> byte-for-byte identical
  const gen1 = runner.buildLockfile({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir, write: true });
  const gen2 = runner.buildLockfile({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir, write: false });
  assert.equal(gen1.text, gen2.text);
  assert.equal(gen1.lockfileDigest, gen2.lockfileDigest);
  assert.deepEqual(gen1.resolvedOrder, ['scale', 'metrics', 'demo-app']);
  assert.equal(gen1.lockfile.packages.find(p => p.name === 'scale').version, '1.2.0');

  // Positive: offline checkPackage and runPackage succeed with verified lockfile
  const checked = runner.checkPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir });
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.resolvedOrder, ['scale', 'metrics', 'demo-app']);
  assert.equal(checked.moduleCount, 4); // stdlib/bounds, stdlib/math, scale, metrics

  // score(120, 48) = clamp(120, 0, 100) + gcd(120, 48) = 100 + 24 = 124
  const runResult = runner.runPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir });
  assert.equal(runResult.ok, true);
  assert.equal(runResult.value, 124);

  // Positive: runPackage with byte input
  const bytesAppDir = path.join(tmpRoot, 'bytes-app');
  writeFiles(bytesAppDir, {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1,
      name: 'bytes-app',
      version: '1.0.0',
      entry: 'src/main.runelle',
      stdlib: ['bounds'],
      dependencies: {},
    }, null, 2),
    'src/main.runelle': [
      'program input Bytes',
      'import bounds.validIndex',
      'return if validIndex(0, length(input())) { byte(input(), 0) } else { 0 }',
    ].join('\n') + '\n',
  });
  runner.buildLockfile({ rootDir: bytesAppDir, stdlibDir: localStdlibDir, write: true });
  const bytesRun = runner.runPackage({
    rootDir: bytesAppDir,
    stdlibDir: localStdlibDir,
    input: Buffer.from([65, 66]),
  });
  assert.equal(bytesRun.value, 65);

  // Negative 1: Tampered root source file -> TamperedDigest
  const mainPath = path.join(appDir, 'src', 'main.runelle');
  const origMain = fs.readFileSync(mainPath, 'utf8');
  fs.writeFileSync(mainPath, origMain.replace('120', '121'), 'utf8');
  expectPkgFault(() => runner.checkPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir }), 'TamperedDigest');
  expectPkgFault(() => runner.runPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir }), 'TamperedDigest');
  fs.writeFileSync(mainPath, origMain, 'utf8');

  // Negative 2: Tampered dependency file in offline store -> TamperedDigest
  const depFilePath = path.join(storeDir, 'scale@1.2.0', 'src', 'scale.runelle');
  const origDep = fs.readFileSync(depFilePath, 'utf8');
  fs.writeFileSync(depFilePath, origDep + '// tampered\n', 'utf8');
  expectPkgFault(() => runner.checkPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir }), 'TamperedDigest');
  fs.writeFileSync(depFilePath, origDep, 'utf8');

  // Negative 3: Tampered package digest inside runelle.lock.json -> TamperedDigest
  const lockObj = lockfile.parseLockfile(gen1.text);
  const tamperedLock = JSON.parse(JSON.stringify(lockObj));
  tamperedLock.packages[0].digest = 'sha256:' + '0'.repeat(64);
  expectPkgFault(() => runner.checkPackage({
    rootDir: appDir,
    storeDir,
    stdlibDir: localStdlibDir,
    lockfileText: lockfile.formatLockfile(tamperedLock),
  }), 'TamperedDigest');

  // Negative 4: Tampered stdlib file -> TamperedDigest
  const stdMathPath = path.join(localStdlibDir, 'math.runelle');
  const origStdMath = fs.readFileSync(stdMathPath, 'utf8');
  fs.writeFileSync(stdMathPath, origStdMath + '\n', 'utf8');
  expectPkgFault(() => runner.checkPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir }), 'TamperedDigest');
  fs.writeFileSync(stdMathPath, origStdMath, 'utf8');

  // Negative 5: Missing dependency in offline store -> MissingDependency
  const emptyStoreDir = path.join(tmpRoot, 'empty-store');
  fs.mkdirSync(emptyStoreDir, { recursive: true });
  expectPkgFault(() => runner.buildLockfile({ rootDir: appDir, storeDir: emptyStoreDir, stdlibDir: localStdlibDir }), 'MissingDependency');
  expectPkgFault(() => runner.checkPackage({ rootDir: appDir, storeDir: emptyStoreDir, stdlibDir: localStdlibDir }), 'MissingDependency');

  // Negative 6: Dependency cycle in offline workspace -> DependencyCycle
  const cycleStore = path.join(tmpRoot, 'cycle-store');
  const cycleApp = path.join(tmpRoot, 'cycle-app');
  writeFiles(path.join(cycleStore, 'cyc-a@1.0.0'), {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1, name: 'cyc-a', version: '1.0.0', modules: ['a.runelle'], dependencies: { 'cyc-b': '^1.0.0' },
    }),
    'a.runelle': 'module a export fn f()->Int { return 1 }\n',
  });
  writeFiles(path.join(cycleStore, 'cyc-b@1.0.0'), {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1, name: 'cyc-b', version: '1.0.0', modules: ['b.runelle'], dependencies: { 'cyc-a': '^1.0.0' },
    }),
    'b.runelle': 'module b export fn g()->Int { return 2 }\n',
  });
  writeFiles(cycleApp, {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1, name: 'cycle-app', version: '1.0.0', entry: 'main.runelle', dependencies: { 'cyc-a': '^1.0.0' },
    }),
    'main.runelle': 'program return 0\n',
  });
  expectPkgFault(() => runner.buildLockfile({ rootDir: cycleApp, storeDir: cycleStore }), 'DependencyCycle');

  // Negative 7: Network disallowed in runner options and lockfile
  expectPkgFault(() => runner.checkPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir, allowNetwork: true }), 'NetworkDisallowed');
  expectPkgFault(() => runner.checkPackage({ rootDir: appDir, storeDir, stdlibDir: localStdlibDir, registry: 'https://example.invalid' }), 'NetworkDisallowed');
  const onlineLock = JSON.parse(JSON.stringify(lockObj));
  onlineLock.offline = false;
  expectPkgFault(() => runner.checkPackage({
    rootDir: appDir,
    storeDir,
    stdlibDir: localStdlibDir,
    lockfileText: JSON.stringify(onlineLock),
  }), 'NetworkDisallowed');

  // Negative 8: Manifest drift vs lockfile -> LockfileMismatch
  const driftApp = path.join(tmpRoot, 'drift-app');
  writeFiles(driftApp, {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1, name: 'drift-app', version: '1.0.0', entry: 'main.runelle', dependencies: {},
    }),
    'main.runelle': 'program return 7\n',
  });
  const driftLock = runner.buildLockfile({ rootDir: driftApp, write: true });
  writeFiles(driftApp, {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1, name: 'drift-app', version: '1.0.1', entry: 'main.runelle', dependencies: {},
    }),
  });
  expectPkgFault(() => runner.checkPackage({ rootDir: driftApp, lockfileText: driftLock.text }), 'LockfileMismatch');

  // Negative 9: Symlink escape forbidden inside package -> PathEscape
  const symApp = path.join(tmpRoot, 'sym-app');
  const outsideFile = path.join(tmpRoot, 'outside.runelle');
  fs.writeFileSync(outsideFile, 'program return 99\n', 'utf8');
  writeFiles(symApp, {
    'runelle.pkg.json': JSON.stringify({
      schemaVersion: 1, name: 'sym-app', version: '1.0.0', entry: 'main.runelle', dependencies: {},
    }),
  });
  fs.symlinkSync(outsideFile, path.join(symApp, 'main.runelle'));
  expectPkgFault(() => runner.buildLockfile({ rootDir: symApp }), 'PathEscape');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log('Package ecosystem M13 checks passed');
