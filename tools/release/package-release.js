#!/usr/bin/env node
'use strict';

// Deterministic cross-platform release packager for Runelle.
// Produces reproducible .tar.gz (POSIX ustar + normalized gzip header) and
// .zip (fixed DOS timestamp + deterministic CRC32/headers) archives, plus
// SHA256SUMS and manifest.json in a caller-specified --out directory.
//
// Does NOT create git tags or publish GitHub Releases.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_EPOCH = 1704067200; // 2024-01-01T00:00:00Z
const DEFAULT_VERSION = '1.2.0';

const TARGETS = Object.freeze({
  'linux-x64': {
    format: 'tar.gz',
    exeExt: '',
    binaries: ['runelle', 'rc4_3', 'rc4opt_3', 'rc5opt_3', 'runellec5-unified', 'runellec4-front', 'runelle-pkg', 'runelle-lsp', 'runelle-registry', 'runelle-bindgen', 'runelle-cdylib', 'runellec-ptx', 'runellec-spirv', 'runellec4-wasm', 'rc4-win64', 'rc4-arm64', 'rc4-dwarf'],
  },
  'linux-arm64': {
    format: 'tar.gz',
    exeExt: '',
    binaries: ['runelle', 'runelle-pkg', 'runellec4-front', 'rc4-arm64', 'runelle-lsp', 'runellec4-wasm', 'runellec-ptx', 'runellec-spirv'],
  },
  'darwin-arm64': {
    format: 'tar.gz',
    exeExt: '',
    binaries: ['runelle', 'runelle-pkg', 'runellec4-front', 'rc4-arm64', 'runelle-lsp', 'runellec4-wasm', 'runellec-ptx', 'runellec-spirv'],
  },
  win64: {
    format: 'zip',
    exeExt: '.exe',
    binaries: ['runelle.exe', 'runelle-pkg.exe', 'runellec4-front.exe', 'rc4-win64.exe', 'runelle-lsp.exe', 'runellec4-wasm.exe', 'runellec-ptx.exe', 'runellec-spirv.exe'],
  },
});

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function usage(code = 2) {
  process.stderr.write(
    'Usage: package-release.js --out <dir> [--target linux-x64|linux-arm64|darwin-arm64|win64|all]\n' +
    '                          [--version <ver>] [--bin-dir <dir>] [--bin-dir-for <target>=<dir>] [--source-date-epoch <sec>]\n'
  );
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {
    out: '',
    target: 'all',
    version: DEFAULT_VERSION,
    binDir: '',
    binDirByTarget: {},
    epoch: process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) : DEFAULT_EPOCH,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' || a === '-o') {
      if (i + 1 >= argv.length) usage();
      opts.out = argv[++i];
    } else if (a === '--target') {
      if (i + 1 >= argv.length) usage();
      opts.target = argv[++i];
    } else if (a === '--version') {
      if (i + 1 >= argv.length) usage();
      opts.version = argv[++i];
    } else if (a === '--bin-dir') {
      if (i + 1 >= argv.length) usage();
      opts.binDir = argv[++i];
    } else if (a === '--bin-dir-for') {
      if (i + 1 >= argv.length) usage();
      const spec = argv[++i];
      const eq = spec.indexOf('=');
      if (eq <= 0 || eq === spec.length - 1) {
        process.stderr.write(`package-release: invalid --bin-dir-for spec (expected <target>=<dir>): ${spec}\n`);
        usage();
      }
      const tgt = spec.slice(0, eq);
      const dir = spec.slice(eq + 1);
      if (!Object.prototype.hasOwnProperty.call(TARGETS, tgt)) {
        process.stderr.write(`package-release: unsupported target in --bin-dir-for: ${tgt}\n`);
        usage();
      }
      opts.binDirByTarget[tgt] = dir;
    } else if (a === '--source-date-epoch') {
      if (i + 1 >= argv.length) usage();
      opts.epoch = Number(argv[++i]);
    } else if (a === '-h' || a === '--help') {
      usage(0);
    } else {
      process.stderr.write(`package-release: unknown argument: ${a}\n`);
      usage();
    }
  }
  if (!opts.out) {
    process.stderr.write('package-release: --out <dir> is required\n');
    usage();
  }
  if (!Number.isInteger(opts.epoch) || opts.epoch < 0) {
    process.stderr.write('package-release: invalid --source-date-epoch\n');
    usage();
  }
  if (!/^[0-9A-Za-z._+-]+$/.test(opts.version)) {
    process.stderr.write('package-release: invalid --version\n');
    usage();
  }
  if (opts.target !== 'all' && !Object.prototype.hasOwnProperty.call(TARGETS, opts.target)) {
    process.stderr.write(`package-release: unsupported target: ${opts.target}\n`);
    usage();
  }
  return opts;
}

function shouldSkipFile(relPath) {
  const base = path.posix.basename(relPath);
  if (base.endsWith('.test.js') || base === '.DS_Store' || base.endsWith('.swp')) return true;
  if (relPath.includes('/node_modules/') || relPath.includes('/.git/')) return true;
  return false;
}

function collectFilesRecursive(absDir, archivePrefix, entries, modeOverride = null) {
  if (!fs.existsSync(absDir)) return;
  const dirItems = fs.readdirSync(absDir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const item of dirItems) {
    const absPath = path.join(absDir, item.name);
    const rel = path.posix.join(archivePrefix, item.name);
    if (shouldSkipFile(rel)) continue;
    if (item.isDirectory()) {
      collectFilesRecursive(absPath, rel, entries, modeOverride);
    } else if (item.isFile()) {
      const data = fs.readFileSync(absPath);
      const isExec = modeOverride !== null
        ? (modeOverride === 0o755)
        : (rel.endsWith('.sh') || rel.endsWith('.py') || rel.endsWith('.js') && data.slice(0, 2).toString('utf8') === '#!');
      entries.push({
        path: rel,
        data,
        mode: isExec ? 0o755 : 0o644,
      });
    }
  }
}

function collectTargetEntries(target, version, binDir) {
  const rootPrefix = `runelle-${version}-${target}`;
  const entries = [];
  const addFile = (absPath, relPath, mode = 0o644) => {
    if (!fs.existsSync(absPath)) return;
    entries.push({
      path: `${rootPrefix}/${relPath}`,
      data: fs.readFileSync(absPath),
      mode,
    });
  };
  const addBuffer = (relPath, buf, mode = 0o644) => {
    entries.push({
      path: `${rootPrefix}/${relPath}`,
      data: buf,
      mode,
    });
  };

  addBuffer('VERSION', Buffer.from(`${version}\n`, 'utf8'), 0o644);
  addFile(path.join(REPO_ROOT, 'README.md'), 'README.md');
  addFile(path.join(REPO_ROOT, 'LICENSE'), 'LICENSE');

  // Stdlib: 9 core + 51 stage4 (60 total)
  collectFilesRecursive(path.join(REPO_ROOT, 'stdlib'), `${rootPrefix}/stdlib`, entries);

  // Runtime C sources (16 Stage-4/5 runtimes) and 23 compilers/tools/scripts
  for (const rtFile of [
    'runtime-stage4.c',
    'runtime-stage4-portable.c',
    'runtime-stage4-agent-portable.c',
    'runtime-stage4-cli.c',
    'runtime-stage4-concurrency.c',
    'runtime-stage4-fast.c',
    'runtime-stage4-mt.c',
    'runtime-stage4-eventloop.c',
    'runtime-stage4-cuda.c',
    'runtime-stage4-gui.c',
    'runtime-stage4-sys64.c',
    'runtime-stage4-scalar.c',
    'runtime-stage4-durable.c',
    'runtime-stage4-sandbox.c',
    'runtime-stage4-synergy.c',
    'runtime-stage4-ecosys.c',
    'stage4-build.sh',
    'runelle-stage4.sh',
    'runelle-cli.runelle',
    'runelle-pkg.runelle',
    'runellec4.runelle',
    'runellec4-opt.runelle',
    'runellec4-front.runelle',
    'runellec4-dwarf.runelle',
    'runellec4-win64.runelle',
    'runellec4-win64-opt.runelle',
    'runellec4-arm64.runelle',
    'runellec4-arm64-opt.runelle',
    'runellec5-opt.runelle',
    'runellec5-win64-opt.runelle',
    'runellec5-arm64-opt.runelle',
    'runellec5-unified.runelle',
    'runellec4-wasm.runelle',
    'runellec-ptx.runelle',
    'runellec-spirv.runelle',
    'runelle-lsp.runelle',
    'runelle-registry.runelle',
    'runelle-bindgen.runelle',
    'runelle-cdylib.runelle',
  ]) {
    const abs = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4', rtFile);
    if (fs.existsSync(abs)) {
      const mode = rtFile.endsWith('.sh') ? 0o755 : 0o644;
      addFile(abs, rtFile.startsWith('runtime-') ? `runtime/${rtFile}` : `stage4/${rtFile}`, mode);
    }
  }

  // Optional prebuilt native binaries supplied by caller via --bin-dir or --bin-dir-for
  if (binDir) {
    const resolvedBin = path.resolve(binDir);
    if (fs.existsSync(resolvedBin)) {
      const binItems = fs.readdirSync(resolvedBin, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const item of binItems) {
        if (!item.isFile()) continue;
        const abs = path.join(resolvedBin, item.name);
        if (target === 'win64' && item.name.endsWith('.o')) continue;
        addFile(abs, `bin/${item.name}`, item.name.endsWith('.o') || item.name.endsWith('.obj') ? 0o644 : 0o755);
      }
    }
  }

  // LSP 3.17 server, incremental checker, effect verifier, VS Code extension, docs
  collectFilesRecursive(path.join(REPO_ROOT, 'tools', 'lsp'), `${rootPrefix}/tools/lsp`, entries);
  collectFilesRecursive(path.join(REPO_ROOT, 'tools', 'incremental'), `${rootPrefix}/tools/incremental`, entries);
  collectFilesRecursive(path.join(REPO_ROOT, 'tools', 'verify'), `${rootPrefix}/tools/verify`, entries);
  collectFilesRecursive(path.join(REPO_ROOT, 'editors', 'vscode'), `${rootPrefix}/editors/vscode`, entries);
  collectFilesRecursive(path.join(REPO_ROOT, 'docs'), `${rootPrefix}/docs`, entries);
  addFile(path.join(REPO_ROOT, 'scripts', 'install-runelle.sh'), 'scripts/install-runelle.sh', 0o755);
  addFile(path.join(REPO_ROOT, 'scripts', 'install-runelle.ps1'), 'scripts/install-runelle.ps1', 0o644);

  // Deduplicate and strictly sort by POSIX path for reproducibility
  const dedup = new Map();
  for (const e of entries) dedup.set(e.path, e);
  return [...dedup.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function writeOctal(buf, offset, length, value) {
  const s = value.toString(8).padStart(length - 1, '0');
  buf.write(s.slice(-(length - 1)), offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function splitTarPath(posixPath) {
  if (Buffer.byteLength(posixPath, 'utf8') <= 100) {
    return { name: posixPath, prefix: '' };
  }
  let idx = posixPath.lastIndexOf('/');
  while (idx > 0) {
    const prefix = posixPath.slice(0, idx);
    const name = posixPath.slice(idx + 1);
    if (Buffer.byteLength(name, 'utf8') <= 100 && Buffer.byteLength(prefix, 'utf8') <= 155) {
      return { name, prefix };
    }
    idx = posixPath.lastIndexOf('/', idx - 1);
  }
  throw new Error(`tar path exceeds POSIX ustar limit: ${posixPath}`);
}

function buildDeterministicTarGz(entries, epoch) {
  const chunks = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512, 0);
    const { name, prefix } = splitTarPath(entry.path);
    header.write(name, 0, Math.min(100, Buffer.byteLength(name, 'utf8')), 'utf8');
    writeOctal(header, 100, 8, entry.mode);
    writeOctal(header, 108, 8, 0); // uid
    writeOctal(header, 116, 8, 0); // gid
    writeOctal(header, 124, 12, entry.data.length);
    writeOctal(header, 136, 12, epoch);
    header.fill(0x20, 148, 156); // checksum placeholder
    header[156] = 0x30; // '0' regular file
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    if (prefix) {
      header.write(prefix, 345, Math.min(155, Buffer.byteLength(prefix, 'utf8')), 'utf8');
    }
    let chksum = 0;
    for (let i = 0; i < 512; i++) chksum += header[i];
    header.write(chksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');

    chunks.push(header);
    if (entry.data.length > 0) {
      chunks.push(entry.data);
      const rem = entry.data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  // End-of-archive two 512-byte zero blocks
  chunks.push(Buffer.alloc(1024, 0));

  const tarBuf = Buffer.concat(chunks);
  const gz = zlib.gzipSync(tarBuf, { level: 9 });
  // Normalize gzip header mtime (bytes 4..7 = 0) and OS byte (byte 9 = 0x03 Unix)
  const out = Buffer.from(gz);
  if (out.length >= 10) {
    out[4] = 0;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
    out[9] = 0x03;
  }
  return out;
}

function dosDateTime(epoch) {
  const d = new Date(epoch * 1000);
  const year = Math.max(1980, d.getUTCFullYear());
  const dosDate = ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  return { dosDate, dosTime };
}

function buildDeterministicZip(entries, epoch) {
  const { dosDate, dosTime } = dosDateTime(epoch);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.path, 'utf8');
    const raw = entry.data;
    const comp = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = comp.length < raw.length;
    const payload = useDeflate ? comp : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len

    localParts.push(lfh, nameBuf, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x0314, 4); // version made by: Unix + 2.0
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(((entry.mode | 0o100000) << 16) >>> 0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(opts.out);
  fs.mkdirSync(outDir, { recursive: true });

  const targetList = opts.target === 'all' ? Object.keys(TARGETS) : [opts.target];
  const artifacts = [];

  for (const target of targetList) {
    const spec = TARGETS[target];
    const targetBinDir = opts.binDirByTarget[target] || opts.binDir;
    const entries = collectTargetEntries(target, opts.version, targetBinDir);
    const filename = `runelle-${opts.version}-${target}.${spec.format}`;
    const archiveBuf = spec.format === 'zip'
      ? buildDeterministicZip(entries, opts.epoch)
      : buildDeterministicTarGz(entries, opts.epoch);
    const outPath = path.join(outDir, filename);
    fs.writeFileSync(outPath, archiveBuf);
    artifacts.push({
      filename,
      target,
      format: spec.format,
      bytes: archiveBuf.length,
      sha256: sha256Hex(archiveBuf),
      fileCount: entries.length,
      hasPrebuiltBinaries: entries.some(e => e.path.includes('/bin/')),
    });
  }

  artifacts.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));

  const sumsText = artifacts.map(a => `${a.sha256}  ${a.filename}`).join('\n') + '\n';
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), sumsText, 'utf8');

  const manifest = {
    schemaVersion: 1,
    name: 'runelle',
    version: opts.version,
    sourceDateEpoch: opts.epoch,
    targets: targetList,
    artifacts,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  process.stdout.write(JSON.stringify(manifest, null, 2) + '\n');
}

if (require.main === module) {
  main();
}

module.exports = {
  TARGETS,
  DEFAULT_EPOCH,
  buildDeterministicTarGz,
  buildDeterministicZip,
  collectTargetEntries,
  parseArgs,
  sha256Hex,
};
