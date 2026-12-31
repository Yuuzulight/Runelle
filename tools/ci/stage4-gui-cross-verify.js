#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 2D GUI & PCM Audio Runtime
//   - runtime-stage4-gui.c      (Linux dlopen X11/ALSA, Win32 GDI/winmm, macOS headless/CoreAudio hook)
//   - runtime-stage4-portable.c (portable C11 base runtime across all 4 OSes)
//   - stdlib/stage4/gui.runelle (ergonomic wrappers over all 21 primitives)
//
// Targets:
//   - linux-x64   : ELF64 x86-64 (rc4_3)
//   - win64-coff  : Windows x64 PE/COFF .obj (rc4_win64)
//   - arm64-macho : macOS Apple Silicon Mach-O .o (rc4_arm64 --format macho)
//   - arm64-elf   : Linux ARM64 ELF64 AArch64 .o (rc4_arm64 --format elf)
//
// Modes:
//   1. Native Linux x64 end-to-end (gcc + clang + readelf + nm + runtime tests):
//        node tools/ci/stage4-gui-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI verification:
//        node tools/ci/stage4-gui-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object bundle on Linux x64 (for CI artifact upload):
//        node tools/ci/stage4-gui-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-gui-cross-verify.js --verify-bundle <dir> [--target <t>]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  VALID_TARGETS,
  detectHostTarget,
  objectExtFor,
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require('./stage4-cross-verify');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_GUI_C = path.join(STAGE4_DIR, 'runtime-stage4-gui.c');
const VALID_TARGET_SET = new Set(VALID_TARGETS);

const EXPECTED_EXPORTS = [
  'r4_audio_close',
  'r4_audio_flush_wav',
  'r4_audio_open',
  'r4_audio_push_buf',
  'r4_audio_push_i16',
  'r4_audio_sample_count',
  'r4_gui_clear',
  'r4_gui_close',
  'r4_gui_copy_bgra',
  'r4_gui_draw_line',
  'r4_gui_event_key',
  'r4_gui_event_type',
  'r4_gui_event_x',
  'r4_gui_event_y',
  'r4_gui_fill_rect',
  'r4_gui_frame_hash',
  'r4_gui_get_pixel',
  'r4_gui_open',
  'r4_gui_poll_event',
  'r4_gui_present',
  'r4_gui_save_ppm',
  'r4_gui_set_flags',
  'r4_gui_set_pixel',
];

const ALLOWED_R4_IMPORTS = new Set(['r4_len', 'r4_get8', 'r4_set8', 'r4_get32']);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=20', '--', exe, ...args,
    ], {
      cwd,
      env,
      input,
      maxBuffer: 32 << 20,
      timeout: 30000,
    });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 30000,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

function fnv1aU32(h, v) {
  let x = h >>> 0;
  const u = v >>> 0;
  for (let i = 0; i < 4; i++) {
    x ^= (u >>> (i * 8)) & 0xff;
    x = Math.imul(x, 16777619) >>> 0;
  }
  return x >>> 0;
}

// Compute expected FNV-1a 32-bit frame hash directly from a saved P6 PPM + alpha=255.
function hashFromPpm(ppmBuf, expectedW, expectedH) {
  const marker = Buffer.from('\n255\n', 'ascii');
  const pos = ppmBuf.indexOf(marker);
  assert.ok(pos > 0, 'PPM missing 255 header terminator');
  const hdr = ppmBuf.subarray(0, pos).toString('ascii');
  assert.equal(hdr, `P6\n${expectedW} ${expectedH}`, `unexpected PPM header: ${JSON.stringify(hdr)}`);
  const rgb = ppmBuf.subarray(pos + marker.length);
  assert.equal(rgb.length, expectedW * expectedH * 3, 'PPM RGB payload length mismatch');
  let h = 2166136261 >>> 0;
  h = fnv1aU32(h, expectedW);
  h = fnv1aU32(h, expectedH);
  for (let i = 0; i < expectedW * expectedH; i++) {
    const r = rgb[i * 3 + 0];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const rgba = ((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0;
    h = fnv1aU32(h, rgba);
  }
  return (h | 0);
}

function validateWavBuffer(wavBuf, expectedRate, expectedChannels, expectedSamples) {
  assert.equal(wavBuf.length, 44 + expectedSamples * 2, 'WAV byte length mismatch');
  assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF', 'WAV missing RIFF');
  assert.equal(wavBuf.readUInt32LE(4), wavBuf.length - 8, 'WAV RIFF chunk size mismatch');
  assert.equal(wavBuf.subarray(8, 16).toString('ascii'), 'WAVEfmt ', 'WAV missing WAVEfmt ');
  assert.equal(wavBuf.readUInt32LE(16), 16, 'WAV fmt size must be 16');
  assert.equal(wavBuf.readUInt16LE(20), 1, 'WAV format must be PCM (1)');
  assert.equal(wavBuf.readUInt16LE(22), expectedChannels, 'WAV channel count mismatch');
  assert.equal(wavBuf.readUInt32LE(24), expectedRate, 'WAV sample rate mismatch');
  assert.equal(wavBuf.readUInt32LE(28), expectedRate * expectedChannels * 2, 'WAV byte rate mismatch');
  assert.equal(wavBuf.readUInt16LE(32), expectedChannels * 2, 'WAV block align mismatch');
  assert.equal(wavBuf.readUInt16LE(34), 16, 'WAV bits per sample must be 16');
  assert.equal(wavBuf.subarray(36, 40).toString('ascii'), 'data', 'WAV missing data chunk');
  assert.equal(wavBuf.readUInt32LE(40), expectedSamples * 2, 'WAV data size mismatch');
  let nonZero = 0;
  let maxAbs = 0;
  for (let i = 0; i < expectedSamples; i++) {
    const s = wavBuf.readInt16LE(44 + i * 2);
    if (s !== 0) nonZero++;
    if (Math.abs(s) > maxAbs) maxAbs = Math.abs(s);
  }
  assert.ok(nonZero > Math.floor(expectedSamples / 4), `WAV appears silent (nonZero=${nonZero}/${expectedSamples})`);
  assert.ok(maxAbs >= 1000 && maxAbs <= 32768, `WAV amplitude unexpected: maxAbs=${maxAbs}`);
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
        'Usage: node tools/ci/stage4-gui-cross-verify.js ' +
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

function buildGuiWorkloads() {
  return [
    {
      id: 'gui_audio_render',
      label: '320x240 headless 2D render, line clipping, pixel readback, exact hash, PPM & WAV output',
      libs: ['gui', 'mem', 'io', 'str'],
      mode: 'render',
      wantExit: 0,
      wantStdoutPrefix: 'GUI_HASH=',
      src: `
program
fn main() -> Int {
  let win = gui_open(320, 240, "Runelle Stage-4 GUI", GUI_FLAG_HEADLESS)
  geis win > 0
  let bg = gui_rgb(16, 24, 48)
  gui_clear(win, bg)
  geis gui_get_pixel(win, 0, 0) == bg

  // Checker band, filled rect, outline rect, circles, diagonal lines, extreme clip line
  gui_draw_checker(win, 96, 64, 16, gui_rgb(40, 60, 120), gui_rgb(20, 32, 64))
  gui_fill_rect(win, 110, 40, 140, 90, gui_rgb(220, 80, 60))
  gui_draw_rect(win, 108, 38, 144, 94, gui_rgb(255, 255, 255))
  gui_fill_circle(win, 220, 175, 42, gui_rgb(40, 200, 140))
  gui_draw_circle(win, 220, 175, 48, gui_rgb(255, 220, 90))
  gui_draw_line(win, 0, 239, 319, 0, gui_rgb(255, 255, 255))
  gui_draw_line(win, -1000000, -1000000, 1000000, 1000000, gui_rgb(120, 180, 255))
  gui_set_pixel(win, 319, 239, gui_rgb(250, 10, 125))
  geis gui_get_pixel(win, 319, 239) == gui_rgb(250, 10, 125)
  geis gui_get_pixel(win, 150, 80) == gui_rgb(220, 80, 60)

  geis gui_present(win) == 0
  geis gui_poll_event(win) == GUI_EVENT_NONE
  geis gui_event_type(win) == GUI_EVENT_NONE
  geis gui_event_key(win) == 0
  geis gui_event_x(win) == 0
  geis gui_event_y(win) == 0

  let hval = gui_frame_hash(win)
  geis gui_save_ppm(win, "frame.ppm") == 0
  geis gui_close(win) == 0

  // Audio stream: mono 44100 Hz, 400 tone + 4 push_i16 + 8 push_buf + 8 silence = 420 samples
  let aud = audio_open(44100, 1, AUDIO_FLAG_HEADLESS)
  geis aud > 0
  geis audio_push_tone(aud, 440, 16000, 44100, 400) == 400
  audio_push_i16(aud, 1234)
  audio_push_i16(aud, -1234)
  audio_push_i16(aud, 40000)
  audio_push_i16(aud, -40000)
  let buf = alloc(32)
  set32(buf, 0, 500)
  set32(buf, 1, -500)
  set32(buf, 2, 1500)
  set32(buf, 3, -1500)
  set32(buf, 4, 2500)
  set32(buf, 5, -2500)
  set32(buf, 6, 3500)
  set32(buf, 7, -3500)
  geis audio_push_buf(aud, buf, 8) == 8
  free(buf)
  geis audio_push_silence(aud, 8) == 8
  geis audio_sample_count(aud) == 420
  geis audio_flush_wav(aud, "tone.wav") == 0
  geis audio_close(aud) == 0

  // Stereo stream sanity check
  let st = audio_open(22050, 2, AUDIO_FLAG_HEADLESS)
  geis st > 0
  geis audio_push_square(st, 220, 10000, 22050, 64) == 64
  geis audio_sample_count(st) == 64
  geis audio_flush_wav(st, "stereo.wav") == 0
  geis audio_close(st) == 0

  io_print("GUI_HASH=")
  let hs = str_from_i32(hval)
  io_println(hs)
  str_free(hs)
  return 0
}
`,
    },
    {
      id: 'trap_win_uaf',
      label: 'Window handle use-after-close traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let w = gui_open(16, 16, "uaf", GUI_FLAG_HEADLESS)
  gui_close(w)
  gui_clear(w, 0)
  return 0
}
`,
    },
    {
      id: 'trap_win_double_close',
      label: 'Window double-close traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let w = gui_open(16, 16, "dc", GUI_FLAG_HEADLESS)
  gui_close(w)
  gui_close(w)
  return 0
}
`,
    },
    {
      id: 'trap_win_wrong_kind',
      label: 'Passing audio handle to gui_clear traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = audio_open(44100, 1, AUDIO_FLAG_HEADLESS)
  gui_clear(a, 0)
  return 0
}
`,
    },
    {
      id: 'trap_audio_wrong_kind',
      label: 'Passing window handle to audio_sample_count traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let w = gui_open(16, 16, "wk", GUI_FLAG_HEADLESS)
  audio_sample_count(w)
  return 0
}
`,
    },
    {
      id: 'trap_audio_uaf',
      label: 'Audio handle use-after-close traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = audio_open(44100, 1, AUDIO_FLAG_HEADLESS)
  audio_close(a)
  audio_push_i16(a, 10)
  return 0
}
`,
    },
    {
      id: 'trap_audio_double_close',
      label: 'Audio double-close traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = audio_open(44100, 1, AUDIO_FLAG_HEADLESS)
  audio_close(a)
  audio_close(a)
  return 0
}
`,
    },
    {
      id: 'trap_pixel_oob',
      label: 'Out-of-bounds pixel write traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let w = gui_open(32, 32, "oob", GUI_FLAG_HEADLESS)
  gui_set_pixel(w, 32, 0, gui_rgb(255, 0, 0))
  return 0
}
`,
    },
    {
      id: 'trap_invalid_dims',
      label: 'Invalid window dimensions trap exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  return r4_gui_open(0, 240, "bad", 1)
}
`,
    },
    {
      id: 'trap_invalid_audio',
      label: 'Invalid audio channel count traps exit 2',
      libs: ['gui'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  return r4_audio_open(44100, 3, 1)
}
`,
    },
    {
      id: 'trap_audio_buf_oob',
      label: 'audio_push_buf count past buffer length traps exit 2',
      libs: ['gui', 'mem'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = audio_open(44100, 1, AUDIO_FLAG_HEADLESS)
  let buf = alloc(8)
  audio_push_buf(a, buf, 3)
  return 0
}
`,
    },
  ];
}

function combineWorkloadSource(spec) {
  const parts = [];
  for (const libName of spec.libs) {
    parts.push(fs.readFileSync(path.join(STDLIB_S4_DIR, `${libName}.runelle`), 'utf8'));
  }
  parts.push(spec.src);
  return `${parts.join('\n\n')}\n`;
}

function compilerForTarget(target, workDir) {
  const cacheDir = path.join(workDir, 'compilers');
  fs.mkdirSync(cacheDir, { recursive: true });
  const compilers = bootstrapStage4Compilers(cacheDir, [target]);
  return {
    exe: compilers[target],
    args: target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [],
  };
}

function validateObject(target, objBytes, label, objPath) {
  if (target === 'linux-x64') {
    validateStage4Elf64(objBytes, { expectMachine: 62, expectZeroRelocs: false });
  } else if (target === 'win64-coff') {
    validateStage4Coff(objBytes, { expectZeroRelocs: false, objPath });
  } else if (target === 'arm64-macho') {
    validateStage4MachO(objBytes, { expectZeroRelocs: false });
  } else if (target === 'arm64-elf') {
    assert.ok(objBytes.length > 64, `${label}: ARM64 ELF too small`);
    assert.equal(objBytes.readUInt32BE(0), 0x7f454c46, `${label}: bad ELF magic`);
    assert.equal(objBytes.readUInt16LE(18), 183, `${label}: expected EM_AARCH64 (183)`);
  }
}

function verifyGuiRuntimeSymbols(objPath) {
  if (!hasCommand('nm')) return;
  const defOut = execFileSync('nm', ['--defined-only', '-g', objPath], { encoding: 'utf8', timeout: 15000 });
  const exported = defOut
    .split('\n')
    .map(l => l.trim().split(/\s+/))
    .filter(p => p.length >= 3 && (p[1] === 'T' || p[1] === 'D' || p[1] === 'B' || p[1] === 'R'))
    .map(p => p[2].replace(/^_/, ''))
    .sort();
  assert.deepEqual(exported, EXPECTED_EXPORTS, `GUI runtime exported symbols mismatch: ${exported.join(', ')}`);

  const undefOut = execFileSync('nm', ['-u', objPath], { encoding: 'utf8', timeout: 15000 });
  const r4Imports = undefOut
    .split('\n')
    .map(l => l.trim().split(/\s+/).pop() || '')
    .map(s => s.replace(/^_/, ''))
    .filter(s => s.startsWith('r4_') || s.startsWith('runelle_'));
  for (const sym of r4Imports) {
    assert.ok(ALLOWED_R4_IMPORTS.has(sym), `disallowed runtime import from runtime-stage4(-portable).o: ${sym}`);
  }
}

function compileRuntimesNative(target, workDir) {
  const rtPortCopy = path.join(workDir, 'runtime-stage4-portable.c');
  const rtGuiCopy = path.join(workDir, 'runtime-stage4-gui.c');
  fs.copyFileSync(RT_PORTABLE_C, rtPortCopy);
  fs.copyFileSync(RT_GUI_C, rtGuiCopy);

  if (target === 'win64-coff') {
    let res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC portable runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', 'runtime-stage4-gui.c', '/Foruntime-stage4-gui.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC GUI runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return {
      rtPortObj: path.join(workDir, 'runtime-stage4-portable.obj'),
      rtGuiObj: path.join(workDir, 'runtime-stage4-gui.obj'),
      compiler: 'cl.exe',
      extraCompilersChecked: [],
    };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtPortObj = path.join(workDir, 'runtime-stage4-portable.o');
  const rtGuiObj = path.join(workDir, 'runtime-stage4-gui.o');
  for (const [src, obj, strict] of [[rtPortCopy, rtPortObj, false], [rtGuiCopy, rtGuiObj, true]]) {
    const flags = strict
      ? ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wshadow', '-Wconversion', '-Wsign-conversion', '-Wstrict-prototypes', '-Wpedantic']
      : ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror'];
    const res = spawnSync(cc, [...flags, '-c', src, '-o', obj], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`${cc} compile failed for ${path.basename(src)}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
  }
  verifyGuiRuntimeSymbols(rtGuiObj);

  const extraCompilersChecked = [];
  if (target === 'linux-x64' || target === 'arm64-elf') {
    for (const altCc of ['gcc', 'clang']) {
      if (!hasCommand(altCc)) continue;
      const altObj = path.join(workDir, `runtime-stage4-gui.${altCc}.o`);
      const res = spawnSync(altCc, [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wshadow',
        '-Wconversion', '-Wsign-conversion', '-Wstrict-prototypes', '-Wpedantic',
        '-c', rtGuiCopy, '-o', altObj,
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (res.error || res.status !== 0) {
        throw new Error(`${altCc} strict C11 compile failed for runtime-stage4-gui.c: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
      }
      verifyGuiRuntimeSymbols(altObj);
      extraCompilersChecked.push(altCc);
    }
  }

  return { rtPortObj, rtGuiObj, compiler: cc, extraCompilersChecked };
}

function assertLinuxElfHygiene(exePath, exeBase) {
  if (!hasCommand('readelf')) return;
  const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
  assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `${exeBase}: expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
}

function linkNative(target, workDir, runtime, objPath, exeBase) {
  if (target === 'win64-coff') {
    const exeName = `${exeBase}.exe`;
    const res = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, runtime.rtPortObj, runtime.rtGuiObj, objPath,
      'ws2_32.lib', 'user32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [runtime.rtPortObj, runtime.rtGuiObj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [runtime.rtPortObj, runtime.rtGuiObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
    cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`cc link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  if (target === 'linux-x64') {
    assertLinuxElfHygiene(exePath, exeBase);
  } else if (hasCommand('readelf')) {
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  }
  return exePath;
}

function runWorkloadsNative(target, workDir, objEntries) {
  const runtime = compileRuntimesNative(target, workDir);
  const results = [];
  let frameHash = null;

  for (const entry of objEntries) {
    const spec = entry.spec;
    const exePath = linkNative(target, workDir, runtime, entry.objPath, spec.id);
    const runDir = path.join(workDir, `run-${spec.id}`);
    fs.mkdirSync(runDir, { recursive: true });
    const env = { ...process.env, RUNELLE_HEADLESS: '1', LC_ALL: 'C' };
    const r = runBounded(exePath, [], { cwd: runDir, env });
    assert.equal(
      r.status, spec.wantExit,
      `${spec.id}: exit=${r.status}, want ${spec.wantExit}; stdout=${r.stdout.toString()} stderr=${r.stderr.toString()}`
    );

    if (spec.mode === 'render') {
      const stdout = r.stdout.toString('utf8');
      const m = /^GUI_HASH=(-?\d+)\n$/.exec(stdout);
      assert.ok(m, `${spec.id}: unexpected stdout: ${JSON.stringify(stdout)}`);
      const gotHash = Number(m[1]);
      const ppmBuf = fs.readFileSync(path.join(runDir, 'frame.ppm'));
      const refHash = hashFromPpm(ppmBuf, 320, 240);
      assert.equal(gotHash, refHash, `${spec.id}: frame hash mismatch got=${gotHash} ref=${refHash}`);
      validateWavBuffer(fs.readFileSync(path.join(runDir, 'tone.wav')), 44100, 1, 420);
      validateWavBuffer(fs.readFileSync(path.join(runDir, 'stereo.wav')), 22050, 2, 64);
      frameHash = gotHash;
    }

    results.push({ id: spec.id, status: 'PASS', exitCode: r.status });
  }

  return {
    compiler: runtime.compiler,
    extraCompilersChecked: runtime.extraCompilersChecked,
    frameHash,
    workloads: results,
  };
}

function runEmitBundle(emitDir, requestedTarget) {
  const targets = requestedTarget ? [requestedTarget] : VALID_TARGETS.slice();
  const workloads = buildGuiWorkloads();
  fs.mkdirSync(emitDir, { recursive: true });
  fs.copyFileSync(RT_PORTABLE_C, path.join(emitDir, 'runtime-stage4-portable.c'));
  fs.copyFileSync(RT_GUI_C, path.join(emitDir, 'runtime-stage4-gui.c'));
  fs.copyFileSync(path.join(STDLIB_S4_DIR, 'gui.runelle'), path.join(emitDir, 'gui.runelle'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-gui-emit-'));
  try {
    const manifest = {
      schema: 'runelle.stage4.gui.bundle.v1',
      createdAt: new Date().toISOString(),
      runtimePortableSha256: sha256(fs.readFileSync(RT_PORTABLE_C)),
      runtimeGuiSha256: sha256(fs.readFileSync(RT_GUI_C)),
      stdlibGuiSha256: sha256(fs.readFileSync(path.join(STDLIB_S4_DIR, 'gui.runelle'))),
      expectedExports: EXPECTED_EXPORTS,
      targets: {},
    };

    const cacheDir = path.join(tmp, 'compilers');
    fs.mkdirSync(cacheDir, { recursive: true });
    const compilers = bootstrapStage4Compilers(cacheDir, targets);

    for (const target of targets) {
      const comp = {
        exe: compilers[target],
        args: target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [],
      };
      const tDir = path.join(emitDir, target);
      fs.mkdirSync(tDir, { recursive: true });
      const ext = objectExtFor(target);
      const items = [];
      for (const spec of workloads) {
        const src = combineWorkloadSource(spec);
        const r = runBounded(comp.exe, comp.args, { input: src });
        assert.equal(r.status, 0, `${target}/${spec.id}: compile failed (${r.status}): ${r.stderr.toString()}`);
        const objName = `${spec.id}${ext}`;
        const objPath = path.join(tDir, objName);
        fs.writeFileSync(objPath, r.stdout);
        validateObject(target, r.stdout, `${target}/${spec.id}`, objPath);
        items.push({ id: spec.id, file: objName, bytes: r.stdout.length, sha256: sha256(r.stdout) });
      }
      manifest.targets[target] = items;
    }

    const mPath = path.join(emitDir, 'manifest.json');
    fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2) + '\n');
    return { mode: 'emit-bundle', emitDir, targets, workloadCount: workloads.length, manifestPath: mPath };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runVerifyBundle(bundleDir, target, compileOnly) {
  const mPath = path.join(bundleDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4.gui.bundle.v1', 'unexpected bundle schema');
  assert.ok(manifest.targets && manifest.targets[target], `bundle missing target ${target}`);
  assert.equal(sha256(fs.readFileSync(path.join(bundleDir, 'runtime-stage4-portable.c'))), manifest.runtimePortableSha256);
  assert.equal(sha256(fs.readFileSync(path.join(bundleDir, 'runtime-stage4-gui.c'))), manifest.runtimeGuiSha256);
  assert.equal(sha256(fs.readFileSync(path.join(bundleDir, 'gui.runelle'))), manifest.stdlibGuiSha256);

  const byId = new Map(buildGuiWorkloads().map(w => [w.id, w]));
  const objEntries = [];
  for (const item of manifest.targets[target]) {
    const objPath = path.join(bundleDir, target, item.file);
    const buf = fs.readFileSync(objPath);
    assert.equal(sha256(buf), item.sha256, `${target}/${item.file}: sha256 mismatch`);
    validateObject(target, buf, `${target}/${item.id}`, objPath);
    const spec = byId.get(item.id);
    assert.ok(spec, `unknown workload id in manifest: ${item.id}`);
    objEntries.push({ spec, objPath });
  }

  if (compileOnly) {
    return { mode: 'verify-bundle-compile-only', target, checked: objEntries.length };
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `r4-gui-verify-${target}-`));
  try {
    const runRes = runWorkloadsNative(target, tmp, objEntries);
    return { mode: 'verify-bundle', target, ...runRes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runDirectTarget(target, compileOnly) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `r4-gui-${target}-`));
  try {
    const comp = compilerForTarget(target, tmp);
    const workloads = buildGuiWorkloads();
    const ext = objectExtFor(target);
    const objDir = path.join(tmp, 'objs');
    fs.mkdirSync(objDir, { recursive: true });
    const objEntries = [];
    for (const spec of workloads) {
      const src = combineWorkloadSource(spec);
      const r = runBounded(comp.exe, comp.args, { input: src });
      assert.equal(r.status, 0, `${target}/${spec.id}: compile failed (${r.status}): ${r.stderr.toString()}`);
      const objPath = path.join(objDir, `${spec.id}${ext}`);
      fs.writeFileSync(objPath, r.stdout);
      validateObject(target, r.stdout, `${target}/${spec.id}`, objPath);
      objEntries.push({ spec, objPath });
    }
    if (compileOnly) {
      return { mode: 'compile-only', target, checked: objEntries.length, workloads: workloads.map(w => ({ id: w.id, status: 'COMPILED' })) };
    }
    const runRes = runWorkloadsNative(target, tmp, objEntries);
    return { mode: 'native', target, ...runRes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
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
  } else {
    const count = report.workloads ? report.workloads.length : (report.checked ?? report.workloadCount);
    const extra = report.extraCompilersChecked ? ` strictCc=${report.extraCompilersChecked.join(',')}` : '';
    const hashInfo = report.frameHash != null ? ` frameHash=${report.frameHash}` : '';
    console.log(`STAGE4-GUI-CROSS-VERIFY PASS: mode=${report.mode} target=${report.target || 'all'} count=${count}${extra}${hashInfo}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('STAGE4-GUI-CROSS-VERIFY FAIL:', err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  }
}

module.exports = {
  EXPECTED_EXPORTS,
  ALLOWED_R4_IMPORTS,
  hashFromPpm,
  validateWavBuffer,
  buildGuiWorkloads,
  runEmitBundle,
  runVerifyBundle,
  runDirectTarget,
};
