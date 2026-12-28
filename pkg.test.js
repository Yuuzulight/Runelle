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

  // Regression P1 #6: forced downgrade prunes discarded version's dependencies cleanly
  const downgrade1 = semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0', b: '^1.0.0' } },
    catalog: {
      a: [
        { name: 'a', version: '1.2.0', dependencies: { extra: '^1.0.0', c: '^2.0.0' } },
        { name: 'a', version: '1.1.0', dependencies: { c: '^1.0.0' } },
      ],
      b: [{ name: 'b', version: '1.0.0', dependencies: { c: '^1.0.0' } }],
      c: [
        { name: 'c', version: '2.0.0', dependencies: {} },
        { name: 'c', version: '1.2.0', dependencies: {} },
      ],
      extra: [{ name: 'extra', version: '1.0.0', dependencies: {} }],
    },
  });
  assert.equal(downgrade1.byName.get('a').version, '1.1.0');
  assert.equal(downgrade1.byName.get('c').version, '1.2.0');
  assert.equal(downgrade1.byName.has('extra'), false);

  const downgrade2 = semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0', b: '^1.0.0' } },
    catalog: {
      a: [
        { name: 'a', version: '1.2.0', dependencies: { only12: '^1.0.0' } },
        { name: 'a', version: '1.1.0', dependencies: {} },
      ],
      b: [{ name: 'b', version: '1.0.0', dependencies: { a: '>=1.0.0 <1.2.0' } }],
      only12: [{ name: 'only12', version: '1.0.0', dependencies: {} }],
    },
  });
  assert.equal(downgrade2.byName.get('a').version, '1.1.0');
  assert.equal(downgrade2.byName.has('only12'), false);

  // Regression P2 #7: BigInt prerelease numeric IDs, deterministic build-metadata tie-break, shared-leaf maxDepth
  assert.equal(semver.compareVersion('1.0.0-9007199254740992', '1.0.0-9007199254740993'), -1);
  assert.equal(semver.formatVersion('1.0.0-9007199254740993'), '1.0.0-9007199254740993');

  const buildOrder1 = semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { lib: '^1.0.0' } },
    catalog: {
      lib: [
        { name: 'lib', version: '1.0.0+build.b', dependencies: {} },
        { name: 'lib', version: '1.0.0+build.a', dependencies: {} },
      ],
    },
  });
  const buildOrder2 = semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { lib: '^1.0.0' } },
    catalog: {
      lib: [
        { name: 'lib', version: '1.0.0+build.a', dependencies: {} },
        { name: 'lib', version: '1.0.0+build.b', dependencies: {} },
      ],
    },
  });
  assert.equal(buildOrder1.byName.get('lib').version, '1.0.0+build.a');
  assert.equal(buildOrder2.byName.get('lib').version, '1.0.0+build.a');

  // Regression P1 #4 (R2): discarded branch nodes must NOT abort GraphLimit on a valid 3-package forced downgrade
  // (both at maxPackages=3 and at default maxPackages=64!)
  const downgradeMax3 = semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0', b: '^1.0.0' } },
    catalog: {
      a: [
        { name: 'a', version: '1.2.0', dependencies: { extra: '^1.0.0' } },
        { name: 'a', version: '1.1.0', dependencies: {} },
      ],
      b: [{ name: 'b', version: '1.0.0', dependencies: {} }],
      extra: [{ name: 'extra', version: '1.0.0', dependencies: {} }],
    },
    maxPackages: 3,
  });
  assert.equal(downgradeMax3.byName.get('a').version, '1.1.0');
  assert.equal(downgradeMax3.order.length, 3);

  {
    const extraDeps = {};
    const cat64 = {
      b: [{ name: 'b', version: '1.0.0', dependencies: {} }],
    };
    for (let i = 0; i < 63; i++) {
      const name = 'e' + String(i).padStart(2, '0');
      extraDeps[name] = '^1.0.0';
      cat64[name] = [{ name, version: '1.0.0', dependencies: {} }];
    }
    cat64.a = [
      { name: 'a', version: '1.2.0', dependencies: extraDeps },
      { name: 'a', version: '1.1.0', dependencies: {} },
    ];
    const downgradeDefault64 = semver.resolveGraph({
      root: { name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0', b: '^1.0.0' } },
      catalog: cat64,
    });
    assert.equal(downgradeDefault64.byName.get('a').version, '1.1.0');
    assert.equal(downgradeDefault64.order.length, 3);
  }

  // Regression P2 #7 (R2): 12 unrelated two-version leaves before a late pin resolves well within step cap
  {
    const rootDeps = { a00: '^1.0.0', z_pin: '^1.0.0' };
    const catLeaves = {
      a00: [
        { name: 'a00', version: '1.2.0', dependencies: { z_shared: '^2.0.0' } },
        { name: 'a00', version: '1.1.0', dependencies: { z_shared: '^1.0.0' } },
      ],
      z_pin: [
        { name: 'z_pin', version: '1.1.0', dependencies: { z_shared: '^1.0.0' } },
        { name: 'z_pin', version: '1.0.0', dependencies: { z_shared: '^1.0.0' } },
      ],
      z_shared: [
        { name: 'z_shared', version: '2.0.0', dependencies: {} },
        { name: 'z_shared', version: '1.0.0', dependencies: {} },
      ],
    };
    for (let i = 1; i <= 12; i++) {
      const name = 'b' + String(i).padStart(2, '0');
      rootDeps[name] = '^1.0.0';
      catLeaves[name] = [
        { name, version: '1.1.0', dependencies: {} },
        { name, version: '1.0.0', dependencies: {} },
      ];
    }
    const fastResolved = semver.resolveGraph({
      root: { name: 'app', version: '1.0.0', dependencies: rootDeps },
      catalog: catLeaves,
      maxSteps: 200,
    });
    assert.equal(fastResolved.byName.get('a00').version, '1.1.0');
    assert.equal(fastResolved.byName.get('z_shared').version, '1.0.0');
    assert.equal(fastResolved.byName.get('b12').version, '1.1.0');
    assert.equal(fastResolved.byName.get('z_pin').version, '1.1.0');
  }

  // Regression R3 P2 #4: 40-package GraphLimit forced downgrade with 12 unrelated two-version leaves
  // and a late two-version pin must backjump past the 12 leaves well within maxSteps=200!
  {
    const rootDeps = { a00: '^1.0.0', z_pin: '^1.0.0' };
    const cat40 = {};
    for (let i = 1; i <= 12; i++) {
      const name = 'b' + String(i).padStart(2, '0');
      rootDeps[name] = '^1.0.0';
      cat40[name] = [
        { name, version: '1.1.0', dependencies: {} },
        { name, version: '1.0.0', dependencies: {} },
      ];
    }
    const bloatDeps = {};
    for (let i = 0; i < 25; i++) {
      const name = 'x' + String(i).padStart(2, '0');
      bloatDeps[name] = '^1.0.0';
      cat40[name] = [{ name, version: '1.0.0', dependencies: {} }];
    }
    const leanDeps = {};
    for (let i = 0; i < 10; i++) {
      const name = 'y' + String(i).padStart(2, '0');
      leanDeps[name] = '^1.0.0';
      cat40[name] = [{ name, version: '1.0.0', dependencies: {} }];
    }
    const pinDeps = {};
    for (let i = 0; i < 15; i++) {
      const name = 'p' + String(i).padStart(2, '0');
      pinDeps[name] = '^1.0.0';
      cat40[name] = [{ name, version: '1.0.0', dependencies: {} }];
    }
    cat40.a00 = [
      { name: 'a00', version: '1.2.0', dependencies: bloatDeps },
      { name: 'a00', version: '1.1.0', dependencies: leanDeps },
    ];
    cat40.z_pin = [
      { name: 'z_pin', version: '1.1.0', dependencies: pinDeps },
      { name: 'z_pin', version: '1.0.0', dependencies: pinDeps },
    ];
    // Total with a00@1.2.0 = 1(app)+1(a00)+12(b)+1(z_pin)+25(x)+15(p) = 55 > 40
    // Total with a00@1.1.0 = 1(app)+1(a00)+12(b)+1(z_pin)+10(y)+15(p) = 40 <= 40
    const res40 = semver.resolveGraph({
      root: { name: 'app', version: '1.0.0', dependencies: rootDeps },
      catalog: cat40,
      maxPackages: 40,
      maxSteps: 200,
    });
    assert.equal(res40.byName.get('a00').version, '1.1.0');
    assert.equal(res40.byName.get('z_pin').version, '1.1.0');
    assert.equal(res40.byName.get('b12').version, '1.1.0');
    assert.equal(res40.order.length, 40);
  }

  // Regression P2 #7 & P2 #8 (R2): shared leaf aaa_leaf sorts BEFORE z_a so DFS visits aaa_leaf FIRST
  // at depth 2, then must still enforce maxDepth=3 when reaching aaa_leaf at depth 4 via z_a -> z_b -> aaa_leaf!
  expectPkgFault(() => semver.resolveGraph({
    root: { name: 'app', version: '1.0.0', dependencies: { aaa_leaf: '^1.0.0', z_a: '^1.0.0' } },
    catalog: {
      aaa_leaf: [{ name: 'aaa_leaf', version: '1.0.0', dependencies: {} }],
      z_a: [{ name: 'z_a', version: '1.0.0', dependencies: { z_b: '^1.0.0' } }],
      z_b: [{ name: 'z_b', version: '1.0.0', dependencies: { aaa_leaf: '^1.0.0' } }],
    },
    maxDepth: 3,
  }), 'GraphLimit');

  // Regression R4 #2: shared-subtree depth culprit attribution retains b in blame set so
  // app -> a -> b -> c AND app -> z -> a at maxDepth=4 downgrades b@1.1.0 -> b@1.0.0 instead of GraphLimit!
  {
    const sharedDepthFix = semver.resolveGraph({
      root: { name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0', z: '^1.0.0' } },
      catalog: {
        a: [{ name: 'a', version: '1.0.0', dependencies: { b: '^1.0.0' } }],
        b: [
          { name: 'b', version: '1.1.0', dependencies: { c: '^1.0.0' } },
          { name: 'b', version: '1.0.0', dependencies: {} },
        ],
        c: [{ name: 'c', version: '1.0.0', dependencies: {} }],
        z: [
          { name: 'z', version: '1.1.0', dependencies: { a: '^1.0.0' } },
          { name: 'z', version: '1.0.0', dependencies: { a: '^1.0.0' } },
        ],
      },
      maxDepth: 4,
    });
    assert.equal(sharedDepthFix.byName.get('b').version, '1.0.0');
    assert.equal(sharedDepthFix.byName.get('z').version, '1.1.0');
    assert.equal(sharedDepthFix.byName.has('c'), false);
  }
}

// =========================================================================
// 3. Offline Lockfile & Build/Check/Run Runner Tests (Positive & Negative)
// =========================================================================
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-pkg-test-')));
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

  // Regression P1 #1 (TOCTOU): verify and execute from the SAME in-memory verified bytes (zero reopens)
  {
    const toctouApp = path.join(tmpRoot, 'toctou-app');
    writeFiles(toctouApp, {
      'runelle.pkg.json': JSON.stringify({
        schemaVersion: 1, name: 'toctou-app', version: '1.0.0', entry: 'src/main.runelle', dependencies: {},
      }),
      'src/main.runelle': 'program return 42\n',
    });
    runner.buildLockfile({ rootDir: toctouApp, write: true });
    const entryFull = path.resolve(toctouApp, 'src/main.runelle');
    let entryOpens = 0;
    const origOpenSync = fs.openSync;
    const origCloseSync = fs.closeSync;
    let entryFd = -1;
    fs.openSync = function patchedOpen(p, ...rest) {
      const fd = origOpenSync.call(fs, p, ...rest);
      if (path.resolve(String(p)) === entryFull) {
        entryOpens++;
        entryFd = fd;
      }
      return fd;
    };
    fs.closeSync = function patchedClose(fd) {
      const res = origCloseSync.call(fs, fd);
      if (fd === entryFd) {
        entryFd = -1;
        // Mutate entry file on disk immediately after its single verified read completes!
        fs.writeFileSync(entryFull, 'program return 999\n', 'utf8');
      }
      return res;
    };
    let runRes;
    try {
      runRes = runner.runPackage({ rootDir: toctouApp });
    } finally {
      fs.openSync = origOpenSync;
      fs.closeSync = origCloseSync;
    }
    assert.equal(entryOpens, 1);
    assert.equal(runRes.value, 42);
  }

  // Regression P1 #2 (output symlink truncation) & R2 P1 #1 (output ancestor symlinks):
  // refuse symlinks on BOTH the target AND any ancestor path component
  {
    const outApp = path.join(tmpRoot, 'out-symlink-app');
    const secretExternal = path.join(tmpRoot, 'external-secret.txt');
    fs.writeFileSync(secretExternal, 'KEEP_INTACT', 'utf8');
    writeFiles(outApp, {
      'runelle.pkg.json': JSON.stringify({
        schemaVersion: 1, name: 'out-symlink-app', version: '1.0.0', entry: 'main.runelle', dependencies: {},
      }),
      'main.runelle': 'program return 1\n',
    });
    fs.symlinkSync(secretExternal, path.join(outApp, 'runelle.lock.json'));
    expectPkgFault(() => runner.buildLockfile({ rootDir: outApp, write: true }), 'PathEscape');
    assert.equal(fs.readFileSync(secretExternal, 'utf8'), 'KEEP_INTACT');

    // Ancestor symlink redirection: clean rootDir so generateLockfile succeeds and writeFileNoSymlink
    // MUST walk ancestors and reject extlink before opening nested/out.lock.json!
    const cleanOutApp = path.join(tmpRoot, 'clean-out-app');
    writeFiles(cleanOutApp, {
      'runelle.pkg.json': JSON.stringify({
        schemaVersion: 1, name: 'clean-out-app', version: '1.0.0', entry: 'main.runelle', dependencies: {},
      }),
      'main.runelle': 'program return 1\n',
    });
    const externalDir = path.join(tmpRoot, 'external-dir');
    const nestedExternalLock = path.join(externalDir, 'nested', 'out.lock.json');
    fs.mkdirSync(path.dirname(nestedExternalLock), { recursive: true });
    fs.writeFileSync(nestedExternalLock, 'KEEP_ANCESTOR_INTACT', 'utf8');
    fs.symlinkSync(externalDir, path.join(tmpRoot, 'extlink'));
    expectPkgFault(() => runner.buildLockfile({
      rootDir: cleanOutApp,
      lockfilePath: path.join(tmpRoot, 'extlink', 'nested', 'out.lock.json'),
      write: true,
    }), 'PathEscape');
    assert.equal(fs.readFileSync(nestedExternalLock, 'utf8'), 'KEEP_ANCESTOR_INTACT');

    // Regression R3 P1 #1: symlink ABOVE rootDir MUST be rejected BEFORE any write-open!
    const realParent = path.join(tmpRoot, 'real-parent');
    const realAppInside = path.join(realParent, 'app');
    writeFiles(realAppInside, {
      'runelle.pkg.json': JSON.stringify({
        schemaVersion: 1, name: 'above-root-app', version: '1.0.0', entry: 'main.runelle', dependencies: {},
      }),
      'main.runelle': 'program return 5\n',
      'runelle.lock.json': 'KEEP_ABOVE_ROOT_INTACT',
    });
    const linkAbove = path.join(tmpRoot, 'link-above-root');
    fs.symlinkSync(realParent, linkAbove);
    const origOpen = fs.openSync;
    let writeOpens = 0;
    fs.openSync = function checkNoWriteOpen(p, flags, ...rest) {
      if (typeof flags === 'number' && (flags & fs.constants.O_WRONLY)) writeOpens++;
      return origOpen.call(fs, p, flags, ...rest);
    };
    try {
      expectPkgFault(() => runner.buildLockfile({
        rootDir: path.join(linkAbove, 'app'),
        write: true,
      }), 'PathEscape');
    } finally {
      fs.openSync = origOpen;
    }
    assert.equal(writeOpens, 0, 'symlink above rootDir must be rejected before write-open');
    assert.equal(fs.readFileSync(path.join(realAppInside, 'runelle.lock.json'), 'utf8'), 'KEEP_ABOVE_ROOT_INTACT');
  }

  // Regression R2 P1 #2: non-array modules / stdlib in lockfile MUST be rejected with LockfileSchema
  {
    const nonArrayModsLock = JSON.parse(JSON.stringify(lockObj));
    nonArrayModsLock.packages.find(p => p.name === 'demo-app').modules = 'src/main.runelle';
    expectPkgFault(() => lockfile.parseLockfile(JSON.stringify(nonArrayModsLock)), 'LockfileSchema');
    expectPkgFault(() => runner.checkPackage({
      rootDir: appDir,
      storeDir,
      stdlibDir: localStdlibDir,
      lockfileText: JSON.stringify(nonArrayModsLock),
    }), 'LockfileSchema');

    const objModsLock = JSON.parse(JSON.stringify(lockObj));
    objModsLock.packages.find(p => p.name === 'demo-app').modules = {};
    expectPkgFault(() => lockfile.parseLockfile(JSON.stringify(objModsLock)), 'LockfileSchema');

    const nonArrayStdlibLock = JSON.parse(JSON.stringify(lockObj));
    nonArrayStdlibLock.packages.find(p => p.name === 'demo-app').stdlib = 'bounds';
    expectPkgFault(() => lockfile.parseLockfile(JSON.stringify(nonArrayStdlibLock)), 'LockfileSchema');
  }

  // Regression R2 P2 #5: in-root custom lockfilePath is excluded from package file inventory (no self-inclusion)
  {
    const customApp = path.join(tmpRoot, 'custom-lock-app');
    writeFiles(customApp, {
      'runelle.pkg.json': JSON.stringify({
        schemaVersion: 1, name: 'custom-lock-app', version: '1.0.0', entry: 'src/main.runelle', dependencies: {},
      }),
      'src/main.runelle': 'program return 77\n',
    });
    const customLockPath = path.join(customApp, 'locks', 'custom.lock.json');
    fs.mkdirSync(path.dirname(customLockPath), { recursive: true });
    const g1 = runner.buildLockfile({ rootDir: customApp, lockfilePath: customLockPath, write: true });
    const g2 = runner.buildLockfile({ rootDir: customApp, lockfilePath: customLockPath, write: false });
    assert.equal(g1.text, g2.text);
    const lockedFiles = g1.lockfile.packages[0].files.map(f => f.path);
    assert.equal(lockedFiles.includes('locks/custom.lock.json'), false);
    const customRun = runner.runPackage({ rootDir: customApp, lockfilePath: customLockPath });
    assert.equal(customRun.value, 77);

    // Regression R3 P2 #3a: valid filename starting with ".." (e.g. "..local.json") is accepted,
    // not misclassified as path traversal by startsWith("..")
    const dotdotLock = path.join(customApp, '..local.json');
    const gDotDot = runner.buildLockfile({ rootDir: customApp, lockfilePath: dotdotLock, write: true });
    assert.equal(gDotDot.lockfile.packages[0].files.map(f => f.path).includes('..local.json'), false);
    const dotdotRun = runner.runPackage({ rootDir: customApp, lockfilePath: dotdotLock });
    assert.equal(dotdotRun.value, 77);

    // Regression R3 P2 #3b: passing a directory path as lockfilePath must NEVER exclude that directory
    const dirAsLock = path.join(customApp, 'src');
    const genWithDirLock = runner.buildLockfile({ rootDir: customApp, lockfilePath: dirAsLock, write: false });
    assert.equal(genWithDirLock.lockfile.packages[0].files.map(f => f.path).includes('src/main.runelle'), true);
    expectPkgFault(() => runner.buildLockfile({ rootDir: customApp, lockfilePath: dirAsLock, write: true }), 'FileInvalid');
  }

  // Regression R2 P2 #6: generated large lockfiles (~110 KB, > 2048 keys) re-parse cleanly with consistent limits
  {
    const manyFiles = [];
    for (let i = 0; i < 750; i++) {
      manyFiles.push({
        path: `src/mod_${String(i).padStart(4, '0')}.runelle`,
        sha256: 'a'.repeat(64),
        size: 100 + i,
      });
    }
    const largeLock = {
      lockVersion: 1,
      offline: true,
      root: { name: 'big-app', version: '1.0.0' },
      packages: [{
        name: 'big-app',
        version: '1.0.0',
        digest: 'sha256:' + 'b'.repeat(64),
        dependencies: {},
        files: manyFiles,
        modules: [],
      }],
    };
    const formatted = lockfile.formatLockfile(largeLock);
    assert.ok(Buffer.byteLength(formatted, 'utf8') > 100000, 'lockfile should exceed 100 KB');
    const reparsed = lockfile.parseLockfile(formatted);
    assert.equal(reparsed.packages[0].files.length, 750);
  }

  // Regression P1 #3: reject unreachable packages, omitted/extra package files, and undeclared stdlib modules
  {
    // 3a: Unreachable package in lockfile -> LockfileMismatch
    const extraPkgLock = JSON.parse(JSON.stringify(lockObj));
    extraPkgLock.packages.push({
      name: 'unreachable-pkg',
      version: '1.0.0',
      digest: 'sha256:' + 'a'.repeat(64),
      dependencies: {},
      files: [{ path: 'runelle.pkg.json', sha256: 'a'.repeat(64), size: 10 }],
      modules: [],
    });
    expectPkgFault(() => runner.checkPackage({
      rootDir: appDir,
      storeDir,
      stdlibDir: localStdlibDir,
      lockfileText: lockfile.formatLockfile(extraPkgLock),
    }), 'LockfileMismatch');

    // 3b: Omitted file record in lockfile -> TamperedDigest
    const omittedFileLock = JSON.parse(JSON.stringify(lockObj));
    const appLocked = omittedFileLock.packages.find(p => p.name === 'demo-app');
    appLocked.files = appLocked.files.filter(f => f.path !== 'src/main.runelle');
    expectPkgFault(() => runner.checkPackage({
      rootDir: appDir,
      storeDir,
      stdlibDir: localStdlibDir,
      lockfileText: lockfile.formatLockfile(omittedFileLock),
    }), 'TamperedDigest');

    // 3c: Extra untracked file dropped into package dir -> TamperedDigest
    const extraFile = path.join(appDir, 'src', 'untracked.runelle');
    fs.writeFileSync(extraFile, 'module rogue export fn x()->Int { return 0 }\n', 'utf8');
    try {
      expectPkgFault(() => runner.checkPackage({
        rootDir: appDir,
        storeDir,
        stdlibDir: localStdlibDir,
      }), 'TamperedDigest');
    } finally {
      fs.rmSync(extraFile, { force: true });
    }

    // 3d: Undeclared stdlib module in lockfile -> LockfileMismatch
    const asciiSrc = fs.readFileSync(path.join(__dirname, 'stdlib', 'ascii.runelle'));
    fs.writeFileSync(path.join(localStdlibDir, 'ascii.runelle'), asciiSrc);
    const undeclaredStdLock = JSON.parse(JSON.stringify(lockObj));
    undeclaredStdLock.stdlib.push({
      name: 'ascii',
      path: 'ascii.runelle',
      sha256: require('./stdlib/codec').sha256Hex(asciiSrc),
      size: asciiSrc.length,
    });
    expectPkgFault(() => runner.checkPackage({
      rootDir: appDir,
      storeDir,
      stdlibDir: localStdlibDir,
      lockfileText: lockfile.formatLockfile(undeclaredStdLock),
    }), 'LockfileMismatch');
  }

  // Regression P2 #11 & RC-P2: compiler/verify.ps1 includes all non-Darwin *.test.js files
  {
    const verifyPs1 = fs.readFileSync(path.join(__dirname, 'compiler', 'verify.ps1'), 'utf8');
    assert.ok(verifyPs1.includes("'stdlib.test.js'"), 'compiler/verify.ps1 must include stdlib.test.js');
    assert.ok(verifyPs1.includes("'pkg.test.js'"), 'compiler/verify.ps1 must include pkg.test.js');
    for (const requiredTest of [
      'cli-diagnostics-stdlib.test.js',
      'compiler/opt/opt.test.js',
      'compiler/scalar.test.js',
      'decimal.test.js',
      'escaping-enums.test.js',
      'example-backends.test.js',
      'm1-m2-parity.test.js',
      'prelink-validate.test.js',
      'provenance-ledger.test.js',
      'runtime/app/app.test.js',
      'runtime/concurrency/concurrency.test.js',
      'runtime/tensor/tensor.test.js',
      'system.test.js',
      'tests/m11-abi.test.js',
      'tests/m8-types.test.js',
      'tests/m9-memory.test.js',
      'tools/diagnostics/diagnostics.test.js',
      'tools/lsp/lsp.test.js',
      'tools/profiler/profiler.test.js',
      'typed-ir-abi-diff.test.js',
    ]) {
      assert.ok(verifyPs1.includes(`'${requiredTest}'`), `compiler/verify.ps1 must include ${requiredTest}`);
    }
  }

  // Regression RC-P1: verifyLockfile / runPackage enforce the exact same maxDepth (32),
  // maxPackages (64), and deterministic topological ordering checks as buildLockfile!
  {
    // 1. 34-package chain p0 -> p1 -> ... -> p33 exceeds maxDepth=32 on BOTH buildLockfile and runPackage
    const chainStore = path.join(tmpRoot, 'chain34-store');
    const chainRoot = path.join(tmpRoot, 'chain34-root');
    const chainLockPkgsRootFirst = [];
    for (let i = 0; i < 34; i++) {
      const name = 'p' + i;
      const deps = i < 33 ? { ['p' + (i + 1)]: '^1.0.0' } : {};
      const manifestObj = {
        schemaVersion: 1,
        name,
        version: '1.0.0',
        ...(i === 0 ? { entry: 'main.runelle' } : {}),
        modules: [],
        dependencies: deps,
      };
      const pkgDir = i === 0 ? chainRoot : path.join(chainStore, `${name}@1.0.0`);
      const filesMap = {
        'runelle.pkg.json': JSON.stringify(manifestObj),
        ...(i === 0 ? { 'main.runelle': 'program return 41\n' } : {}),
      };
      writeFiles(pkgDir, filesMap);
      const parsedM = manifest.parseManifest(filesMap['runelle.pkg.json']);
      const byteMap = new Map(Object.entries(filesMap).map(([k, v]) => [k, Buffer.from(v, 'utf8')]));
      const rec = lockfile.computePackageContentRecordFromBytes(parsedM, byteMap);
      const lockDeps = {};
      if (i < 33) lockDeps['p' + (i + 1)] = { constraint: '^1.0.0', version: '1.0.0' };
      chainLockPkgsRootFirst.push({
        name,
        version: '1.0.0',
        digest: rec.digest,
        dependencies: lockDeps,
        files: rec.files,
        modules: [],
        ...(i === 0 ? { entry: 'main.runelle' } : {}),
      });
    }
    expectPkgFault(() => runner.buildLockfile({ rootDir: chainRoot, storeDir: chainStore }), 'GraphLimit');
    const forgedChainLockRootFirst = lockfile.formatLockfile({
      lockVersion: 1,
      offline: true,
      root: { name: 'p0', version: '1.0.0' },
      packages: chainLockPkgsRootFirst,
    });
    expectPkgFault(() => runner.runPackage({
      rootDir: chainRoot,
      storeDir: chainStore,
      lockfileText: forgedChainLockRootFirst,
    }), 'GraphLimit');
    const forgedChainLockTopo = lockfile.formatLockfile({
      lockVersion: 1,
      offline: true,
      root: { name: 'p0', version: '1.0.0' },
      packages: [...chainLockPkgsRootFirst].reverse(),
    });
    expectPkgFault(() => runner.runPackage({
      rootDir: chainRoot,
      storeDir: chainStore,
      lockfileText: forgedChainLockTopo,
    }), 'GraphLimit');

    // 2. 65-package 2-level tree (1 root + 4 hubs + 60 leaves, depth=3 <= 32, deps/pkg <= 15 <= 32)
    // exceeds maxPackages=64 on BOTH buildLockfile and verifyLockfile/runPackage
    const fanStore = path.join(tmpRoot, 'fan65-store');
    const fanRoot = path.join(tmpRoot, 'fan65-root');
    const fanRootDeps = {};
    const fanLockDeps = {};
    const fanLockPkgs = [];
    for (let h = 1; h <= 4; h++) {
      const hubName = 'hub' + h;
      fanRootDeps[hubName] = '^1.0.0';
      fanLockDeps[hubName] = { constraint: '^1.0.0', version: '1.0.0' };
      const hubDeps = {};
      const hubLockDeps = {};
      for (let j = 1; j <= 15; j++) {
        const leafName = `leaf${h}_${String(j).padStart(2, '0')}`;
        hubDeps[leafName] = '^1.0.0';
        hubLockDeps[leafName] = { constraint: '^1.0.0', version: '1.0.0' };
        const mText = JSON.stringify({ schemaVersion: 1, name: leafName, version: '1.0.0', modules: [], dependencies: {} });
        writeFiles(path.join(fanStore, `${leafName}@1.0.0`), { 'runelle.pkg.json': mText });
        const rec = lockfile.computePackageContentRecordFromBytes(
          manifest.parseManifest(mText),
          new Map([['runelle.pkg.json', Buffer.from(mText, 'utf8')]])
        );
        fanLockPkgs.push({
          name: leafName,
          version: '1.0.0',
          digest: rec.digest,
          dependencies: {},
          files: rec.files,
          modules: [],
        });
      }
      const hubText = JSON.stringify({ schemaVersion: 1, name: hubName, version: '1.0.0', modules: [], dependencies: hubDeps });
      writeFiles(path.join(fanStore, `${hubName}@1.0.0`), { 'runelle.pkg.json': hubText });
      const hubRec = lockfile.computePackageContentRecordFromBytes(
        manifest.parseManifest(hubText),
        new Map([['runelle.pkg.json', Buffer.from(hubText, 'utf8')]])
      );
      fanLockPkgs.push({
        name: hubName,
        version: '1.0.0',
        digest: hubRec.digest,
        dependencies: hubLockDeps,
        files: hubRec.files,
        modules: [],
      });
    }
    const fanRootManifestText = JSON.stringify({
      schemaVersion: 1,
      name: 'fan-root',
      version: '1.0.0',
      entry: 'main.runelle',
      modules: [],
      dependencies: fanRootDeps,
    });
    writeFiles(fanRoot, {
      'runelle.pkg.json': fanRootManifestText,
      'main.runelle': 'program return 41\n',
    });
    const fanRootRec = lockfile.computePackageContentRecordFromBytes(
      manifest.parseManifest(fanRootManifestText),
      new Map([
        ['runelle.pkg.json', Buffer.from(fanRootManifestText, 'utf8')],
        ['main.runelle', Buffer.from('program return 41\n', 'utf8')],
      ])
    );
    fanLockPkgs.push({
      name: 'fan-root',
      version: '1.0.0',
      digest: fanRootRec.digest,
      dependencies: fanLockDeps,
      files: fanRootRec.files,
      modules: [],
      entry: 'main.runelle',
    });
    assert.equal(fanLockPkgs.length, 65);
    expectPkgFault(() => runner.buildLockfile({ rootDir: fanRoot, storeDir: fanStore }), 'GraphLimit');
    const forgedFanLock = lockfile.formatLockfile({
      lockVersion: 1,
      offline: true,
      root: { name: 'fan-root', version: '1.0.0' },
      packages: fanLockPkgs,
    });
    expectPkgFault(() => runner.runPackage({
      rootDir: fanRoot,
      storeDir: fanStore,
      lockfileText: forgedFanLock,
    }), 'GraphLimit');

    // 3. Reversed (root-first) package order on an otherwise valid lockfile is rejected with LockfileMismatch
    const reversedValidLock = JSON.parse(JSON.stringify(lockObj));
    reversedValidLock.packages.reverse();
    expectPkgFault(() => runner.runPackage({
      rootDir: appDir,
      storeDir,
      stdlibDir: localStdlibDir,
      lockfileText: lockfile.formatLockfile(reversedValidLock),
    }), 'LockfileMismatch');
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log('Package ecosystem M13 checks passed');
