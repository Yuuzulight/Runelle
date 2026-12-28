'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseJson, canonicalStringify } = require('../stdlib/json');
const { sha256Hex } = require('../stdlib/codec');
const { StdlibFault } = require('../stdlib/errors');
const { PkgFault, assertNoNetworkSpec, assertNoNetworkKeys } = require('./errors');
const {
  MANIFEST_FILENAME,
  MAX_MANIFEST_BYTES,
  validateRelativeRunellePath,
  loadManifestFromDir,
  readBoundedFile,
} = require('./manifest');
const { parseVersion, parseConstraint, satisfies, resolveGraph } = require('./semver');

const LOCKFILE_FILENAME = 'runelle.lock.json';
const LOCK_VERSION = 1;
const MAX_LOCKFILE_BYTES = 262144;
const MAX_SOURCE_FILE_BYTES = 32768;
const SHA256_PREFIX_RE = /^sha256:[0-9a-f]{64}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Safely resolve and read a regular file strictly inside baseDir (no symlink escape).
function readPackageFileSafe(baseDir, relPath, maxBytes = MAX_SOURCE_FILE_BYTES) {
  if (relPath !== MANIFEST_FILENAME) {
    validateRelativeRunellePath(relPath, 'file');
  }
  const resolvedBase = path.resolve(baseDir);
  const segments = relPath.split('/');
  let cur = resolvedBase;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        throw new PkgFault('FileNotFound', `missing file ${relPath}`, { path: relPath });
      }
      throw err;
    }
    if (lst.isSymbolicLink()) {
      throw new PkgFault('PathEscape', `symbolic link forbidden in package: ${relPath}`, { path: relPath });
    }
  }
  const relCheck = path.relative(resolvedBase, cur);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new PkgFault('PathEscape', `path escapes package root: ${relPath}`, { path: relPath });
  }
  return readBoundedFile(cur, maxBytes);
}

function collectDeclaredFiles(manifest) {
  const set = new Set([MANIFEST_FILENAME]);
  if (manifest.entry) set.add(manifest.entry);
  for (const mod of manifest.modules) set.add(mod);
  return [...set].sort(compareStrings);
}

function computePackageContentRecord(pkgDir, manifest) {
  const filePaths = collectDeclaredFiles(manifest);
  const files = filePaths.map(relPath => {
    const limit = relPath === MANIFEST_FILENAME ? MAX_MANIFEST_BYTES : MAX_SOURCE_FILE_BYTES;
    const bytes = readPackageFileSafe(pkgDir, relPath, limit);
    return {
      path: relPath,
      sha256: sha256Hex(bytes),
      size: bytes.length,
    };
  });
  const preimage = canonicalStringify({
    files,
    name: manifest.name,
    version: manifest.version,
  });
  const digest = 'sha256:' + sha256Hex(Buffer.from(preimage, 'utf8'));
  return { files, digest };
}

function discoverOfflineCatalog(storeDir) {
  const catalog = new Map();
  const packageDirs = new Map(); // "name@version" -> dirPath
  if (!storeDir) return { catalog, packageDirs };

  let stat;
  try {
    stat = fs.statSync(storeDir);
  } catch {
    throw new PkgFault('StoreNotFound', 'offline package store directory does not exist');
  }
  if (!stat.isDirectory()) {
    throw new PkgFault('StoreNotFound', 'offline package store path is not a directory');
  }

  function registerDir(dirPath) {
    const { manifest } = loadManifestFromDir(dirPath);
    const key = `${manifest.name}@${manifest.version}`;
    if (packageDirs.has(key)) {
      throw new PkgFault('CatalogDuplicate', `duplicate offline package ${key}`);
    }
    packageDirs.set(key, dirPath);
    if (!catalog.has(manifest.name)) catalog.set(manifest.name, []);
    catalog.get(manifest.name).push(manifest);
  }

  // Deterministic breadth-first scan up to depth 2 under storeDir.
  const level1 = fs.readdirSync(storeDir, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name)
    .sort(compareStrings);

  for (const name1 of level1) {
    const dir1 = path.join(storeDir, name1);
    if (fs.existsSync(path.join(dir1, MANIFEST_FILENAME))) {
      registerDir(dir1);
      continue;
    }
    const level2 = fs.readdirSync(dir1, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => e.name)
      .sort(compareStrings);
    for (const name2 of level2) {
      const dir2 = path.join(dir1, name2);
      if (fs.existsSync(path.join(dir2, MANIFEST_FILENAME))) {
        registerDir(dir2);
      }
    }
  }
  return { catalog, packageDirs };
}

function collectStdlibRecords(packages, stdlibDir) {
  const names = new Set();
  for (const pkg of packages) {
    for (const name of (pkg.stdlib || [])) names.add(name);
  }
  const sorted = [...names].sort(compareStrings);
  if (sorted.length === 0) return [];
  const baseDir = stdlibDir || path.resolve(__dirname, '..', 'stdlib');
  return sorted.map(name => {
    const relPath = `${name}.runelle`;
    const bytes = readPackageFileSafe(baseDir, relPath, MAX_SOURCE_FILE_BYTES);
    return {
      name,
      path: relPath,
      sha256: sha256Hex(bytes),
      size: bytes.length,
    };
  });
}

function formatLockfile(lockObj) {
  return canonicalStringify(lockObj, { indent: 2, maxBytes: MAX_LOCKFILE_BYTES }) + '\n';
}

function generateLockfile({ rootDir, storeDir, stdlibDir }) {
  const { manifest: rootManifest } = loadManifestFromDir(rootDir);
  const { catalog, packageDirs } = discoverOfflineCatalog(storeDir);
  const resolved = resolveGraph({ root: rootManifest, catalog });

  const lockPackages = resolved.packages.map(pkg => {
    const isRoot = pkg.name === rootManifest.name;
    const pkgDir = isRoot ? rootDir : packageDirs.get(`${pkg.name}@${pkg.version}`);
    if (!pkgDir) {
      throw new PkgFault('MissingDependency', `cannot locate directory for ${pkg.name}@${pkg.version}`);
    }
    const { files, digest } = computePackageContentRecord(pkgDir, pkg);
    const deps = Object.create(null);
    for (const depName of Object.keys(pkg.dependencies || {}).sort(compareStrings)) {
      const depPkg = resolved.byName.get(depName);
      deps[depName] = {
        constraint: pkg.dependencies[depName],
        version: depPkg.version,
      };
    }
    return {
      dependencies: deps,
      digest,
      ...(pkg.entry ? { entry: pkg.entry } : {}),
      files,
      modules: pkg.modules,
      name: pkg.name,
      ...(pkg.stdlib && pkg.stdlib.length ? { stdlib: pkg.stdlib } : {}),
      version: pkg.version,
    };
  });

  const stdlibRecords = collectStdlibRecords(resolved.packages, stdlibDir);

  const lockfile = {
    lockVersion: LOCK_VERSION,
    offline: true,
    packages: lockPackages,
    root: {
      name: rootManifest.name,
      version: rootManifest.version,
    },
    ...(stdlibRecords.length ? { stdlib: stdlibRecords } : {}),
  };

  const text = formatLockfile(lockfile);
  const lockfileDigest = 'sha256:' + sha256Hex(Buffer.from(text, 'utf8'));
  return {
    lockfile,
    text,
    lockfileDigest,
    resolvedOrder: resolved.order,
    packageDirs,
  };
}

function parseLockfile(input) {
  let raw;
  try {
    raw = parseJson(input, { maxBytes: MAX_LOCKFILE_BYTES, maxDepth: 12, maxKeys: 2048 });
  } catch (err) {
    if (err instanceof StdlibFault) {
      throw new PkgFault('LockfileJson', err.message, { cause: err.code });
    }
    throw err;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PkgFault('LockfileSchema', 'lockfile root must be an object');
  }
  assertNoNetworkKeys(raw, LOCKFILE_FILENAME);
  const allowedTop = new Set(['lockVersion', 'offline', 'root', 'packages', 'stdlib']);
  for (const key of Object.keys(raw)) {
    if (!allowedTop.has(key)) {
      throw new PkgFault('LockfileSchema', `unknown lockfile field: ${key}`);
    }
  }
  if (raw.lockVersion !== LOCK_VERSION) {
    throw new PkgFault('LockfileSchema', `lockVersion must be ${LOCK_VERSION}`);
  }
  if (raw.offline !== true) {
    throw new PkgFault('NetworkDisallowed', 'lockfile must declare offline: true');
  }
  if (!raw.root || typeof raw.root !== 'object' || typeof raw.root.name !== 'string' || typeof raw.root.version !== 'string') {
    throw new PkgFault('LockfileSchema', 'invalid lockfile root metadata');
  }
  parseVersion(raw.root.version);
  if (!Array.isArray(raw.packages) || raw.packages.length === 0) {
    throw new PkgFault('LockfileSchema', 'lockfile packages must be a non-empty array');
  }
  const seenNames = new Set();
  for (const pkg of raw.packages) {
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
      throw new PkgFault('LockfileSchema', 'lockfile package entry must be an object');
    }
    assertNoNetworkKeys(pkg, `lockfile.packages.${pkg.name || '?'}`);
    if (typeof pkg.name !== 'string' || typeof pkg.version !== 'string') {
      throw new PkgFault('LockfileSchema', 'lockfile package missing name or version');
    }
    parseVersion(pkg.version);
    if (seenNames.has(pkg.name)) {
      throw new PkgFault('LockfileSchema', `duplicate package in lockfile: ${pkg.name}`);
    }
    seenNames.add(pkg.name);
    if (typeof pkg.digest !== 'string' || !SHA256_PREFIX_RE.test(pkg.digest)) {
      throw new PkgFault('LockfileSchema', `invalid package digest for ${pkg.name}`);
    }
    if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
      throw new PkgFault('LockfileSchema', `lockfile package ${pkg.name} missing files list`);
    }
    for (const f of pkg.files) {
      if (!f || typeof f !== 'object' || typeof f.path !== 'string' ||
          typeof f.sha256 !== 'string' || !SHA256_HEX_RE.test(f.sha256) ||
          !Number.isInteger(f.size) || f.size < 0) {
        throw new PkgFault('LockfileSchema', `invalid file record in ${pkg.name}`);
      }
      assertNoNetworkSpec(f.path, `lockfile.${pkg.name}.files`);
    }
    if (!pkg.dependencies || typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies)) {
      throw new PkgFault('LockfileSchema', `invalid dependencies object in ${pkg.name}`);
    }
    for (const [depName, depInfo] of Object.entries(pkg.dependencies)) {
      if (!depInfo || typeof depInfo !== 'object' || typeof depInfo.constraint !== 'string' || typeof depInfo.version !== 'string') {
        throw new PkgFault('LockfileSchema', `invalid dependency entry ${depName} in ${pkg.name}`);
      }
      assertNoNetworkSpec(depInfo.constraint, `lockfile.${pkg.name}.dependencies.${depName}`);
      parseConstraint(depInfo.constraint);
      parseVersion(depInfo.version);
    }
  }
  if (raw.stdlib !== undefined) {
    if (!Array.isArray(raw.stdlib)) {
      throw new PkgFault('LockfileSchema', 'lockfile stdlib must be an array');
    }
    for (const entry of raw.stdlib) {
      if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' ||
          typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' ||
          !SHA256_HEX_RE.test(entry.sha256) || !Number.isInteger(entry.size) || entry.size < 0) {
        throw new PkgFault('LockfileSchema', 'invalid stdlib record in lockfile');
      }
    }
  }
  return raw;
}

function verifyLockfile({ rootDir, storeDir, stdlibDir, lockfileText }) {
  const lock = parseLockfile(lockfileText);
  const { manifest: rootManifest } = loadManifestFromDir(rootDir);
  if (lock.root.name !== rootManifest.name || lock.root.version !== rootManifest.version) {
    throw new PkgFault('LockfileMismatch', 'lockfile root does not match runelle.pkg.json');
  }

  const byName = new Map(lock.packages.map(p => [p.name, p]));
  const rootEntry = byName.get(rootManifest.name);
  if (!rootEntry) {
    throw new PkgFault('LockfileMismatch', 'root package missing from lockfile packages');
  }

  // Verify root manifest dependencies have not drifted from lockfile.
  const manifestDepKeys = Object.keys(rootManifest.dependencies).sort(compareStrings);
  const lockDepKeys = Object.keys(rootEntry.dependencies).sort(compareStrings);
  if (manifestDepKeys.length !== lockDepKeys.length ||
      manifestDepKeys.some((k, i) => k !== lockDepKeys[i] ||
        rootManifest.dependencies[k] !== rootEntry.dependencies[k].constraint)) {
    throw new PkgFault('LockfileMismatch', 'root manifest dependencies differ from lockfile');
  }

  // Verify every locked dependency exists, satisfies its constraint, and forms a DAG.
  const color = new Map();
  const stack = [];
  function checkDag(name) {
    color.set(name, 1);
    stack.push(name);
    const pkg = byName.get(name);
    for (const depName of Object.keys(pkg.dependencies).sort(compareStrings)) {
      const depSpec = pkg.dependencies[depName];
      const depPkg = byName.get(depName);
      if (!depPkg) {
        throw new PkgFault('MissingDependency', `lockfile references missing package: ${depName}`, {
          package: depName,
          requiredBy: name,
        });
      }
      if (depPkg.version !== depSpec.version || !satisfies(depPkg.version, depSpec.constraint)) {
        throw new PkgFault('VersionConflict', `lockfile version ${depPkg.version} violates ${depSpec.constraint} for ${depName}`);
      }
      const state = color.get(depName) || 0;
      if (state === 1) {
        const cycle = [...stack.slice(stack.indexOf(depName)), depName];
        throw new PkgFault('DependencyCycle', `cycle in lockfile: ${cycle.join(' -> ')}`, { cycle });
      }
      if (state === 0) checkDag(depName);
    }
    stack.pop();
    color.set(name, 2);
  }
  checkDag(rootManifest.name);

  // Locate offline store packages and verify every single file & package SHA-256 digest!
  const { packageDirs } = discoverOfflineCatalog(storeDir);
  const resolvedDirs = new Map();

  for (const lockedPkg of lock.packages) {
    const isRoot = lockedPkg.name === rootManifest.name;
    const pkgDir = isRoot ? rootDir : packageDirs.get(`${lockedPkg.name}@${lockedPkg.version}`);
    if (!pkgDir) {
      throw new PkgFault('MissingDependency', `offline package ${lockedPkg.name}@${lockedPkg.version} not found in store`, {
        package: lockedPkg.name,
        version: lockedPkg.version,
      });
    }
    resolvedDirs.set(lockedPkg.name, pkgDir);

    // Verify each locked file's exact SHA-256 and byte length BEFORE trusting manifest/sources.
    for (const expectedFile of lockedPkg.files) {
      const limit = expectedFile.path === MANIFEST_FILENAME ? MAX_MANIFEST_BYTES : MAX_SOURCE_FILE_BYTES;
      const actualBytes = readPackageFileSafe(pkgDir, expectedFile.path, limit);
      const actualSha = sha256Hex(actualBytes);
      if (actualBytes.length !== expectedFile.size || actualSha !== expectedFile.sha256) {
        throw new PkgFault('TamperedDigest', `file digest mismatch in ${lockedPkg.name}: ${expectedFile.path}`, {
          package: lockedPkg.name,
          path: expectedFile.path,
          expected: expectedFile.sha256,
          actual: actualSha,
        });
      }
    }

    // Re-load live manifest and verify file set, metadata & canonical package digest match exactly.
    const { manifest: liveManifest } = loadManifestFromDir(pkgDir);
    if (liveManifest.name !== lockedPkg.name || liveManifest.version !== lockedPkg.version) {
      throw new PkgFault('TamperedDigest', `manifest identity mismatch for ${lockedPkg.name}`);
    }
    const liveDeps = Object.keys(liveManifest.dependencies).sort(compareStrings);
    const lockedDeps = Object.keys(lockedPkg.dependencies).sort(compareStrings);
    if (liveDeps.length !== lockedDeps.length ||
        liveDeps.some((k, i) => k !== lockedDeps[i] ||
          liveManifest.dependencies[k] !== lockedPkg.dependencies[k].constraint)) {
      throw new PkgFault('LockfileMismatch', `manifest dependencies differ from lockfile for ${lockedPkg.name}`);
    }
    const lockedMods = Array.isArray(lockedPkg.modules) ? lockedPkg.modules : [];
    if (liveManifest.modules.length !== lockedMods.length ||
        liveManifest.modules.some((m, i) => m !== lockedMods[i]) ||
        (liveManifest.entry || undefined) !== (lockedPkg.entry || undefined)) {
      throw new PkgFault('LockfileMismatch', `manifest entry/modules differ from lockfile for ${lockedPkg.name}`);
    }
    const liveStdlib = liveManifest.stdlib || [];
    const lockedStdlib = lockedPkg.stdlib || [];
    if (liveStdlib.length !== lockedStdlib.length ||
        liveStdlib.some((s, i) => s !== lockedStdlib[i])) {
      throw new PkgFault('LockfileMismatch', `manifest stdlib differs from lockfile for ${lockedPkg.name}`);
    }
    const recomputed = computePackageContentRecord(pkgDir, liveManifest);
    if (recomputed.digest !== lockedPkg.digest) {
      throw new PkgFault('TamperedDigest', `package content digest mismatch for ${lockedPkg.name}@${lockedPkg.version}`, {
        package: lockedPkg.name,
        expected: lockedPkg.digest,
        actual: recomputed.digest,
      });
    }
  }

  // Verify every declared stdlib module across all packages is locked and verified.
  const requiredStdlib = new Set();
  for (const lockedPkg of lock.packages) {
    for (const name of (lockedPkg.stdlib || [])) requiredStdlib.add(name);
  }
  const lockedStdlibMap = new Map((lock.stdlib || []).map(e => [e.name, e]));
  for (const reqName of requiredStdlib) {
    if (!lockedStdlibMap.has(reqName)) {
      throw new PkgFault('LockfileMismatch', `required stdlib module missing from lockfile: ${reqName}`);
    }
  }

  // Verify declared stdlib modules against local stdlibDir digests.
  if (lock.stdlib && lock.stdlib.length > 0) {
    const baseDir = stdlibDir || path.resolve(__dirname, '..', 'stdlib');
    for (const entry of lock.stdlib) {
      const actualBytes = readPackageFileSafe(baseDir, entry.path, MAX_SOURCE_FILE_BYTES);
      const actualSha = sha256Hex(actualBytes);
      if (actualBytes.length !== entry.size || actualSha !== entry.sha256) {
        throw new PkgFault('TamperedDigest', `stdlib digest mismatch for ${entry.path}`, {
          stdlib: entry.name,
          expected: entry.sha256,
          actual: actualSha,
        });
      }
    }
  }

  const canonicalText = formatLockfile(lock);
  const lockfileDigest = 'sha256:' + sha256Hex(Buffer.from(canonicalText, 'utf8'));
  return {
    lockfile: lock,
    lockfileDigest,
    resolvedOrder: lock.packages.map(p => p.name),
    packageDirs: resolvedDirs,
  };
}

module.exports = {
  LOCKFILE_FILENAME,
  LOCK_VERSION,
  MAX_LOCKFILE_BYTES,
  readPackageFileSafe,
  computePackageContentRecord,
  discoverOfflineCatalog,
  formatLockfile,
  generateLockfile,
  parseLockfile,
  verifyLockfile,
};
