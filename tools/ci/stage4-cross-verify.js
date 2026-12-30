#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 pure-Runelle native compilers:
//   - linux-x64   : bootstrap/linux/x64/stage4/runellec4.runelle       (ELF64 x86-64)
//   - win64-coff  : bootstrap/linux/x64/stage4/runellec4-win64.runelle (Windows x64 PE/COFF .obj)
//   - arm64-macho : bootstrap/linux/x64/stage4/runellec4-arm64.runelle (macOS Apple Silicon Mach-O .o)
//   - arm64-elf   : bootstrap/linux/x64/stage4/runellec4-arm64.runelle (Linux ARM64 ELF64 AArch64 .o)
//   - runtime     : bootstrap/linux/x64/stage4/runtime-stage4-portable.c (portable C11 across all 4 OSes)
//
// Modes:
//   1. Native Linux x64 end-to-end:
//        node tools/ci/stage4-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI/emulator verification:
//        node tools/ci/stage4-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object bundle on Linux x64 (for CI artifact upload):
//        node tools/ci/stage4-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-cross-verify.js --verify-bundle <dir> [--target <t>]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const { executeArm64 } = require(path.join(REPO_ROOT, 'compiler', 'experimental', 'module-bytes', 'arm64-decode'));

const VALID_TARGETS = ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf'];
const VALID_TARGET_SET = new Set(VALID_TARGETS);
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function detectHostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'x64') return 'win64-coff';
  if (platform === 'darwin' && arch === 'arm64') return 'arm64-macho';
  if (platform === 'linux' && arch === 'arm64') return 'arm64-elf';
  return null;
}

function objectExtFor(target) {
  if (target === 'win64-coff') return '.obj';
  if (target === 'arm64-macho') return '.macho.o';
  if (target === 'arm64-elf') return '.arm64.o';
  return '.o';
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
    ], {
      cwd,
      env,
      input,
      maxBuffer: 32 << 20,
      timeout: 20000,
    });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 20000,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let emitBundle = null;
  let verifyBundle = null;
  let jsonOnly = false;
  let outPath = null;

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
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      outPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node tools/ci/stage4-cross-verify.js ' +
        '[--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] ' +
        '[--emit-bundle <dir>] [--verify-bundle <dir>] [--json] [--out <file.json>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (emitBundle && verifyBundle) {
    throw new Error('Cannot specify both --emit-bundle and --verify-bundle');
  }
  if (target && !VALID_TARGET_SET.has(target)) {
    throw new Error(`Unsupported --target: ${target} (expected ${VALID_TARGETS.join('|')})`);
  }

  const hostTarget = detectHostTarget();
  if (emitBundle) {
    if (hostTarget !== 'linux-x64') {
      throw new Error(`--emit-bundle requires Linux x64 host (got ${process.platform}/${process.arch})`);
    }
  } else if (verifyBundle) {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(`Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}`);
    }
  } else {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target --compile-only`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(
        `Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}; pass --compile-only or --emit-bundle`
      );
    }
  }

  return { target, hostTarget, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath };
}

function buildStage4Workloads() {
  return [
    {
      id: 'pure_arith_rec',
      label: 'Pure recursion + 8-param + while/match',
      pure: true,
      libs: [],
      wantExit: 0,
      emuExpect: 0,
      wantStdout: '',
      wantStderr: '',
      src: `
program
const BASE: Int = 10 + 5
fn fib(n: Int) -> Int {
  if n <= 1 { return n }
  return fib(n - 1) + fib(n - 2)
}
fn weighted8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
  return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
}
fn main() -> Int {
  let mut total = 0
  let mut i = 0
  while i < 10 {
    i = i + 1
    if i % 2 == 0 { continue }
    if i > 7 { break }
    total = total + i
  }
  let m = match total {
    15 => 1,
    16 => BASE * 2,
    _ => -1,
  }
  let z = 0
  geis (z == 0 || (10 / z) == 1) && !(z != 0 && (10 / z) == 1)
  geis fib(10) == 55 && weighted8(1, 2, 3, 4, 5, 6, 7, 8) == 204 && m == 30
  return 0
}
`,
    },
    {
      id: 'pure_spell',
      label: 'Pure spell-dialect arithmetic & geis',
      pure: true,
      libs: [],
      wantExit: 0,
      emuExpect: 0,
      wantStdout: '',
      wantStderr: '',
      src: `
domain ward
grant rune BIAS: Int = 7
grant art scale(x: Int) -> Int {
  return x * 3 + BIAS
}
system
access ward.scale
art main() -> Int {
  bind mut acc = 0
  bind mut k = 1
  while k <= 5 {
    set acc = acc + invoke scale(k)
    set k = k + 1
  }
  // 10 + 13 + 16 + 19 + 22 = 80
  geis acc == 80
  return 0
}
`,
    },
    {
      id: 'trap_geis',
      label: 'Pure geis violation -> exit 2',
      pure: true,
      libs: [],
      wantExit: 2,
      emuExpect: 2,
      wantStdout: '',
      wantStderr: '',
      src: `program\nfn main() -> Int { geis 10 < 5; return 0 }\n`,
    },
    {
      id: 'trap_ovf_add',
      label: 'Pure Int32 add overflow -> exit 3',
      pure: true,
      libs: [],
      wantExit: 3,
      emuExpect: 3,
      wantStdout: '',
      wantStderr: '',
      src: `program\nfn main() -> Int { let x = 2147483647; return x + 1 }\n`,
    },
    {
      id: 'trap_ovf_mul',
      label: 'Pure Int32 mul overflow -> exit 3',
      pure: true,
      libs: [],
      wantExit: 3,
      emuExpect: 3,
      wantStdout: '',
      wantStderr: '',
      src: `program\nfn main() -> Int { let x = 100000; return x * 100000 }\n`,
    },
    {
      id: 'trap_div_zero',
      label: 'Pure Int32 div by zero -> exit 3',
      pure: true,
      libs: [],
      wantExit: 3,
      emuExpect: 3,
      wantStdout: '',
      wantStderr: '',
      src: `program\nfn main() -> Int { let x = 42; let y = 0; return x / y }\n`,
    },
    {
      id: 'trap_div_min',
      label: 'Pure INT_MIN / -1 overflow -> exit 3',
      pure: true,
      libs: [],
      wantExit: 3,
      emuExpect: 3,
      wantStdout: '',
      wantStderr: '',
      src: `program\nfn main() -> Int { let x = -2147483648; let y = -1; return x / y }\n`,
    },
    {
      id: 'lang_features',
      label: 'Standard struct/enum/match/strings/8-param',
      pure: false,
      libs: ['str', 'io'],
      wantExit: 0,
      wantStdout: '135:111:204\n',
      wantStderr: '',
      src: `
module geom
export const FACTOR: Int = 2 + 1
export struct Point { x: Int, y: Int }
export struct Rect { origin: Point, w: Int, h: Int }
export enum Shape { Empty, Circle(r: Int), Box(w: Int, h: Int) }
export fn score_shape(s: Shape) -> Int {
  return match s {
    Shape::Circle(r) => r * r * FACTOR,
    Box(w, h) => {
      let a = w * h
      a
    },
    Empty => 0,
    _ => -1,
  }
}
program
import geom.score_shape
fn weighted8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
  return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
}
fn main() -> Int {
  let mut total = 0
  let mut outer = 0
  while outer < 5 {
    outer = outer + 1
    let mut inner = 0
    while inner < 10 {
      inner = inner + 1
      if inner % 2 == 0 { continue }
      if inner > 6 { break }
      total = total + outer * inner
    }
  }
  let p = Point(3, 4)
  p.x = p.x + 7
  let r = Rect { origin: p, w: 5, h: 6 }
  r.origin.y = 20
  geis r.origin.x == 10 && p.y == 20
  let sc = score_shape(Shape::Circle(5)) + score_shape(Shape.Box(4, 9)) + score_shape(Shape::Empty)
  let w8 = weighted8(1, 2, 3, 4, 5, 6, 7, 8)
  let out = str_concat(str_concat(str_from_i32(total), ":"), str_concat(str_from_i32(sc), str_concat(":", str_from_i32(w8))))
  io_println(out)
  return 0
}
`,
    },
    {
      id: 'spell_features',
      label: 'Spell-syntax form/aspect/match/strings/8-param',
      pure: false,
      libs: ['str', 'io'],
      wantExit: 0,
      wantStdout: '135:111:204\n',
      wantStderr: '',
      src: `
domain geom
grant rune FACTOR: Int = 2 + 1
grant form Point { x: Int, y: Int }
grant form Rect { origin: Point, w: Int, h: Int }
grant aspect Shape { Empty, Circle(r: Int), Box(w: Int, h: Int) }
grant art score_shape(s: Shape) -> Int {
  return match s {
    Shape::Circle(r) => r * r * FACTOR,
    Box(w, h) => {
      bind a = w * h
      a
    },
    Empty => 0,
    _ => -1,
  }
}
system
access geom.score_shape
art weighted8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
  return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
}
art main() -> Int {
  bind mut total = 0
  bind mut outer = 0
  while outer < 5 {
    set outer = outer + 1
    bind mut inner = 0
    while inner < 10 {
      set inner = inner + 1
      if inner % 2 == 0 { continue }
      if inner > 6 { break }
      set total = total + outer * inner
    }
  }
  bind p = Point(3, 4)
  set p.x = p.x + 7
  bind r = Rect { origin: p, w: 5, h: 6 }
  set r.origin.y = 20
  geis r.origin.x == 10 && p.y == 20
  bind sc = invoke score_shape(Shape::Circle(5)) + invoke score_shape(Shape.Box(4, 9)) + invoke score_shape(Shape::Empty)
  bind w8 = invoke weighted8(1, 2, 3, 4, 5, 6, 7, 8)
  bind out = str_concat(str_concat(str_from_i32(total), ":"), str_concat(str_from_i32(sc), str_concat(":", str_from_i32(w8))))
  io_println(out)
  return 0
}
`,
    },
    {
      id: 'stdlib_vec_hashmap',
      label: 'Stdlib mem + Vec + Str + HashMap (Int & Str)',
      pure: false,
      libs: ['mem', 'vec', 'str', 'hashmap', 'io'],
      wantExit: 0,
      wantStdout: 'VEC_HASHMAP_OK\n',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  // Vec growth & random access
  let v = vec_new()
  let mut i = 0
  while i < 1500 {
    vec_push(v, i * 3 - 50)
    i = i + 1
  }
  geis vec_len(v) == 1500 && vec_get(v, 0) == -50 && vec_get(v, 1499) == 4447
  geis vec_pop(v) == 4447 && vec_len(v) == 1499
  vec_free(v)

  // String & Int32 boundary round-trip
  let smin = str_from_i32(-2147483648)
  let smax = str_from_i32(2147483647)
  geis str_eq(smin, "-2147483648") == 1 && str_to_i32(smin) == -2147483648
  geis str_eq(smax, "2147483647") == 1 && str_to_i32(smax) == 2147483647
  str_free(smin) str_free(smax)

  // HashMap Int->Int
  let m = map_new()
  i = 0
  while i < 500 {
    map_put(m, i * 17 - 1000, i * 5 + 1)
    i = i + 1
  }
  geis map_len(m) == 500 && map_get(m, -1000) == 1 && map_get(m, 499 * 17 - 1000) == 2496
  geis map_del(m, 100 * 17 - 1000) == 1 && map_has(m, 100 * 17 - 1000) == 0 && map_len(m) == 499
  map_free(m)

  // HashMap Str->Int
  let sm = smap_new()
  i = 0
  while i < 100 {
    let ns = str_from_i32(i)
    let ks = str_concat("key_", ns)
    smap_put(sm, ks, i + 700)
    str_free(ns) str_free(ks)
    i = i + 1
  }
  geis smap_len(sm) == 100 && smap_get(sm, "key_0") == 700 && smap_get(sm, "key_99") == 799
  geis smap_del(sm, "key_50") == 1 && smap_has(sm, "key_50") == 0 && smap_len(sm) == 99
  smap_free(sm)

  io_println("VEC_HASHMAP_OK")
  return 0
}
`,
    },
    {
      id: 'stdlib_file_io',
      label: 'OS File I/O round-trip + mkdir + args + env + clock',
      pure: false,
      libs: ['str', 'io'],
      wantExit: 0,
      wantStdout: 'S4-CROSS-IO:gamma-99\n',
      wantStderr: 'stderr-ok',
      ioRoundTrip: {
        envKey: 'RUNELLE_S4_CROSS_TOKEN',
        envVal: 'gamma-99',
        expectedFileContent: 'S4-CROSS-IO:gamma-99',
      },
      src: `
program
fn main() -> Int {
  geis io_argc() == 3
  let dir_p = io_argv(1)
  let file_p = io_argv(2)
  let tok = io_env("RUNELLE_S4_CROSS_TOKEN")
  geis tok > 0 && str_eq(tok, "gamma-99") == 1
  geis io_env("RUNELLE_S4_CROSS_MISSING_XYZ") == -1

  geis io_mkdir(dir_p) == 0
  geis io_file_exists(file_p) == 0
  let payload = str_concat("S4-CROSS-IO:", tok)
  geis io_file_write(file_p, payload) == 0
  geis io_file_exists(file_p) == 1
  let got = io_file_read(file_p)
  geis got > 0 && str_eq(got, payload) == 1

  let t0 = io_clock_ms()
  io_sleep_ms(20)
  let t1 = io_clock_ms()
  geis t1 >= t0 && (t1 - t0) >= 5

  io_eprint("stderr-ok")
  io_println(got)
  return 0
}
`,
    },
    {
      id: 'trap_uaf_heap',
      label: 'Generation-checked heap UAF after slot reuse -> exit 2',
      pure: false,
      libs: ['mem'],
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let h1 = alloc(16)
  free(h1)
  let h2 = alloc(16)
  set32(h2, 0, 12345)
  return get32(h1, 0)
}
`,
    },
  ];
}

// ============================================================================
// Object Validators (ELF64 x86-64 / ELF64 AArch64 / Win64 PE-COFF / Mach-O arm64)
// ============================================================================

function validateStage4Elf64(buf, { expectMachine, expectZeroRelocs = false } = {}) {
  assert(Buffer.isBuffer(buf) && buf.length >= 64, 'ELF64 buffer too small');
  assert.equal(buf.readUInt32LE(0), 0x464c457f, 'Bad ELF magic');
  assert.equal(buf[4], 2, 'Expected ELFCLASS64');
  assert.equal(buf[5], 1, 'Expected ELFDATA2LSB');
  assert.equal(buf[6], 1, 'Expected EV_CURRENT');
  assert.equal(buf.readUInt16LE(16), 1, 'Expected ET_REL');
  const machine = buf.readUInt16LE(18);
  if (expectMachine !== undefined) assert.equal(machine, expectMachine, `Unexpected e_machine: ${machine}`);

  const shoff = Number(buf.readBigUInt64LE(40));
  const shentsize = buf.readUInt16LE(58);
  const shnum = buf.readUInt16LE(60);
  const shstrndx = buf.readUInt16LE(62);
  assert.equal(shentsize, 64);
  assert(shnum >= 7 && shnum <= 8, `Unexpected section count: ${shnum}`);

  const shstrOff = Number(buf.readBigUInt64LE(shoff + shstrndx * 64 + 24));
  const shstrSz = Number(buf.readBigUInt64LE(shoff + shstrndx * 64 + 32));
  const readStr = (base, off) => {
    const end = buf.indexOf(0, base + off);
    assert(end >= base + off, 'Unterminated ELF string');
    return buf.toString('ascii', base + off, end);
  };

  const secs = {};
  for (let i = 0; i < shnum; i++) {
    const p = shoff + i * 64;
    const nameOff = buf.readUInt32LE(p);
    const type = buf.readUInt32LE(p + 4);
    const flags = buf.readBigUInt64LE(p + 8);
    const offset = Number(buf.readBigUInt64LE(p + 24));
    const size = Number(buf.readBigUInt64LE(p + 32));
    const link = buf.readUInt32LE(p + 40);
    const info = buf.readUInt32LE(p + 44);
    const name = i === 0 ? '' : readStr(shstrOff, nameOff);
    assert(nameOff < shstrSz || i === 0);
    secs[name] = { idx: i, name, type, flags, offset, size, link, info };
  }

  assert(secs['.text'] && secs['.text'].size > 0, 'Missing or empty .text');
  assert(secs['.rodata'], 'Missing .rodata');
  assert(secs['.symtab'] && secs['.strtab'], 'Missing .symtab/.strtab');
  assert(secs['.note.GNU-stack'], 'Missing .note.GNU-stack');
  assert.equal(secs['.note.GNU-stack'].flags, 0n, '.note.GNU-stack must be RW (flags=0)');

  const symtab = secs['.symtab'];
  const strtab = secs['.strtab'];
  assert.equal(symtab.size % 24, 0);
  const nsyms = symtab.size / 24;
  const syms = [];
  for (let i = 0; i < nsyms; i++) {
    const p = symtab.offset + i * 24;
    const nameOff = buf.readUInt32LE(p);
    const stInfo = buf[p + 4];
    const shndx = buf.readUInt16LE(p + 6);
    const val = Number(buf.readBigUInt64LE(p + 8));
    const sz = Number(buf.readBigUInt64LE(p + 16));
    const name = nameOff ? readStr(strtab.offset, nameOff) : '';
    syms.push({ idx: i, name, stInfo, shndx, val, sz });
  }
  const entrySym = syms.find(s => s.name === 'runelle_stage4_entry');
  assert(entrySym, 'Missing runelle_stage4_entry symbol');
  assert.equal(entrySym.shndx, secs['.text'].idx);
  assert.equal(entrySym.val, 0);

  let relocCount = 0;
  const relocTypes = [];
  if (secs['.rela.text']) {
    const rela = secs['.rela.text'];
    assert.equal(rela.size % 24, 0);
    relocCount = rela.size / 24;
    const allowed = machine === 183 ? new Set([275, 277, 283]) : new Set([2, 4]);
    for (let i = 0; i < relocCount; i++) {
      const p = rela.offset + i * 24;
      const rOff = Number(buf.readBigUInt64LE(p));
      const rType = buf.readUInt32LE(p + 8);
      const rSym = buf.readUInt32LE(p + 12);
      assert(rOff < secs['.text'].size, `ELF reloc offset out of range: ${rOff}`);
      assert(rSym < nsyms, `ELF reloc sym index out of range: ${rSym}`);
      assert(allowed.has(rType), `Unexpected ELF relocation type ${rType} for machine ${machine}`);
      relocTypes.push(rType);
    }
  }
  if (expectZeroRelocs) {
    assert.equal(relocCount, 0, `Expected 0 relocations for pure program, got ${relocCount}`);
    assert.equal(secs['.rela.text'], undefined, 'Pure ELF should omit .rela.text');
  }

  return {
    format: machine === 183 ? 'ELF64-AArch64' : 'ELF64-x86_64',
    machine,
    textSize: secs['.text'].size,
    rodataSize: secs['.rodata'].size,
    relocations: relocCount,
    relocTypes,
    symbols: syms.map(s => s.name).filter(Boolean),
    text: buf.subarray(secs['.text'].offset, secs['.text'].offset + secs['.text'].size),
  };
}

function validateStage4Coff(buf, { expectZeroRelocs = false, objPath = null } = {}) {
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
  assert.equal(strAt + strLen, buf.length, 'COFF string table length mismatch (trailing bytes)');

  const syms = [];
  for (let i = 0; i < nsyms; i++) {
    const p = symOff + i * 18;
    let name;
    if (buf.readUInt32LE(p) === 0) {
      const off = buf.readUInt32LE(p + 4);
      assert(off >= 4 && off < strLen, `COFF string table offset out of bounds: ${off}`);
      const end = buf.indexOf(0, strAt + off);
      assert(end > strAt + off && end < strAt + strLen, 'Unterminated COFF string');
      name = buf.toString('ascii', strAt + off, end);
    } else {
      name = buf.toString('ascii', p, p + 8).replace(/\0+$/, '');
    }
    const value = buf.readUInt32LE(p + 8);
    const secNum = buf.readInt16LE(p + 12);
    const type = buf.readUInt16LE(p + 14);
    const sclass = buf[p + 16];
    const aux = buf[p + 17];
    assert.equal(aux, 0);
    syms.push({ idx: i, name, value, secNum, type, sclass });
  }
  const entry = syms.find(s => s.name === 'runelle_stage4_entry');
  assert(entry, 'Missing COFF runelle_stage4_entry symbol');
  assert.equal(entry.secNum, 1);
  assert.equal(entry.value, 0);
  assert.equal(entry.type, 0x20);
  assert.equal(entry.sclass, 2);

  const relCnt = secs[0].relCnt;
  if (expectZeroRelocs) {
    assert.equal(relCnt, 0, `Expected 0 COFF relocations for pure program, got ${relCnt}`);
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
      if (expectZeroRelocs) {
        assert.doesNotMatch(hdr, /RELOCATION RECORDS/);
      } else if (relCnt > 0) {
        assert.match(hdr, /IMAGE_REL_AMD64_REL32/);
      }
      const disasm = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8', env: CLEAN_ENV });
      // Strict MS-ABI audit: NEVER touch non-volatile rdi, rsi, r12, r13; check shadow space & alignment!
      for (const line of disasm.split('\n')) {
        const m = line.match(/^\s*[0-9a-f]+:\s+(?:[0-9a-f]{2}\s+)+\s+(.+)$/);
        if (!m) continue;
        const ins = m[1].trim();
        assert(!/\b(?:rdi|edi|rsi|esi|r12|r12d|r13|r13d)\b/.test(ins), `Win64 clobbered non-volatile reg: ${ins}`);
      }
      assert.match(disasm, /sub\s+rsp,0x28/, 'Entry trampoline must reserve 32B shadow + alignment');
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

function validateStage4MachO(buf, { expectZeroRelocs = false } = {}) {
  assert(Buffer.isBuffer(buf) && buf.length >= 288, 'Mach-O buffer too small');
  assert.equal(buf.readUInt32LE(0), 0xfeedfacf, 'Bad MH_MAGIC_64');
  assert.equal(buf.readUInt32LE(4), 0x0100000c, 'Expected CPU_TYPE_ARM64');
  assert.equal(buf.readUInt32LE(8), 0, 'Expected CPU_SUBTYPE_ARM64_ALL');
  assert.equal(buf.readUInt32LE(12), 1, 'Expected MH_OBJECT');
  const ncmds = buf.readUInt32LE(16);
  const sizeofcmds = buf.readUInt32LE(20);
  assert.equal(ncmds, 4, `Expected 4 load commands, got ${ncmds}`);

  let off = 32;
  let textSec = null;
  let constSec = null;
  let symtabCmd = null;
  let dysymtabCmd = null;
  let buildVerCmd = null;

  for (let c = 0; c < ncmds; c++) {
    const cmd = buf.readUInt32LE(off);
    const cmdsize = buf.readUInt32LE(off + 4);
    if (cmd === 0x19) {
      const nsects = buf.readUInt32LE(off + 64);
      assert(nsects === 1 || nsects === 2, `Unexpected Mach-O nsects: ${nsects}`);
      let soff = off + 72;
      for (let s = 0; s < nsects; s++) {
        const sectname = buf.toString('ascii', soff, soff + 16).replace(/\0+$/, '');
        const segname = buf.toString('ascii', soff + 16, soff + 32).replace(/\0+$/, '');
        const addr = Number(buf.readBigUInt64LE(soff + 32));
        const size = Number(buf.readBigUInt64LE(soff + 40));
        const foff = buf.readUInt32LE(soff + 48);
        const align = buf.readUInt32LE(soff + 52);
        const reloff = buf.readUInt32LE(soff + 56);
        const nreloc = buf.readUInt32LE(soff + 60);
        const flags = buf.readUInt32LE(soff + 64);
        const sec = { sectname, segname, addr, size, foff, align, reloff, nreloc, flags };
        if (s === 0) textSec = sec;
        else constSec = sec;
        soff += 80;
      }
    } else if (cmd === 0x32) {
      buildVerCmd = { platform: buf.readUInt32LE(off + 8), minos: buf.readUInt32LE(off + 12) };
    } else if (cmd === 0x02) {
      symtabCmd = {
        symoff: buf.readUInt32LE(off + 8),
        nsyms: buf.readUInt32LE(off + 12),
        stroff: buf.readUInt32LE(off + 16),
        strsize: buf.readUInt32LE(off + 20),
      };
    } else if (cmd === 0x0b) {
      dysymtabCmd = {
        ilocal: buf.readUInt32LE(off + 8),
        nlocal: buf.readUInt32LE(off + 12),
        iextdef: buf.readUInt32LE(off + 16),
        nextdef: buf.readUInt32LE(off + 20),
        iundef: buf.readUInt32LE(off + 24),
        nundef: buf.readUInt32LE(off + 28),
      };
    }
    off += cmdsize;
  }
  assert.equal(off - 32, sizeofcmds, 'Mach-O sizeofcmds mismatch');
  assert(textSec && textSec.sectname === '__text' && textSec.segname === '__TEXT');
  assert(textSec.size > 0 && textSec.size % 4 === 0, 'Invalid Mach-O __text size');
  assert(buildVerCmd && buildVerCmd.platform === 1, 'Missing PLATFORM_MACOS LC_BUILD_VERSION');
  assert(symtabCmd && dysymtabCmd, 'Missing LC_SYMTAB or LC_DYSYMTAB');
  assert.equal(symtabCmd.stroff + symtabCmd.strsize, buf.length, 'Mach-O trailing bytes');
  assert.equal(dysymtabCmd.nlocal + dysymtabCmd.nextdef + dysymtabCmd.nundef, symtabCmd.nsyms);
  assert.equal(dysymtabCmd.nextdef, 1);

  const syms = [];
  for (let i = 0; i < symtabCmd.nsyms; i++) {
    const p = symtabCmd.symoff + i * 16;
    const strx = buf.readUInt32LE(p);
    const nType = buf[p + 4];
    const nSect = buf[p + 5];
    const nVal = Number(buf.readBigUInt64LE(p + 8));
    const end = buf.indexOf(0, symtabCmd.stroff + strx);
    assert(end > symtabCmd.stroff + strx, 'Unterminated Mach-O symbol name');
    const name = buf.toString('ascii', symtabCmd.stroff + strx, end);
    syms.push({ idx: i, name, nType, nSect, nVal });
  }

  const extdef = syms[dysymtabCmd.iextdef];
  assert.equal(extdef.name, '_runelle_stage4_entry');
  assert.equal(extdef.nType, 0x0f);
  assert.equal(extdef.nSect, 1);
  assert.equal(extdef.nVal, 0);

  for (let i = 0; i < dysymtabCmd.nlocal; i++) {
    const s = syms[dysymtabCmd.ilocal + i];
    assert.equal(s.nType, 0x0e, 'Local sym must be N_SECT');
    assert.equal(s.nSect, 2, 'Local string sym must be in __const (sect 2)');
    assert(constSec && s.nVal >= constSec.addr && s.nVal < constSec.addr + constSec.size, 'Local sym out of __const bounds');
  }
  for (let i = 0; i < dysymtabCmd.nundef; i++) {
    const s = syms[dysymtabCmd.iundef + i];
    assert.equal(s.nType, 0x01, 'Undef sym must be N_EXT');
    assert.equal(s.nSect, 0);
    assert(s.name.startsWith('_'), `Mach-O external symbol must be _-prefixed: ${s.name}`);
  }

  const relocTypes = [];
  if (expectZeroRelocs) {
    assert.equal(textSec.nreloc, 0, `Expected 0 Mach-O relocations for pure program, got ${textSec.nreloc}`);
    assert.equal(textSec.reloff, 0);
  } else if (textSec.nreloc > 0) {
    assert(textSec.reloff > 0 && textSec.reloff + textSec.nreloc * 8 <= symtabCmd.symoff);
    for (let i = 0; i < textSec.nreloc; i++) {
      const p = textSec.reloff + i * 8;
      const rAddr = buf.readInt32LE(p);
      const rWord = buf.readUInt32LE(p + 4);
      const rSym = rWord & 0x00ffffff;
      const rPcrel = (rWord >>> 24) & 1;
      const rLen = (rWord >>> 25) & 3;
      const rExt = (rWord >>> 27) & 1;
      const rType = (rWord >>> 28) & 0xf;
      assert(rAddr >= 0 && rAddr + 4 <= textSec.size && rAddr % 4 === 0, `Bad Mach-O reloc addr: ${rAddr}`);
      assert(rSym < symtabCmd.nsyms, `Bad Mach-O reloc sym: ${rSym}`);
      assert.equal(rLen, 2, 'ARM64 reloc length must be 2 (4 bytes)');
      assert.equal(rExt, 1, 'Mach-O reloc must reference symbol');
      if (rType === 2) assert.equal(rPcrel, 1, 'ARM64_RELOC_BRANCH26 must be pcrel=1');
      else if (rType === 3) assert.equal(rPcrel, 1, 'ARM64_RELOC_PAGE21 must be pcrel=1');
      else if (rType === 4) assert.equal(rPcrel, 0, 'ARM64_RELOC_PAGEOFF12 must be pcrel=0');
      else throw new Error(`Unexpected Mach-O ARM64 reloc type: ${rType}`);
      relocTypes.push(rType);
    }
  }

  return {
    format: 'Mach-O-arm64',
    textSize: textSec.size,
    constSize: constSec ? constSec.size : 0,
    relocations: textSec.nreloc,
    relocTypes,
    symbols: syms.map(s => s.name),
    text: buf.subarray(textSec.foff, textSec.foff + textSec.size),
  };
}

// ============================================================================
// Native Stage-4 Compiler Bootstrap (Linux x64, zero JS/Rust/GNU-as for Stage-4!)
// ============================================================================

function bootstrapStage4Compilers(workDir, neededTargets) {
  const cleanEnv = { ...CLEAN_ENV, TMPDIR: workDir };
  const poisonDir = path.join(workDir, 'poison');
  fs.mkdirSync(poisonDir, { recursive: true });
  for (const tool of ['node', 'rustc', 'as']) {
    fs.writeFileSync(
      path.join(poisonDir, tool),
      `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
      { mode: 0o755 }
    );
  }
  const poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: workDir };

  // Step 1: Bootstrap runellec3 seed (only step using seed.js/as)
  const seedDir = path.join(workDir, 'seed');
  fs.mkdirSync(seedDir, { recursive: true });
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(seedDir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(seedDir, 'runtime.c'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c')));
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', 'entry.o',
  ], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_PORTABLE_C, '-o', 'rt4_portable.o',
  ], { cwd: seedDir, env: cleanEnv, timeout: 15000 });

  fs.writeFileSync(path.join(seedDir, 'seed.js'), fs.readFileSync(path.join(BOOT_DIR, 'seed.js')));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const rc3Src = fs.readFileSync(path.join(X64_DIR, 'runellec.runelle'));
  fs.writeFileSync(path.join(seedDir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: seedDir, timeout: 15000 });

  const mustRun = (exe, input, env = cleanEnv, args = []) => {
    const r = runBounded(exe, args, { input, cwd: seedDir, env });
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
    return r.stdout;
  };
  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(seedDir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: seedDir, env: cleanEnv, timeout: 15000,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
    });
    execFileSync('cc', ['runtime.o', 'entry.o', `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: seedDir, env: cleanEnv, timeout: 15000,
    });
    return path.join(seedDir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(seedDir, 'seed.bin')));
  const hist = wrapLink('hist', mustRun(s0, histSrc));
  const s1 = wrapLink('s1', mustRun(hist, snapSrc));
  const s3 = wrapLink('s3', mustRun(s1, snapSrc));
  const rc1 = wrapLink('rc1', mustRun(s3, rc3Src));
  fs.writeFileSync(path.join(seedDir, 'rc2.o'), mustRun(rc1, rc3Src));
  execFileSync('cc', ['runtime.o', 'entry.o', 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: seedDir, env: cleanEnv, timeout: 15000 });
  fs.writeFileSync(path.join(seedDir, 'rc3.o'), mustRun(path.join(seedDir, 'rc2'), rc3Src));
  execFileSync('cc', ['runtime.o', 'entry.o', 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: seedDir, env: cleanEnv, timeout: 15000 });

  // Step 2: Bootstrap rc4_3 natively under poisonEnv (ZERO JS/Rust/GNU as!)
  const rc4Dir = path.join(workDir, 'rc4');
  const rt4Obj = path.join(seedDir, 'rt4_portable.o');
  execFileSync('/bin/sh', [
    path.join(STAGE4_DIR, 'stage4-build.sh'), 'bootstrap',
    '--runellec3', path.join(seedDir, 'rc3'),
    '--entry-obj', path.join(seedDir, 'entry.o'),
    '--runtime-obj', rt4Obj,
    '--out-dir', rc4Dir,
  ], { cwd: workDir, env: poisonEnv, timeout: 20000 });
  const rc4Exe = path.join(rc4Dir, 'rc4_3');

  const compilers = { 'linux-x64': rc4Exe, rt4Obj, poisonEnv, cleanEnv };

  // Step 3: Build pure-Runelle cross-compilers natively via rc4_3 under poisonEnv!
  if (neededTargets.includes('win64-coff')) {
    const src = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-win64.runelle'));
    const obj = path.join(workDir, 'rc4_win64.o');
    const exe = path.join(workDir, 'rc4_win64');
    fs.writeFileSync(obj, mustRun(rc4Exe, src, poisonEnv));
    execFileSync('cc', [rt4Obj, obj, '-Wl,-z,noexecstack', '-o', exe], { cwd: workDir, env: poisonEnv, timeout: 15000 });
    compilers['win64-coff'] = exe;
  }

  if (neededTargets.includes('arm64-macho') || neededTargets.includes('arm64-elf')) {
    const src = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-arm64.runelle'));
    const obj = path.join(workDir, 'rc4_arm64.o');
    const exe = path.join(workDir, 'rc4_arm64');
    fs.writeFileSync(obj, mustRun(rc4Exe, src, poisonEnv));
    execFileSync('cc', [rt4Obj, obj, '-Wl,-z,noexecstack', '-o', exe], { cwd: workDir, env: poisonEnv, timeout: 15000 });
    compilers['arm64-macho'] = exe;
    compilers['arm64-elf'] = exe;
  }

  return compilers;
}

function combineSource(workload) {
  const parts = [];
  for (const lib of workload.libs) {
    parts.push(fs.readFileSync(path.join(STDLIB_S4_DIR, `${lib}.runelle`), 'utf8'));
  }
  parts.push(workload.src);
  return parts.join('\n') + '\n';
}

function compileWorkloadObject(compilers, target, workload, outObjPath) {
  const combined = combineSource(workload);
  const exe = compilers[target];
  const args = target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [];
  const r = runBounded(exe, args, { input: combined, env: compilers.poisonEnv });
  assert.equal(r.status, 0, `${target}:${workload.id} compile failed (exit ${r.status}): ${r.stderr.toString()}`);
  fs.mkdirSync(path.dirname(outObjPath), { recursive: true });
  fs.writeFileSync(outObjPath, r.stdout);
  return r.stdout;
}

function validateAndOfflineCheck(target, workload, objPath, objBuf) {
  let meta;
  let mode = 'offline-structural';
  if (target === 'linux-x64') {
    meta = validateStage4Elf64(objBuf, { expectMachine: 62, expectZeroRelocs: workload.pure });
  } else if (target === 'win64-coff') {
    meta = validateStage4Coff(objBuf, { expectZeroRelocs: workload.pure, objPath });
    mode = meta.objdumpAudited ? 'offline-coff-objdump' : 'offline-coff-structural';
  } else if (target === 'arm64-macho') {
    meta = validateStage4MachO(objBuf, { expectZeroRelocs: workload.pure });
    if (workload.pure && workload.emuExpect !== undefined) {
      const emu = executeArm64(meta.text, 0, Buffer.alloc(264), 'Int');
      assert.equal(emu.ok, true, `${target}:${workload.id} arm64-decode fault`);
      assert.equal(emu.value, workload.emuExpect, `${target}:${workload.id} arm64-decode got ${emu.value}, want ${workload.emuExpect}`);
      mode = 'offline-arm64-emulator';
    }
  } else if (target === 'arm64-elf') {
    meta = validateStage4Elf64(objBuf, { expectMachine: 183, expectZeroRelocs: workload.pure });
    if (workload.pure && workload.emuExpect !== undefined) {
      const emu = executeArm64(meta.text, 0, Buffer.alloc(264), 'Int');
      assert.equal(emu.ok, true, `${target}:${workload.id} arm64-decode fault`);
      assert.equal(emu.value, workload.emuExpect, `${target}:${workload.id} arm64-decode got ${emu.value}, want ${workload.emuExpect}`);
      mode = 'offline-arm64-emulator';
    }
  } else {
    throw new Error(`Unsupported target: ${target}`);
  }
  return { meta, mode };
}

// ============================================================================
// Native Portable Runtime Compilation, Linking, and Execution (All 4 OSes!)
// ============================================================================

function compilePortableRuntimeNative(target, workDir) {
  const rtCopy = path.join(workDir, 'runtime-stage4-portable.c');
  fs.copyFileSync(RT_PORTABLE_C, rtCopy);

  if (target === 'win64-coff') {
    const res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return { rtObj: path.join(workDir, 'runtime-stage4-portable.obj'), compiler: 'cl.exe' };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtObj = path.join(workDir, 'runtime-stage4-portable.o');
  const res = spawnSync(cc, [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', rtCopy, '-o', rtObj,
  ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (res.error || res.status !== 0) {
    throw new Error(`${cc} runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  return { rtObj, compiler: cc };
}

function linkStage4Native(target, workDir, rtObj, objPath, exeBase) {
  if (target === 'win64-coff') {
    const exeName = `${exeBase}.exe`;
    const res = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, rtObj, objPath, 'ws2_32.lib', 'kernel32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [rtObj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [rtObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
    cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`cc link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  if (hasCommand('readelf')) {
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  }
  return exePath;
}

function executeAndAssertWorkload(exePath, spec, workDir) {
  const args = [];
  const env = { ...process.env };
  let checkFilePath = null;

  if (spec.ioRoundTrip) {
    const ioBase = fs.mkdtempSync(path.join(workDir, `io-${spec.id}-`));
    const subDir = path.join(ioBase, 'sub');
    checkFilePath = path.join(subDir, 'roundtrip.txt');
    args.push(subDir, checkFilePath);
    env[spec.ioRoundTrip.envKey] = spec.ioRoundTrip.envVal;
  }

  const r = runBounded(exePath, args, { cwd: workDir, env });
  assert.equal(
    r.status,
    spec.wantExit,
    `${spec.id}: expected exit ${spec.wantExit}, got ${r.status} (stderr=${r.stderr.toString()})`
  );
  if (spec.wantStdout !== undefined) {
    assert.equal(r.stdout.toString('utf8'), spec.wantStdout, `${spec.id}: stdout mismatch`);
  }
  if (spec.wantStderr !== undefined) {
    assert.equal(r.stderr.toString('utf8'), spec.wantStderr, `${spec.id}: stderr mismatch`);
  }
  if (checkFilePath) {
    assert.equal(
      fs.readFileSync(checkFilePath, 'utf8'),
      spec.ioRoundTrip.expectedFileContent,
      `${spec.id}: file round-trip content mismatch`
    );
  }
}

// ============================================================================
// Top-Level Workflows: Emit Bundle / Verify Bundle / Single-Target Run
// ============================================================================

function runEmitBundle(bundleDir, selectedTarget) {
  const startAll = Date.now();
  const targets = selectedTarget ? [selectedTarget] : [...VALID_TARGETS];
  const workloads = buildStage4Workloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-emit-'));

  try {
    fs.mkdirSync(bundleDir, { recursive: true });
    const compilers = bootstrapStage4Compilers(tmp, targets);
    const targetEntries = {};

    for (const tgt of targets) {
      const ext = objectExtFor(tgt);
      const items = [];
      for (const w of workloads) {
        const relObj = path.posix.join(tgt, `${w.id}${ext}`);
        const absObj = path.join(bundleDir, relObj);
        const buf = compileWorkloadObject(compilers, tgt, w, absObj);
        const { meta, mode } = validateAndOfflineCheck(tgt, w, absObj, buf);
        items.push({
          id: w.id,
          label: w.label,
          pure: w.pure,
          objectPath: relObj,
          objectBytes: buf.length,
          textBytes: meta.textSize,
          relocations: meta.relocations,
          sha256: sha256(buf),
          wantExit: w.wantExit,
          wantStdout: w.wantStdout,
          wantStderr: w.wantStderr,
          ioRoundTrip: w.ioRoundTrip || null,
          offlineMode: mode,
        });
      }
      targetEntries[tgt] = items;
    }

    const manifest = {
      schema: 'runelle.stage4-cross-bundle.v1',
      timestamp: new Date().toISOString(),
      hostPlatform: process.platform,
      hostArch: process.arch,
      targets,
      workloadsPerTarget: workloads.length,
      entries: targetEntries,
    };
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    return {
      schema: 'runelle.stage4-cross-verify.v1',
      mode: 'emit-bundle',
      bundleDir,
      targets,
      workloadsPerTarget: workloads.length,
      totalObjects: targets.length * workloads.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      entries: targetEntries,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runVerifyBundle(bundleDir, target, compileOnly) {
  const startAll = Date.now();
  const manifestPath = path.join(bundleDir, 'manifest.json');
  assert(fs.existsSync(manifestPath), `Missing bundle manifest: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4-cross-bundle.v1');
  const items = manifest.entries[target];
  assert(Array.isArray(items) && items.length > 0, `Bundle has no objects for target '${target}'`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4-verify-${target}-`));
  try {
    let runtime = null;
    if (!compileOnly) {
      runtime = compilePortableRuntimeNative(target, workDir);
    }

    const results = [];
    for (const item of items) {
      const t0 = Date.now();
      const absObj = path.join(bundleDir, item.objectPath);
      assert(fs.existsSync(absObj), `Missing bundled object: ${absObj}`);
      const buf = fs.readFileSync(absObj);
      assert.equal(sha256(buf), item.sha256, `SHA-256 mismatch for ${item.objectPath}`);

      const { meta, mode } = validateAndOfflineCheck(target, {
        ...item,
        emuExpect: item.pure ? item.wantExit : undefined,
      }, absObj, buf);

      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkStage4Native(target, workDir, runtime.rtObj, absObj, `s4_${item.id}`);
        executeAndAssertWorkload(exePath, item, workDir);
        execMode = 'native-hardware';
      }

      results.push({
        id: item.id,
        label: item.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        wantExit: item.wantExit,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-cross-verify.v1',
      mode: 'verify-bundle',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function runDirectTarget(target, compileOnly) {
  const startAll = Date.now();
  const workloads = buildStage4Workloads();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4-cross-${target}-`));

  try {
    const compilers = bootstrapStage4Compilers(workDir, [target]);
    let runtime = null;
    if (!compileOnly) {
      runtime = compilePortableRuntimeNative(target, workDir);
    }

    const ext = objectExtFor(target);
    const results = [];
    for (const w of workloads) {
      const t0 = Date.now();
      const objPath = path.join(workDir, `${w.id}${ext}`);
      const buf = compileWorkloadObject(compilers, target, w, objPath);
      const { meta, mode } = validateAndOfflineCheck(target, w, objPath, buf);

      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkStage4Native(target, workDir, runtime.rtObj, objPath, `s4_${w.id}`);
        executeAndAssertWorkload(exePath, w, workDir);
        execMode = 'native-hardware';
      }

      results.push({
        id: w.id,
        label: w.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        wantExit: w.wantExit,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-cross-verify.v1',
      mode: 'direct',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
  } else if (opts.verifyBundle) {
    report = runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly);
  } else {
    report = runDirectTarget(opts.target, opts.compileOnly);
  }

  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
  }

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.mode === 'emit-bundle') {
    for (const tgt of report.targets) {
      const items = report.entries[tgt];
      const pureCount = items.filter(x => x.pure && x.relocations === 0).length;
      console.log(
        `[EMIT PASS] ${tgt.padEnd(12)} | objects=${items.length} | pureZeroReloc=${pureCount} | ` +
        `totalBytes=${items.reduce((a, b) => a + b.objectBytes, 0)}`
      );
    }
    console.log(
      `\nSTAGE4-BUNDLE EMITTED: dir=${report.bundleDir} targets=${report.targets.join(',')} ` +
      `objects=${report.totalObjects} duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  } else {
    for (const w of report.workloads) {
      console.log(
        `[PASS] ${w.id.padEnd(19)} | ${w.format.padEnd(13)} | ` +
        `obj=${String(w.objectBytes).padStart(6)}B | .text=${String(w.textBytes).padStart(5)}B | ` +
        `relocs=${String(w.relocations).padStart(3)} | exit=${w.wantExit} | mode=${w.executionMode}`
      );
    }
    console.log(
      `\nSTAGE4-CROSS-VERIFY PASS: target=${report.target} host=${report.hostPlatform}/${report.hostArch} ` +
      `nativeExecuted=${report.nativeExecuted} workloads=${report.totalWorkloads}/${report.totalWorkloads} ` +
      `duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error('STAGE4-CROSS-VERIFY FAIL:', err?.message || String(err));
    process.exitCode = 1;
  }
}

module.exports = {
  VALID_TARGETS,
  detectHostTarget,
  objectExtFor,
  parseArgs,
  buildStage4Workloads,
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
  runEmitBundle,
  runVerifyBundle,
  runDirectTarget,
};
