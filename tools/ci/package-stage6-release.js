#!/usr/bin/env node
'use strict';

// Reproducible release bundler & integrity verifier for Runelle 2.0 (Stage-6).
//
// Stages a deterministic target bundle containing:
//   - bin/rc6 (or bin/rc6.exe / bin/rc6.o / bin/rc6.obj for cross-emitted targets)
//   - runtime/runtime-stage6-vheap.c
//   - stdlib/stage6/*.runelle (auto-discovered when present)
//   - tools/stage6/** (auto-discovered when present)
//   - docs/STAGE6_ARCHITECTURE.md
//   - MANIFEST.json (deterministic sorted metadata, sizes, SHA-256 digests)
//   - SHA256SUMS (standard GNU sha256sum -c verifiable checksum file)
//
// Usage:
//   node tools/ci/package-stage6-release.js --target linux-x64|win64-coff|arm64-elf|arm64-macho \
//     --version <ver> --out <dir> [--tarball <path.tar.gz>] [--source-date-epoch <sec>] \
//     [--rc6 <host-rc6>] [--prebuilt-rc6 <target-bin>] [--object-only] [--git-sha <sha>] [--json]
//   node tools/ci/package-stage6-release.js --verify <dir> [--json]

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { bootstrapStage4Compilers } = require('./stage4-cross-verify');
const { buildDeterministicTarGz, DEFAULT_EPOCH } = require('../release/package-release');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT6_C = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SH_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');
const STDLIB_S6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const TOOLS_S6_DIR = path.join(REPO_ROOT, 'tools', 'stage6');
const ARCH_DOC = path.join(REPO_ROOT, 'docs', 'STAGE6_ARCHITECTURE.md');
const SHARED_RC6_PATH = '/tmp/rc6_shared/rc6_3';

const SCHEMA = 'runelle.stage6.release-bundle.v1';
const DEFAULT_VERSION = '2.0.0';
const RC6_SSA_MAX_BYTES = 204800;
const RC6_SH_MAX_BYTES = 524288;

const TARGETS = Object.freeze({
  'linux-x64': {
    target: 'linux-x64',
    platform: 'linux-x64',
    rc6Flag: 'x64-elf',
    exeRelPath: 'bin/rc6',
    objRelPath: 'bin/rc6.o',
    exeFormat: 'elf64-x64',
    objFormat: 'elf64-x64',
  },
  'win64-coff': {
    target: 'win64-coff',
    platform: 'win64-x64',
    rc6Flag: 'win64-coff',
    exeRelPath: 'bin/rc6.exe',
    objRelPath: 'bin/rc6.obj',
    exeFormat: 'pe64-x64',
    objFormat: 'coff-x64',
  },
  'arm64-elf': {
    target: 'arm64-elf',
    platform: 'linux-arm64',
    rc6Flag: 'arm64-elf',
    exeRelPath: 'bin/rc6',
    objRelPath: 'bin/rc6.o',
    exeFormat: 'elf64-arm64',
    objFormat: 'elf64-arm64',
  },
  'arm64-macho': {
    target: 'arm64-macho',
    platform: 'macos-arm64',
    rc6Flag: 'arm64-macho',
    exeRelPath: 'bin/rc6',
    objRelPath: 'bin/rc6.o',
    exeFormat: 'macho64-arm64',
    objFormat: 'macho64-arm64',
  },
});

const TARGET_ALIASES = Object.freeze({
  'linux-x64': 'linux-x64',
  'x64-elf': 'linux-x64',
  'win64-coff': 'win64-coff',
  'win64-x64': 'win64-coff',
  win64: 'win64-coff',
  'arm64-elf': 'arm64-elf',
  'linux-arm64': 'arm64-elf',
  'arm64-macho': 'arm64-macho',
  'macos-arm64': 'arm64-macho',
  'darwin-arm64': 'arm64-macho',
});

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function cmpPosix(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeTarget(raw) {
  if (!raw || typeof raw !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(TARGET_ALIASES, raw) ? TARGET_ALIASES[raw] : null;
}

function detectHostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'x64') return 'win64-coff';
  if (platform === 'darwin' && arch === 'arm64') return 'arm64-macho';
  if (platform === 'linux' && arch === 'arm64') return 'arm64-elf';
  return null;
}

function usage(code = 2) {
  process.stderr.write(
    'Usage:\n' +
    '  package-stage6-release.js --target linux-x64|win64-coff|arm64-elf|arm64-macho\n' +
    '                            --version <ver> --out <dir> [--tarball <path.tar.gz>]\n' +
    '                            [--source-date-epoch <sec>] [--rc6 <path>]\n' +
    '                            [--prebuilt-rc6 <path>] [--object-only] [--git-sha <sha>] [--json]\n' +
    '  package-stage6-release.js --verify <dir> [--json]\n'
  );
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {
    target: '',
    version: DEFAULT_VERSION,
    out: '',
    tarball: '',
    verify: '',
    rc6: '',
    prebuiltRc6: '',
    gitSha: '',
    objectOnly: false,
    json: false,
    epoch: process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) : DEFAULT_EPOCH,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --target');
      opts.target = argv[++i];
    } else if (a === '--version') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --version');
      opts.version = argv[++i];
    } else if (a === '--out' || a === '-o') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      opts.out = argv[++i];
    } else if (a === '--tarball') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --tarball');
      opts.tarball = argv[++i];
    } else if (a === '--verify') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --verify');
      opts.verify = argv[++i];
    } else if (a === '--rc6') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --rc6');
      opts.rc6 = argv[++i];
    } else if (a === '--prebuilt-rc6') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --prebuilt-rc6');
      opts.prebuiltRc6 = argv[++i];
    } else if (a === '--git-sha') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --git-sha');
      opts.gitSha = argv[++i];
    } else if (a === '--source-date-epoch') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --source-date-epoch');
      opts.epoch = Number(argv[++i]);
    } else if (a === '--object-only') {
      opts.objectOnly = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '-h' || a === '--help') {
      usage(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  if (opts.verify) {
    if (opts.out || opts.tarball) {
      throw new Error('Cannot combine --verify with --out or --tarball');
    }
    return opts;
  }

  const canonical = normalizeTarget(opts.target || detectHostTarget() || 'linux-x64');
  if (!canonical) {
    throw new Error(`Unsupported --target: ${opts.target}`);
  }
  opts.target = canonical;
  if (!opts.out) {
    throw new Error('--out <dir> is required when staging a release bundle');
  }
  if (!/^[0-9A-Za-z._+-]+$/.test(opts.version)) {
    throw new Error(`Invalid --version: ${opts.version}`);
  }
  if (!Number.isInteger(opts.epoch) || opts.epoch < 0) {
    throw new Error(`Invalid --source-date-epoch: ${opts.epoch}`);
  }
  return opts;
}

function makeCleanEnv(tmpDir) {
  return { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: tmpDir };
}

function makePoisonEnv(tmpDir) {
  const pdir = path.join(tmpDir, 'poison');
  fs.mkdirSync(pdir, { recursive: true });
  for (const tool of ['node', 'rustc', 'as']) {
    fs.writeFileSync(path.join(pdir, tool), `#!/bin/sh\necho FORBIDDEN:${tool} >&2\nexit 99\n`, { mode: 0o755 });
  }
  return { PATH: `${pdir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmpDir };
}

function resolveGitSha(overrideSha) {
  if (overrideSha) return overrideSha;
  try {
    const out = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (/^[0-9a-f]{40}$/i.test(out)) return out.toLowerCase();
  } catch (_) {
    // Fallback if run outside a git worktree
  }
  return '0'.repeat(40);
}

function isExecutableFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function validateElf64(buf, arch, expectedKind) {
  const wantMachine = arch === 'arm64' ? 183 : 62;
  assert(Buffer.isBuffer(buf) && buf.length >= 64, 'ELF64 buffer too small');
  assert.equal(buf.readUInt32LE(0), 0x464c457f, 'bad ELF magic');
  assert.equal(buf[4], 2, 'expected ELFCLASS64');
  assert.equal(buf[5], 1, 'expected ELFDATA2LSB');
  const eType = buf.readUInt16LE(16);
  const eMachine = buf.readUInt16LE(18);
  assert.equal(eMachine, wantMachine, `expected ELF machine ${wantMachine}, got ${eMachine}`);
  if (expectedKind === 'object') {
    assert.equal(eType, 1, `expected ET_REL (1), got ${eType}`);
    const shoff = Number(buf.readBigUInt64LE(40));
    const shent = buf.readUInt16LE(58);
    const shnum = buf.readUInt16LE(60);
    const shstrndx = buf.readUInt16LE(62);
    const readStr = (base, off) => {
      let end = base + off;
      while (end < buf.length && buf[end] !== 0) end++;
      return buf.toString('utf8', base + off, end);
    };
    const shstrBase = Number(buf.readBigUInt64LE(shoff + shstrndx * shent + 24));
    const secs = {};
    for (let i = 0; i < shnum; i++) {
      const p = shoff + i * shent;
      const name = readStr(shstrBase, buf.readUInt32LE(p));
      secs[name] = {
        idx: i,
        flags: buf.readBigUInt64LE(p + 8),
        offset: Number(buf.readBigUInt64LE(p + 24)),
        size: Number(buf.readBigUInt64LE(p + 32)),
      };
    }
    assert(secs['.text'] && secs['.text'].size > 0, 'ELF64 object missing .text');
    assert(secs['.symtab'] && secs['.strtab'], 'ELF64 object missing .symtab/.strtab');
    assert(secs['.note.GNU-stack'] && secs['.note.GNU-stack'].flags === 0n, '.note.GNU-stack must be RW');
    assert(buf.includes(Buffer.from('runelle_stage6_entry')), 'ELF64 object missing runelle_stage6_entry');
  } else {
    assert(eType === 2 || eType === 3, `expected ET_EXEC (2) or ET_DYN (3), got ${eType}`);
  }
}

function validateCoff64(buf) {
  assert(Buffer.isBuffer(buf) && buf.length >= 64, 'COFF buffer too small');
  assert.equal(buf.readUInt16LE(0), 0x8664, 'expected IMAGE_FILE_MACHINE_AMD64 (0x8664)');
  const nsecs = buf.readUInt16LE(2);
  assert(nsecs >= 1 && nsecs <= 4, `unexpected COFF section count ${nsecs}`);
  assert.equal(buf.readUInt16LE(16), 0, 'expected SizeOfOptionalHeader == 0');
  const textName = buf.toString('ascii', 20, 28).replace(/\0+$/, '');
  assert.equal(textName, '.text', `expected first COFF section .text, got ${textName}`);
  assert(buf.includes(Buffer.from('runelle_stage6_entry')), 'COFF object missing runelle_stage6_entry');
}

function validatePe64(buf) {
  assert(Buffer.isBuffer(buf) && buf.length >= 128, 'PE64 buffer too small');
  assert.equal(buf.readUInt16LE(0), 0x5a4d, 'expected MZ header');
  const peOff = buf.readUInt32LE(0x3c);
  assert(peOff + 24 <= buf.length, 'PE header offset out of bounds');
  assert.equal(buf.readUInt32LE(peOff), 0x00004550, 'expected PE\\0\\0 signature');
  assert.equal(buf.readUInt16LE(peOff + 4), 0x8664, 'expected PE machine AMD64 (0x8664)');
}

function validateMachO64(buf, expectedKind) {
  assert(Buffer.isBuffer(buf) && buf.length >= 32, 'Mach-O buffer too small');
  assert.equal(buf.readUInt32LE(0), 0xfeedfacf, 'expected MH_MAGIC_64');
  assert.equal(buf.readUInt32LE(4), 0x0100000c, 'expected CPU_TYPE_ARM64');
  const fileType = buf.readUInt32LE(12);
  if (expectedKind === 'object') {
    assert.equal(fileType, 1, `expected MH_OBJECT (1), got ${fileType}`);
    assert(buf.includes(Buffer.from('_runelle_stage6_entry')), 'Mach-O object missing _runelle_stage6_entry');
  } else {
    assert.equal(fileType, 2, `expected MH_EXECUTE (2), got ${fileType}`);
  }
}

function validateBinaryFormat(buf, format, kind) {
  if (format === 'elf64-x64') {
    validateElf64(buf, 'x64', kind);
  } else if (format === 'elf64-arm64') {
    validateElf64(buf, 'arm64', kind);
  } else if (format === 'coff-x64') {
    assert.equal(kind, 'object', 'coff-x64 format must have kind=object');
    validateCoff64(buf);
  } else if (format === 'pe64-x64') {
    assert.equal(kind, 'executable', 'pe64-x64 format must have kind=executable');
    validatePe64(buf);
  } else if (format === 'macho64-arm64') {
    validateMachO64(buf, kind);
  } else {
    throw new Error(`Unsupported binary format: ${format}`);
  }
}

function bootstrapHostRc6(tmpDir, cleanEnv, poisonEnv) {
  const bs = bootstrapStage4Compilers(path.join(tmpDir, 'boot'), ['linux-x64'], cleanEnv);
  const rc4Exe = bs['linux-x64'];
  const rt4Obj = path.join(tmpDir, 'rt4.o');
  const rt6Obj = path.join(tmpDir, 'rt6.o');
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-frandom-seed=runelle-stage4',
    '-c', path.join(STAGE4_DIR, 'runtime-stage4.c'), '-o', rt4Obj,
  ], { env: cleanEnv });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-frandom-seed=runelle-stage6',
    '-ffunction-sections', '-fdata-sections', '-c', RT6_C, '-o', rt6Obj,
  ], { env: cleanEnv });

  const rc4optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4Exe : path.join(tmpDir, `rc4opt_${i - 1}`);
    const obj = execFileSync(prev, [], { input: rc4optSrc, cwd: tmpDir, env: poisonEnv, maxBuffer: 64 << 20 });
    fs.writeFileSync(path.join(tmpDir, `rc4opt_${i}.o`), obj);
    execFileSync('cc', [rt4Obj, `rc4opt_${i}.o`, '-Wl,-z,noexecstack', '-Wl,--build-id=none', '-o', `rc4opt_${i}`], {
      cwd: tmpDir,
      env: cleanEnv,
    });
  }
  const rc4optExe = path.join(tmpDir, 'rc4opt_3');

  const ssaObj = path.join(tmpDir, 'runellec6-ssa.o');
  const ssaExe = path.join(tmpDir, 'runellec6-ssa');
  const ssaBuf = execFileSync(rc4optExe, [], {
    input: fs.readFileSync(RC6_SSA_SRC),
    cwd: tmpDir,
    env: poisonEnv,
    maxBuffer: 64 << 20,
  });
  fs.writeFileSync(ssaObj, ssaBuf);
  execFileSync('cc', [rt4Obj, ssaObj, '-Wl,-z,noexecstack', '-Wl,--build-id=none', '-o', ssaExe], {
    cwd: tmpDir,
    env: cleanEnv,
  });
  const ssaBytes = fs.statSync(ssaExe).size;
  assert.ok(ssaBytes < RC6_SSA_MAX_BYTES, `runellec6-ssa ${ssaBytes}B >= ${RC6_SSA_MAX_BYTES}B`);

  const rc6Objs = [];
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? ssaExe : path.join(tmpDir, `rc6_${i - 1}`);
    const objPath = path.join(tmpDir, `rc6_${i}.o`);
    const exePath = path.join(tmpDir, `rc6_${i}`);
    const r = spawnSync(prev, [RC6_SH_SRC, '-o', objPath], { cwd: tmpDir, env: poisonEnv });
    assert.equal(r.status, 0, `rc6_${i} compile failed: ${r.stderr ? r.stderr.toString() : ''}`);
    execFileSync('cc', [rt6Obj, objPath, '-Wl,--gc-sections,-u,r6_svc_push', '-Wl,-z,noexecstack', '-Wl,--build-id=none', '-o', exePath], {
      cwd: tmpDir,
      env: cleanEnv,
    });
    rc6Objs.push(fs.readFileSync(objPath));
  }
  assert.ok(rc6Objs[1].equals(rc6Objs[2]), 'rc6_2.o !== rc6_3.o self-host fixed-point mismatch');
  const rc6Exe = path.join(tmpDir, 'rc6_3');
  const rc6Bytes = fs.statSync(rc6Exe).size;
  assert.ok(rc6Bytes < RC6_SH_MAX_BYTES, `rc6_3 ${rc6Bytes}B >= ${RC6_SH_MAX_BYTES}B`);
  return rc6Exe;
}

function resolveHostRc6(opts, tmpDir, cleanEnv, poisonEnv) {
  if (opts.rc6) {
    const resolved = path.resolve(opts.rc6);
    if (!isExecutableFile(resolved)) {
      throw new Error(`--rc6 compiler is not an executable file: ${resolved}`);
    }
    return { rc6Exe: resolved, source: 'explicit' };
  }
  if (process.env.RUNELLE_RC6 && isExecutableFile(process.env.RUNELLE_RC6)) {
    return { rc6Exe: path.resolve(process.env.RUNELLE_RC6), source: 'env' };
  }
  if (isExecutableFile(SHARED_RC6_PATH)) {
    return { rc6Exe: SHARED_RC6_PATH, source: 'shared-cache' };
  }
  const bootstrapped = bootstrapHostRc6(tmpDir, cleanEnv, poisonEnv);
  return { rc6Exe: bootstrapped, source: 'bootstrapped' };
}

function linkNativeRc6(target, objBuf, tmpDir, cleanEnv) {
  const linkDir = path.join(tmpDir, 'link');
  fs.mkdirSync(linkDir, { recursive: true });
  // Copy runtime and object using fixed relative names so no temp/workspace paths leak into the binary
  fs.copyFileSync(RT6_C, path.join(linkDir, 'runtime-stage6-vheap.c'));

  if (target === 'linux-x64' || target === 'arm64-elf') {
    fs.writeFileSync(path.join(linkDir, 'rc6.o'), objBuf);
    execFileSync('cc', [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic',
      '-frandom-seed=runelle-stage6',
      '-ffunction-sections', '-fdata-sections', '-c', 'runtime-stage6-vheap.c', '-o', 'runtime-stage6-vheap.o',
    ], { cwd: linkDir, env: cleanEnv });
    execFileSync('cc', [
      'runtime-stage6-vheap.o', 'rc6.o',
      '-Wl,--gc-sections,-u,r6_svc_push', '-Wl,-z,noexecstack', '-Wl,--build-id=none',
      '-o', 'rc6',
    ], { cwd: linkDir, env: cleanEnv });
    const exePath = path.join(linkDir, 'rc6');
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', env: cleanEnv });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, 'rc6 missing GNU_STACK RW');
    const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: cleanEnv });
    const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
    assert.deepEqual(needed, ['libc.so.6'], `rc6 unexpected NEEDED libraries: ${JSON.stringify(needed)}`);
    return fs.readFileSync(exePath);
  }

  if (target === 'arm64-macho') {
    fs.writeFileSync(path.join(linkDir, 'rc6.o'), objBuf);
    execFileSync('clang', [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic',
      '-c', 'runtime-stage6-vheap.c', '-o', 'runtime-stage6-vheap.o',
    ], { cwd: linkDir, env: cleanEnv });
    execFileSync('clang', ['runtime-stage6-vheap.o', 'rc6.o', '-o', 'rc6'], { cwd: linkDir, env: cleanEnv });
    return fs.readFileSync(path.join(linkDir, 'rc6'));
  }

  if (target === 'win64-coff') {
    fs.writeFileSync(path.join(linkDir, 'rc6.obj'), objBuf);
    execFileSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage6-vheap.c', '/Foruntime-stage6-vheap.obj',
    ], { cwd: linkDir, windowsHide: true });
    execFileSync('cl.exe', [
      '/nologo', '/Ferc6.exe', 'runtime-stage6-vheap.obj', 'rc6.obj', 'kernel32.lib',
      '/link', '/INCREMENTAL:NO',
    ], { cwd: linkDir, windowsHide: true });
    return fs.readFileSync(path.join(linkDir, 'rc6.exe'));
  }

  throw new Error(`Native linking unsupported for target: ${target}`);
}

function buildTargetCompilerArtifact(opts, spec, tmpDir, cleanEnv, poisonEnv) {
  if (opts.prebuiltRc6) {
    const abs = path.resolve(opts.prebuiltRc6);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`--prebuilt-rc6 not found: ${abs}`);
    }
    const buf = fs.readFileSync(abs);
    validateBinaryFormat(buf, spec.exeFormat, 'executable');
    return {
      relPath: spec.exeRelPath,
      data: buf,
      mode: 0o755,
      kind: 'executable',
      format: spec.exeFormat,
      compilerSource: 'prebuilt',
    };
  }

  const { rc6Exe, source: compilerSource } = resolveHostRc6(opts, tmpDir, cleanEnv, poisonEnv);
  const objOut = path.join(tmpDir, `rc6-${spec.target}.obj`);
  const res = spawnSync(rc6Exe, [RC6_SH_SRC, '--target', spec.rc6Flag, '-o', objOut], {
    cwd: tmpDir,
    env: poisonEnv,
    maxBuffer: 64 << 20,
  });
  if (res.status !== 0) {
    const errText = res.stderr ? res.stderr.toString('utf8') : '';
    throw new Error(`rc6_3 failed compiling runellec6-selfhost.runelle for ${spec.target} (exit ${res.status}): ${errText}`);
  }
  const objBuf = fs.readFileSync(objOut);
  validateBinaryFormat(objBuf, spec.objFormat, 'object');

  const hostTarget = detectHostTarget();
  if (!opts.objectOnly && hostTarget === spec.target) {
    const exeBuf = linkNativeRc6(spec.target, objBuf, tmpDir, cleanEnv);
    validateBinaryFormat(exeBuf, spec.exeFormat, 'executable');
    return {
      relPath: spec.exeRelPath,
      data: exeBuf,
      mode: 0o755,
      kind: 'executable',
      format: spec.exeFormat,
      compilerSource,
    };
  }

  return {
    relPath: spec.objRelPath,
    data: objBuf,
    mode: 0o644,
    kind: 'object',
    format: spec.objFormat,
    compilerSource,
  };
}

function shouldSkipToolFile(relPosix) {
  const parts = relPosix.split('/');
  for (const part of parts) {
    if (part === '.git' || part === 'node_modules' || part === '.runelle-cache' || part === '.DS_Store') {
      return true;
    }
  }
  const base = parts[parts.length - 1];
  if (
    base.endsWith('.test.js') ||
    base.endsWith('.swp') ||
    base.endsWith('.tmp') ||
    base.endsWith('.o') ||
    base.endsWith('.obj') ||
    base.endsWith('.rmi') ||
    base.startsWith('.')
  ) {
    return true;
  }
  return false;
}

function collectDirRecursive(absDir, relPrefix, entries, filterFn) {
  if (!fs.existsSync(absDir)) return;
  const items = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => cmpPosix(a.name, b.name));
  for (const item of items) {
    const absPath = path.join(absDir, item.name);
    const relPosix = path.posix.join(relPrefix, item.name);
    if (item.isDirectory()) {
      if (item.name === '.git' || item.name === 'node_modules' || item.name === '.runelle-cache') continue;
      collectDirRecursive(absPath, relPosix, entries, filterFn);
    } else if (item.isFile()) {
      if (filterFn && !filterFn(relPosix, absPath)) continue;
      const data = fs.readFileSync(absPath);
      const hasShebang = data.length >= 2 && data[0] === 0x23 && data[1] === 0x21;
      const isExec = relPosix.endsWith('.sh') || (hasShebang && (relPosix.endsWith('.js') || relPosix.endsWith('.mjs') || relPosix.endsWith('.py')));
      entries.push({
        path: relPosix,
        data,
        mode: isExec ? 0o755 : 0o644,
      });
    }
  }
}

function formatModeOctal(mode) {
  return '0' + (mode & 0o777).toString(8).padStart(3, '0');
}

function stageReleaseBundle(opts) {
  const spec = TARGETS[opts.target];
  if (!spec) throw new Error(`Unsupported target: ${opts.target}`);
  if (!fs.existsSync(RT6_C)) throw new Error(`Missing Stage-6 runtime: ${RT6_C}`);
  if (!fs.existsSync(ARCH_DOC)) throw new Error(`Missing architecture doc: ${ARCH_DOC}`);
  if (!opts.prebuiltRc6 && !fs.existsSync(RC6_SH_SRC)) {
    throw new Error(`Missing Stage-6 self-host compiler source: ${RC6_SH_SRC}`);
  }

  const outDir = path.resolve(opts.out);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-rel-'));
  try {
    const cleanEnv = makeCleanEnv(tmpDir);
    const poisonEnv = makePoisonEnv(tmpDir);

    const compilerArt = buildTargetCompilerArtifact(opts, spec, tmpDir, cleanEnv, poisonEnv);
    const entries = [
      {
        path: compilerArt.relPath,
        data: compilerArt.data,
        mode: compilerArt.mode,
      },
      {
        path: 'runtime/runtime-stage6-vheap.c',
        data: fs.readFileSync(RT6_C),
        mode: 0o644,
      },
      {
        path: 'docs/STAGE6_ARCHITECTURE.md',
        data: fs.readFileSync(ARCH_DOC),
        mode: 0o644,
      },
    ];

    // Auto-discover stdlib/stage6/*.runelle
    collectDirRecursive(STDLIB_S6_DIR, 'stdlib/stage6', entries, rel => rel.endsWith('.runelle') && !shouldSkipToolFile(rel));

    // Auto-discover tools/stage6/** (if present)
    collectDirRecursive(TOOLS_S6_DIR, 'tools/stage6', entries, rel => !shouldSkipToolFile(rel));

    // Explicit consumer sources only. No build outputs or vendored SDL.
    const session = opts.target === 'linux-x64' ? [
      'README.md', 'app.c', 'app.h', 'audio.c', 'audio.h', 'build.sh', 'check.sh',
      'demo.runelle', 'local.c', 'probe.c', 'session.runelle'
    ].map(name => 'examples/stage6/session/' + name) : [];
    const scope = 'examples/stage6/scope/';
    for (const rel of ['experiments/sdl2.h', 'experiments/SDL2.md',
      ...['build.sh', 'README.md', 'signal.runelle', 'export.runelle', 'monitor.runelle',
        'dummy.c'].map(name => scope + name), ...session]) {
      entries.push({path: rel, data: fs.readFileSync(path.join(REPO_ROOT, rel)),
        mode: rel.endsWith('.sh') ? 0o755 : 0o644});
    }

    // Deduplicate and sort strictly by POSIX path
    const byPath = new Map();
    for (const e of entries) byPath.set(e.path, e);
    const sortedEntries = [...byPath.values()].sort((a, b) => cmpPosix(a.path, b.path));

    // Stage cleanly into outDir
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    const manifestFiles = [];
    const sumLines = [];
    let totalBytes = 0;

    for (const e of sortedEntries) {
      const dst = path.join(outDir, ...e.path.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, e.data);
      fs.chmodSync(dst, e.mode);
      const digest = sha256Hex(e.data);
      totalBytes += e.data.length;
      manifestFiles.push({
        path: e.path,
        bytes: e.data.length,
        sha256: digest,
        mode: formatModeOctal(e.mode),
      });
      sumLines.push(`${digest}  ${e.path}`);
    }

    const gitSha = resolveGitSha(opts.gitSha);
    const stdlibFiles = manifestFiles.filter(f => f.path.startsWith('stdlib/stage6/') && f.path.endsWith('.runelle'));
    const toolFiles = manifestFiles.filter(f => f.path.startsWith('tools/stage6/'));

    const manifest = {
      schema: SCHEMA,
      name: 'runelle-stage6',
      version: opts.version,
      target: spec.target,
      platform: spec.platform,
      gitSha,
      sourceDateEpoch: opts.epoch,
      compiler: {
        path: compilerArt.relPath,
        kind: compilerArt.kind,
        format: compilerArt.format,
        bytes: compilerArt.data.length,
        sha256: sha256Hex(compilerArt.data),
      },
      stdlibCount: stdlibFiles.length,
      toolsCount: toolFiles.length,
      fileCount: manifestFiles.length,
      totalBytes,
      files: manifestFiles,
    };

    const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    const sumsBuf = Buffer.from(sumLines.join('\n') + '\n', 'utf8');

    fs.writeFileSync(path.join(outDir, 'MANIFEST.json'), manifestBuf);
    fs.chmodSync(path.join(outDir, 'MANIFEST.json'), 0o644);
    fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), sumsBuf);
    fs.chmodSync(path.join(outDir, 'SHA256SUMS'), 0o644);

    let tarballInfo = null;
    if (opts.tarball) {
      const tarballPath = path.resolve(opts.tarball);
      fs.mkdirSync(path.dirname(tarballPath), { recursive: true });
      const archiveRoot = `runelle-${opts.version}-stage6-${spec.platform}`;
      const tarEntries = [
        ...sortedEntries.map(e => ({ path: `${archiveRoot}/${e.path}`, data: e.data, mode: e.mode })),
        { path: `${archiveRoot}/MANIFEST.json`, data: manifestBuf, mode: 0o644 },
        { path: `${archiveRoot}/SHA256SUMS`, data: sumsBuf, mode: 0o644 },
      ].sort((a, b) => cmpPosix(a.path, b.path));
      const tarBuf = buildDeterministicTarGz(tarEntries, opts.epoch);
      fs.writeFileSync(tarballPath, tarBuf);
      tarballInfo = {
        path: tarballPath,
        archiveRoot,
        bytes: tarBuf.length,
        sha256: sha256Hex(tarBuf),
      };
    }

    return {
      ok: true,
      mode: 'stage',
      outDir,
      compilerSource: compilerArt.compilerSource,
      manifestSha256: sha256Hex(manifestBuf),
      sha256sumsSha256: sha256Hex(sumsBuf),
      manifest,
      tarball: tarballInfo,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function walkDiskFiles(baseDir, relPrefix, outList) {
  const items = fs.readdirSync(baseDir, { withFileTypes: true }).sort((a, b) => cmpPosix(a.name, b.name));
  for (const item of items) {
    const abs = path.join(baseDir, item.name);
    const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      walkDiskFiles(abs, rel, outList);
    } else if (item.isFile()) {
      outList.push(rel);
    } else {
      throw new Error(`Unexpected non-regular file in release bundle: ${rel}`);
    }
  }
}

function parseSha256Sums(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(lines[i]);
    if (!m) {
      throw new Error(`Malformed SHA256SUMS line ${i + 1}: ${lines[i]}`);
    }
    entries.push({ sha256: m[1], path: m[2] });
  }
  return entries;
}

function verifyReleaseBundle(bundleDir) {
  const resolvedDir = path.resolve(bundleDir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`Bundle directory does not exist: ${resolvedDir}`);
  }

  const manifestPath = path.join(resolvedDir, 'MANIFEST.json');
  const sumsPath = path.join(resolvedDir, 'SHA256SUMS');
  if (!fs.existsSync(manifestPath)) throw new Error('Bundle missing MANIFEST.json');
  if (!fs.existsSync(sumsPath)) throw new Error('Bundle missing SHA256SUMS');

  const manifestText = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schema, SCHEMA, `Unexpected MANIFEST.json schema: ${manifest.schema}`);
  assert.ok(Object.prototype.hasOwnProperty.call(TARGETS, manifest.target), `Unknown manifest target: ${manifest.target}`);
  assert.ok(typeof manifest.version === 'string' && manifest.version.length > 0, 'MANIFEST.json missing version');
  assert.ok(typeof manifest.gitSha === 'string' && manifest.gitSha.length > 0, 'MANIFEST.json missing gitSha');
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0, 'MANIFEST.json files must be non-empty array');
  assert.equal(manifest.fileCount, manifest.files.length, 'MANIFEST.json fileCount mismatch');

  const sumsText = fs.readFileSync(sumsPath, 'utf8');
  const sumEntries = parseSha256Sums(sumsText);

  // Verify strict deterministic sorting & 1-to-1 match between MANIFEST.json and SHA256SUMS
  for (let i = 1; i < manifest.files.length; i++) {
    if (cmpPosix(manifest.files[i - 1].path, manifest.files[i].path) >= 0) {
      throw new Error(`MANIFEST.json files not strictly sorted at index ${i}: ${manifest.files[i].path}`);
    }
  }
  assert.equal(sumEntries.length, manifest.files.length, `SHA256SUMS count (${sumEntries.length}) !== MANIFEST.json count (${manifest.files.length})`);

  // Walk actual files on disk (excluding MANIFEST.json & SHA256SUMS) to reject missing OR injected files
  const diskAll = [];
  walkDiskFiles(resolvedDir, '', diskAll);
  const diskPayload = diskAll.filter(p => p !== 'MANIFEST.json' && p !== 'SHA256SUMS').sort(cmpPosix);
  const manifestPaths = manifest.files.map(f => f.path);

  const diskSet = new Set(diskPayload);
  const manifestSet = new Set(manifestPaths);
  for (const p of manifestPaths) {
    if (!diskSet.has(p)) throw new Error(`Missing bundle file on disk: ${p}`);
  }
  for (const p of diskPayload) {
    if (!manifestSet.has(p)) throw new Error(`Unexpected extra file in bundle not listed in MANIFEST.json: ${p}`);
  }

  // Verify required core files
  assert.ok(manifestSet.has('runtime/runtime-stage6-vheap.c'), 'Bundle missing runtime/runtime-stage6-vheap.c');
  assert.ok(manifestSet.has('docs/STAGE6_ARCHITECTURE.md'), 'Bundle missing docs/STAGE6_ARCHITECTURE.md');
  assert.ok(manifest.compiler && manifestSet.has(manifest.compiler.path), 'Bundle missing compiler artifact');

  // Verify every file's size and SHA-256 against both MANIFEST.json and SHA256SUMS
  let totalBytes = 0;
  for (let i = 0; i < manifest.files.length; i++) {
    const mf = manifest.files[i];
    const sf = sumEntries[i];
    assert.equal(sf.path, mf.path, `SHA256SUMS path mismatch at index ${i}: ${sf.path} !== ${mf.path}`);
    assert.equal(sf.sha256, mf.sha256, `SHA256SUMS digest mismatch for ${mf.path}`);

    const abs = path.join(resolvedDir, ...mf.path.split('/'));
    const data = fs.readFileSync(abs);
    assert.equal(data.length, mf.bytes, `Byte size mismatch for ${mf.path}: expected ${mf.bytes}, got ${data.length}`);
    const actualSha = sha256Hex(data);
    assert.equal(actualSha, mf.sha256, `SHA-256 mismatch for ${mf.path}: expected ${mf.sha256}, got ${actualSha}`);
    totalBytes += data.length;

    if (mf.path === manifest.compiler.path) {
      assert.equal(data.length, manifest.compiler.bytes, 'MANIFEST.json compiler.bytes mismatch');
      assert.equal(actualSha, manifest.compiler.sha256, 'MANIFEST.json compiler.sha256 mismatch');
      validateBinaryFormat(data, manifest.compiler.format, manifest.compiler.kind);
    }
  }
  assert.equal(totalBytes, manifest.totalBytes, `totalBytes mismatch: expected ${manifest.totalBytes}, got ${totalBytes}`);

  return {
    ok: true,
    mode: 'verify',
    bundleDir: resolvedDir,
    version: manifest.version,
    target: manifest.target,
    platform: manifest.platform,
    gitSha: manifest.gitSha,
    compiler: manifest.compiler,
    fileCount: manifest.files.length,
    stdlibCount: manifest.files.filter(f => f.path.startsWith('stdlib/stage6/') && f.path.endsWith('.runelle')).length,
    toolsCount: manifest.files.filter(f => f.path.startsWith('tools/stage6/')).length,
    totalBytes,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.verify) {
    const res = verifyReleaseBundle(opts.verify);
    if (opts.json) {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    } else {
      process.stdout.write(
        `[package-stage6-release] VERIFY OK target=${res.target} version=${res.version} files=${res.fileCount} stdlib=${res.stdlibCount} tools=${res.toolsCount} bytes=${res.totalBytes}\n`
      );
    }
    return;
  }

  const res = stageReleaseBundle(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else {
    const tarMsg = res.tarball ? ` tarball=${res.tarball.path} (${res.tarball.bytes}B)` : '';
    process.stdout.write(
      `[package-stage6-release] STAGED target=${res.manifest.target} version=${res.manifest.version} compiler=${res.manifest.compiler.path}(${res.manifest.compiler.kind}) files=${res.manifest.fileCount} stdlib=${res.manifest.stdlibCount} tools=${res.manifest.toolsCount} manifestSha256=${res.manifestSha256}${tarMsg}\n`
    );
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`[package-stage6-release] ERROR: ${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

module.exports = {
  SCHEMA,
  TARGETS,
  TARGET_ALIASES,
  DEFAULT_EPOCH,
  DEFAULT_VERSION,
  normalizeTarget,
  detectHostTarget,
  parseArgs,
  parseSha256Sums,
  validateBinaryFormat,
  bootstrapHostRc6,
  stageReleaseBundle,
  verifyReleaseBundle,
};
