'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const images = {
  linux: 'c1939e10fabfa5881a97bed67b14f0036802dfe73ecc842ec6826cee3e3071a1',
  win32: '942e8daf41dacd97fbefb371c7d65b2124fe56386ec97884910d3ccbe220f183',
};
const report = {
  schema: 1, startedUtc: new Date().toISOString(), status: 'failed', phase: 'reference',
  reference: { commit: '326601927646636ce80766e0d95b49beba2f986b',
    tree: 'e0c77726d218a2d1f3c80217e928e65e34fa492d' },
  host: { platform: process.platform, release: os.release(), machine: os.machine(),
    arch: process.arch, node: process.version, physical: 'unverified' },
  checks: [],
};
function requireTrue(ok) {
  if (!ok) throw Error('Smoke check failed');
}
function read(file) {
  const stat = fs.lstatSync(file);
  requireTrue(stat.isFile() && stat.size <= 2 ** 21);
  return fs.readFileSync(file);
}
function pinned(name, digest) {
  const bytes = read(path.join(root, name));
  requireTrue(hash(bytes) === digest);
  return bytes;
}
function profiles() {
  const stats = JSON.parse(pinned('tools/statistics/files.json',
    '75ca8881b478064ce5ec4b623c1add245bcec17f9ba6931d58d4b0d2a7510c7a'));
  const sums = pinned('tools/macos/SHA256SUMS',
    '016167bb1f1644382ab511b0c1cc2391a8289de1d2e7074a25e20a786efde93b');
  const refs = Object.fromEntries(sums.toString().trimEnd().split('\n').map(row => row.split('  ').reverse()));
  const mac = Object.fromEntries(Object.entries(refs).filter(([name]) =>
    /^(compiler\/pure\.js$|tools\/macos\/app\.js$|runelle\/|pkg\/|stdlib\/|bootstrap\/(prelink-validate|provenance)\.js$|tools\/(diagnostics|lsp|profiler)\/)/.test(name)));
  mac['runelle-cli'] = hash(Buffer.concat([Buffer.from('#!/usr/bin/env node\n'), pinned('cli.js', refs['cli.js'])]));
  const targets = [];
  function add(platform, arch, mode, files) {
    const cli = platform === 'darwin' ? 'runelle-cli' : 'cli.js';
    const names = Object.keys(files).sort();
    const inventory = hash(JSON.stringify(names.map(name => [name, files[name]])));
    const evidence = { platform, arch, mode, files: names.length, inventory, cliSha256: files[cli],
      imageSha256: mode === 'image' ? images[platform] : null };
    targets.push({ evidence, files, cli });
  }
  for (const platform of ['linux', 'win32']) {
    const files = { ...stats.common, ...stats[platform] };
    add(platform, 'x64', 'source', files);
    const linux = platform === 'linux';
    const label = linux ? 'linux' : 'windows';
    const base = 'compiler/experimental/statistics-';
    const backend = base + (linux ? 'linux-cli.js' : 'cli.js');
    const adapter = (linux ? stats.image : stats.windowsImage)['tools/statistics/image-' + label + '.js'];
    add(platform, 'x64', 'image', { ...files, [backend]: adapter,
      [base + label + '-source.js']: files[backend], [base + label + '.bin']: images[platform] });
  }
  for (const arch of ['x64', 'arm64']) add('darwin', arch, 'macos', mac);
  return { targets, refs };
}

// Enumerate only expected directories, rejecting unexpected entries as encountered.
function verify(prefix, files) {
  const pending = new Set(Object.keys(files));
  const dirs = new Set();
  for (const name of pending) {
    for (let dir = path.posix.dirname(name); dir !== '.'; dir = path.posix.dirname(dir)) dirs.add(dir);
  }
  function visit(dir) {
    const location = path.join(prefix, dir);
    requireTrue(fs.lstatSync(location).isDirectory());
    const handle = fs.opendirSync(location);
    try {
      for (let item; (item = handle.readSync());) {
        const name = path.posix.join(dir, item.name);
        if (dirs.delete(name)) visit(name);
        else requireTrue(pending.delete(name) && hash(read(path.join(prefix, name))) === files[name]);
      }
    } finally { handle.closeSync(); }
  }
  visit('');
  requireTrue(!pending.size && !dirs.size);
}

function exercise(prefix, cli, refs, native, cwd) {
  const env = { HOME: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd, PATH: cwd };
  if (process.platform === 'win32') env.SystemRoot = env.WINDIR = process.env.SystemRoot;
  for (const [name, file] of [['sum.runelle', 'sum.runelle'], ['digits.runelle', 'examples/statistics/digits.runelle']])
    fs.writeFileSync(path.join(cwd, name), pinned(file, refs[file]), { flag: 'wx' });
  function run(label, args, status, matches) {
    report.phase = label;
    const p = spawnSync(process.execPath, ['--no-global-search-paths', path.join(prefix, cli), ...args],
      { cwd, env, windowsHide: true, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    requireTrue(!p.error && p.status === status && p.stderr === '' && matches(p.stdout));
    report.checks.push({ label, status, stdoutSha256: hash(p.stdout) });
  }
  run('check', ['check', 'sum.runelle'], 0, out => out === 'OK\n');
  run('run', ['run', 'sum.runelle'], 0, out => out === '10\n');
  const sample = 'examples/statistics/sample.txt';
  const libs = ['ascii', 'bounds'].map(name => path.join(prefix, 'stdlib', name + '.runelle'));
  for (const [data, result] of [
    [pinned(sample, refs[sample]), 'bytes=10 digits=4 digitSum=12'],
    [Buffer.alloc(0), 'bytes=0 digits=0 digitSum=0'],
    [Buffer.alloc(256, 57), 'bytes=256 digits=256 digitSum=2304'],
    [Buffer.alloc(257), null],
  ]) {
    fs.writeFileSync(path.join(cwd, 'input data'), data);
    const commands = ['run-modules'];
    if (native) commands.push('experimental-statistics');
    for (const command of commands) {
      const status = result === null ? 1 : 0;
      run(command + '/' + data.length, ['--format=json', command, 'digits.runelle', '--input', 'input data', ...libs],
        status, out => {
          const d = JSON.parse(out);
          return d.command === command && d.schemaVersion === '1.0' && d.exitCode === status &&
            d.ok === (status === 0) && (status ? d.diagnostic.code === 'InputLimit' : d.result === result);
        });
    }
  }
}

function runtimeDigest() {
  const fd = fs.openSync(process.execPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    requireTrue(stat.isFile() && stat.size <= 512 * 1024 * 1024);
    const digest = createHash('sha256');
    const block = Buffer.alloc(65536);
    for (let offset = 0; offset < stat.size;) {
      const n = fs.readSync(fd, block, 0, Math.min(block.length, stat.size - offset), offset);
      requireTrue(n > 0);
      digest.update(block.subarray(0, n));
      offset += n;
    }
    return digest.digest('hex');
  } finally { fs.closeSync(fd); }
}

function main(args) {
  report.host.nodeSha256 = runtimeDigest();
  report.probeSha256 = hash(read(__filename));
  const { targets, refs } = profiles();
  if (args.length === 1 && args[0] === '--plan') {
    report.targets = targets.map(t => t.evidence);
    report.status = 'plan-only';
    return;
  }
  report.phase = 'arguments';
  const [mode, directory, flag] = args;
  const native = flag === '--native';
  requireTrue(directory && (args.length === 2 || (args.length === 3 && native && mode === 'image')));
  report.phase = 'target';
  const target = targets.find(({ evidence: t }) =>
    t.mode === mode && t.platform === process.platform && t.arch === process.arch);
  requireTrue(target);
  report.package = target.evidence;
  report.nativeRequested = native;
  const prefix = path.resolve(directory);
  report.phase = 'inventory';
  verify(prefix, target.files);
  report.phase = 'fixtures';
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'Runelle smoke '));
  try { exercise(prefix, target.cli, refs, native, cwd); }
  finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  report.phase = 'recheck';
  verify(prefix, target.files);
  report.phase = 'complete';
  report.status = 'passed';
}
try { main(process.argv.slice(2)); }
catch { process.exitCode = 1; }
console.log(JSON.stringify(report));
