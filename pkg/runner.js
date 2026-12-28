'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const pure = require('../runelle/pure');
const { MAX_MODULES } = require('../runelle/modules');
const { PkgFault, assertNoNetworkKeys } = require('./errors');
const { readBoundedFile } = require('./manifest');
const {
  LOCKFILE_FILENAME,
  MAX_LOCKFILE_BYTES,
  generateLockfile,
  verifyLockfile,
} = require('./lockfile');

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

function findCommonAncestor(pathA, pathB) {
  const parsedA = path.parse(pathA);
  const parsedB = path.parse(pathB);
  if (parsedA.root !== parsedB.root) return parsedB.root;
  const partsA = pathA.slice(parsedA.root.length).split(path.sep).filter(Boolean);
  const partsB = pathB.slice(parsedB.root.length).split(path.sep).filter(Boolean);
  const common = [];
  const n = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < n; i++) {
    if (partsA[i] !== partsB[i]) break;
    common.push(partsA[i]);
  }
  return parsedB.root + common.join(path.sep);
}

// Walk EVERY ancestor path component from the base directory down to the target using lstatSync
// and refuse if ANY ancestor or the target itself is a symbolic link, then open with O_NOFOLLOW.
function writeFileNoSymlink(targetPath, content, rootDir) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = rootDir ? path.resolve(rootDir) : null;

  let walkBase;
  const fsRoot = path.parse(resolvedTarget).root;
  if (resolvedRoot) {
    const relFromRoot = path.relative(resolvedRoot, resolvedTarget);
    if (relFromRoot === '' || (!relFromRoot.startsWith('..') && !path.isAbsolute(relFromRoot))) {
      walkBase = resolvedRoot;
    } else {
      walkBase = findCommonAncestor(resolvedRoot, resolvedTarget);
    }
  } else {
    walkBase = fsRoot;
  }
  if (walkBase === fsRoot) {
    const tmpBase = path.resolve(os.tmpdir());
    const relFromTmp = path.relative(tmpBase, resolvedTarget);
    if (relFromTmp && !relFromTmp.startsWith('..') && !path.isAbsolute(relFromTmp)) {
      walkBase = tmpBase;
    }
  }

  // Verify walkBase itself when it is not the filesystem root.
  if (walkBase !== fsRoot) {
    let baseStat;
    try {
      baseStat = fs.lstatSync(walkBase);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        throw new PkgFault('FileNotFound', `output base directory does not exist: ${path.basename(walkBase)}`);
      }
      throw err;
    }
    if (baseStat.isSymbolicLink()) {
      throw new PkgFault('PathEscape', 'refusing to write lockfile inside symbolic link directory');
    }
    if (!baseStat.isDirectory()) {
      throw new PkgFault('FileInvalid', 'output base path is not a directory');
    }
  }

  const rel = path.relative(walkBase, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new PkgFault('FileInvalid', 'invalid output lockfile path');
  }
  const segments = rel.split(path.sep).filter(Boolean);
  let cur = walkBase;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    const isFinal = i === segments.length - 1;
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        if (isFinal) break;
        throw new PkgFault('FileNotFound', `output ancestor directory does not exist: ${segments[i]}`);
      }
      if (err && err.code === 'ENOTDIR') {
        throw new PkgFault('FileInvalid', `output ancestor is not a directory: ${segments[i]}`);
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new PkgFault('PathEscape', `refusing to write lockfile through symbolic link: ${segments[i]}`);
    }
    if (isFinal) {
      if (!st.isFile()) {
        throw new PkgFault('FileInvalid', 'refusing to overwrite non-regular output file');
      }
    } else if (!st.isDirectory()) {
      throw new PkgFault('FileInvalid', `output ancestor is not a directory: ${segments[i]}`);
    }
  }

  const noFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | noFollow;
  let fd;
  try {
    fd = fs.openSync(resolvedTarget, flags, 0o644);
  } catch (err) {
    if (err && (err.code === 'ELOOP' || err.code === 'EMLINK')) {
      throw new PkgFault('PathEscape', 'refusing to write lockfile through symbolic link');
    }
    throw err;
  }
  try {
    const openedStat = fs.fstatSync(fd);
    if (!openedStat.isFile()) {
      throw new PkgFault('FileInvalid', 'opened output descriptor is not a regular file');
    }
    const buf = Buffer.from(content, 'utf8');
    fs.ftruncateSync(fd, 0);
    let written = 0;
    while (written < buf.length) {
      written += fs.writeSync(fd, buf, written, buf.length - written);
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Verify and load ALL sources exclusively from the in-memory verified byte maps returned
// by lockfile verification/generation — NEVER reopening files from disk after digest checks.
function loadVerifiedSources({ rootDir, storeDir, stdlibDir, lockfilePath, lockfileText, requireLockfile = true }) {
  let verified;
  if (requireLockfile) {
    let rawLockText = lockfileText;
    if (rawLockText === undefined) {
      const targetLockPath = lockfilePath || path.join(rootDir, LOCKFILE_FILENAME);
      rawLockText = readBoundedFile(targetLockPath, MAX_LOCKFILE_BYTES);
    }
    verified = verifyLockfile({ rootDir, storeDir, stdlibDir, lockfileText: rawLockText, lockfilePath });
  } else {
    verified = generateLockfile({ rootDir, storeDir, stdlibDir, lockfilePath });
  }

  const { rootManifest, verifiedPackageFiles, verifiedStdlibFiles } = verified;
  if (!rootManifest.entry) {
    throw new PkgFault('ManifestSchema', 'root package manifest must specify an entry .runelle file');
  }

  const rootFiles = verifiedPackageFiles.get(rootManifest.name);
  const entryBytes = rootFiles && rootFiles.get(rootManifest.entry);
  if (!entryBytes) {
    throw new PkgFault('TamperedDigest', `verified entry bytes missing for ${rootManifest.entry}`);
  }
  const entrySource = decodeUtf8Source(entryBytes, rootManifest.entry);

  const librarySources = [];
  const checkedModules = [];

  // Load declared local stdlib modules strictly from verified in-memory bytes.
  if (verified.lockfile.stdlib && verified.lockfile.stdlib.length > 0) {
    for (const stdEntry of verified.lockfile.stdlib) {
      const bytes = verifiedStdlibFiles.get(stdEntry.name);
      if (!bytes) {
        throw new PkgFault('TamperedDigest', `verified stdlib bytes missing for ${stdEntry.name}`);
      }
      librarySources.push(decodeUtf8Source(bytes, `stdlib/${stdEntry.path}`));
      checkedModules.push(`stdlib/${stdEntry.name}`);
    }
  }

  // Load package library modules strictly from verified in-memory bytes in deterministic topological order.
  for (const pkg of verified.lockfile.packages) {
    if (!Array.isArray(pkg.modules)) {
      throw new PkgFault('LockfileSchema', `lockfile package ${pkg.name} modules must be an array`);
    }
    const pkgFiles = verifiedPackageFiles.get(pkg.name);
    for (const modPath of pkg.modules) {
      const bytes = pkgFiles && pkgFiles.get(modPath);
      if (!bytes) {
        throw new PkgFault('TamperedDigest', `verified module bytes missing for ${pkg.name}/${modPath}`);
      }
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
  const generated = generateLockfile({ rootDir, storeDir, stdlibDir, lockfilePath });
  if (write) {
    const target = lockfilePath || path.join(rootDir, LOCKFILE_FILENAME);
    writeFileNoSymlink(target, generated.text, rootDir);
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
