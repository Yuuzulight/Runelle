#!/usr/bin/env node
'use strict';

// Zero-dependency content-addressed HTTP package registry for Runelle.
// Built solely on Node.js stdlib (node:http, node:crypto, node:fs, node:path).

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const PROTOCOL_VERSION = 'runelle-registry/v1';
const BUNDLE_FORMAT = 'runelle-bundle/v1';
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_BUNDLE_FILES = 1024;

const PKG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function validatePackageName(name) {
  return typeof name === 'string' && PKG_NAME_RE.test(name);
}

function validateSemver(version) {
  return typeof version === 'string' && version.length <= 128 && SEMVER_RE.test(version);
}

function compareSemver(a, b) {
  const ma = SEMVER_RE.exec(a);
  const mb = SEMVER_RE.exec(b);
  if (!ma || !mb) return a < b ? -1 : a > b ? 1 : 0;
  for (let i = 1; i <= 3; i++) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na !== nb) return na - nb;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (!pa && !pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  const ia = pa.split('.');
  const ib = pb.split('.');
  const len = Math.min(ia.length, ib.length);
  for (let i = 0; i < len; i++) {
    if (ia[i] === ib[i]) continue;
    const da = /^\d+$/.test(ia[i]);
    const db = /^\d+$/.test(ib[i]);
    if (da && db) return Number(ia[i]) - Number(ib[i]);
    if (da) return -1;
    if (db) return 1;
    return ia[i] < ib[i] ? -1 : 1;
  }
  return ia.length - ib.length;
}

function isSafeRelativePosixPath(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 512) return false;
  if (rel.includes('\0') || rel.includes('\\')) return false;
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return false;
  }
  return true;
}

function hasUnsafeRawPath(rawPathname) {
  if (typeof rawPathname !== 'string' || !rawPathname.startsWith('/')) return true;
  if (rawPathname.includes('\0') || rawPathname.includes('\\')) return true;
  if (rawPathname.includes('//') || rawPathname.includes('..')) return true;
  if (/%(?:2e|2f|5c|00)/i.test(rawPathname)) return true;
  for (let i = 0; i < rawPathname.length; i++) {
    const code = rawPathname.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function syncSleepMs(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, ms);
}

// Windows-safe atomic rename retrying transient EPERM / EACCES / EBUSY locks.
function renameWithRetrySync(src, dst, opts = {}) {
  const renameFn = opts.renameFn || fs.renameSync;
  const maxRetries = opts.maxRetries ?? 8;
  const baseDelayMs = opts.baseDelayMs ?? 15;
  const sleepFn = opts.sleepFn || syncSleepMs;
  for (let attempt = 0; ; attempt++) {
    try {
      renameFn(src, dst);
      return;
    } catch (err) {
      if (!err || !RETRYABLE_RENAME_CODES.has(err.code) || attempt >= maxRetries) {
        throw err;
      }
      sleepFn(baseDelayMs * (attempt + 1));
    }
  }
}

function atomicWriteFileSync(targetPath, data, opts = {}) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.${process.pid}.${rand}.tmp`;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  let fd = -1;
  try {
    fd = fs.openSync(tmpPath, 'w', opts.mode ?? 0o644);
    fs.writeFileSync(fd, buf);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = -1;
    renameWithRetrySync(tmpPath, targetPath, opts);
  } catch (err) {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function parseEd25519PublicKey(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('empty Ed25519 public key');
  }
  const trimmed = input.trim();
  let keyObj;
  if (trimmed.includes('BEGIN PUBLIC KEY')) {
    keyObj = crypto.createPublicKey({ key: trimmed, format: 'pem', type: 'spki' });
  } else {
    const der = Buffer.from(trimmed, 'base64');
    if (der.length === 0) throw new Error('invalid base64 public key');
    keyObj = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  }
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`expected ed25519 public key, got ${keyObj.asymmetricKeyType}`);
  }
  return keyObj;
}

function exportPublicKeyDerBase64(keyObj) {
  return keyObj.export({ format: 'der', type: 'spki' }).toString('base64');
}

function computeKeyId(keyObj) {
  const der = keyObj.export({ format: 'der', type: 'spki' });
  return sha256Hex(der).slice(0, 16);
}

function verifyEd25519(messageBuf, pubKeyInput, sigBase64) {
  const keyObj = parseEd25519PublicKey(pubKeyInput);
  if (typeof sigBase64 !== 'string' || !sigBase64.trim()) {
    return { valid: false, keyId: computeKeyId(keyObj), keyObj };
  }
  let sigBuf;
  try {
    sigBuf = Buffer.from(sigBase64.trim(), 'base64');
  } catch {
    return { valid: false, keyId: computeKeyId(keyObj), keyObj };
  }
  if (sigBuf.length !== 64) {
    return { valid: false, keyId: computeKeyId(keyObj), keyObj };
  }
  const valid = crypto.verify(null, messageBuf, keyObj, sigBuf);
  return { valid, keyId: computeKeyId(keyObj), keyObj };
}

function parseManifestMeta(manifestText) {
  const lines = manifestText.replace(/\r\n/g, '\n').split('\n');
  let name = '';
  let version = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key === 'name') name = val;
    if (key === 'version') version = val;
  }
  return { name, version };
}

function shouldIgnoreBundleEntry(relPath) {
  const parts = relPath.split('/');
  for (const part of parts) {
    if (part === '.git' || part === 'node_modules' || part === 'target') return true;
  }
  return false;
}

function collectFilesRecursive(rootDir, currentDir, outList) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    const rel = path.relative(rootDir, full).split(path.sep).join('/');
    if (shouldIgnoreBundleEntry(rel)) continue;
    if (entry.isSymbolicLink()) {
      throw new Error(`symlinks are not allowed in package bundles: ${rel}`);
    }
    if (entry.isDirectory()) {
      collectFilesRecursive(rootDir, full, outList);
    } else if (entry.isFile()) {
      outList.push({ rel, full });
    }
  }
}

function createBundle(pkgDir, overrides = {}) {
  const manifestPath = path.join(pkgDir, 'runelle.pkg');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`missing runelle.pkg in ${pkgDir}`);
  }
  const meta = parseManifestMeta(fs.readFileSync(manifestPath, 'utf8'));
  const name = overrides.name || meta.name;
  const version = overrides.version || meta.version;
  if (!validatePackageName(name)) {
    throw new Error(`invalid package name: ${name}`);
  }
  if (!validateSemver(version)) {
    throw new Error(`invalid semver version: ${version}`);
  }

  const collected = [];
  collectFilesRecursive(pkgDir, pkgDir, collected);
  collected.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  if (collected.length > MAX_BUNDLE_FILES) {
    throw new Error(`too many files in package (${collected.length} > ${MAX_BUNDLE_FILES})`);
  }

  const files = collected.map(({ rel, full }) => {
    if (!isSafeRelativePosixPath(rel)) {
      throw new Error(`unsafe package path: ${rel}`);
    }
    const content = fs.readFileSync(full);
    return {
      path: rel,
      sha256: sha256Hex(content),
      contentBase64: content.toString('base64'),
    };
  });

  const bundle = { format: BUNDLE_FORMAT, name, version, files };
  const canonicalJson = JSON.stringify(bundle);
  const archiveBytes = Buffer.from(canonicalJson, 'utf8');
  return {
    bundle,
    canonicalJson,
    archiveBytes,
    sha256: sha256Hex(archiveBytes),
  };
}

function verifyBundle(archiveBytes, expectedName = null, expectedVersion = null) {
  const buf = Buffer.isBuffer(archiveBytes) ? archiveBytes : Buffer.from(archiveBytes, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch (err) {
    throw new Error(`invalid bundle JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('bundle must be a JSON object');
  }
  if (parsed.format !== BUNDLE_FORMAT) {
    throw new Error(`unsupported bundle format: ${parsed.format}`);
  }
  if (!validatePackageName(parsed.name)) {
    throw new Error(`invalid bundle package name: ${parsed.name}`);
  }
  if (!validateSemver(parsed.version)) {
    throw new Error(`invalid bundle version: ${parsed.version}`);
  }
  if (expectedName !== null && parsed.name !== expectedName) {
    throw new Error(`bundle name '${parsed.name}' does not match route '${expectedName}'`);
  }
  if (expectedVersion !== null && parsed.version !== expectedVersion) {
    throw new Error(`bundle version '${parsed.version}' does not match route '${expectedVersion}'`);
  }
  if (!Array.isArray(parsed.files) || parsed.files.length === 0 || parsed.files.length > MAX_BUNDLE_FILES) {
    throw new Error('bundle files array is empty or exceeds limit');
  }

  let prevPath = null;
  let hasManifest = false;
  const decodedFiles = [];
  for (const entry of parsed.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('bundle file entry must be an object');
    }
    if (!isSafeRelativePosixPath(entry.path)) {
      throw new Error(`unsafe path in bundle: ${entry.path}`);
    }
    if (prevPath !== null && !(prevPath < entry.path)) {
      throw new Error(`bundle file paths must be strictly sorted and unique: ${entry.path}`);
    }
    prevPath = entry.path;
    if (typeof entry.sha256 !== 'string' || !SHA256_HEX_RE.test(entry.sha256)) {
      throw new Error(`invalid file sha256 for ${entry.path}`);
    }
    if (typeof entry.contentBase64 !== 'string') {
      throw new Error(`missing contentBase64 for ${entry.path}`);
    }
    const content = Buffer.from(entry.contentBase64, 'base64');
    if (content.toString('base64') !== entry.contentBase64) {
      throw new Error(`non-canonical base64 for ${entry.path}`);
    }
    const actualHash = sha256Hex(content);
    if (actualHash !== entry.sha256) {
      throw new Error(`file sha256 mismatch for ${entry.path}`);
    }
    if (entry.path === 'runelle.pkg') hasManifest = true;
    decodedFiles.push({ path: entry.path, sha256: actualHash, content });
  }
  if (!hasManifest) {
    throw new Error('bundle missing required runelle.pkg');
  }

  return {
    bundle: parsed,
    decodedFiles,
    sha256: sha256Hex(buf),
  };
}

function extractBundle(archiveBytes, outDir, opts = {}) {
  const verified = verifyBundle(archiveBytes, opts.expectedName ?? null, opts.expectedVersion ?? null);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });
  for (const file of verified.decodedFiles) {
    const dest = path.resolve(absOut, ...file.path.split('/'));
    const rel = path.relative(absOut, dest);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`refusing path escape on extract: ${file.path}`);
    }
    atomicWriteFileSync(dest, file.content);
  }
  return verified;
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on('data', chunk => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        failed = true;
        const err = new Error('request body exceeds maximum size');
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', err => {
      if (!failed) reject(err);
    });
  });
}

function loadTrustedKeySet(trustedKeys) {
  const set = new Set();
  if (!trustedKeys) return set;
  const items = Array.isArray(trustedKeys) ? trustedKeys : [trustedKeys];
  for (const item of items) {
    if (typeof item === 'string' && /^[0-9a-f]{16}$/.test(item.trim())) {
      set.add(item.trim());
    } else {
      const keyObj = parseEd25519PublicKey(item);
      set.add(computeKeyId(keyObj));
    }
  }
  return set;
}

function computeLatest(versionsMap) {
  const active = Object.entries(versionsMap || {})
    .filter(([, meta]) => !meta.yanked)
    .map(([ver]) => ver);
  if (active.length === 0) return null;
  active.sort(compareSemver);
  return active[active.length - 1];
}

function ensureInside(baseDir, targetPath) {
  const base = path.resolve(baseDir);
  const target = path.resolve(targetPath);
  const rel = path.relative(base, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('resolved storage path escapes dataDir');
  }
  return target;
}

function createRegistryServer(opts = {}) {
  if (!opts.dataDir) throw new Error('dataDir is required');
  const dataDir = path.resolve(opts.dataDir);
  const blobsDir = path.join(dataDir, 'blobs');
  const indexPath = path.join(dataDir, 'index.json');
  const requireSignature = Boolean(opts.requireSignature);
  const trustedKeys = loadTrustedKeySet(opts.trustedKeys);

  fs.mkdirSync(blobsDir, { recursive: true });

  function getOwn(obj, key) {
    return obj && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  }

  function loadIndex() {
    const emptyPackages = Object.create(null);
    if (!fs.existsSync(indexPath)) {
      return { protocol: PROTOCOL_VERSION, packages: emptyPackages };
    }
    const raw = fs.readFileSync(indexPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.packages || typeof parsed.packages !== 'object' || Array.isArray(parsed.packages)) {
      throw new Error('corrupt registry index.json');
    }
    const safePackages = Object.create(null);
    for (const name of Object.keys(parsed.packages)) {
      const srcPkg = parsed.packages[name];
      if (!srcPkg || typeof srcPkg !== 'object' || Array.isArray(srcPkg)) continue;
      const safeVersions = Object.create(null);
      if (srcPkg.versions && typeof srcPkg.versions === 'object' && !Array.isArray(srcPkg.versions)) {
        for (const ver of Object.keys(srcPkg.versions)) {
          safeVersions[ver] = srcPkg.versions[ver];
        }
      }
      safePackages[name] = { ...srcPkg, versions: safeVersions };
    }
    return { ...parsed, packages: safePackages };
  }

  function saveIndex(idx) {
    atomicWriteFileSync(indexPath, JSON.stringify(idx, null, 2) + '\n');
  }

  function summarizePackage(name, pkg) {
    const versionNames = Object.keys(pkg.versions || {}).sort(compareSemver);
    const latest = computeLatest(pkg.versions);
    return {
      name,
      description: pkg.description || '',
      keywords: Array.isArray(pkg.keywords) ? pkg.keywords : [],
      ownerKeyId: pkg.ownerKeyId || null,
      latest,
      versions: versionNames,
      yankedAll: latest === null && versionNames.length > 0,
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      const qIdx = rawUrl.indexOf('?');
      const rawPathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
      const rawSearch = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '';

      if (hasUnsafeRawPath(rawPathname)) {
        return sendJson(res, 400, { error: 'invalid_path', message: 'Unsafe URL path rejected' });
      }

      const method = req.method || 'GET';

      // GET /v1/health
      if (method === 'GET' && rawPathname === '/v1/health') {
        const idx = loadIndex();
        const pkgNames = Object.keys(idx.packages);
        let verCount = 0;
        for (const n of pkgNames) verCount += Object.keys(idx.packages[n].versions || {}).length;
        return sendJson(res, 200, {
          ok: true,
          protocol: PROTOCOL_VERSION,
          packages: pkgNames.length,
          versions: verCount,
          requireSignature,
        });
      }

      // GET /v1/index
      if (method === 'GET' && rawPathname === '/v1/index') {
        const idx = loadIndex();
        const packages = Object.keys(idx.packages)
          .sort()
          .map(name => summarizePackage(name, idx.packages[name]));
        return sendJson(res, 200, { protocol: PROTOCOL_VERSION, packages });
      }

      // GET /v1/search?q=...
      if (method === 'GET' && rawPathname === '/v1/search') {
        const params = new URLSearchParams(rawSearch);
        const query = (params.get('q') || '').trim();
        const needle = query.toLowerCase();
        const idx = loadIndex();
        const results = Object.keys(idx.packages)
          .sort()
          .map(name => summarizePackage(name, idx.packages[name]))
          .filter(item => {
            if (!needle) return true;
            if (item.name.toLowerCase().includes(needle)) return true;
            if (item.description.toLowerCase().includes(needle)) return true;
            return item.keywords.some(k => String(k).toLowerCase().includes(needle));
          });
        return sendJson(res, 200, { protocol: PROTOCOL_VERSION, query, results });
      }

      // GET /v1/packages/<name>
      const pkgMatch = /^\/v1\/packages\/([^/]+)$/.exec(rawPathname);
      if (method === 'GET' && pkgMatch) {
        const name = decodeURIComponent(pkgMatch[1]);
        if (!validatePackageName(name)) {
          return sendJson(res, 400, { error: 'invalid_package_name', message: `Invalid package name: ${name}` });
        }
        const idx = loadIndex();
        const pkg = getOwn(idx.packages, name);
        if (!pkg) {
          return sendJson(res, 404, { error: 'not_found', message: `Package not found: ${name}` });
        }
        const sortedVersions = Object.create(null);
        for (const v of Object.keys(pkg.versions || {}).sort(compareSemver)) {
          sortedVersions[v] = pkg.versions[v];
        }
        return sendJson(res, 200, {
          name,
          description: pkg.description || '',
          keywords: Array.isArray(pkg.keywords) ? pkg.keywords : [],
          ownerKeyId: pkg.ownerKeyId || null,
          latest: computeLatest(pkg.versions),
          versions: sortedVersions,
        });
      }

      // GET /v1/packages/<name>/<version>/archive
      const archiveMatch = /^\/v1\/packages\/([^/]+)\/([^/]+)\/archive$/.exec(rawPathname);
      if (method === 'GET' && archiveMatch) {
        const name = decodeURIComponent(archiveMatch[1]);
        const version = decodeURIComponent(archiveMatch[2]);
        if (!validatePackageName(name) || !validateSemver(version)) {
          return sendJson(res, 400, { error: 'invalid_coordinates', message: 'Invalid package name or semver' });
        }
        const idx = loadIndex();
        const pkg = getOwn(idx.packages, name);
        const ver = pkg ? getOwn(pkg.versions, version) : undefined;
        if (!ver) {
          return sendJson(res, 404, { error: 'not_found', message: `Version not found: ${name}@${version}` });
        }
        const blobPath = ensureInside(blobsDir, path.join(blobsDir, `${ver.sha256}.json`));
        if (!fs.existsSync(blobPath)) {
          return sendJson(res, 500, { error: 'missing_blob', message: 'Content-addressed blob missing' });
        }
        const data = fs.readFileSync(blobPath);
        const actualSha = sha256Hex(data);
        if (actualSha !== ver.sha256) {
          return sendJson(res, 500, { error: 'corrupt_blob', message: 'Stored blob integrity mismatch' });
        }
        const headers = {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': data.length,
          'X-Content-Type-Options': 'nosniff',
          'X-Runelle-SHA256': ver.sha256,
          'X-Runelle-Yanked': ver.yanked ? 'true' : 'false',
        };
        if (ver.signature) headers['X-Runelle-Signature'] = ver.signature;
        if (ver.publicKey) headers['X-Runelle-Public-Key'] = ver.publicKey;
        if (ver.keyId) headers['X-Runelle-Key-Id'] = ver.keyId;
        res.writeHead(200, headers);
        return res.end(data);
      }

      // PUT /v1/packages/<name>/<version>
      const putMatch = /^\/v1\/packages\/([^/]+)\/([^/]+)$/.exec(rawPathname);
      if (method === 'PUT' && putMatch) {
        const name = decodeURIComponent(putMatch[1]);
        const version = decodeURIComponent(putMatch[2]);
        if (!validatePackageName(name)) {
          return sendJson(res, 400, { error: 'invalid_package_name', message: `Invalid package name: ${name}` });
        }
        if (!validateSemver(version)) {
          return sendJson(res, 400, { error: 'invalid_version', message: `Invalid semver: ${version}` });
        }

        const rawBody = await readBody(req);
        let parsedBody;
        try {
          parsedBody = JSON.parse(rawBody.toString('utf8'));
        } catch {
          return sendJson(res, 400, { error: 'invalid_json', message: 'Request body must be valid JSON' });
        }

        let archiveBytes;
        let declaredSha;
        let sigB64;
        let pubInput;
        let description = '';
        let keywords = [];

        if (parsedBody && parsedBody.format === BUNDLE_FORMAT) {
          archiveBytes = rawBody;
          declaredSha = req.headers['x-runelle-sha256'];
          sigB64 = req.headers['x-runelle-signature'];
          pubInput = req.headers['x-runelle-public-key'];
        } else if (parsedBody && typeof parsedBody.archive === 'string') {
          archiveBytes = Buffer.from(parsedBody.archive, 'utf8');
          declaredSha = parsedBody.sha256 || req.headers['x-runelle-sha256'];
          sigB64 = parsedBody.signature ?? req.headers['x-runelle-signature'];
          pubInput = parsedBody.publicKey ?? req.headers['x-runelle-public-key'];
          if (typeof parsedBody.description === 'string') description = parsedBody.description.slice(0, 500);
          if (Array.isArray(parsedBody.keywords)) {
            keywords = parsedBody.keywords
              .filter(k => typeof k === 'string' && k.trim().length > 0)
              .map(k => k.trim().slice(0, 64))
              .slice(0, 16);
          }
        } else {
          return sendJson(res, 400, { error: 'invalid_payload', message: 'Expected bundle JSON or { archive, sha256 } envelope' });
        }

        const computedSha = sha256Hex(archiveBytes);
        if (typeof declaredSha !== 'string' || !SHA256_HEX_RE.test(declaredSha) || declaredSha !== computedSha) {
          return sendJson(res, 400, {
            error: 'sha256_mismatch',
            message: `Declared SHA-256 '${declaredSha || ''}' does not match computed '${computedSha}'`,
          });
        }

        try {
          verifyBundle(archiveBytes, name, version);
        } catch (err) {
          return sendJson(res, 400, { error: 'invalid_bundle', message: err.message });
        }

        const idx = loadIndex();
        const existingPkg = getOwn(idx.packages, name);
        if (existingPkg && getOwn(existingPkg.versions, version)) {
          return sendJson(res, 409, {
            error: 'immutable_version',
            message: `Package version already exists and is immutable: ${name}@${version}`,
          });
        }

        const hasSig = sigB64 !== undefined && sigB64 !== null && String(sigB64).trim() !== '';
        const hasPub = pubInput !== undefined && pubInput !== null && String(pubInput).trim() !== '';
        if (hasSig !== hasPub) {
          return sendJson(res, 400, {
            error: 'incomplete_signature',
            message: 'Both signature and publicKey must be provided together',
          });
        }
        if ((requireSignature || trustedKeys.size > 0) && !hasSig) {
          return sendJson(res, 401, {
            error: 'signature_required',
            message: 'This registry requires Ed25519-signed publishes',
          });
        }

        let keyId = null;
        let storedPub = null;
        let storedSig = null;
        if (hasSig) {
          let check;
          try {
            check = verifyEd25519(archiveBytes, String(pubInput), String(sigB64));
          } catch (err) {
            return sendJson(res, 403, { error: 'invalid_public_key', message: err.message });
          }
          if (!check.valid) {
            return sendJson(res, 403, { error: 'invalid_signature', message: 'Ed25519 signature verification failed' });
          }
          if (trustedKeys.size > 0 && !trustedKeys.has(check.keyId)) {
            return sendJson(res, 403, { error: 'untrusted_key', message: `Signing key ${check.keyId} is not trusted` });
          }
          if (existingPkg?.ownerKeyId && existingPkg.ownerKeyId !== check.keyId) {
            return sendJson(res, 403, {
              error: 'owner_key_mismatch',
              message: `Package ${name} is pinned to key ${existingPkg.ownerKeyId}, got ${check.keyId}`,
            });
          }
          keyId = check.keyId;
          storedPub = exportPublicKeyDerBase64(check.keyObj);
          storedSig = String(sigB64).trim();
        } else if (existingPkg?.ownerKeyId) {
          return sendJson(res, 403, {
            error: 'owner_key_required',
            message: `Package ${name} requires signatures from owner key ${existingPkg.ownerKeyId}`,
          });
        }

        const blobPath = ensureInside(blobsDir, path.join(blobsDir, `${computedSha}.json`));
        if (!fs.existsSync(blobPath)) {
          atomicWriteFileSync(blobPath, archiveBytes);
        }

        if (!existingPkg) {
          idx.packages[name] = {
            description,
            keywords,
            ownerKeyId: keyId,
            versions: Object.create(null),
          };
        } else {
          if (description) existingPkg.description = description;
          if (keywords.length > 0) existingPkg.keywords = keywords;
          if (!existingPkg.ownerKeyId && keyId) existingPkg.ownerKeyId = keyId;
        }

        idx.packages[name].versions[version] = {
          sha256: computedSha,
          sizeBytes: archiveBytes.length,
          publishedAt: new Date().toISOString(),
          yanked: false,
          yankReason: null,
          signed: Boolean(storedSig),
          keyId,
          publicKey: storedPub,
          signature: storedSig,
        };
        saveIndex(idx);

        return sendJson(res, 201, {
          ok: true,
          name,
          version,
          sha256: computedSha,
          signed: Boolean(storedSig),
          keyId,
          sizeBytes: archiveBytes.length,
        });
      }

      // POST /v1/packages/<name>/<version>/yank
      const yankMatch = /^\/v1\/packages\/([^/]+)\/([^/]+)\/yank$/.exec(rawPathname);
      if (method === 'POST' && yankMatch) {
        const name = decodeURIComponent(yankMatch[1]);
        const version = decodeURIComponent(yankMatch[2]);
        if (!validatePackageName(name) || !validateSemver(version)) {
          return sendJson(res, 400, { error: 'invalid_coordinates', message: 'Invalid package name or semver' });
        }

        const rawBody = await readBody(req, 64 * 1024);
        let body = {};
        if (rawBody.length > 0) {
          try {
            body = JSON.parse(rawBody.toString('utf8'));
          } catch {
            return sendJson(res, 400, { error: 'invalid_json', message: 'Request body must be valid JSON' });
          }
        }

        const idx = loadIndex();
        const pkg = getOwn(idx.packages, name);
        const ver = pkg ? getOwn(pkg.versions, version) : undefined;
        if (!ver) {
          return sendJson(res, 404, { error: 'not_found', message: `Version not found: ${name}@${version}` });
        }

        const unyank = body.unyank === true;
        const actionMsg = Buffer.from(`${unyank ? 'unyank' : 'yank'}:${name}@${version}`, 'utf8');
        const sigB64 = body.signature ?? req.headers['x-runelle-signature'];
        const pubInput = body.publicKey ?? req.headers['x-runelle-public-key'] ?? ver.publicKey;
        const hasSig = sigB64 !== undefined && sigB64 !== null && String(sigB64).trim() !== '';

        if ((requireSignature || trustedKeys.size > 0) && !hasSig) {
          return sendJson(res, 401, { error: 'signature_required', message: 'Yank requires Ed25519 signature' });
        }
        if (!hasSig && pkg.ownerKeyId) {
          return sendJson(res, 403, {
            error: 'owner_key_required',
            message: `Package ${name} requires yank signature from owner key ${pkg.ownerKeyId}`,
          });
        }
        if (hasSig) {
          if (!pubInput) {
            return sendJson(res, 400, { error: 'missing_public_key', message: 'Missing publicKey for yank verification' });
          }
          let check;
          try {
            check = verifyEd25519(actionMsg, String(pubInput), String(sigB64));
          } catch (err) {
            return sendJson(res, 403, { error: 'invalid_public_key', message: err.message });
          }
          if (!check.valid) {
            return sendJson(res, 403, { error: 'invalid_signature', message: 'Ed25519 yank signature verification failed' });
          }
          if (pkg.ownerKeyId && pkg.ownerKeyId !== check.keyId) {
            return sendJson(res, 403, { error: 'owner_key_mismatch', message: 'Yank signature does not match owner key' });
          }
          if (trustedKeys.size > 0 && !trustedKeys.has(check.keyId)) {
            return sendJson(res, 403, { error: 'untrusted_key', message: `Key ${check.keyId} is not trusted` });
          }
        }

        ver.yanked = !unyank;
        ver.yankReason = !unyank && typeof body.reason === 'string' ? body.reason.slice(0, 256) : null;
        saveIndex(idx);

        return sendJson(res, 200, {
          ok: true,
          name,
          version,
          yanked: ver.yanked,
          latest: computeLatest(pkg.versions),
        });
      }

      return sendJson(res, 404, { error: 'not_found', message: `Unknown endpoint: ${method} ${rawPathname}` });
    } catch (err) {
      const code = err && err.statusCode ? err.statusCode : 500;
      return sendJson(res, code, {
        error: code === 413 ? 'payload_too_large' : 'internal_error',
        message: err ? err.message : 'Internal error',
      });
    }
  });

  return server;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let dataDir = '';
  let host = '127.0.0.1';
  let port = 8787;
  let requireSignature = false;
  const trustedKeys = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--data' && i + 1 < args.length) dataDir = args[++i];
    else if (a === '--host' && i + 1 < args.length) host = args[++i];
    else if (a === '--port' && i + 1 < args.length) port = Number(args[++i]);
    else if (a === '--require-signature') requireSignature = true;
    else if (a === '--trusted-key' && i + 1 < args.length) trustedKeys.push(fs.readFileSync(args[++i], 'utf8'));
    else {
      console.error(`Usage: node tools/registry/registry-server.js --data <dir> [--host 127.0.0.1] [--port 8787] [--require-signature] [--trusted-key <pub.pem>]`);
      process.exit(2);
    }
  }
  if (!dataDir) {
    console.error('registry-server: --data <dir> is required');
    process.exit(2);
  }

  const server = createRegistryServer({ dataDir, requireSignature, trustedKeys });
  server.listen(port, host, () => {
    const addr = server.address();
    console.log(`LISTENING http://${host}:${addr.port}`);
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
    });
  }
}

module.exports = {
  PROTOCOL_VERSION,
  BUNDLE_FORMAT,
  sha256Hex,
  validatePackageName,
  validateSemver,
  compareSemver,
  isSafeRelativePosixPath,
  hasUnsafeRawPath,
  renameWithRetrySync,
  atomicWriteFileSync,
  parseEd25519PublicKey,
  exportPublicKeyDerBase64,
  computeKeyId,
  verifyEd25519,
  parseManifestMeta,
  createBundle,
  verifyBundle,
  extractBundle,
  createRegistryServer,
};
