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
  parseManifest,
  loadManifestFromDir,
  readBoundedFile,
} = require('./manifest');
const {
  DEFAULT_MAX_PACKAGES,
  DEFAULT_MAX_DEPTH,
  parseVersion,
  parseConstraint,
  satisfies,
  verifyAcyclicAndDepth,
  computeTopologicalOrder,
  resolveGraph,
} = require('./semver');

const LOCKFILE_FILENAME = 'runelle.lock.json';
const LOCK_VERSION = 1;
const MAX_LOCKFILE_BYTES = 262144;
const LOCKFILE_JSON_OPTIONS = Object.freeze({
  maxBytes: MAX_LOCKFILE_BYTES,
  maxDepth: 12,
  maxKeys: 16384,
  maxNodes: 32768,
  maxArrayLength: 4096,
});
const MAX_SOURCE_FILE_BYTES = 32768;
const MAX_PACKAGE_FILES = 256;
const SHA256_PREFIX_RE = /^sha256:[0-9a-f]{64}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const STDLIB_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const ALLOWED_PACKAGE_KEYS = new Set([
  'name',
  'version',
  'digest',
  'dependencies',
  'files',
  'modules',
  'entry',
  'stdlib',
]);

function escapesBase(rel) {
  if (path.isAbsolute(rel)) return true;
  const firstSeg = rel.split(path.sep)[0];
  return firstSeg === '..';
}

function computeExcludedRootPaths(rootDir, lockfilePath) {
  const excluded = new Set([LOCKFILE_FILENAME]);
  if (lockfilePath) {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedLock = path.resolve(lockfilePath);
    const rel = path.relative(resolvedRoot, resolvedLock);
    if (rel && !escapesBase(rel)) {
      excluded.add(rel.split(path.sep).join('/'));
    }
  }
  return excluded;
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Safely resolve and read a regular file strictly inside baseDir (no symlink escape).
function readPackageFileSafe(baseDir, relPath, maxBytes = MAX_SOURCE_FILE_BYTES, allowAnyFilename = false) {
  if (!allowAnyFilename && relPath !== MANIFEST_FILENAME) {
    validateRelativeRunellePath(relPath, 'file');
  }
  const resolvedBase = path.resolve(baseDir);
  const segments = relPath.split('/');
  let cur = resolvedBase;
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new PkgFault('PathEscape', `invalid relative path segment: ${relPath}`, { path: relPath });
    }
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
  if (escapesBase(relCheck)) {
    throw new PkgFault('PathEscape', `path escapes package root: ${relPath}`, { path: relPath });
  }
  return readBoundedFile(cur, maxBytes);
}

// Recursively scan and read EVERY file inside pkgDir ONCE into an in-memory Map<relPath, Buffer>.
// Rejects symlinks and non-regular files anywhere under pkgDir.
function readPackageInventory(pkgDir, { excludeLockfile = false, excludeRelPaths = null } = {}) {
  const resolvedBase = path.resolve(pkgDir);
  const baseStat = fs.lstatSync(resolvedBase);
  if (baseStat.isSymbolicLink()) {
    throw new PkgFault('PathEscape', 'package directory cannot be a symbolic link');
  }
  if (!baseStat.isDirectory()) {
    throw new PkgFault('FileInvalid', 'package path is not a directory');
  }

  const excluded = excludeRelPaths ? new Set(excludeRelPaths) : new Set();
  if (excludeLockfile) excluded.add(LOCKFILE_FILENAME);

  const relPaths = [];
  function walk(dirPath, relPrefix) {
    const entries = fs.readdirSync(dirPath).sort(compareStrings);
    for (const entryName of entries) {
      const rel = relPrefix ? `${relPrefix}/${entryName}` : entryName;
      const full = path.join(dirPath, entryName);
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        throw new PkgFault('PathEscape', `symbolic link forbidden in package: ${rel}`, { path: rel });
      }
      if (lst.isDirectory()) {
        walk(full, rel);
      } else if (lst.isFile()) {
        // Only exclude exact regular file paths (never a directory or symlink).
        if (excluded.has(rel)) continue;
        relPaths.push(rel);
        if (relPaths.length > MAX_PACKAGE_FILES) {
          throw new PkgFault('FileLimit', `package exceeds max file count (${MAX_PACKAGE_FILES})`);
        }
      } else {
        throw new PkgFault('FileInvalid', `unsupported non-regular file in package: ${rel}`, { path: rel });
      }
    }
  }
  walk(resolvedBase, '');
  relPaths.sort(compareStrings);

  const fileBytes = new Map();
  for (const rel of relPaths) {
    const limit = rel === MANIFEST_FILENAME ? MAX_MANIFEST_BYTES : MAX_SOURCE_FILE_BYTES;
    const bytes = readPackageFileSafe(resolvedBase, rel, limit, true);
    fileBytes.set(rel, bytes);
  }
  return fileBytes;
}

function computePackageContentRecordFromBytes(manifest, fileBytes) {
  // Ensure every declared manifest file is present in the scanned inventory.
  const required = [MANIFEST_FILENAME];
  if (manifest.entry) required.push(manifest.entry);
  for (const mod of manifest.modules) required.push(mod);
  for (const reqPath of required) {
    if (!fileBytes.has(reqPath)) {
      throw new PkgFault('FileNotFound', `missing declared package file: ${reqPath}`, { path: reqPath });
    }
  }

  const filePaths = [...fileBytes.keys()].sort(compareStrings);
  const files = filePaths.map(relPath => {
    const bytes = fileBytes.get(relPath);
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

function computePackageContentRecord(pkgDir, manifest, options = {}) {
  const fileBytes = readPackageInventory(pkgDir, options);
  const record = computePackageContentRecordFromBytes(manifest, fileBytes);
  return { ...record, fileBytes };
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
  const verifiedStdlibFiles = new Map();
  if (sorted.length === 0) return { records: [], verifiedStdlibFiles };
  const baseDir = stdlibDir || path.resolve(__dirname, '..', 'stdlib');
  const records = sorted.map(name => {
    const relPath = `${name}.runelle`;
    const bytes = readPackageFileSafe(baseDir, relPath, MAX_SOURCE_FILE_BYTES);
    verifiedStdlibFiles.set(name, bytes);
    return {
      name,
      path: relPath,
      sha256: sha256Hex(bytes),
      size: bytes.length,
    };
  });
  return { records, verifiedStdlibFiles };
}

function formatLockfile(lockObj) {
  // Reserve 1 byte for trailing newline so formatted output is always <= MAX_LOCKFILE_BYTES
  // and always reparseable by parseLockfile under identical limits.
  return canonicalStringify(lockObj, {
    ...LOCKFILE_JSON_OPTIONS,
    maxBytes: MAX_LOCKFILE_BYTES - 1,
    indent: 2,
  }) + '\n';
}

function generateLockfile({
  rootDir,
  storeDir,
  stdlibDir,
  lockfilePath,
  maxPackages = DEFAULT_MAX_PACKAGES,
  maxDepth = DEFAULT_MAX_DEPTH,
}) {
  // Read root package inventory ONCE and parse root manifest directly from verified bytes.
  const excludeRelPaths = computeExcludedRootPaths(rootDir, lockfilePath);
  const rootInventory = readPackageInventory(rootDir, { excludeRelPaths });
  const rootManifestBytes = rootInventory.get(MANIFEST_FILENAME);
  if (!rootManifestBytes) {
    throw new PkgFault('FileNotFound', `missing ${MANIFEST_FILENAME}`);
  }
  const rootManifest = parseManifest(rootManifestBytes);

  const { catalog, packageDirs } = discoverOfflineCatalog(storeDir);
  const resolved = resolveGraph({ root: rootManifest, catalog, maxPackages, maxDepth });

  const verifiedPackageFiles = new Map();
  const lockPackages = resolved.packages.map(pkg => {
    const isRoot = pkg.name === rootManifest.name;
    const pkgDir = isRoot ? rootDir : packageDirs.get(`${pkg.name}@${pkg.version}`);
    if (!pkgDir) {
      throw new PkgFault('MissingDependency', `cannot locate directory for ${pkg.name}@${pkg.version}`);
    }
    const fileBytes = isRoot ? rootInventory : readPackageInventory(pkgDir, { excludeLockfile: false });
    const { files, digest } = computePackageContentRecordFromBytes(pkg, fileBytes);
    verifiedPackageFiles.set(pkg.name, fileBytes);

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

  const { records: stdlibRecords, verifiedStdlibFiles } = collectStdlibRecords(resolved.packages, stdlibDir);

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
    rootManifest,
    text,
    lockfileDigest,
    resolvedOrder: resolved.order,
    packageDirs,
    verifiedPackageFiles,
    verifiedStdlibFiles,
  };
}

function parseLockfile(input) {
  let raw;
  try {
    raw = parseJson(input, LOCKFILE_JSON_OPTIONS);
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
    for (const key of Object.keys(pkg)) {
      if (!ALLOWED_PACKAGE_KEYS.has(key)) {
        throw new PkgFault('LockfileSchema', `unknown lockfile package field: ${key}`);
      }
    }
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
    if (pkg.entry !== undefined) {
      if (typeof pkg.entry !== 'string') {
        throw new PkgFault('LockfileSchema', `invalid entry in ${pkg.name}`);
      }
      validateRelativeRunellePath(pkg.entry, `lockfile.${pkg.name}.entry`);
    }
    if (!Array.isArray(pkg.modules)) {
      throw new PkgFault('LockfileSchema', `lockfile package ${pkg.name} modules must be an array`);
    }
    const seenMods = new Set();
    for (const modPath of pkg.modules) {
      if (typeof modPath !== 'string') {
        throw new PkgFault('LockfileSchema', `invalid module entry in ${pkg.name}`);
      }
      validateRelativeRunellePath(modPath, `lockfile.${pkg.name}.modules`);
      if (seenMods.has(modPath)) {
        throw new PkgFault('LockfileSchema', `duplicate module ${modPath} in ${pkg.name}`);
      }
      seenMods.add(modPath);
    }
    if (pkg.stdlib !== undefined) {
      if (!Array.isArray(pkg.stdlib)) {
        throw new PkgFault('LockfileSchema', `lockfile package ${pkg.name} stdlib must be an array`);
      }
      const seenPkgStd = new Set();
      for (const s of pkg.stdlib) {
        if (typeof s !== 'string' || !STDLIB_NAME_RE.test(s)) {
          throw new PkgFault('LockfileSchema', `invalid stdlib name in ${pkg.name}`);
        }
        if (seenPkgStd.has(s)) {
          throw new PkgFault('LockfileSchema', `duplicate stdlib name ${s} in ${pkg.name}`);
        }
        seenPkgStd.add(s);
      }
    }
    if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
      throw new PkgFault('LockfileSchema', `lockfile package ${pkg.name} missing files list`);
    }
    const seenFiles = new Set();
    for (const f of pkg.files) {
      if (!f || typeof f !== 'object' || typeof f.path !== 'string' ||
          typeof f.sha256 !== 'string' || !SHA256_HEX_RE.test(f.sha256) ||
          !Number.isInteger(f.size) || f.size < 0) {
        throw new PkgFault('LockfileSchema', `invalid file record in ${pkg.name}`);
      }
      if (seenFiles.has(f.path)) {
        throw new PkgFault('LockfileSchema', `duplicate file record ${f.path} in ${pkg.name}`);
      }
      seenFiles.add(f.path);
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
    const seenStd = new Set();
    for (const entry of raw.stdlib) {
      if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' ||
          typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' ||
          !SHA256_HEX_RE.test(entry.sha256) || !Number.isInteger(entry.size) || entry.size < 0) {
        throw new PkgFault('LockfileSchema', 'invalid stdlib record in lockfile');
      }
      if (seenStd.has(entry.name)) {
        throw new PkgFault('LockfileSchema', `duplicate stdlib record in lockfile: ${entry.name}`);
      }
      seenStd.add(entry.name);
    }
  }
  return raw;
}

function verifyLockfile({
  rootDir,
  storeDir,
  stdlibDir,
  lockfileText,
  lockfilePath,
  maxPackages = DEFAULT_MAX_PACKAGES,
  maxDepth = DEFAULT_MAX_DEPTH,
}) {
  const lock = parseLockfile(lockfileText);

  // Read root package inventory ONCE (single-read TOCTOU prevention, excluding default & in-root custom lockfile).
  const excludeRelPaths = computeExcludedRootPaths(rootDir, lockfilePath);
  const rootInventory = readPackageInventory(rootDir, { excludeRelPaths });
  const rootManifestBytes = rootInventory.get(MANIFEST_FILENAME);
  if (!rootManifestBytes) {
    throw new PkgFault('FileNotFound', `missing ${MANIFEST_FILENAME}`);
  }
  const rootManifest = parseManifest(rootManifestBytes);

  if (lock.root.name !== rootManifest.name || lock.root.version !== rootManifest.version) {
    throw new PkgFault('LockfileMismatch', 'lockfile root does not match runelle.pkg.json');
  }

  const byName = new Map(lock.packages.map(p => [p.name, p]));
  const rootEntry = byName.get(rootManifest.name);
  if (!rootEntry) {
    throw new PkgFault('LockfileMismatch', 'root package missing from lockfile packages');
  }

  // Enforce the exact same maxPackages cap as pkg/semver.js resolveGraph.
  if (lock.packages.length > maxPackages) {
    throw new PkgFault('GraphLimit', `resolved package count exceeds maxPackages (${maxPackages})`);
  }

  // Verify root manifest dependencies have not drifted from lockfile.
  const manifestDepKeys = Object.keys(rootManifest.dependencies).sort(compareStrings);
  const lockDepKeys = Object.keys(rootEntry.dependencies).sort(compareStrings);
  if (manifestDepKeys.length !== lockDepKeys.length ||
      manifestDepKeys.some((k, i) => k !== lockDepKeys[i] ||
        rootManifest.dependencies[k] !== rootEntry.dependencies[k].constraint)) {
    throw new PkgFault('LockfileMismatch', 'root manifest dependencies differ from lockfile');
  }

  // Verify every locked dependency exists, satisfies its constraint, forms a DAG,
  // satisfies maxDepth, and EVERY package listed in lock.packages is reachable from root.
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

  if (color.size !== lock.packages.length) {
    const unreachable = lock.packages.map(p => p.name).filter(name => !color.has(name));
    throw new PkgFault('LockfileMismatch', `lockfile contains unreachable package(s): ${unreachable.join(', ')}`, {
      unreachable,
    });
  }

  // Enforce the exact same longest-path maxDepth check and deterministic topological order as pkg/semver.js.
  verifyAcyclicAndDepth(byName, rootManifest.name, maxDepth);
  const expectedOrder = computeTopologicalOrder(byName);
  const suppliedOrder = lock.packages.map(p => p.name);
  if (suppliedOrder.length !== expectedOrder.length ||
      suppliedOrder.some((name, i) => name !== expectedOrder[i])) {
    throw new PkgFault('LockfileMismatch', 'lockfile packages are not in deterministic topological order', {
      expected: expectedOrder,
      actual: suppliedOrder,
    });
  }

  // Locate offline store packages and verify complete file inventory & SHA-256 digests from single-read bytes!
  const { packageDirs } = discoverOfflineCatalog(storeDir);
  const resolvedDirs = new Map();
  const verifiedPackageFiles = new Map();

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

    // Single-read full directory inventory for this package.
    const pkgFileBytes = isRoot ? rootInventory : readPackageInventory(pkgDir, { excludeLockfile: false });

    // Require complete 1-to-1 file inventory matching package directory (no omitted or extra files).
    const actualPaths = [...pkgFileBytes.keys()].sort(compareStrings);
    const lockedPaths = lockedPkg.files.map(f => f.path).slice().sort(compareStrings);
    if (actualPaths.length !== lockedPaths.length ||
        actualPaths.some((p, i) => p !== lockedPaths[i])) {
      throw new PkgFault('TamperedDigest', `file inventory mismatch in ${lockedPkg.name}`, {
        package: lockedPkg.name,
        expected: lockedPaths,
        actual: actualPaths,
      });
    }

    // Verify each locked file's exact SHA-256 and byte length from the SAME in-memory Buffer!
    for (const expectedFile of lockedPkg.files) {
      const actualBytes = pkgFileBytes.get(expectedFile.path);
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

    // Parse live manifest directly from the ALREADY-VERIFIED in-memory manifest bytes (no disk re-read).
    const manifestBytes = pkgFileBytes.get(MANIFEST_FILENAME);
    if (!manifestBytes) {
      throw new PkgFault('TamperedDigest', `missing ${MANIFEST_FILENAME} in ${lockedPkg.name}`);
    }
    const liveManifest = isRoot ? rootManifest : parseManifest(manifestBytes);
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
    if (!Array.isArray(lockedPkg.modules)) {
      throw new PkgFault('LockfileSchema', `lockfile package ${lockedPkg.name} modules must be an array`);
    }
    if (lockedPkg.stdlib !== undefined && !Array.isArray(lockedPkg.stdlib)) {
      throw new PkgFault('LockfileSchema', `lockfile package ${lockedPkg.name} stdlib must be an array`);
    }
    const lockedMods = lockedPkg.modules;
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

    const recomputed = computePackageContentRecordFromBytes(liveManifest, pkgFileBytes);
    if (recomputed.digest !== lockedPkg.digest) {
      throw new PkgFault('TamperedDigest', `package content digest mismatch for ${lockedPkg.name}@${lockedPkg.version}`, {
        package: lockedPkg.name,
        expected: lockedPkg.digest,
        actual: recomputed.digest,
      });
    }

    verifiedPackageFiles.set(lockedPkg.name, pkgFileBytes);
  }

  // Verify declared stdlib modules match lock.stdlib 1-to-1 (reject both missing AND undeclared stdlib modules!).
  const requiredStdlib = new Set();
  for (const lockedPkg of lock.packages) {
    for (const name of (lockedPkg.stdlib || [])) requiredStdlib.add(name);
  }
  const lockedStdlibEntries = lock.stdlib || [];
  const lockedStdlibMap = new Map(lockedStdlibEntries.map(e => [e.name, e]));
  for (const reqName of requiredStdlib) {
    if (!lockedStdlibMap.has(reqName)) {
      throw new PkgFault('LockfileMismatch', `required stdlib module missing from lockfile: ${reqName}`);
    }
  }
  for (const entry of lockedStdlibEntries) {
    if (!requiredStdlib.has(entry.name)) {
      throw new PkgFault('LockfileMismatch', `undeclared stdlib module in lockfile: ${entry.name}`, {
        stdlib: entry.name,
      });
    }
  }

  // Read each declared stdlib module ONCE, verify its digest, and retain its verified in-memory bytes.
  const verifiedStdlibFiles = new Map();
  if (lockedStdlibEntries.length > 0) {
    const baseDir = stdlibDir || path.resolve(__dirname, '..', 'stdlib');
    for (const entry of lockedStdlibEntries) {
      const expectedPath = `${entry.name}.runelle`;
      if (entry.path !== expectedPath) {
        throw new PkgFault('LockfileSchema', `stdlib path mismatch for ${entry.name}: ${entry.path}`);
      }
      const actualBytes = readPackageFileSafe(baseDir, entry.path, MAX_SOURCE_FILE_BYTES);
      const actualSha = sha256Hex(actualBytes);
      if (actualBytes.length !== entry.size || actualSha !== entry.sha256) {
        throw new PkgFault('TamperedDigest', `stdlib digest mismatch for ${entry.path}`, {
          stdlib: entry.name,
          expected: entry.sha256,
          actual: actualSha,
        });
      }
      verifiedStdlibFiles.set(entry.name, actualBytes);
    }
  }

  const canonicalText = formatLockfile(lock);
  const lockfileDigest = 'sha256:' + sha256Hex(Buffer.from(canonicalText, 'utf8'));
  return {
    lockfile: lock,
    rootManifest,
    lockfileDigest,
    resolvedOrder: expectedOrder,
    packageDirs: resolvedDirs,
    verifiedPackageFiles,
    verifiedStdlibFiles,
  };
}

module.exports = {
  LOCKFILE_FILENAME,
  LOCK_VERSION,
  MAX_LOCKFILE_BYTES,
  LOCKFILE_JSON_OPTIONS,
  readPackageFileSafe,
  readPackageInventory,
  computePackageContentRecord,
  computePackageContentRecordFromBytes,
  discoverOfflineCatalog,
  formatLockfile,
  generateLockfile,
  parseLockfile,
  verifyLockfile,
};
