'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
// Don't load app.js or its dependencies from the source before verification.
const cpu = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
if (process.platform !== 'darwin' || !cpu) throw new Error('Requires macOS arm64 or x64');
if (process.argv.length !== 3 || !process.argv[2])
  throw new Error('Usage: node tools/macos/setup.js NEW_DIRECTORY');
const prefix = path.resolve(process.argv[2]);

// Paths come only from the installer, never from directory listings or the manifest.
const core = [
  'cli.js', 'compiler/pure.js', 'tools/macos/app.js',
  'runelle/check.js', 'runelle/index.js', 'runelle/modules.js', 'runelle/pure.js',
  'runelle/replay.js', 'runelle/result.js', 'runelle/strings.js', 'runelle/verify.js',
  'runelle/scalar-modules.js',
];
const packages = [
  'pkg/errors.js', 'pkg/index.js', 'pkg/lockfile.js', 'pkg/manifest.js',
  'pkg/runner.js', 'pkg/semver.js',
  'stdlib/codec.js', 'stdlib/errors.js', 'stdlib/index.js', 'stdlib/json.js', 'stdlib/math.js',
  'stdlib/ascii.runelle', 'stdlib/bounds.runelle', 'stdlib/decimal.runelle',
  'stdlib/json.runelle', 'stdlib/math.runelle', 'stdlib/scalar.runelle', 'stdlib/signed.runelle',
  'stdlib/csv.runelle', 'stdlib/utf8.runelle',
];
const optional = [
  'bootstrap/prelink-validate.js', 'bootstrap/provenance.js',
  'tools/diagnostics/index.js', 'tools/diagnostics/schema.js',
  'tools/profiler/index.js', 'tools/profiler/profiler.js',
];

function readSource(rel, allowMissing = false) {
  const target = path.join(root, rel);
  let file = root;
  for (const part of rel.split('/')) {
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: !allowMissing });
    if (!stat) return undefined;
    if (file === target ? !stat.isFile() : !stat.isDirectory())
      throw new Error('Invalid source: ' + rel);
  }
  return fs.readFileSync(file, { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
}

const hashes = new Map();
for (const line of readSource('tools/macos/SHA256SUMS').toString().trimEnd().split('\n')) {
  const match = /^([a-f0-9]{64})  (\S+)$/.exec(line);
  if (!match || hashes.has(match[2])) throw new Error('Invalid SHA256SUMS');
  hashes.set(match[2], match[1]);
}

// A standalone interpreter tree may omit pkg. If present, install its complete
// default library, including source modules used for lockfile verification.
const files = [...core];
if (fs.lstatSync(path.join(root, 'pkg'), { throwIfNoEntry: false })) files.push(...packages);
// The CLI lazily loads the language server. A source tree without it
// can still install the interpreter. Never install a partial server.
if (fs.lstatSync(path.join(root, 'tools/lsp'), { throwIfNoEntry: false })) {
  files.push('tools/lsp/bin.js', 'tools/lsp/index.js', 'tools/lsp/protocol.js',
    'tools/lsp/server.js', 'tools/lsp/check-module.js', 'tools/lsp/definition.js',
    'tools/delimiters/index.js', 'tools/token-positions.js',
    'tools/diagnostics/index.js', 'tools/diagnostics/schema.js');
}
const verified = new Map();
for (const rel of new Set([...files, ...optional])) {
  const bytes = readSource(rel, !files.includes(rel));
  if (!bytes) continue;
  if (createHash('sha256').update(bytes).digest('hex') !== hashes.get(rel))
    throw new Error('Checksum mismatch: ' + rel);
  verified.set(rel, bytes);
}

// macOS exposes standard temporary directories through /private aliases.
const parent = path.dirname(prefix);
let current = '/';
for (const part of parent.split('/').filter(Boolean)) {
  current = path.join(current, part);
  if (fs.lstatSync(current).isDirectory()) continue;
  if ((current === '/tmp' || current === '/var') && fs.realpathSync(current) === '/private' + current)
    continue;
  throw new Error('Use a physical install parent');
}
fs.mkdirSync(prefix, { mode: 0o700 });
try {
  for (const [rel, bytes] of verified) {
    if (rel === 'cli.js') continue;
    const dest = path.join(prefix, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, bytes, { flag: 'wx', mode: 0o600 });
  }
  fs.writeFileSync(path.join(prefix, 'runelle-cli'),
    Buffer.concat([Buffer.from('#!/usr/bin/env node\n'), verified.get('cli.js')]),
    { mode: 0o700, flag: 'wx' });
} catch (error) {
  fs.rmSync(prefix, { recursive: true, force: true });
  throw error;
}
console.log(path.join(prefix, 'runelle-cli'), cpu + '-apple-darwin');
