#!/usr/bin/env node
'use strict';

// Zero-dependency CLI for Runelle's self-hosted package registry:
//   keygen | serve | publish | fetch | search | yank | verify

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const {
  sha256Hex,
  validatePackageName,
  validateSemver,
  atomicWriteFileSync,
  parseEd25519PublicKey,
  exportPublicKeyDerBase64,
  computeKeyId,
  verifyEd25519,
  createBundle,
  verifyBundle,
  extractBundle,
  createRegistryServer,
} = require('./registry-server');

function usage() {
  console.error([
    'Usage:',
    '  registry-cli.js keygen  --out <dir> [--name <id>]',
    '  registry-cli.js serve   --data <dir> [--host 127.0.0.1] [--port 8787] [--require-signature] [--trusted-key <pub.pem>]',
    '  registry-cli.js publish --registry <url> --dir <pkg-dir> [--key <priv.pem>] [--pub <pub.pem>] [--description <text>] [--keywords a,b]',
    '  registry-cli.js fetch   --registry <url> --name <pkg> --version <ver> --out <dir> [--pub <pub.pem>] [--expected-sha256 <hex>] [--allow-yanked]',
    '  registry-cli.js search  --registry <url> [--query <q>]',
    '  registry-cli.js yank    --registry <url> --name <pkg> --version <ver> [--key <priv.pem>] [--reason <text>] [--unyank]',
    '  registry-cli.js verify  (--bundle <file> [--pub <pub.pem>] [--sha256 <hex>] [--sig <b64>] | --dir <pkg-dir>)',
  ].join('\n'));
  process.exit(2);
}

function parseArgs(argv) {
  const opts = {};
  const flags = new Set(['require-signature', 'allow-yanked', 'unyank']);
  const multi = new Set(['trusted-key']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${a}`);
    }
    const key = a.slice(2);
    if (flags.has(key)) {
      opts[key] = true;
      continue;
    }
    if (i + 1 >= argv.length) {
      throw new Error(`Missing value for --${key}`);
    }
    const val = argv[++i];
    if (multi.has(key)) {
      if (!opts[key]) opts[key] = [];
      opts[key].push(val);
    } else {
      opts[key] = val;
    }
  }
  return opts;
}

function httpRequest(urlStr, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const reqHeaders = { ...headers };
    if (body !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(body);
    }
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: reqHeaders,
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function normalizeBaseUrl(raw) {
  if (!raw) throw new Error('--registry <url> is required');
  return raw.replace(/\/+$/, '');
}

function signEd25519(messageBuf, privPem) {
  const privKey = crypto.createPrivateKey({ key: privPem, format: 'pem', type: 'pkcs8' });
  if (privKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Expected ed25519 private key, got ${privKey.asymmetricKeyType}`);
  }
  const sig = crypto.sign(null, messageBuf, privKey);
  const pubKey = crypto.createPublicKey(privKey);
  return {
    signature: sig.toString('base64'),
    publicKey: exportPublicKeyDerBase64(pubKey),
    keyId: computeKeyId(pubKey),
  };
}

function cmdKeygen(opts) {
  const outDir = opts.out;
  if (!outDir) throw new Error('keygen requires --out <dir>');
  const keyName = opts.name || 'runelle-signing';
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(keyName)) {
    throw new Error(`Invalid key name: ${keyName}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pubPath = path.join(outDir, `${keyName}.pub.pem`);
  const privPath = path.join(outDir, `${keyName}.priv.pem`);
  atomicWriteFileSync(pubPath, pubPem, { mode: 0o644 });
  atomicWriteFileSync(privPath, privPem, { mode: 0o600 });
  if (process.platform !== 'win32') {
    fs.chmodSync(privPath, 0o600);
  }
  const keyId = computeKeyId(publicKey);
  console.log(JSON.stringify({ keyId, publicKeyPath: pubPath, privateKeyPath: privPath }, null, 2));
}

function cmdServe(opts) {
  if (!opts.data) throw new Error('serve requires --data <dir>');
  const host = opts.host || '127.0.0.1';
  const port = opts.port !== undefined ? Number(opts.port) : 8787;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${opts.port}`);
  }
  const trustedKeys = (opts['trusted-key'] || []).map(p => fs.readFileSync(p, 'utf8'));
  const server = createRegistryServer({
    dataDir: opts.data,
    requireSignature: Boolean(opts['require-signature']),
    trustedKeys,
  });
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

async function cmdPublish(opts) {
  const base = normalizeBaseUrl(opts.registry);
  if (!opts.dir) throw new Error('publish requires --dir <pkg-dir>');
  const built = createBundle(path.resolve(opts.dir));
  const payload = {
    archive: built.canonicalJson,
    sha256: built.sha256,
  };
  if (typeof opts.description === 'string') payload.description = opts.description;
  if (typeof opts.keywords === 'string') {
    payload.keywords = opts.keywords.split(',').map(s => s.trim()).filter(Boolean);
  }
  if (opts.key) {
    const privPem = fs.readFileSync(opts.key, 'utf8');
    const signed = signEd25519(built.archiveBytes, privPem);
    if (opts.pub) {
      const explicitPub = parseEd25519PublicKey(fs.readFileSync(opts.pub, 'utf8'));
      if (computeKeyId(explicitPub) !== signed.keyId) {
        throw new Error('--pub does not match --key');
      }
    }
    payload.signature = signed.signature;
    payload.publicKey = signed.publicKey;
  }

  const url = `${base}/v1/packages/${encodeURIComponent(built.bundle.name)}/${encodeURIComponent(built.bundle.version)}`;
  const res = await httpRequest(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
  });
  const text = res.body.toString('utf8');
  if (res.statusCode < 200 || res.statusCode >= 300) {
    console.error(`publish failed (${res.statusCode}): ${text}`);
    process.exit(1);
  }
  console.log(text);
}

async function cmdFetch(opts) {
  const base = normalizeBaseUrl(opts.registry);
  const name = opts.name;
  const version = opts.version;
  const outDir = opts.out;
  if (!validatePackageName(name)) throw new Error(`Invalid --name: ${name}`);
  if (!validateSemver(version)) throw new Error(`Invalid --version: ${version}`);
  if (!outDir) throw new Error('fetch requires --out <dir>');

  const url = `${base}/v1/packages/${encodeURIComponent(name)}/${encodeURIComponent(version)}/archive`;
  const res = await httpRequest(url, { method: 'GET' });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    console.error(`fetch failed (${res.statusCode}): ${res.body.toString('utf8')}`);
    process.exit(1);
  }

  const yanked = String(res.headers['x-runelle-yanked'] || '').toLowerCase() === 'true';
  if (yanked && !opts['allow-yanked']) {
    console.error(`Refusing to fetch yanked package ${name}@${version} (pass --allow-yanked to override)`);
    process.exit(1);
  }

  const headerSha = res.headers['x-runelle-sha256'];
  const actualSha = sha256Hex(res.body);
  if (!headerSha || headerSha !== actualSha) {
    console.error(`Archive SHA-256 mismatch: header=${headerSha || 'missing'} actual=${actualSha}`);
    process.exit(1);
  }
  if (opts['expected-sha256'] && opts['expected-sha256'] !== actualSha) {
    console.error(`Archive SHA-256 does not match --expected-sha256 (${opts['expected-sha256']} vs ${actualSha})`);
    process.exit(1);
  }

  const sig = res.headers['x-runelle-signature'];
  const pubHeader = res.headers['x-runelle-public-key'];
  if (opts.pub) {
    const pubPem = fs.readFileSync(opts.pub, 'utf8');
    if (!sig) {
      console.error('Refusing unsigned archive when --pub is specified');
      process.exit(1);
    }
    const check = verifyEd25519(res.body, pubPem, String(sig));
    if (!check.valid) {
      console.error('Ed25519 signature verification failed against --pub');
      process.exit(1);
    }
  } else if (sig && pubHeader) {
    const check = verifyEd25519(res.body, String(pubHeader), String(sig));
    if (!check.valid) {
      console.error('Embedded Ed25519 signature verification failed');
      process.exit(1);
    }
  }

  const verified = extractBundle(res.body, path.resolve(outDir), {
    expectedName: name,
    expectedVersion: version,
  });
  console.log(JSON.stringify({
    ok: true,
    name,
    version,
    sha256: verified.sha256,
    files: verified.decodedFiles.length,
    yanked,
    outDir: path.resolve(outDir),
  }, null, 2));
}

async function cmdSearch(opts) {
  const base = normalizeBaseUrl(opts.registry);
  const q = typeof opts.query === 'string' ? opts.query : '';
  const url = `${base}/v1/search?q=${encodeURIComponent(q)}`;
  const res = await httpRequest(url, { method: 'GET' });
  const text = res.body.toString('utf8');
  if (res.statusCode < 200 || res.statusCode >= 300) {
    console.error(`search failed (${res.statusCode}): ${text}`);
    process.exit(1);
  }
  console.log(text);
}

async function cmdYank(opts) {
  const base = normalizeBaseUrl(opts.registry);
  const name = opts.name;
  const version = opts.version;
  if (!validatePackageName(name)) throw new Error(`Invalid --name: ${name}`);
  if (!validateSemver(version)) throw new Error(`Invalid --version: ${version}`);

  const unyank = Boolean(opts.unyank);
  const body = { unyank };
  if (typeof opts.reason === 'string') body.reason = opts.reason;
  if (opts.key) {
    const privPem = fs.readFileSync(opts.key, 'utf8');
    const msg = Buffer.from(`${unyank ? 'unyank' : 'yank'}:${name}@${version}`, 'utf8');
    const signed = signEd25519(msg, privPem);
    body.signature = signed.signature;
    body.publicKey = signed.publicKey;
  }

  const url = `${base}/v1/packages/${encodeURIComponent(name)}/${encodeURIComponent(version)}/yank`;
  const res = await httpRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const text = res.body.toString('utf8');
  if (res.statusCode < 200 || res.statusCode >= 300) {
    console.error(`yank failed (${res.statusCode}): ${text}`);
    process.exit(1);
  }
  console.log(text);
}

function cmdVerify(opts) {
  if (opts.dir) {
    const built = createBundle(path.resolve(opts.dir));
    const verified = verifyBundle(built.archiveBytes, built.bundle.name, built.bundle.version);
    console.log(JSON.stringify({
      ok: true,
      name: verified.bundle.name,
      version: verified.bundle.version,
      sha256: verified.sha256,
      files: verified.decodedFiles.length,
    }, null, 2));
    return;
  }
  if (!opts.bundle) throw new Error('verify requires --bundle <file> or --dir <pkg-dir>');
  const archiveBytes = fs.readFileSync(path.resolve(opts.bundle));
  const actualSha = sha256Hex(archiveBytes);
  if (opts.sha256 && opts.sha256 !== actualSha) {
    console.error(`SHA-256 mismatch: expected ${opts.sha256}, actual ${actualSha}`);
    process.exit(1);
  }
  const verified = verifyBundle(archiveBytes);
  let signatureVerified = false;
  let keyId = null;
  if (opts.pub || opts.sig) {
    if (!opts.pub || !opts.sig) {
      throw new Error('Both --pub and --sig are required for signature verification');
    }
    const pubPem = fs.readFileSync(opts.pub, 'utf8');
    const check = verifyEd25519(archiveBytes, pubPem, opts.sig);
    if (!check.valid) {
      console.error('Ed25519 signature verification failed');
      process.exit(1);
    }
    signatureVerified = true;
    keyId = check.keyId;
  }
  console.log(JSON.stringify({
    ok: true,
    name: verified.bundle.name,
    version: verified.bundle.version,
    sha256: verified.sha256,
    files: verified.decodedFiles.length,
    signatureVerified,
    keyId,
  }, null, 2));
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '-h' || cmd === '--help') usage();
  const opts = parseArgs(rest);
  switch (cmd) {
    case 'keygen':
      cmdKeygen(opts);
      break;
    case 'serve':
      cmdServe(opts);
      break;
    case 'publish':
      await cmdPublish(opts);
      break;
    case 'fetch':
      await cmdFetch(opts);
      break;
    case 'search':
      await cmdSearch(opts);
      break;
    case 'yank':
      await cmdYank(opts);
      break;
    case 'verify':
      cmdVerify(opts);
      break;
    default:
      console.error(`Unknown subcommand: ${cmd}`);
      usage();
  }
}

main().catch(err => {
  console.error(`registry-cli: error: ${err.message}`);
  process.exit(1);
});
