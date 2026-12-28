'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseJson, canonicalStringify } = require('../stdlib/json');
const { StdlibFault } = require('../stdlib/errors');
const { PkgFault, assertNoNetworkSpec, assertNoNetworkKeys } = require('./errors');
const { parseVersion, parseConstraint } = require('./semver');

const MANIFEST_FILENAME = 'runelle.pkg.json';
const SCHEMA_VERSION = 1;
const MAX_MANIFEST_BYTES = 65536;
const MAX_MODULES = 16;
const MAX_DEPENDENCIES = 32;
const PACKAGE_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const STDLIB_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;

const ALLOWED_MANIFEST_KEYS = new Set([
  'schemaVersion',
  'name',
  'version',
  'offline',
  'entry',
  'modules',
  'stdlib',
  'dependencies',
  'description',
]);

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateRelativeRunellePath(relPath, fieldName) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 256) {
    throw new PkgFault('ManifestPath', `${fieldName} must be a non-empty relative path`);
  }
  assertNoNetworkSpec(relPath, fieldName);
  if (relPath.includes('\\') || relPath.startsWith('/') || /^[A-Za-z]:/.test(relPath)) {
    throw new PkgFault('ManifestPath', `${fieldName} must be a normalized relative POSIX path: ${relPath}`);
  }
  if (/[\x00-\x1f\x7f]/.test(relPath)) {
    throw new PkgFault('ManifestPath', `${fieldName} contains control characters`);
  }
  const segments = relPath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new PkgFault('ManifestPath', `${fieldName} contains invalid path segment: ${relPath}`);
    }
  }
  if (!relPath.endsWith('.runelle')) {
    throw new PkgFault('ManifestPath', `${fieldName} must end with .runelle: ${relPath}`);
  }
  return relPath;
}

function validateManifestObject(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PkgFault('ManifestSchema', 'manifest root must be a JSON object');
  }
  assertNoNetworkKeys(raw, MANIFEST_FILENAME);
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_MANIFEST_KEYS.has(key)) {
      throw new PkgFault('ManifestSchema', `unknown manifest field: ${key}`, { field: key });
    }
  }

  if (raw.schemaVersion !== SCHEMA_VERSION) {
    throw new PkgFault('ManifestSchema', `schemaVersion must be ${SCHEMA_VERSION}`);
  }
  if (typeof raw.name !== 'string' || !PACKAGE_NAME_RE.test(raw.name)) {
    throw new PkgFault('ManifestSchema', `invalid package name: ${String(raw.name)}`);
  }
  assertNoNetworkSpec(raw.name, 'name');

  if (typeof raw.version !== 'string') {
    throw new PkgFault('ManifestSchema', 'version must be a SemVer string');
  }
  parseVersion(raw.version);

  if (raw.offline !== undefined) {
    if (typeof raw.offline !== 'boolean') {
      throw new PkgFault('ManifestSchema', 'offline must be a boolean');
    }
    if (raw.offline === false) {
      throw new PkgFault('NetworkDisallowed', 'manifest sets offline=false; network access is forbidden');
    }
  }

  let entry = null;
  if (raw.entry !== undefined) {
    entry = validateRelativeRunellePath(raw.entry, 'entry');
  }

  const modules = [];
  if (raw.modules !== undefined) {
    if (!Array.isArray(raw.modules) || raw.modules.length > MAX_MODULES) {
      throw new PkgFault('ManifestSchema', `modules must be an array of at most ${MAX_MODULES} paths`);
    }
    const seen = new Set();
    for (const modPath of raw.modules) {
      const clean = validateRelativeRunellePath(modPath, 'modules');
      if (clean === entry) {
        throw new PkgFault('ManifestSchema', `module path duplicates entry: ${clean}`);
      }
      if (seen.has(clean)) {
        throw new PkgFault('ManifestSchema', `duplicate module path: ${clean}`);
      }
      seen.add(clean);
      modules.push(clean);
    }
    modules.sort(compareStrings);
  }

  const stdlib = [];
  if (raw.stdlib !== undefined) {
    if (!Array.isArray(raw.stdlib) || raw.stdlib.length > MAX_MODULES) {
      throw new PkgFault('ManifestSchema', `stdlib must be an array of at most ${MAX_MODULES} module names`);
    }
    const seen = new Set();
    for (const item of raw.stdlib) {
      if (typeof item !== 'string' || !STDLIB_NAME_RE.test(item)) {
        throw new PkgFault('ManifestSchema', `invalid stdlib module name: ${String(item)}`);
      }
      if (seen.has(item)) {
        throw new PkgFault('ManifestSchema', `duplicate stdlib module: ${item}`);
      }
      seen.add(item);
      stdlib.push(item);
    }
    stdlib.sort(compareStrings);
  }

  const dependencies = Object.create(null);
  if (raw.dependencies !== undefined) {
    if (raw.dependencies === null || typeof raw.dependencies !== 'object' || Array.isArray(raw.dependencies)) {
      throw new PkgFault('ManifestSchema', 'dependencies must be an object');
    }
    const depKeys = Object.keys(raw.dependencies).sort(compareStrings);
    if (depKeys.length > MAX_DEPENDENCIES) {
      throw new PkgFault('ManifestSchema', `dependencies exceeds max (${MAX_DEPENDENCIES})`);
    }
    for (const depName of depKeys) {
      if (!PACKAGE_NAME_RE.test(depName)) {
        throw new PkgFault('ManifestSchema', `invalid dependency package name: ${depName}`);
      }
      const spec = raw.dependencies[depName];
      if (typeof spec !== 'string') {
        throw new PkgFault('ManifestSchema', `dependency ${depName} constraint must be a string`);
      }
      assertNoNetworkSpec(spec, `dependencies.${depName}`);
      parseConstraint(spec);
      dependencies[depName] = spec.trim();
    }
  }

  let description;
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string' || raw.description.length > 256) {
      throw new PkgFault('ManifestSchema', 'description must be a string of at most 256 characters');
    }
    description = raw.description;
  }

  const normalized = {
    schemaVersion: SCHEMA_VERSION,
    name: raw.name,
    version: raw.version,
    offline: true,
    ...(entry !== null ? { entry } : {}),
    modules,
    ...(stdlib.length > 0 ? { stdlib } : {}),
    dependencies,
    ...(description !== undefined ? { description } : {}),
  };
  return normalized;
}

function parseManifest(input) {
  let parsed;
  try {
    parsed = parseJson(input, { maxBytes: MAX_MANIFEST_BYTES, maxDepth: 8, maxKeys: 256 });
  } catch (err) {
    if (err instanceof StdlibFault) {
      throw new PkgFault('ManifestJson', err.message, { cause: err.code });
    }
    throw err;
  }
  return validateManifestObject(parsed);
}

function formatManifest(manifest) {
  const valid = validateManifestObject(manifest);
  return canonicalStringify(valid, { indent: 2, maxBytes: MAX_MANIFEST_BYTES }) + '\n';
}

function readBoundedFile(filePath, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      throw new PkgFault('FileNotFound', `unable to open file: ${path.basename(filePath)}`, {
        file: path.basename(filePath),
      });
    }
    throw err;
  }
  const buf = Buffer.alloc(maxBytes + 1);
  let total = 0;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new PkgFault('FileInvalid', `expected regular file: ${path.basename(filePath)}`);
    }
    while (total < buf.length) {
      const n = fs.readSync(fd, buf, total, buf.length - total);
      if (n === 0) break;
      total += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  if (total === buf.length) {
    throw new PkgFault('FileLimit', `file exceeds ${maxBytes} bytes: ${path.basename(filePath)}`);
  }
  return buf.subarray(0, total);
}

function loadManifestFromDir(dirPath) {
  const manifestPath = path.join(dirPath, MANIFEST_FILENAME);
  const bytes = readBoundedFile(manifestPath, MAX_MANIFEST_BYTES);
  return {
    manifest: parseManifest(bytes),
    rawBytes: bytes,
    manifestPath,
  };
}

module.exports = {
  MANIFEST_FILENAME,
  SCHEMA_VERSION,
  MAX_MANIFEST_BYTES,
  validateRelativeRunellePath,
  validateManifestObject,
  parseManifest,
  formatManifest,
  readBoundedFile,
  loadManifestFromDir,
};
