#!/usr/bin/env node
'use strict';

// Cross-OS native verification harness for Runelle's module-bytes targets.
//
// Emits real relocatable native objects via `tools/runelle-native.js build` for:
//   1. stdlib/json.runelle   (streaming JSON parser, 31 frames)
//   2. SYNTHETIC_PARCEL      (4-unit spell-syntax parcel tariff graph)
//   3. stdlib/math.runelle   (all 22 exports, flat-struct SROA, --extended)
//   4. stdlib/signed.runelle (multi-stdlib link, SROA + dynamic repeat, --extended)
//   5. spell-geis            (spell dialect system/domain/access/rune/form/generate/art/invoke/geis + all 4 fault kinds)
//
// Plus verifies fail-closed rejection of contract-clause `geis` in module-bytes.
//
// On a matching native host OS (Linux x64, Windows x64 MSVC, macOS ARM64, Linux ARM64),
// compiles a portable C11 verification harness with hardware read-only frame protection
// (`mprotect(PROT_READ)` on POSIX with runtime `sysconf(_SC_PAGESIZE)` for 4K/16K/64K
// pages, `VirtualProtect(PAGE_READONLY)` on Windows), links each emitted object, executes
// every test vector + boundary fuel cut natively, and checks 100% exact parity (value /
// fault code + exact remaining fuel) against both `profilePure` and direct Wasm!
//
// With `--compile-only`, validates emitted objects structurally (ELF64 / PE-COFF / Mach-O)
// and executes offline cross-checks (AArch64 emulator for arm64-*; GNU objdump read-only
// r13 audit for win64-coff when available) without requiring foreign hardware.
//
// Usage:
//   node tools/ci/native-cross-verify.js [--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] [--json] [--out <file.json>]

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const RUNELLE_NATIVE = path.join(REPO_ROOT, 'tools/runelle-native.js');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib');

const { profilePure } = require(path.join(REPO_ROOT, 'tools/profiler'));
const mb = require(path.join(REPO_ROOT, 'compiler/experimental/module-bytes'));
const { executeArm64 } = require(path.join(REPO_ROOT, 'compiler/experimental/module-bytes/arm64-decode'));
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
} = require(path.join(REPO_ROOT, 'compiler/experimental/module-bytes/json-corpus'));
const { STDLIB_SPECS } = require(path.join(REPO_ROOT, 'compiler/experimental/module-bytes/stdlib-proof'));

const VALID_TARGETS = new Set(['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']);

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

// Portable C11 verification harness compatible with:
//   - Linux x64 & Linux ARM64 (`cc -std=c11 -Wall -Wextra -Werror -O2`)
//   - macOS ARM64 Apple Silicon (`clang -std=c11 -Wall -Wextra -Werror -O2`, 16 KiB pages)
//   - Windows x64 MSVC (`cl.exe /nologo /std:c11 /W3 /O2`, MS x64 ABI hidden sret)
//
// Uses binary files `<req.bin> <out.bin>` (`"rb"` / `"wb"`) so Windows CRT
// text-mode stdin/stdout translation can never corrupt binary frames or results.
const PORTABLE_HARNESS_C = `#if defined(_WIN32)
#define _CRT_SECURE_NO_WARNINGS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _DEFAULT_SOURCE
#endif
#include <sys/mman.h>
#include <unistd.h>
#ifndef MAP_ANONYMOUS
#define MAP_ANONYMOUS MAP_ANON
#endif
#endif

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  int64_t result;
  uint64_t remaining;
} observation;

_Static_assert(sizeof(observation) == 16, "observation must be 16 bytes");
_Static_assert(offsetof(observation, result) == 0, "result offset must be 0");
_Static_assert(offsetof(observation, remaining) == 8, "remaining offset must be 8");

extern observation runelle_bytes(uint32_t fuel, const uint8_t *frame);

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "Usage: %s <req.bin> <out.bin>\\n", argv[0]);
    return 2;
  }

  FILE *fin = fopen(argv[1], "rb");
  if (!fin) {
    perror("fopen req");
    return 3;
  }
  FILE *fout = fopen(argv[2], "wb");
  if (!fout) {
    perror("fopen out");
    fclose(fin);
    return 4;
  }

  uint32_t count = 0;
  if (fread(&count, 4, 1, fin) != 1) {
    fclose(fin);
    fclose(fout);
    return 5;
  }

#if defined(_WIN32)
  SYSTEM_INFO si;
  GetSystemInfo(&si);
  SIZE_T page_size = si.dwPageSize ? (SIZE_T)si.dwPageSize : 4096u;
  uint8_t *page = (uint8_t *)VirtualAlloc(NULL, page_size, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if (!page) {
    fclose(fin);
    fclose(fout);
    return 6;
  }
#else
  long ps = sysconf(_SC_PAGESIZE);
  size_t page_size = (ps >= 4096) ? (size_t)ps : 4096u;
  uint8_t *page = (uint8_t *)mmap(NULL, page_size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (page == MAP_FAILED) {
    fclose(fin);
    fclose(fout);
    return 6;
  }
#endif

  int rc = 0;
  for (uint32_t i = 0; i < count; i++) {
    uint32_t fuel = 0;
    uint8_t local[264];
    if (fread(&fuel, 4, 1, fin) != 1) { rc = 7; break; }
    if (fread(local, 1, 264, fin) != 264) { rc = 8; break; }

#if defined(_WIN32)
    DWORD old_prot = 0;
    if (!VirtualProtect(page, page_size, PAGE_READWRITE, &old_prot)) { rc = 9; break; }
    memcpy(page, local, 264);
    if (!VirtualProtect(page, page_size, PAGE_READONLY, &old_prot)) { rc = 10; break; }
#else
    if (mprotect(page, page_size, PROT_READ | PROT_WRITE) != 0) { rc = 9; break; }
    memcpy(page, local, 264);
    if (mprotect(page, page_size, PROT_READ) != 0) { rc = 10; break; }
#endif

    observation o = runelle_bytes(fuel, page);
    if (fwrite(&o, sizeof(observation), 1, fout) != 1) { rc = 11; break; }
  }

#if defined(_WIN32)
  VirtualFree(page, 0, MEM_RELEASE);
#else
  munmap(page, page_size);
#endif

  if (fflush(fout) != 0 && rc == 0) rc = 12;
  fclose(fin);
  fclose(fout);
  return rc;
}
`;

// Spell-syntax workload exercising Runelle's spell dialect:
//   system input Bytes, domain, access, rune, form, generate, art, invoke,
//   contextual `geis` identifier, flat-struct SROA (--extended), and all 4 fault codes.
const SPELL_GEIS_LIB = `domain Ward
rune bias:Int = 7;
export art geis(invoke:Int)->Int { return add(invoke, bias) }`;

const SPELL_GEIS_ENTRY = `system input Bytes
access Ward.geis
form Gauge(value:Int, ok:Bool)
art inspect(b:Int)->Gauge {
  return if lt(0, b) { generate Gauge(invoke geis(b), true) } else { generate Gauge(-1, false) }
}
art measure(b:Int)->Int {
  return if eq(b, 255) { div(b, 0) }
  else {
    if eq(b, 254) { mul(2147483647, 2) }
    else { if inspect(b).ok { invoke add(inspect(b).value, 10) } else { -1 } }
  }
}
return if eq(length(input()), 0) { byte(input(), 0) } else { invoke measure(byte(input(), 0)) }`;

// Contract-clause `geis` must fail closed under module-bytes (`ModuleProfile`),
// while `profilePure` accepts it as a pure scalar precondition contract.
const CONTRACT_GEIS_ENTRY = `system input Bytes
art checked(v:Int)->Int geis lt(0, v) { return invoke add(v, 10) }
return invoke checked(byte(input(), 0))`;

function detectHostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'x64') return 'win64-coff';
  if (platform === 'darwin' && arch === 'arm64') return 'arm64-macho';
  if (platform === 'linux' && arch === 'arm64') return 'arm64-elf';
  return null;
}

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let jsonOnly = false;
  let outPath = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --target');
      target = argv[++i];
    } else if (arg === '--compile-only') {
      compileOnly = true;
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      outPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node tools/ci/native-cross-verify.js [--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] [--json] [--out <file.json>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  const hostTarget = detectHostTarget();
  if (!target) {
    if (!hostTarget) {
      throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target <target> --compile-only`);
    }
    target = hostTarget;
  }
  if (!VALID_TARGETS.has(target)) {
    throw new Error(`Unsupported --target: ${target} (expected linux-x64|win64-coff|arm64-macho|arm64-elf)`);
  }
  if (!compileOnly && target !== hostTarget) {
    throw new Error(
      `Cannot natively execute target '${target}' on host ${process.platform}/${process.arch} (host target: ${hostTarget || 'unsupported'}); pass --compile-only for cross-target validation`
    );
  }
  return { target, hostTarget, compileOnly, jsonOnly, outPath };
}

function decodeNative(raw, remaining, type) {
  for (const [name, code] of Object.entries(FAULT_CODE)) {
    if (raw === code) return { ok: false, fault: name, raw, remaining: Number(remaining) };
  }
  return {
    ok: true,
    value: type === 'Bool' ? raw !== 0n : Number(raw),
    raw,
    remaining: Number(remaining),
  };
}

function expectedFromPure(entry, libs, input, fuel) {
  if (fuel > 10000) {
    return { ok: false, fault: 'Limit', raw: FAULT_CODE.Limit, remaining: 0 };
  }
  const p = profilePure(entry, { sources: libs, input, maxFuel: fuel, maxTraceEvents: 0 });
  if (p.fault) {
    return { ok: false, fault: p.fault.code, raw: FAULT_CODE[p.fault.code], remaining: p.fuel.remaining };
  }
  const raw = BigInt(typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value);
  return { ok: true, value: p.value, raw, remaining: p.fuel.remaining };
}

function buildWorkloads() {
  const mathSpec = STDLIB_SPECS.find(s => s.name === 'stdlib/math.runelle');
  const signedSpec = STDLIB_SPECS.find(s => s.name === 'stdlib/signed.runelle');
  assert(mathSpec && signedSpec, 'Missing stdlib/math.runelle or stdlib/signed.runelle spec');

  // Curated high-coverage JSON corpus slice spanning primitives, escapes, nesting depth 16/17, 256B max, and Limit faults.
  const jsonIndices = [
    0, 1, 2, 3, 4, 5, 10, 15, 20, 25, 30, 35, 45, 55, 65, 75,
    JSON_CORPUS.length - 8, JSON_CORPUS.length - 7, JSON_CORPUS.length - 6,
    JSON_CORPUS.length - 5, JSON_CORPUS.length - 4, JSON_CORPUS.length - 2, JSON_CORPUS.length - 1,
  ].filter(i => i >= 0 && i < JSON_CORPUS.length);
  const seenIdx = [...new Set(jsonIndices)];
  const jsonVectors = seenIdx.map(i => ({ name: JSON_CORPUS[i].name, input: JSON_CORPUS[i].bytes }));

  const parcelVectors = [
    { name: 'len-0', input: new Uint8Array(0) },
    { name: 'len-1', input: Uint8Array.of(99) },
    { name: 'len-2', input: Uint8Array.of(13, 34) },
    { name: 'sample-13-34-7', input: Uint8Array.of(13, 34, 7) },
    { name: 'zeros-3', input: Uint8Array.of(0, 0, 0) },
    { name: 'max-3', input: Uint8Array.of(255, 255, 255) },
    { name: 'edge-10-11-20', input: Uint8Array.of(10, 11, 20) },
    { name: 'len-4', input: Uint8Array.of(1, 2, 3, 4) },
    { name: 'len-256', input: new Uint8Array(256).fill(255) },
  ];

  const spellVectors = [
    { name: 'empty-bounds', input: new Uint8Array(0) },
    { name: 'zero-neg1', input: Uint8Array.of(0) },
    { name: 'val-5', input: Uint8Array.of(5) },
    { name: 'val-42', input: Uint8Array.of(42) },
    { name: 'val-253', input: Uint8Array.of(253) },
    { name: 'overflow-254', input: Uint8Array.of(254) },
    { name: 'div0-255', input: Uint8Array.of(255) },
  ];

  return [
    {
      id: 'json',
      label: 'stdlib/json.runelle',
      entry: STREAMING_JSON_ENTRY,
      libs: [STDLIB_JSON],
      libPaths: [path.join(STDLIB_DIR, 'json.runelle')],
      extended: false,
      returnType: 'Bool',
      vectors: jsonVectors,
    },
    {
      id: 'parcel',
      label: 'SYNTHETIC_PARCEL',
      entry: SYNTHETIC_PARCEL.entry,
      libs: SYNTHETIC_PARCEL.libs,
      libPaths: null,
      extended: false,
      returnType: 'Int',
      vectors: parcelVectors,
    },
    {
      id: 'math',
      label: 'stdlib/math.runelle',
      entry: mathSpec.entry,
      libs: mathSpec.libs,
      libPaths: [path.join(STDLIB_DIR, 'math.runelle')],
      extended: true,
      returnType: 'Int',
      vectors: mathSpec.vectors,
    },
    {
      id: 'signed',
      label: 'stdlib/signed.runelle',
      entry: signedSpec.entry,
      libs: signedSpec.libs,
      libPaths: [
        path.join(STDLIB_DIR, 'signed.runelle'),
        path.join(STDLIB_DIR, 'decimal.runelle'),
        path.join(STDLIB_DIR, 'ascii.runelle'),
        path.join(STDLIB_DIR, 'bounds.runelle'),
        path.join(STDLIB_DIR, 'scalar.runelle'),
      ],
      extended: true,
      returnType: 'Int',
      vectors: signedSpec.vectors,
    },
    {
      id: 'spell-geis',
      label: 'spell-syntax geis',
      entry: SPELL_GEIS_ENTRY,
      libs: [SPELL_GEIS_LIB],
      libPaths: null,
      extended: true,
      returnType: 'Int',
      vectors: spellVectors,
    },
  ];
}

function objectExtensionFor(target) {
  if (target === 'win64-coff') return '.obj';
  if (target === 'arm64-macho') return '.macho.o';
  if (target === 'arm64-elf') return '.arm64.o';
  return '.o';
}

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  return !r.error && r.status === 0;
}

function validateEmittedObject(target, objPath, objBuf, extended) {
  const maxText = extended ? mb.MAX_TEXT_EXTENDED : mb.MAX_TEXT;
  if (target === 'linux-x64') {
    assert(objBuf.length > 496, 'Linux x64 ELF too small');
    const text = objBuf.subarray(496);
    mb.validateElf(objBuf, text, maxText);
    return { format: 'ELF64-x86_64', textSize: text.length, symbol: mb.SYMBOL_NAME, text };
  }
  if (target === 'win64-coff') {
    const info = mb.validateCoff(objBuf, null, maxText);
    assert.equal(info.machine, 0x8664);
    assert.equal(info.relocations, 0);
    assert.equal(info.symbol, 'runelle_bytes');
    // On Linux with GNU binutils objdump (pe-x86-64), also verify disassembly & read-only r13.
    let objdumpAudited = false;
    if (process.platform === 'linux' && hasCommand('objdump')) {
      const hdr = execFileSync('objdump', ['-f', '-h', '-t', '-r', objPath], { encoding: 'utf8' });
      if (/file format pe-x86-64/.test(hdr)) {
        assert.match(hdr, /runelle_bytes/);
        assert.doesNotMatch(hdr, /RELOCATION RECORDS/);
        const disasm = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8' });
        const audit = mb.assertReadOnlyR13Win64(disasm);
        assert.equal(audit.saves, 1);
        assert.equal(audit.loads, 1);
        assert.equal(audit.restores, 1);
        assert.equal(audit.shadowAlloc, 1);
        objdumpAudited = true;
      }
    }
    return { format: 'PE/COFF-AMD64', textSize: info.textSize, symbol: info.symbol, objdumpAudited };
  }
  if (target === 'arm64-macho') {
    const info = mb.validateArm64MachO(objBuf, null, maxText);
    assert.equal(info.cputype, mb.CPU_TYPE_ARM64);
    assert.equal(info.relocations, 0);
    assert.equal(info.symbol, '_runelle_bytes');
    const sec = 32 + 72;
    const textSize = Number(objBuf.readBigUInt64LE(sec + 40));
    const textOff = objBuf.readUInt32LE(sec + 48);
    return { format: 'Mach-O-arm64', textSize: info.textSize, symbol: info.symbol, text: objBuf.subarray(textOff, textOff + textSize) };
  }
  if (target === 'arm64-elf') {
    const info = mb.validateArm64Elf(objBuf, null, maxText);
    assert.equal(info.machine, mb.EM_AARCH64);
    assert.equal(info.relocations, 0);
    assert.equal(info.symbol, 'runelle_bytes');
    const textOff = Number(objBuf.readBigUInt64LE(64 + 64 + 24));
    const textSize = Number(objBuf.readBigUInt64LE(64 + 64 + 32));
    return { format: 'ELF64-AArch64', textSize: info.textSize, symbol: info.symbol, text: objBuf.subarray(textOff, textOff + textSize) };
  }
  throw new Error('Unsupported target: ' + target);
}

function compileHarness(target, cwd) {
  const harnessC = path.join(cwd, 'harness.c');
  fs.writeFileSync(harnessC, PORTABLE_HARNESS_C);

  if (target === 'win64-coff') {
    const res = spawnSync('cl.exe', ['/nologo', '/std:c11', '/W3', '/O2', '/c', 'harness.c', '/Foharness.obj'], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC cl.exe harness compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return { harnessObj: 'harness.obj', compiler: 'cl.exe' };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const res = spawnSync(cc, ['-std=c11', '-Wall', '-Wextra', '-Werror', '-O2', '-c', 'harness.c', '-o', 'harness.o'], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`${cc} harness compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  return { harnessObj: 'harness.o', compiler: cc };
}

function linkProbe(target, cwd, harnessObj, objFile, probeName) {
  if (target === 'win64-coff') {
    const exeName = `${probeName}.exe`;
    const res = spawnSync(
      'cl.exe',
      ['/nologo', `/Fe${exeName}`, harnessObj, objFile, 'kernel32.lib', '/link', '/INCREMENTAL:NO'],
      { cwd, encoding: 'utf8', windowsHide: true }
    );
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objFile}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(cwd, exeName);
  }

  if (target === 'arm64-macho') {
    // Raw Mach-O .o omits LC_BUILD_VERSION; avoid -Wl,-fatal_warnings and GNU -z noexecstack on Darwin ld.
    const res = spawnSync('clang', [harnessObj, objFile, '-o', probeName], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objFile}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(cwd, probeName);
  }

  // linux-x64 or arm64-elf: enforce non-executable GNU_STACK and fatal linker warnings.
  const res = spawnSync('cc', [harnessObj, objFile, '-Wl,-z,noexecstack,--fatal-warnings', '-o', probeName], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`cc link failed for ${objFile}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  const probePath = path.join(cwd, probeName);
  if (hasCommand('readelf')) {
    const hdrs = execFileSync('readelf', ['-W', '-l', probePath], { encoding: 'utf8' });
    assert.match(hdrs, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${probeName}: GNU_STACK must be RW`);
  }
  return probePath;
}

function runNativeBatch(probePath, jobs, returnType, cwd, id) {
  const reqPath = path.join(cwd, `${id}.req.bin`);
  const outPath = path.join(cwd, `${id}.out.bin`);
  const req = Buffer.alloc(4 + jobs.length * (4 + mb.FRAME_BYTES));
  req.writeUInt32LE(jobs.length, 0);
  for (let i = 0; i < jobs.length; i++) {
    const at = 4 + i * (4 + mb.FRAME_BYTES);
    req.writeUInt32LE(jobs[i].fuel >>> 0, at);
    Buffer.from(jobs[i].frame).copy(req, at + 4);
  }
  fs.writeFileSync(reqPath, req);

  const run = spawnSync(probePath, [reqPath, outPath], {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  if (run.error || run.status !== 0) {
    throw new Error(`Native probe ${probePath} failed (exit ${run.status}): ${run.error ? run.error.message : (run.stderr || run.stdout)}`);
  }

  const out = fs.readFileSync(outPath);
  assert.equal(out.length, jobs.length * 16, `${id}: expected ${jobs.length * 16} bytes from native probe, got ${out.length}`);
  return jobs.map((_, i) => decodeNative(
    out.readBigInt64LE(16 * i),
    out.readBigUInt64LE(16 * i + 8),
    returnType
  ));
}

function verifyContractGeisFailClosed(cwd, target) {
  const entryFile = path.join(cwd, 'contract-geis.runelle');
  const outFile = path.join(cwd, 'contract-geis' + objectExtensionFor(target));
  fs.writeFileSync(entryFile, CONTRACT_GEIS_ENTRY);

  // Confirm profilePure parses & executes contract-clause geis cleanly.
  const pureOk = profilePure(CONTRACT_GEIS_ENTRY, { input: Uint8Array.of(5), maxFuel: 10000, maxTraceEvents: 0 });
  assert.equal(pureOk.value, 15);

  // Confirm tools/runelle-native.js rejects contract-clause geis fail-closed (ModuleProfile).
  const res = spawnSync(process.execPath, [RUNELLE_NATIVE, 'build', entryFile, '--target', target, '-o', outFile], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.notEqual(res.status, 0, 'contract-clause geis must fail closed in module-bytes');
  assert.match(res.stderr, /ModuleProfile/, `expected ModuleProfile error, got: ${res.stderr}`);
  assert.equal(fs.existsSync(outFile), false, 'failed build must not write object file');
}

function runVerification(options) {
  const startAll = Date.now();
  const { target, hostTarget, compileOnly } = options;
  const workloads = buildWorkloads();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-cross-verify-'));

  try {
    verifyContractGeisFailClosed(cwd, target);

    let harness = null;
    if (!compileOnly) {
      harness = compileHarness(target, cwd);
    }

    const workloadReports = [];
    let totalObservations = 0;

    for (const w of workloads) {
      const wStart = Date.now();
      const entryFile = path.join(cwd, `${w.id}.entry.runelle`);
      fs.writeFileSync(entryFile, w.entry);

      let libFiles;
      if (w.libPaths) {
        libFiles = w.libPaths;
      } else {
        libFiles = w.libs.map((src, idx) => {
          const p = path.join(cwd, `${w.id}.lib${idx}.runelle`);
          fs.writeFileSync(p, src);
          return p;
        });
      }

      const objName = `${w.id}${objectExtensionFor(target)}`;
      const objPath = path.join(cwd, objName);
      const buildArgs = [RUNELLE_NATIVE, 'build', entryFile];
      for (const lp of libFiles) buildArgs.push('--lib', lp);
      if (w.extended) buildArgs.push('--extended');
      buildArgs.push('--target', target, '-o', objPath);

      const buildRes = spawnSync(process.execPath, buildArgs, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 60000,
        windowsHide: true,
      });
      if (buildRes.error || buildRes.status !== 0) {
        throw new Error(`runelle-native build failed for ${w.id} (${target}): ${buildRes.error ? buildRes.error.message : (buildRes.stderr || buildRes.stdout)}`);
      }

      const objBuf = fs.readFileSync(objPath);
      const objMeta = validateEmittedObject(target, objPath, objBuf, w.extended);

      // Build test job list (each vector at 0, used-1, used, 10000, 10001).
      const jobs = [];
      for (const vec of w.vectors) {
        const frame = mb.encodeFrame(vec.input);
        const full = profilePure(w.entry, { sources: w.libs, input: vec.input, maxFuel: 10000, maxTraceEvents: 0 });
        const used = full.fuel.used;
        const fuels = [...new Set([0, Math.max(0, used - 1), used, 10000, 10001])];
        for (const fuel of fuels) {
          jobs.push({ label: `${w.id}:${vec.name}@fuel=${fuel}`, input: vec.input, frame, fuel });
        }
      }

      const wasm = mb.bindWasmModuleBytes(w.entry, w.libs, w.extended ? { profile: 'extended' } : undefined);
      let executionMode = 'compile-only';

      if (!compileOnly) {
        const probePath = linkProbe(target, cwd, harness.harnessObj, objName, `probe_${w.id}`);
        const nativeResults = runNativeBatch(probePath, jobs, w.returnType, cwd, w.id);
        executionMode = 'native-hardware';

        for (let i = 0; i < jobs.length; i++) {
          const job = jobs[i];
          const expected = expectedFromPure(w.entry, w.libs, job.input, job.fuel);
          const wasmRes = wasm.executeFrame(job.frame, job.fuel);
          assert.deepEqual(nativeResults[i], expected, `${job.label}: native vs profilePure mismatch`);
          assert.deepEqual(nativeResults[i], wasmRes, `${job.label}: native vs wasm mismatch`);
        }
      } else if (target === 'arm64-macho' || target === 'arm64-elf') {
        // Offline AArch64 semantic verification via independent arm64-decode emulator.
        executionMode = 'offline-arm64-emulator';
        for (const job of jobs) {
          const expected = expectedFromPure(w.entry, w.libs, job.input, job.fuel);
          const emuRes = executeArm64(objMeta.text, job.fuel, job.frame, w.returnType);
          const wasmRes = wasm.executeFrame(job.frame, job.fuel);
          assert.deepEqual(emuRes, expected, `${job.label}: arm64-emu vs profilePure mismatch`);
          assert.deepEqual(emuRes, wasmRes, `${job.label}: arm64-emu vs wasm mismatch`);
        }
      } else {
        // Compile-only structural check for win64-coff / linux-x64 + Wasm vs profilePure oracle cross-check.
        executionMode = objMeta.objdumpAudited ? 'offline-coff-objdump' : 'offline-structural';
        for (const job of jobs) {
          const expected = expectedFromPure(w.entry, w.libs, job.input, job.fuel);
          const wasmRes = wasm.executeFrame(job.frame, job.fuel);
          assert.deepEqual(wasmRes, expected, `${job.label}: wasm vs profilePure mismatch`);
        }
      }

      totalObservations += jobs.length;
      workloadReports.push({
        id: w.id,
        label: w.label,
        extended: w.extended,
        format: objMeta.format,
        symbol: objMeta.symbol,
        objectBytes: objBuf.length,
        textBytes: objMeta.textSize,
        observations: jobs.length,
        executionMode,
        durationMs: Date.now() - wStart,
        passed: true,
      });
    }

    return {
      schema: 'runelle.native-cross-verify.v1',
      timestamp: new Date().toISOString(),
      hostPlatform: process.platform,
      hostArch: process.arch,
      hostTarget,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: harness ? harness.compiler : null,
      contractGeisFailClosed: true,
      totalWorkloads: workloadReports.length,
      totalObservations,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: workloadReports,
    };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const report = runVerification(opts);
  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const w of report.workloads) {
      console.log(
        `[PASS] ${w.id.padEnd(11)} (${w.label.padEnd(22)}) | ${w.format.padEnd(13)} | ` +
        `obj=${String(w.objectBytes).padStart(5)}B | .text=${String(w.textBytes).padStart(5)}B | ` +
        `obs=${String(w.observations).padStart(3)} | mode=${w.executionMode}`
      );
    }
    console.log(
      `\nCROSS-VERIFY PASS: target=${report.target} host=${report.hostPlatform}/${report.hostArch} ` +
      `nativeExecuted=${report.nativeExecuted} workloads=${report.totalWorkloads}/${report.totalWorkloads} ` +
      `observations=${report.totalObservations} duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error('CROSS-VERIFY FAIL:', err?.message || String(err));
    process.exitCode = 1;
  }
}

module.exports = {
  PORTABLE_HARNESS_C,
  SPELL_GEIS_LIB,
  SPELL_GEIS_ENTRY,
  CONTRACT_GEIS_ENTRY,
  detectHostTarget,
  parseArgs,
  buildWorkloads,
  runVerification,
};
