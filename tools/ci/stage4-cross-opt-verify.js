#!/usr/bin/env node
'use strict';

// Cross-OS CI & local verifier for Runelle Stage-4 Optimizing Cross-Platform Compilers:
//   - win64-coff  : bootstrap/linux/x64/stage4/runellec4-win64-opt.runelle (MS x64 PE/COFF .obj)
//   - arm64-macho : bootstrap/linux/x64/stage4/runellec4-arm64-opt.runelle (Apple Silicon Mach-O .o)
//   - arm64-elf   : bootstrap/linux/x64/stage4/runellec4-arm64-opt.runelle (Linux ARM64 ELF64 .o)
//
// Modes:
//   1. Offline cross-target verification + baseline comparison (Linux x64 host):
//        node tools/ci/stage4-cross-opt-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   2. Emit cross-OS baseline + optimized object bundle on Linux x64 (for CI artifact upload):
//        node tools/ci/stage4-cross-opt-verify.js --emit-bundle <dir> [--target <t>]
//   3. Native link, exact output/trap check, and baseline-vs-opt benchmark on Windows x64,
//      macOS ARM64, or Linux ARM64 (or offline --compile-only on Linux x64):
//        node tools/ci/stage4-cross-opt-verify.js --verify-bundle <dir> [--target <t>] [--compile-only] [--trials <N>]
//
// Flags:
//   --target <win64-coff|arm64-macho|arm64-elf>
//   --compile-only
//   --emit-bundle <dir>
//   --verify-bundle <dir>
//   --trials <N>      (paired benchmark trials on native runners; default 7)
//   --json            (print JSON report to stdout)
//   --out <file.json> (write JSON report to file)

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const WIN64_BASE_SRC = path.join(STAGE4_DIR, 'runellec4-win64.runelle');
const WIN64_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-win64-opt.runelle');
const ARM64_BASE_SRC = path.join(STAGE4_DIR, 'runellec4-arm64.runelle');
const ARM64_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-arm64-opt.runelle');
const RC4OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');

const {
  validateStage4Elf64,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require(path.join(__dirname, 'stage4-cross-verify.js'));

const VALID_TARGETS = ['win64-coff', 'arm64-macho', 'arm64-elf'];
const VALID_TARGET_SET = new Set(VALID_TARGETS);
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function detectHostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'win32' && arch === 'x64') return 'win64-coff';
  if (platform === 'darwin' && arch === 'arm64') return 'arm64-macho';
  if (platform === 'linux' && arch === 'arm64') return 'arm64-elf';
  return null;
}

function objectExtFor(target) {
  if (target === 'win64-coff') return '.obj';
  if (target === 'arm64-macho') return '.macho.o';
  return '.arm64.o';
}

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
    ], { cwd, env, input, maxBuffer: 32 << 20, timeout: 20000 });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd, env, input, maxBuffer: 32 << 20, timeout: 20000, windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let emitBundle = null;
  let verifyBundle = null;
  let jsonOnly = false;
  let outPath = null;
  let trials = 7;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --target');
      target = argv[++i];
    } else if (arg === '--compile-only') {
      compileOnly = true;
    } else if (arg === '--emit-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --emit-bundle');
      emitBundle = path.resolve(argv[++i]);
    } else if (arg === '--verify-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --verify-bundle');
      verifyBundle = path.resolve(argv[++i]);
    } else if (arg === '--trials') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --trials');
      trials = Number(argv[++i]);
      if (!Number.isInteger(trials) || trials < 1 || trials > 51) {
        throw new Error(`Invalid --trials value: ${trials}`);
      }
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      outPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node tools/ci/stage4-cross-opt-verify.js ' +
        '[--target win64-coff|arm64-macho|arm64-elf] [--compile-only] ' +
        '[--emit-bundle <dir>] [--verify-bundle <dir>] [--trials <N>] [--json] [--out <file.json>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (emitBundle && verifyBundle) throw new Error('Cannot specify both --emit-bundle and --verify-bundle');
  if (target && !VALID_TARGET_SET.has(target)) {
    throw new Error(`Unsupported --target: ${target} (expected ${VALID_TARGETS.join('|')})`);
  }

  const hostTarget = detectHostTarget();
  if (emitBundle) {
    if (!(process.platform === 'linux' && process.arch === 'x64')) {
      throw new Error(`--emit-bundle requires Linux x64 host (got ${process.platform}/${process.arch})`);
    }
  } else {
    if (!target) {
      if (!hostTarget) {
        throw new Error(`No default native target for ${process.platform}/${process.arch}; specify --target and --compile-only`);
      }
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(`Cannot natively execute '${target}' on ${process.platform}/${process.arch}; pass --compile-only or --emit-bundle`);
    }
  }
  return { target, hostTarget, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath, trials };
}

// Strict PE/COFF validator for optimizing Win64 backend:
//   - Permits Win64 callee-saved rbx, rsi, rdi, r12, r13, r14 allocation
//   - Requires r15 to remain strictly reserved as the unwind anchor (entry/unwind only)
//   - Verifies sub rsp,0x28 shadow space + alignment in runelle_stage4_entry
function validateStage4CoffOpt(buf, { expectZeroRelocs = false, objPath = null, isBaseline = false } = {}) {
  assert(Buffer.isBuffer(buf) && buf.length >= 20 + 40 + 36 + 4, 'COFF buffer too small');
  const machine = buf.readUInt16LE(0);
  const nsecs = buf.readUInt16LE(2);
  const symOff = buf.readUInt32LE(8);
  const nsyms = buf.readUInt32LE(12);
  const optSz = buf.readUInt16LE(16);
  assert.equal(machine, 0x8664, 'Expected IMAGE_FILE_MACHINE_AMD64 (0x8664)');
  assert(nsecs === 1 || nsecs === 2, `Expected 1 or 2 COFF sections, got ${nsecs}`);
  assert.equal(optSz, 0, 'Expected SizeOfOptionalHeader == 0');

  const secs = [];
  for (let i = 0; i < nsecs; i++) {
    const p = 20 + i * 40;
    const name = buf.toString('ascii', p, p + 8).replace(/\0+$/, '');
    const rawSize = buf.readUInt32LE(p + 16);
    const rawPtr = buf.readUInt32LE(p + 20);
    const relPtr = buf.readUInt32LE(p + 24);
    const relCnt = buf.readUInt16LE(p + 32);
    const chars = buf.readUInt32LE(p + 36);
    assert(rawPtr + rawSize <= buf.length, `COFF section ${name} out of bounds`);
    secs.push({ idx: i + 1, name, rawSize, rawPtr, relPtr, relCnt, chars });
  }
  assert.equal(secs[0].name, '.text');
  assert.equal(secs[0].chars, 0x60500020);
  assert(secs[0].rawSize > 0, 'Empty COFF .text');
  if (nsecs === 2) {
    assert.equal(secs[1].name, '.rdata');
    assert.equal(secs[1].chars, 0x40400040);
    assert(secs[1].rawSize > 0, 'Empty COFF .rdata');
  }

  const strAt = symOff + nsyms * 18;
  assert(strAt + 4 <= buf.length, 'COFF string table out of bounds');
  const strLen = buf.readUInt32LE(strAt);
  assert.equal(strAt + strLen, buf.length, 'COFF string table length mismatch');

  const syms = [];
  for (let i = 0; i < nsyms; i++) {
    const p = symOff + i * 18;
    let name;
    if (buf.readUInt32LE(p) === 0) {
      const off = buf.readUInt32LE(p + 4);
      assert(off >= 4 && off < strLen, `COFF strtab offset out of bounds: ${off}`);
      const end = buf.indexOf(0, strAt + off);
      assert(end > strAt + off && end < strAt + strLen, 'Unterminated COFF string');
      name = buf.toString('ascii', strAt + off, end);
    } else {
      name = buf.toString('ascii', p, p + 8).replace(/\0+$/, '');
    }
    syms.push({
      idx: i,
      name,
      value: buf.readUInt32LE(p + 8),
      secNum: buf.readInt16LE(p + 12),
      type: buf.readUInt16LE(p + 14),
      sclass: buf[p + 16],
      aux: buf[p + 17],
    });
    assert.equal(buf[p + 17], 0);
  }
  const entry = syms.find(s => s.name === 'runelle_stage4_entry');
  assert(entry && entry.secNum === 1 && entry.value === 0 && entry.type === 0x20 && entry.sclass === 2,
    'Invalid or missing COFF runelle_stage4_entry');

  const relCnt = secs[0].relCnt;
  if (expectZeroRelocs) {
    assert.equal(relCnt, 0, `Expected 0 COFF relocs for pure program, got ${relCnt}`);
    assert.equal(secs[0].relPtr, 0);
  } else if (relCnt > 0) {
    assert(secs[0].relPtr > 0 && secs[0].relPtr + relCnt * 10 <= symOff, 'COFF reloc table out of bounds');
    for (let i = 0; i < relCnt; i++) {
      const p = secs[0].relPtr + i * 10;
      const vaddr = buf.readUInt32LE(p);
      const symIdx = buf.readUInt32LE(p + 4);
      const rtype = buf.readUInt16LE(p + 8);
      assert(vaddr + 4 <= secs[0].rawSize, `COFF reloc vaddr out of range: ${vaddr}`);
      assert(symIdx < nsyms, `COFF reloc symIdx out of range: ${symIdx}`);
      assert.equal(rtype, 4, `Expected IMAGE_REL_AMD64_REL32 (4), got ${rtype}`);
    }
  }

  let objdumpAudited = false;
  if (objPath && process.platform === 'linux' && hasCommand('objdump')) {
    const hdr = execFileSync('objdump', ['-f', '-h', '-t', '-r', objPath], { encoding: 'utf8', env: CLEAN_ENV });
    if (/file format pe-x86-64/.test(hdr)) {
      assert.match(hdr, /runelle_stage4_entry/);
      if (expectZeroRelocs) assert.doesNotMatch(hdr, /RELOCATION RECORDS/);
      else if (relCnt > 0) assert.match(hdr, /IMAGE_REL_AMD64_REL32/);
      const disasm = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8', env: CLEAN_ENV });
      assert.match(disasm, /sub\s+rsp,0x28/, 'Entry trampoline must reserve 32B shadow + 8B align');
      const r15Limit = isBaseline ? 0x38 : 0x40;
      for (const line of disasm.split('\n')) {
        const m = line.match(/^\s*([0-9a-f]+):\s+(?:[0-9a-f]{2}\s+)+\s+(.+)$/);
        if (!m) continue;
        const off = parseInt(m[1], 16);
        const ins = m[2].trim();
        if (isBaseline) {
          assert(!/\b(?:rdi|edi|rsi|esi|r12|r12d|r13|r13d)\b/.test(ins), `Baseline clobbered reg: ${ins}`);
        } else if (off >= r15Limit) {
          assert(!/\br15d?\b/.test(ins), `Win64-opt touched reserved unwind anchor r15 at 0x${m[1]}: ${ins}`);
        }
      }
      objdumpAudited = true;
    }
  }

  return {
    format: 'PE/COFF-AMD64',
    machine,
    sections: nsecs,
    textSize: secs[0].rawSize,
    rdataSize: nsecs === 2 ? secs[1].rawSize : 0,
    relocations: relCnt,
    symbols: syms.map(s => s.name),
    text: buf.subarray(secs[0].rawPtr, secs[0].rawPtr + secs[0].rawSize),
    objdumpAudited,
  };
}

function validateObjectFor(target, buf, { pure = false, objPath = null, isBaseline = false } = {}) {
  if (target === 'win64-coff') {
    return validateStage4CoffOpt(buf, { expectZeroRelocs: pure, objPath, isBaseline });
  }
  if (target === 'arm64-macho') {
    return validateStage4MachO(buf, { expectZeroRelocs: pure });
  }
  return validateStage4Elf64(buf, { expectMachine: 183, expectZeroRelocs: pure });
}

function extractBenchWorkload(name) {
  const benchSrc = fs.readFileSync(path.join(STAGE4_DIR, 'bench-stage4.js'), 'utf8');
  const m = benchSrc.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`));
  if (!m) throw new Error(`Missing workload ${name} in bench-stage4.js`);
  return m[1];
}

function buildWorkloads() {
  return [
    {
      id: 'pure_opt_arith_tco',
      pure: true,
      libs: [],
      args: [],
      wantExit: 0,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn gcd(a: Int, b: Int) -> Int {
  if b == 0 { return a }
  return gcd(b, a % b)
}
fn w8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
  return a + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
}
fn main() -> Int {
  let mut acc = 0
  let mut i = 0
  while i < 100 {
    if (i & 1) == 0 { acc = acc + (i / 3) + (i % 7) }
    i = i + 1
  }
  geis gcd(1071, 462) == 21
  geis w8(1, 2, 3, 4, 5, 6, 7, 8) == 204
  geis acc > 0
  return 0
}
`,
    },
    { id: 'trap_geis', pure: true, libs: [], args: [], wantExit: 2, wantStdout: '', wantStderr: '',
      src: 'program\nfn main() -> Int { geis 1 == 2; return 0 }\n' },
    { id: 'trap_ovf_add', pure: true, libs: [], args: [], wantExit: 3, wantStdout: '', wantStderr: '',
      src: 'program\nfn main() -> Int { let x = 2147483647; return x + 1 }\n' },
    { id: 'trap_ovf_mul', pure: true, libs: [], args: [], wantExit: 3, wantStdout: '', wantStderr: '',
      src: 'program\nfn main() -> Int { let x = 100000; return x * 100000 }\n' },
    { id: 'trap_div0', pure: true, libs: [], args: [], wantExit: 3, wantStdout: '', wantStderr: '',
      src: 'program\nfn main() -> Int { let x = 42; let y = 0; return x / y }\n' },
    { id: 'trap_div_min', pure: true, libs: [], args: [], wantExit: 3, wantStdout: '', wantStderr: '',
      src: 'program\nfn main() -> Int { let x = -2147483648; let y = -1; return x / y }\n' },
    { id: 'trap_depth', pure: true, libs: [], args: [], wantExit: 2, wantStdout: '', wantStderr: '',
      src: 'program\nfn rec(n: Int) -> Int { return rec(n + 1) + 1 }\nfn main() -> Int { return rec(0) }\n' },
    {
      id: 'bench_sieve_arith',
      pure: false,
      bench: true,
      libs: ['mem', 'vec', 'str', 'io'],
      args: ['16000', '80', '1337'],
      wantExit: 0,
      wantStdout: 'CHECKSUM=94607387 PRIMES=1862\n',
      wantStderr: '',
      src: extractBenchWorkload('W1_RUNELLE'),
    },
    {
      id: 'bench_hashmap_ops',
      pure: false,
      bench: true,
      libs: ['mem', 'vec', 'str', 'hashmap', 'io'],
      args: ['3000', '20', '7919'],
      wantExit: 0,
      wantStdout: 'CHECKSUM=117386460 OPS=200000\n',
      wantStderr: '',
      src: extractBenchWorkload('W2_RUNELLE'),
    },
    {
      id: 'bench_packet_framer',
      pure: false,
      bench: true,
      libs: ['mem', 'vec', 'str', 'io'],
      args: ['8000', '64', '4242'],
      wantExit: 0,
      wantStdout: 'CHECKSUM=197780751 PACKETS=8000\n',
      wantStderr: '',
      src: extractBenchWorkload('W3_RUNELLE'),
    },
  ];
}

function combineSource(w) {
  return [...w.libs.map(l => fs.readFileSync(path.join(STDLIB_S4_DIR, `${l}.runelle`), 'utf8')), w.src].join('\n') + '\n';
}

function bootstrapOptCrossCompilers(workDir, targets) {
  const baseTargets = [];
  if (targets.includes('win64-coff')) baseTargets.push('win64-coff');
  if (targets.includes('arm64-macho')) baseTargets.push('arm64-macho');
  if (targets.includes('arm64-elf')) baseTargets.push('arm64-elf');
  const base = bootstrapStage4Compilers(workDir, baseTargets);
  const rc4Exe = base['linux-x64'];
  const rt4Obj = base.rt4Obj;
  const poisonEnv = base.poisonEnv;

  const compileExe = (compExe, srcPath, outName) => {
    const obj = path.join(workDir, `${outName}.o`);
    const exe = path.join(workDir, outName);
    const r = runBounded(compExe, [], { input: fs.readFileSync(srcPath), cwd: workDir, env: poisonEnv });
    assert.equal(r.status, 0, `${outName} compile failed: ${r.stderr.toString()}`);
    fs.writeFileSync(obj, r.stdout);
    execFileSync('cc', [rt4Obj, obj, '-Wl,-z,noexecstack', '-o', exe], { cwd: workDir, env: poisonEnv, timeout: 15000 });
    return { obj, exe };
  };

  // Bootstrap rc4opt_3 (verifying rc4opt_2.o === rc4opt_3.o)
  const o1 = compileExe(rc4Exe, RC4OPT_SRC, 'rc4opt_1');
  const o2 = compileExe(o1.exe, RC4OPT_SRC, 'rc4opt_2');
  const o3 = compileExe(o2.exe, RC4OPT_SRC, 'rc4opt_3');
  assert(fs.readFileSync(o2.obj).equals(fs.readFileSync(o3.obj)), 'rc4opt_2.o !== rc4opt_3.o');

  const out = { poisonEnv, cleanEnv: base.cleanEnv, rt4Obj, rc4Exe, rc4optExe: o3.exe, base: {}, opt: {}, optByRc4: {} };
  if (targets.includes('win64-coff')) {
    out.base['win64-coff'] = base['win64-coff'];
    out.optByRc4['win64-coff'] = compileExe(rc4Exe, WIN64_OPT_SRC, 'rc4_win64_opt_by_rc4').exe;
    out.opt['win64-coff'] = compileExe(o3.exe, WIN64_OPT_SRC, 'rc4_win64_opt').exe;
  }
  if (targets.includes('arm64-macho') || targets.includes('arm64-elf')) {
    const armBase = base['arm64-elf'] || base['arm64-macho'];
    const armOpt4 = compileExe(rc4Exe, ARM64_OPT_SRC, 'rc4_arm64_opt_by_rc4').exe;
    const armOptO = compileExe(o3.exe, ARM64_OPT_SRC, 'rc4_arm64_opt').exe;
    for (const t of ['arm64-macho', 'arm64-elf']) {
      if (targets.includes(t)) {
        out.base[t] = armBase;
        out.optByRc4[t] = armOpt4;
        out.opt[t] = armOptO;
      }
    }
  }
  return out;
}

function compileTargetObj(exe, target, src, outPath, env) {
  const args = target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [];
  const r = runBounded(exe, args, { input: src, env });
  assert.equal(r.status, 0, `${target} compile failed (exit ${r.status}): ${r.stderr.toString()}`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, r.stdout);
  return r.stdout;
}

function compilePortableRuntimeNative(target, workDir) {
  const rtCopy = path.join(workDir, 'runtime-stage4-portable.c');
  fs.copyFileSync(RT_PORTABLE_C, rtCopy);
  if (target === 'win64-coff') {
    const res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) throw new Error(`MSVC runtime failed: ${res.error || res.stderr || res.stdout}`);
    return path.join(workDir, 'runtime-stage4-portable.obj');
  }
  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtObj = path.join(workDir, 'runtime-stage4-portable.o');
  const res = spawnSync(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', rtCopy, '-o', rtObj], {
    cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (res.error || res.status !== 0) throw new Error(`${cc} runtime failed: ${res.error || res.stderr || res.stdout}`);
  return rtObj;
}

function linkNative(target, workDir, rtObj, objPath, exeBase) {
  if (target === 'win64-coff') {
    const exeName = `${exeBase}.exe`;
    const res = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, rtObj, objPath, 'ws2_32.lib', 'kernel32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) throw new Error(`MSVC link failed: ${res.error || res.stderr || res.stdout}`);
    return path.join(workDir, exeName);
  }
  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const exePath = path.join(workDir, exeBase);
  const args = target === 'arm64-macho' ? [rtObj, objPath, '-o', exePath] : [rtObj, objPath, '-Wl,-z,noexecstack', '-o', exePath];
  const res = spawnSync(cc, args, { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (res.error || res.status !== 0) throw new Error(`${cc} link failed: ${res.error || res.stderr || res.stdout}`);
  return exePath;
}

function timeRun(exe, args, spec, workDir) {
  const t0 = process.hrtime.bigint();
  const r = runBounded(exe, args, { cwd: workDir });
  const t1 = process.hrtime.bigint();
  assert.equal(r.status, spec.wantExit, `${spec.id}: expected exit ${spec.wantExit}, got ${r.status}`);
  assert.equal(r.stdout.toString('utf8'), spec.wantStdout, `${spec.id}: stdout mismatch`);
  assert.equal(r.stderr.toString('utf8'), spec.wantStderr, `${spec.id}: stderr mismatch`);
  return Number(t1 - t0) / 1e6;
}

function runEmitBundle(bundleDir, selectedTarget) {
  const targets = selectedTarget ? [selectedTarget] : [...VALID_TARGETS];
  const workloads = buildWorkloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-cross-opt-emit-'));
  try {
    fs.mkdirSync(bundleDir, { recursive: true });
    const comps = bootstrapOptCrossCompilers(tmp, targets);
    const manifest = {
      schema: 'runelle.stage4.cross-opt-bundle.v1',
      targets,
      workloadsPerTarget: workloads.length,
      entries: {},
    };
    for (const tgt of targets) {
      const ext = objectExtFor(tgt);
      const items = [];
      for (const w of workloads) {
        const src = combineSource(w);
        const relBase = path.posix.join(tgt, `${w.id}.base${ext}`);
        const relOpt = path.posix.join(tgt, `${w.id}.opt${ext}`);
        const absBase = path.join(bundleDir, relBase);
        const absOpt = path.join(bundleDir, relOpt);
        const baseBuf = compileTargetObj(comps.base[tgt], tgt, src, absBase, comps.poisonEnv);
        const optBuf = compileTargetObj(comps.opt[tgt], tgt, src, absOpt, comps.poisonEnv);
        const opt4Buf = compileTargetObj(comps.optByRc4[tgt], tgt, src, path.join(tmp, `${tgt}-${w.id}.rc4${ext}`), comps.poisonEnv);
        assert(optBuf.equals(opt4Buf), `${tgt}:${w.id}: rc4_3 !== rc4opt_3 compiler output`);
        const baseMeta = validateObjectFor(tgt, baseBuf, { pure: w.pure, objPath: absBase, isBaseline: true });
        const optMeta = validateObjectFor(tgt, optBuf, { pure: w.pure, objPath: absOpt, isBaseline: false });
        const reductionPct = ((baseMeta.textSize - optMeta.textSize) / baseMeta.textSize) * 100;
        if (w.bench) {
          assert(reductionPct >= 25, `${tgt}:${w.id}: expected >=25% .text reduction, got ${reductionPct.toFixed(2)}%`);
        }
        items.push({
          id: w.id,
          pure: w.pure,
          bench: Boolean(w.bench),
          args: w.args,
          wantExit: w.wantExit,
          wantStdout: w.wantStdout,
          wantStderr: w.wantStderr,
          baseObj: relBase,
          optObj: relOpt,
          baseSha256: sha256(baseBuf),
          optSha256: sha256(optBuf),
          baseTextBytes: baseMeta.textSize,
          optTextBytes: optMeta.textSize,
          textReductionPct: Number(reductionPct.toFixed(2)),
        });
      }
      manifest.entries[tgt] = items;
    }
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    return manifest;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runVerifyBundle(bundleDir, target, compileOnly, trials) {
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4.cross-opt-bundle.v1');
  const items = manifest.entries[target];
  assert(Array.isArray(items) && items.length > 0, `Target ${target} missing from bundle`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-cross-opt-verify-'));
  try {
    const rtObj = compileOnly ? null : compilePortableRuntimeNative(target, tmp);
    const results = [];
    for (const item of items) {
      const basePath = path.join(bundleDir, item.baseObj);
      const optPath = path.join(bundleDir, item.optObj);
      const baseBuf = fs.readFileSync(basePath);
      const optBuf = fs.readFileSync(optPath);
      assert.equal(sha256(baseBuf), item.baseSha256, `${target}:${item.id} base sha256 mismatch`);
      assert.equal(sha256(optBuf), item.optSha256, `${target}:${item.id} opt sha256 mismatch`);
      const baseMeta = validateObjectFor(target, baseBuf, { pure: item.pure, objPath: basePath, isBaseline: true });
      const optMeta = validateObjectFor(target, optBuf, { pure: item.pure, objPath: optPath, isBaseline: false });
      const row = {
        id: item.id,
        baseTextBytes: baseMeta.textSize,
        optTextBytes: optMeta.textSize,
        textReductionPct: Number((((baseMeta.textSize - optMeta.textSize) / baseMeta.textSize) * 100).toFixed(2)),
        nativeExecuted: false,
      };
      if (!compileOnly) {
        const baseExe = linkNative(target, tmp, rtObj, basePath, `${item.id}_base`);
        const optExe = linkNative(target, tmp, rtObj, optPath, `${item.id}_opt`);
        if (item.bench) {
          timeRun(baseExe, item.args, item, tmp);
          timeRun(optExe, item.args, item, tmp);
          const baseMs = [];
          const optMs = [];
          for (let t = 0; t < trials; t++) {
            if (t % 2 === 0) {
              baseMs.push(timeRun(baseExe, item.args, item, tmp));
              optMs.push(timeRun(optExe, item.args, item, tmp));
            } else {
              optMs.push(timeRun(optExe, item.args, item, tmp));
              baseMs.push(timeRun(baseExe, item.args, item, tmp));
            }
          }
          row.baseMedianMs = Number(median(baseMs).toFixed(3));
          row.optMedianMs = Number(median(optMs).toFixed(3));
          row.speedup = Number((row.baseMedianMs / row.optMedianMs).toFixed(3));
        } else {
          timeRun(baseExe, item.args, item, tmp);
          timeRun(optExe, item.args, item, tmp);
        }
        row.nativeExecuted = true;
      }
      results.push(row);
    }
    return { target, nativeExecuted: !compileOnly, trials: compileOnly ? 0 : trials, results };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
    if (opts.outPath) fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
    if (opts.jsonOnly) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`STAGE4-CROSS-OPT-BUNDLE EMITTED: targets=${report.targets.join(',')} workloadsPerTarget=${report.workloadsPerTarget}`);
      for (const tgt of report.targets) {
        for (const it of report.entries[tgt].filter(x => x.bench)) {
          console.log(`  [${tgt}] ${it.id}: ${it.baseTextBytes}B -> ${it.optTextBytes}B (-${it.textReductionPct}%)`);
        }
      }
    }
    return;
  }
  if (opts.verifyBundle) {
    report = runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly, opts.trials);
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-cross-opt-single-'));
    try {
      runEmitBundle(tmp, opts.target);
      report = runVerifyBundle(tmp, opts.target, opts.compileOnly, opts.trials);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  if (opts.outPath) fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`STAGE4-CROSS-OPT-VERIFY PASS: target=${report.target} workloads=${report.results.length} nativeExecuted=${report.nativeExecuted}`);
    for (const r of report.results) {
      const sp = r.speedup !== undefined ? ` speedup=${r.speedup}x (${r.baseMedianMs}ms -> ${r.optMedianMs}ms)` : '';
      console.log(`  ${r.id}: ${r.baseTextBytes}B -> ${r.optTextBytes}B (-${r.textReductionPct}%)${sp}`);
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  validateStage4CoffOpt,
  bootstrapOptCrossCompilers,
  runEmitBundle,
  runVerifyBundle,
  extractBenchWorkload,
};
