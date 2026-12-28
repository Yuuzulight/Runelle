'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const pure = require('../runelle/pure');
const { MAX_MODULES } = require('../runelle/modules');
const { PkgFault, assertNoNetworkKeys } = require('./errors');
const { loadManifestFromDir, readBoundedFile } = require('./manifest');
const {
  LOCKFILE_FILENAME,
  MAX_LOCKFILE_BYTES,
  readPackageFileSafe,
  generateLockfile,
  verifyLockfile,
} = require('./lockfile');

const MAX_UNIT_BYTES = 32768;

function assertOfflineOptions(options) {
  if (!options || typeof options !== 'object') {
    throw new PkgFault('RunnerOption', 'options object is required');
  }
  assertNoNetworkKeys(options, 'runner options');
  if (options.allowNetwork === true || options.offline === false) {
    throw new PkgFault('NetworkDisallowed', 'offline package runner forbids network access');
  }
}

function decodeUtf8Source(bytes, label) {
  if (!isUtf8(bytes)) {
    throw new PkgFault('InvalidUtf8', `source file is not valid UTF-8: ${label}`);
  }
  return bytes.toString('utf8');
}

function loadVerifiedSources({ rootDir, storeDir, stdlibDir, lockfilePath, lockfileText, requireLockfile = true }) {
  const { manifest: rootManifest } = loadManifestFromDir(rootDir);
  if (!rootManifest.entry) {
    throw new PkgFault('ManifestSchema', 'root package manifest must specify an entry .runelle file');
  }

  let verified;
  if (requireLockfile) {
    let rawLockText = lockfileText;
    if (rawLockText === undefined) {
      const targetLockPath = lockfilePath || path.join(rootDir, LOCKFILE_FILENAME);
      rawLockText = readBoundedFile(targetLockPath, MAX_LOCKFILE_BYTES);
    }
    verified = verifyLockfile({ rootDir, storeDir, stdlibDir, lockfileText: rawLockText });
  } else {
    const generated = generateLockfile({ rootDir, storeDir, stdlibDir });
    const resolvedDirs = new Map();
    for (const pkg of generated.lockfile.packages) {
      const isRoot = pkg.name === rootManifest.name;
      resolvedDirs.set(pkg.name, isRoot ? rootDir : generated.packageDirs.get(`${pkg.name}@${pkg.version}`));
    }
    verified = {
      lockfile: generated.lockfile,
      lockfileDigest: generated.lockfileDigest,
      resolvedOrder: generated.resolvedOrder,
      packageDirs: resolvedDirs,
    };
  }

  const entryBytes = readPackageFileSafe(rootDir, rootManifest.entry, MAX_UNIT_BYTES);
  const entrySource = decodeUtf8Source(entryBytes, rootManifest.entry);

  const librarySources = [];
  const checkedModules = [];

  // Load declared local stdlib modules first in deterministic sorted order.
  if (verified.lockfile.stdlib && verified.lockfile.stdlib.length > 0) {
    const baseStdlibDir = stdlibDir || path.resolve(__dirname, '..', 'stdlib');
    for (const stdEntry of verified.lockfile.stdlib) {
      const bytes = readPackageFileSafe(baseStdlibDir, stdEntry.path, MAX_UNIT_BYTES);
      librarySources.push(decodeUtf8Source(bytes, `stdlib/${stdEntry.path}`));
      checkedModules.push(`stdlib/${stdEntry.name}`);
    }
  }

  // Load package library modules in deterministic topological order.
  for (const pkg of verified.lockfile.packages) {
    const pkgDir = verified.packageDirs.get(pkg.name);
    for (const modPath of (pkg.modules || [])) {
      const bytes = readPackageFileSafe(pkgDir, modPath, MAX_UNIT_BYTES);
      librarySources.push(decodeUtf8Source(bytes, `${pkg.name}/${modPath}`));
      checkedModules.push(`${pkg.name}@${pkg.version}:${modPath}`);
    }
  }

  if (librarySources.length > MAX_MODULES) {
    throw new PkgFault('ModuleLimit', `total linked modules (${librarySources.length}) exceeds Runelle limit (${MAX_MODULES})`);
  }

  return {
    rootManifest,
    verified,
    entrySource,
    librarySources,
    checkedModules,
  };
}

function buildLockfile(options) {
  assertOfflineOptions(options);
  const { rootDir, storeDir, stdlibDir, write = false, lockfilePath } = options;
  const generated = generateLockfile({ rootDir, storeDir, stdlibDir });
  if (write) {
    const target = lockfilePath || path.join(rootDir, LOCKFILE_FILENAME);
    fs.writeFileSync(target, generated.text, 'utf8');
  }
  return generated;
}

function checkPackage(options) {
  assertOfflineOptions(options);
  const { rootManifest, verified, entrySource, librarySources, checkedModules } = loadVerifiedSources(options);
  pure.parse(entrySource, librarySources);
  return {
    ok: true,
    root: { name: rootManifest.name, version: rootManifest.version },
    entry: rootManifest.entry,
    resolvedOrder: verified.resolvedOrder,
    lockfileDigest: verified.lockfileDigest,
    moduleCount: librarySources.length,
    checkedModules,
  };
}

function runPackage(options) {
  assertOfflineOptions(options);
  const { input } = options;
  const { rootManifest, verified, entrySource, librarySources, checkedModules } = loadVerifiedSources(options);
  const value = pure.run(entrySource, input, librarySources);
  return {
    ok: true,
    value,
    root: { name: rootManifest.name, version: rootManifest.version },
    entry: rootManifest.entry,
    resolvedOrder: verified.resolvedOrder,
    lockfileDigest: verified.lockfileDigest,
    moduleCount: librarySources.length,
    checkedModules,
  };
}

module.exports = {
  buildLockfile,
  checkPackage,
  runPackage,
};
