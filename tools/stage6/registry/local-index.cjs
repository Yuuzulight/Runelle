'use strict';

// Read-only, ephemeral reference implementation for the native client's
// --test-loopback mode. No request can supply a key, a file or a signing input.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  BUNDLE_FORMAT, validatePackageName, validateSemver, verifyBundle, sha256Hex,
} = require('../../registry/registry-server');

const MiB = 1024 * 1024;
function requireValid(ok, reason) {
  if (!ok) throw new Error('local-index: ' + reason);
}

function positive(value) {
  requireValid((Number.isSafeInteger(value) || typeof value === 'bigint' || typeof value === 'string') &&
    /^[1-9][0-9]{0,19}$/.test(String(value)) && BigInt(value) <= 0xffffffffffffffffn, 'bad serial or expiry');
  return String(value);
}

// Registry v1 accepts some noncanonical numeric prereleases and its legacy
// comparator rounds large identifiers. Match the native client's exact ordering.
function versionParts(text) {
  requireValid(validateSemver(text), 'invalid version');
  const base = text.split('+', 1)[0];
  const dash = base.indexOf('-');
  const core = (dash < 0 ? base : base.slice(0, dash)).split('.').map(BigInt);
  const pre = dash < 0 ? [] : base.slice(dash + 1).split('.').map(id => {
    requireValid(!/^0[0-9]+$/.test(id), 'invalid prerelease');
    return /^[0-9]+$/.test(id) ? BigInt(id) : id;
  });
  return {core, pre};
}

function precedence(a, b) {
  for (let j = 0; j < 3; j++) {
    if (a.core[j] !== b.core[j]) return a.core[j] < b.core[j] ? -1 : 1;
  }
  if (!a.pre.length || !b.pre.length) return Number(!a.pre.length) - Number(!b.pre.length);
  for (let j = 0; j < Math.min(a.pre.length, b.pre.length); j++) {
    const x = a.pre[j], y = b.pre[j];
    if (typeof x !== typeof y) return typeof x === 'bigint' ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return a.pre.length - b.pre.length;
}

function checkPath(file, seen) {
  const parts = file.split('/');
  requireValid(file.length <= 512 && parts.length <= 32, 'path too long');
  let prefix = '';
  for (const part of parts) {
    requireValid(/^[A-Za-z0-9_.-]{1,255}$/.test(part) && !part.endsWith('.') &&
      !/^(?:target|node_modules|\.git)$/i.test(part) &&
      !/^(?:con|aux|prn|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part), 'unsafe package path');
    prefix = prefix ? prefix + '/' + part : part;
    const key = prefix.toLowerCase(), dir = prefix !== file;
    const prior = seen.get(key);
    requireValid(!prior || (dir && prior.dir && prior.prefix === prefix), 'path collision');
    seen.set(key, {prefix, dir});
  }
}

function archive({name, version, deps = {}, files = {}}) {
  requireValid(deps && files && typeof deps === 'object' && typeof files === 'object' &&
    !Array.isArray(deps) && !Array.isArray(files), 'expected dependency and file maps');
  const entries = new Map(Object.entries(files));
  requireValid(entries.size < 1024 && !entries.has('runelle.pkg'), 'too many files or reserved manifest');
  const dependencies = Object.keys(deps).sort();
  requireValid(dependencies.length <= 512, 'too many dependencies');
  let manifest = 'name = ' + name + '\nversion = ' + version + '\n';
  for (const dep of dependencies) {
    const range = deps[dep];
    requireValid(validatePackageName(dep) && typeof range === 'string', 'invalid dependency');
    if (range !== '*') versionParts(range.replace(/^[=~^]/, ''));
    manifest += 'registry_dep ' + dep + ' ' + range + '\n';
  }
  entries.set('runelle.pkg', manifest);
  const seen = new Map();
  let size = 0;
  const records = [...entries.keys()].sort().map(file => {
    checkPath(file, seen);
    const data = entries.get(file);
    requireValid(typeof data === 'string' || Buffer.isBuffer(data), 'expected file bytes');
    size += Buffer.byteLength(data);
    requireValid(size <= 12 * MiB, 'package too large');
    const bytes = Buffer.from(data);
    return {path: file, sha256: sha256Hex(bytes), contentBase64: bytes.toString('base64')};
  });
  const body = Buffer.from(JSON.stringify({format: BUNDLE_FORMAT, name, version, files: records}));
  requireValid(body.length <= 16 * MiB, 'archive too large');
  verifyBundle(body, name, version);
  return body;
}

function snapshots(rows, serial, expires, keyDir, faults) {
  requireValid(Array.isArray(rows) && rows.length > 0 && rows.length <= 4096, 'invalid fixture size');
  const packages = new Map(), routes = new Map(), keys = new Map();
  for (const row of rows) {
    requireValid(row && validatePackageName(row.name), 'invalid package name');
    const group = packages.get(row.name) || [];
    requireValid(group.length < 512, 'too many versions');
    group.push({...versionParts(row.version), row});
    packages.set(row.name, group);
  }
  let total = 0;
  for (const [name, group] of packages) {
    const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
    const sign = bytes => crypto.sign(null, bytes, privateKey).toString('hex');
    const key = path.join(keyDir, name + '.pem');
    fs.writeFileSync(key, publicKey.export({type: 'spki', format: 'pem'}), {mode: 0o600, flag: 'wx'});
    keys.set(name, key);

    const prefix = '/v1/packages/' + name + '/';
    let payload = 'runelle-index/v1 ' + name + ' ' + serial + ' ' + expires + '\n';
    group.sort(precedence);
    for (const [n, item] of group.entries()) {
      requireValid(!n || precedence(group[n-1], item) < 0, 'duplicate version precedence');
      const bytes = archive(item.row);
      total += bytes.length;
      requireValid(total <= 64 * MiB, 'fixture archives too large');
      payload += [item.row.version, bytes.length, sha256Hex(bytes), sign(bytes)].join(' ') + '\n';
      routes.set(prefix + item.row.version + '/archive', bytes);
    }
    const envelope = Buffer.from(sign(Buffer.from(payload)) + '\n' + payload);
    requireValid(envelope.length <= 256 * 1024, 'index too large');
    routes.set(prefix + 'signed-index', envelope);
    // Pre-sign fixed negative controls at setup. No request-driven signing.
    if (faults) {
      for (const [kind, counter, until] of [['expired', serial, '1'], ['rollback', '1', expires]]) {
        const alternate = payload.replace(' ' + serial + ' ' + expires + '\n',
          ' ' + counter + ' ' + until + '\n');
        faults.set(kind + prefix + 'signed-index', Buffer.from(sign(Buffer.from(alternate)) + '\n' + alternate));
      }
    }
  }
  return {routes, keys};
}

async function startIndex(rows, {tls, testFault, serial = 1, expires = Math.floor(Date.now()/1000) + 3600} = {}) {
  const keyDir = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), 'rn-index-keys-'));
  try {
    const faults = testFault && new Map();
    const {routes, keys} = snapshots(rows, positive(serial), positive(expires), keyDir, faults);
    const requests = [];
    let authority;
    // TLS is available only to in-process tests with explicit ephemeral material.
    const transport = tls ? require('node:https') : http;
    const server = transport.createServer({...(tls ? {key:tls.key,cert:tls.cert} : {}), requestTimeout: 5000, headersTimeout: 5000}, (req, res) => {
      res.setHeader('Connection', 'close');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.headers.host !== authority) return res.writeHead(400).end();
      if (req.method !== 'GET') return res.writeHead(405, {Allow: 'GET'}).end();
      // Exact, unnormalized request targets only. No filesystem routing.
      let body = routes.get(req.url);
      if (!body) return res.writeHead(404).end();
      if (testFault) {
        const kind = testFault(req.url);
        if (kind === 'tamper') {
          body = Buffer.from(body);
          body[0] = body[0] === 48 ? 49 : 48;
        } else if (kind) body = faults.get(kind + req.url);
        if (!body) return res.writeHead(500).end();
      }
      if (requests.length < 4096) requests.push(req.url);
      res.setHeader('Content-Type', req.url.endsWith('/archive') ? 'application/json' : 'text/plain');
      res.setHeader('X-Runelle-Yanked', 'false');
      res.setHeader('Content-Length', body.length);
      res.end(body);
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    authority = '127.0.0.1:' + server.address().port;
    const origin = (tls ? 'https://' : 'http://') + authority;
    let closing;
    function close() {
      return closing ??= new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      }).finally(() => fs.rmSync(keyDir, {recursive: true, force: true}));
    }
    return {origin, keyDir, keys, requests, close};
  } catch (err) {
    fs.rmSync(keyDir, {recursive: true, force: true});
    throw err;
  }
}

module.exports = {startIndex};

if (require.main === module) {
  (async () => {
    requireValid(process.argv.length === 3, 'usage: node local-index.cjs FIXTURE.json');
    const input = process.argv[2];
    const stat = fs.lstatSync(input);
    requireValid(stat.isFile() && stat.size <= 16 * MiB, 'expected local JSON fixture up to 16 MiB');
    const service = await startIndex(JSON.parse(fs.readFileSync(input, 'utf8')));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => service.close());
    console.log(JSON.stringify({
      origin: service.origin, keyDir: service.keyDir, keys: Object.fromEntries(service.keys),
    }));
  })().catch(err => { console.error(err.message); process.exitCode = 1; });
}
