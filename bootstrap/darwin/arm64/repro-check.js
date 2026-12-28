'use strict';
// Deterministic Darwin arm64 3-stage self-hosting build and SHA-256 verifier.
// Scope: native Darwin arm64 only (Intel macOS x86_64 and Windows x64 unverified).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PACKAGE_SH = path.resolve(__dirname, '..', 'package.sh');
const RUNTIME_C = path.resolve(__dirname, '..', 'runtime.c');
const ENTRY_S = path.resolve(__dirname, '..', 'entry.S');
const EMIT_JS = path.resolve(__dirname, 'emit.js');
const COMPILER_SRC = path.resolve(__dirname, 'compiler.runelle');

const MH_MAGIC_64 = 0xfeedfacf;
const CPU_TYPE_ARM64 = 0x0100000c;
const LC_SEGMENT_64 = 0x19;
const LC_UUID = 0x1b;
const LC_CODE_SIGNATURE = 0x1d;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function runSync(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    input: options.input ?? Buffer.alloc(0),
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 60000,
    maxBuffer: options.maxBuffer ?? (16 << 20),
  });
  if (res.error) throw res.error;
  if (options.expectedStatus !== undefined) {
    assert.equal(
      res.status,
      options.expectedStatus,
      [cmd, ...args, 'status=' + res.status, 'signal=' + res.signal, res.stderr.toString('utf8')].join(' ')
    );
  }
  return res;
}

function assertNativeDarwinArm64() {
  assert.equal(process.platform, 'darwin', 'Darwin arm64 host required');
  assert.equal(process.arch, 'arm64', 'Native arm64 Node required');
  const translated = runSync('sysctl', ['-in', 'sysctl.proc_translated'], { expectedStatus: 0 })
    .stdout.toString('utf8').trim();
  assert.notEqual(translated, '1', 'Rosetta translation is not supported');
}

function binToAsm(buf) {
  assert.ok(Buffer.isBuffer(buf) && buf.length > 0 && buf.length % 4 === 0,
    'Expected nonempty 4-byte-aligned raw A64 machine code');
  const lines = ['.text', '.p2align 2', '.globl _blobcode', '_blobcode:'];
  for (let i = 0; i < buf.length; i += 4) {
    lines.push('.long 0x' + buf.readUInt32LE(i).toString(16).padStart(8, '0'));
  }
  return lines.join('\n') + '\n';
}

function packageAsm(asmPath, outPath) {
  runSync('sh', [PACKAGE_SH, 'arm64', asmPath, outPath], { expectedStatus: 0 });
  const archs = runSync('lipo', ['-archs', outPath], { expectedStatus: 0 })
    .stdout.toString('utf8').trim();
  assert.equal(archs, 'arm64', 'Expected single-architecture arm64 Mach-O');
  runSync('/usr/bin/codesign', ['--verify', '--strict', outPath], { expectedStatus: 0 });
  return outPath;
}

function packageRawArm64(rawBytes, outPath) {
  const asmPath = outPath + '.s';
  fs.writeFileSync(asmPath, binToAsm(rawBytes), { flag: 'wx' });
  packageAsm(asmPath, outPath);
  const exeBytes = fs.readFileSync(outPath);
  assert.ok(exeBytes.includes(rawBytes), 'Packaged Mach-O does not contain raw A64 blob verbatim');
  return exeBytes;
}

function readCString16(buf, offset) {
  const slice = buf.subarray(offset, offset + 16);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? 16 : nul).toString('ascii');
}

function inspectMachO(buf) {
  assert.ok(buf.length >= 32, 'Mach-O buffer too small');
  const magic = buf.readUInt32LE(0);
  const cputype = buf.readUInt32LE(4);
  const ncmds = buf.readUInt32LE(16);
  assert.equal(magic, MH_MAGIC_64, 'Expected 64-bit Mach-O magic');
  assert.equal(cputype, CPU_TYPE_ARM64, 'Expected ARM64 Mach-O cputype');

  let offset = 32;
  let textSection = null;
  let uuid = null;
  let codeSignature = null;

  for (let i = 0; i < ncmds; i++) {
    const cmd = buf.readUInt32LE(offset);
    const cmdsize = buf.readUInt32LE(offset + 4);
    assert.ok(cmdsize >= 8 && offset + cmdsize <= buf.length, 'Corrupt Mach-O load command');

    if (cmd === LC_SEGMENT_64) {
      const segname = readCString16(buf, offset + 8);
      const nsects = buf.readUInt32LE(offset + 64);
      let sectOff = offset + 72;
      for (let s = 0; s < nsects; s++) {
        const sectname = readCString16(buf, sectOff);
        const sSegname = readCString16(buf, sectOff + 16);
        const size = Number(buf.readBigUInt64LE(sectOff + 40));
        const fileOff = buf.readUInt32LE(sectOff + 48);
        if (segname === '__TEXT' && sSegname === '__TEXT' && sectname === '__text') {
          textSection = buf.subarray(fileOff, fileOff + size);
        }
        sectOff += 80;
      }
    } else if (cmd === LC_UUID) {
      const raw = buf.subarray(offset + 8, offset + 24).toString('hex').toUpperCase();
      uuid = [
        raw.slice(0, 8),
        raw.slice(8, 12),
        raw.slice(12, 16),
        raw.slice(16, 20),
        raw.slice(20, 32),
      ].join('-');
    } else if (cmd === LC_CODE_SIGNATURE) {
      codeSignature = {
        dataoff: buf.readUInt32LE(offset + 8),
        datasize: buf.readUInt32LE(offset + 12),
      };
    }

    offset += cmdsize;
  }

  assert.ok(textSection && textSection.length > 0, 'Missing __TEXT,__text section');
  return {
    binaryBytes: buf.length,
    binarySha256: sha256(buf),
    textBytes: textSection.length,
    textSha256: sha256(textSection),
    uuid,
    codeSignature,
  };
}

function linkedDylibs(exePath) {
  const out = runSync('otool', ['-L', exePath], { expectedStatus: 0 }).stdout.toString('utf8');
  return out
    .split('\n')
    .slice(1)
    .map(line => line.trim().split(/\s+/)[0])
    .filter(Boolean);
}

function runReproCheck(options = {}) {
  assertNativeDarwinArm64();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-repro-arm64-'));
  const file = name => path.join(work, name);

  try {
    const compilerBytes = fs.readFileSync(COMPILER_SRC);
    const inputs = {
      compilerSource: { path: 'bootstrap/darwin/arm64/compiler.runelle', bytes: compilerBytes.length, sha256: sha256(compilerBytes) },
      stage0Emitter: { path: 'bootstrap/darwin/arm64/emit.js', sha256: sha256(fs.readFileSync(EMIT_JS)) },
      packager: { path: 'bootstrap/darwin/package.sh', sha256: sha256(fs.readFileSync(PACKAGE_SH)) },
      runtimeC: { path: 'bootstrap/darwin/runtime.c', sha256: sha256(fs.readFileSync(RUNTIME_C)) },
      entryS: { path: 'bootstrap/darwin/entry.S', sha256: sha256(fs.readFileSync(ENTRY_S)) },
    };

    // Stage 0 -> Stage 1 (verify stage 0 assembly determinism across two runs)
    const stage1AsmA = runSync(process.execPath, [EMIT_JS, COMPILER_SRC], { expectedStatus: 0 }).stdout;
    const stage1AsmB = runSync(process.execPath, [EMIT_JS, COMPILER_SRC], { expectedStatus: 0 }).stdout;
    assert.ok(stage1AsmA.equals(stage1AsmB), 'Stage 0 arm64 assembly emission is nondeterministic');
    const stage1AsmPath = file('stage1.s');
    fs.writeFileSync(stage1AsmPath, stage1AsmA, { flag: 'wx' });
    const stage1Path = file('stage1');
    packageAsm(stage1AsmPath, stage1Path);
    const stage1Info = inspectMachO(fs.readFileSync(stage1Path));

    // Stage 1 -> Stage 2 (native arm64 compilation of compiler.runelle to raw A64)
    const stage2Bin = runSync(stage1Path, [], { input: compilerBytes, expectedStatus: 0 }).stdout;
    fs.writeFileSync(file('stage2.bin'), stage2Bin, { flag: 'wx' });
    const stage2Path = file('stage2');
    const stage2Exe = packageRawArm64(stage2Bin, stage2Path);
    const stage2Info = inspectMachO(stage2Exe);

    // Stage 2 -> Stage 3 (self-compiled native arm64 fixed-point generation)
    const stage3Bin = runSync(stage2Path, [], { input: compilerBytes, expectedStatus: 0 }).stdout;
    fs.writeFileSync(file('stage3.bin'), stage3Bin, { flag: 'wx' });
    const stage3Path = file('stage3');
    const stage3Exe = packageRawArm64(stage3Bin, stage3Path);
    const stage3Info = inspectMachO(stage3Exe);

    const stage2Dylibs = linkedDylibs(stage2Path);
    const stage3Dylibs = linkedDylibs(stage3Path);
    assert.deepEqual(stage2Dylibs, ['/usr/lib/libSystem.B.dylib'], 'stage2 has unexpected dynamic library dependencies');
    assert.deepEqual(stage3Dylibs, ['/usr/lib/libSystem.B.dylib'], 'stage3 has unexpected dynamic library dependencies');

    const comparison = {
      rawBlobEqual: stage2Bin.equals(stage3Bin),
      machoTextSectionEqual: stage2Info.textSha256 === stage3Info.textSha256,
      machoBinaryEqual: stage2Exe.equals(stage3Exe),
      uuidEqual: stage2Info.uuid === stage3Info.uuid,
    };

    assert.equal(comparison.rawBlobEqual, true, 'stage2.bin and stage3.bin raw A64 blobs differ');
    assert.equal(comparison.machoTextSectionEqual, true, 'stage2 and stage3 Mach-O __TEXT,__text sections differ');

    const report = {
      platform: 'darwin-arm64',
      scope: 'Darwin arm64 only (Intel macOS x86_64 and Windows x64 unverified)',
      inputs,
      stage0: {
        assemblyBytes: stage1AsmA.length,
        assemblySha256: sha256(stage1AsmA),
        deterministic: true,
      },
      stage1: stage1Info,
      stage2: {
        rawBytes: stage2Bin.length,
        rawSha256: sha256(stage2Bin),
        macho: stage2Info,
        dylibs: stage2Dylibs,
      },
      stage3: {
        rawBytes: stage3Bin.length,
        rawSha256: sha256(stage3Bin),
        macho: stage3Info,
        dylibs: stage3Dylibs,
      },
      comparison,
    };

    if (typeof options.onBuilt === 'function') {
      options.onBuilt({
        workDir: work,
        stage1Path,
        stage2Path,
        stage3Path,
        stage2Bin,
        stage3Bin,
        report,
      });
    }

    return { report, cleanedDir: work };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = {
  COMPILER_SRC,
  EMIT_JS,
  PACKAGE_SH,
  binToAsm,
  inspectMachO,
  linkedDylibs,
  packageAsm,
  packageRawArm64,
  runReproCheck,
  runSync,
  sha256,
};

if (require.main === module) {
  const asJson = process.argv.includes('--json');
  const { report } = runReproCheck();
  if (asJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    console.log('Platform:', report.platform);
    console.log('Scope:', report.scope);
    console.log('Compiler source SHA256:', report.inputs.compilerSource.sha256, '(' + report.inputs.compilerSource.bytes + ' bytes)');
    console.log('Stage 0 asm SHA256:    ', report.stage0.assemblySha256, '(' + report.stage0.assemblyBytes + ' bytes)');
    console.log('Stage 2 raw A64 SHA256:', report.stage2.rawSha256, '(' + report.stage2.rawBytes + ' bytes)');
    console.log('Stage 3 raw A64 SHA256:', report.stage3.rawSha256, '(' + report.stage3.rawBytes + ' bytes)');
    console.log('Stage 2 __text SHA256: ', report.stage2.macho.textSha256, '(' + report.stage2.macho.textBytes + ' bytes)');
    console.log('Stage 3 __text SHA256: ', report.stage3.macho.textSha256, '(' + report.stage3.macho.textBytes + ' bytes)');
    console.log('Stage 2 Mach-O SHA256: ', report.stage2.macho.binarySha256, '(' + report.stage2.macho.binaryBytes + ' bytes, UUID ' + report.stage2.macho.uuid + ')');
    console.log('Stage 3 Mach-O SHA256: ', report.stage3.macho.binarySha256, '(' + report.stage3.macho.binaryBytes + ' bytes, UUID ' + report.stage3.macho.uuid + ')');
    console.log('Stage 2 dylibs:        ', report.stage2.dylibs.join(', '));
    console.log('Stage 3 dylibs:        ', report.stage3.dylibs.join(', '));
    console.log('Raw A64 equal:         ', report.comparison.rawBlobEqual);
    console.log('__TEXT,__text equal:   ', report.comparison.machoTextSectionEqual);
    console.log('Full Mach-O equal:     ', report.comparison.machoBinaryEqual);
    console.log('LC_UUID equal:         ', report.comparison.uuidEqual);
  }
}
