#!/usr/bin/env node
'use strict';

// Standalone native build & run CLI for the module-bytes profile.
// Does NOT modify pinned cli.js.
//
// Usage:
//   node tools/runelle-native.js build <entry.runelle> [--lib <lib.runelle>...] [--opt base|v1|v2|v3] [--target linux-x64|win64-coff|arm64-macho|arm64-elf|wasm] [--extended] [--debug|-g] -o <out>
//   node tools/runelle-native.js run <entry.runelle> [--lib <lib.runelle>...] [--input-hex <hex>|--input-text <text>] [--fuel 10000] [--opt base|v1|v2|v3] [--extended] [--debug|-g]
//   node tools/runelle-native.js simd-build -o <out.o>

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mb = require('../compiler/experimental/module-bytes');

const VALID_TARGETS = new Set(['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf', 'wasm']);
const VALID_OPTS = new Set(['base', 'v1', 'v2', 'v3']);

const FAULT_EXIT_CODES = {
  Overflow: 2,
  Division: 3,
  Limit: 4,
  Bounds: 5,
};

const STANDALONE_DRIVER_C = `
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>

typedef struct { int64_t result; uint64_t remaining; } observation;
extern observation runelle_bytes(uint32_t fuel, const uint8_t *frame);

static int hex_nibble(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static int parse_hex(const char *s, uint8_t *out, size_t max_len, int32_t *out_len) {
  size_t len = 0;
  size_t i = 0;
  while (s[i] != '\\0') {
    while (s[i] == ' ' || s[i] == '\\t' || s[i] == '\\n' || s[i] == '\\r') i++;
    if (s[i] == '\\0') break;
    int hi = hex_nibble(s[i++]);
    if (hi < 0 || s[i] == '\\0') return -1;
    int lo = hex_nibble(s[i++]);
    if (lo < 0) return -1;
    if (len >= max_len) return -2;
    out[len++] = (uint8_t)((hi << 4) | lo);
  }
  *out_len = (int32_t)len;
  return 0;
}

int main(int argc, char **argv) {
  uint32_t fuel = 10000;
  uint8_t local[264];
  memset(local, 0, sizeof local);
  local[0] = 1; /* Version-1 snapshot frame */
  int32_t data_len = 0;
  int has_input = 0;

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--fuel") == 0 && i + 1 < argc) {
      char *end = NULL;
      errno = 0;
      unsigned long v = strtoul(argv[++i], &end, 10);
      if (errno != 0 || !end || *end != '\\0' || v > 0xfffffffful) {
        fprintf(stderr, "Invalid --fuel value\\n");
        return 1;
      }
      fuel = (uint32_t)v;
    } else if (strcmp(argv[i], "--input-text") == 0 && i + 1 < argc) {
      if (has_input) { fprintf(stderr, "Duplicate input flag\\n"); return 1; }
      const char *t = argv[++i];
      size_t n = strlen(t);
      if (n > 256) { fprintf(stderr, "InputLimit\\n"); return 1; }
      memcpy(local + 8, t, n);
      data_len = (int32_t)n;
      has_input = 1;
    } else if (strcmp(argv[i], "--input-hex") == 0 && i + 1 < argc) {
      if (has_input) { fprintf(stderr, "Duplicate input flag\\n"); return 1; }
      int rc = parse_hex(argv[++i], local + 8, 256, &data_len);
      if (rc == -2) { fprintf(stderr, "InputLimit\\n"); return 1; }
      if (rc != 0) { fprintf(stderr, "Invalid --input-hex value\\n"); return 1; }
      has_input = 1;
    } else {
      fprintf(stderr, "Unknown argument: %s\\n", argv[i]);
      return 1;
    }
  }
  memcpy(local + 4, &data_len, 4);

  uint8_t *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (page == MAP_FAILED) { perror("mmap"); return 1; }
  memcpy(page, local, sizeof local);
  if (mprotect(page, 4096, PROT_READ) != 0) { perror("mprotect"); return 1; }

  observation o = runelle_bytes(fuel, page);
  munmap(page, 4096);

  if (o.result == (int64_t)0x80000000ll) {
    fprintf(stderr, "Overflow (remaining=%llu)\\n", (unsigned long long)o.remaining);
    return 2;
  }
  if (o.result == (int64_t)0x80000001ll) {
    fprintf(stderr, "Division (remaining=%llu)\\n", (unsigned long long)o.remaining);
    return 3;
  }
  if (o.result == (int64_t)0x80000002ll) {
    fprintf(stderr, "Limit (remaining=%llu)\\n", (unsigned long long)o.remaining);
    return 4;
  }
  if (o.result == (int64_t)0x80000003ll) {
    fprintf(stderr, "Bounds (remaining=%llu)\\n", (unsigned long long)o.remaining);
    return 5;
  }
#ifdef RUNELLE_RETURN_BOOL
  printf("%s (remaining=%llu)\\n", o.result != 0 ? "true" : "false", (unsigned long long)o.remaining);
#else
  printf("%lld (remaining=%llu)\\n", (long long)o.result, (unsigned long long)o.remaining);
#endif
  return 0;
}
`;

function usage() {
  return [
    'Usage:',
    '  node tools/runelle-native.js build <entry.runelle> [--lib <lib.runelle>...] [--opt base|v1|v2|v3] [--target linux-x64|win64-coff|arm64-macho|arm64-elf|wasm] [--extended] [--debug|-g] -o <out>',
    '  node tools/runelle-native.js run <entry.runelle> [--lib <lib.runelle>...] [--input-hex <hex>|--input-text <text>] [--fuel 10000] [--opt base|v1|v2|v3] [--extended] [--debug|-g]',
    '  node tools/runelle-native.js simd-build -o <out.o>',
  ].join('\n');
}

function parseArgs(argv) {
  const mode = argv[0];
  if (mode === 'simd-build') {
    let out = null;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '-o' || arg === '--out') {
        if (i + 1 >= argv.length) throw Error('Missing value for ' + arg);
        out = argv[++i];
      } else {
        throw Error('Unexpected argument for simd-build: ' + arg + '\n' + usage());
      }
    }
    if (!out) throw Error('Missing required -o <out.o>\n' + usage());
    return { mode, out };
  }
  if (mode !== 'build' && mode !== 'run') {
    throw Error('Expected subcommand "build", "run", or "simd-build"\n' + usage());
  }
  const libs = [];
  let entry = null;
  let opt = 'base';
  let target = 'linux-x64';
  let extended = false;
  let debug = false;
  let out = null;
  let inputHex = null;
  let inputText = null;
  let fuel = 10000;

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--lib') {
      if (i + 1 >= argv.length) throw Error('Missing value for --lib');
      libs.push(argv[++i]);
    } else if (arg === '--opt') {
      if (i + 1 >= argv.length) throw Error('Missing value for --opt');
      opt = argv[++i];
    } else if (arg === '--target') {
      if (mode !== 'build') throw Error('--target is only valid for build');
      if (i + 1 >= argv.length) throw Error('Missing value for --target');
      target = argv[++i];
    } else if (arg === '--extended') {
      extended = true;
    } else if (arg === '--debug' || arg === '-g') {
      debug = true;
    } else if (arg === '-o' || arg === '--out') {
      if (mode !== 'build') throw Error('-o is only valid for build');
      if (i + 1 >= argv.length) throw Error('Missing value for ' + arg);
      out = argv[++i];
    } else if (arg === '--input-hex') {
      if (mode !== 'run') throw Error('--input-hex is only valid for run');
      if (i + 1 >= argv.length) throw Error('Missing value for --input-hex');
      inputHex = argv[++i];
    } else if (arg === '--input-text') {
      if (mode !== 'run') throw Error('--input-text is only valid for run');
      if (i + 1 >= argv.length) throw Error('Missing value for --input-text');
      inputText = argv[++i];
    } else if (arg === '--fuel') {
      if (mode !== 'run') throw Error('--fuel is only valid for run');
      if (i + 1 >= argv.length) throw Error('Missing value for --fuel');
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw Error('Invalid --fuel value');
      fuel = v;
    } else if (arg.startsWith('-')) {
      throw Error('Unknown option: ' + arg);
    } else if (entry === null) {
      entry = arg;
    } else {
      throw Error('Unexpected positional argument: ' + arg);
    }
  }

  if (!entry) throw Error('Missing <entry.runelle>\n' + usage());
  if (!VALID_OPTS.has(opt)) throw Error('Unsupported --opt level: ' + opt + ' (expected base|v1|v2|v3)');
  if (!VALID_TARGETS.has(target)) throw Error('Unsupported --target: ' + target);
  if (mode === 'build' && !out) throw Error('Missing required -o <out>\n' + usage());
  if (inputHex !== null && inputText !== null) throw Error('Specify only one of --input-hex or --input-text');

  return { mode, entry, libs, opt, target, extended, debug, out, inputHex, inputText, fuel };
}

function resolveLinuxOptCompiler(opt) {
  if (opt === 'base') return mb.compileLinuxModuleBytes;
  if (opt === 'v1') {
    const mod = require('../compiler/experimental/module-bytes/linux-x64-opt');
    return (entry, libs, target, options) => {
      if (options && options.profile === 'extended') {
        throw Error('--opt v1 does not support --extended (use --opt base)');
      }
      return mod.compileLinuxModuleBytesOpt(entry, libs, target);
    };
  }
  if (opt === 'v2') {
    const mod = require('../compiler/experimental/module-bytes/linux-x64-opt-v2');
    return (entry, libs, target, options) => {
      if (options && options.profile === 'extended') {
        throw Error('--opt v2 does not support --extended (use --opt base)');
      }
      return mod.compileLinuxModuleBytesOptV2(entry, libs, target);
    };
  }
  if (opt === 'v3') {
    const mod = require('../compiler/experimental/module-bytes/linux-x64-opt-v3');
    return (entry, libs, target, options) => {
      return mod.compileLinuxModuleBytesOptV3(entry, libs, target, options || {});
    };
  }
  throw Error('Unsupported --opt level: ' + opt);
}

function compileArtifact(entrySource, libSources, { opt, target, extended, debug, entryFile, libFiles, compDir }) {
  const options = extended ? { profile: 'extended' } : undefined;
  const maxText = extended ? mb.MAX_TEXT_EXTENDED : mb.MAX_TEXT;

  if (debug) {
    if (target !== 'linux-x64') {
      throw Error('--debug is only supported for --target linux-x64');
    }
    if (opt !== 'base' && opt !== 'v3') {
      throw Error(`--debug is supported for --opt base and --opt v3 (got: ${opt})`);
    }
    return mb.compileLinuxModuleBytesWithDwarf(entrySource, libSources, {
      opt,
      ...(options || {}),
      entryFile,
      libFiles,
      compDir,
    });
  }

  if (target === 'linux-x64') {
    const compile = resolveLinuxOptCompiler(opt);
    const res = compile(entrySource, libSources, 'linux-x64', options);
    mb.validateElf(res.object, res.text, maxText);
    return res;
  }
  if (opt !== 'base') {
    throw Error(`--opt ${opt} is only supported for --target linux-x64`);
  }
  if (target === 'win64-coff') {
    return mb.compileWin64ModuleBytes(entrySource, libSources, 'win64-coff', options);
  }
  if (target === 'arm64-macho' || target === 'arm64-elf') {
    return mb.compileArm64ModuleBytes(entrySource, libSources, target, options);
  }
  if (target === 'wasm') {
    const res = mb.compileWasmModuleBytes(entrySource, libSources, mb.WASM_TARGET, options);
    return { ...res, object: res.bytes };
  }
  throw Error('Unsupported target: ' + target);
}

function linkLinuxExecutable(compiled, outPath) {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw Error('Linking a Linux x64 executable requires a linux-x64 host (use -o file.o for cross-output)');
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-native-link-'));
  try {
    const objPath = path.join(tmp, 'module.o');
    const drvObj = path.join(tmp, 'driver.o');
    fs.writeFileSync(objPath, compiled.object);
    const defs = compiled.type === 'Bool' ? ['-DRUNELLE_RETURN_BOOL'] : [];
    execFileSync('cc', ['-std=c11', '-Wall', '-Werror', '-O2', ...defs, '-c', '-x', 'c', '-', '-o', drvObj], {
      input: STANDALONE_DRIVER_C,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    execFileSync('cc', [drvObj, objPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', path.resolve(outPath)], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Verify GNU_STACK RW (non-executable) on produced binary.
    const hdrs = execFileSync('readelf', ['-W', '-l', path.resolve(outPath)], { encoding: 'utf8' });
    if (!/GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/.test(hdrs)) {
      throw Error('Produced executable failed GNU_STACK RW verification');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.mode === 'simd-build') {
    const { buildSimdElf } = require('../compiler/experimental/simd-x64');
    const { object } = buildSimdElf();
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, object);
    return 0;
  }
  const entryPath = path.resolve(args.entry);
  const libPaths = args.libs.map(p => path.resolve(p));
  const entrySource = fs.readFileSync(entryPath, 'utf8');
  const libSources = libPaths.map(p => fs.readFileSync(p, 'utf8'));

  const compiled = compileArtifact(entrySource, libSources, {
    ...args,
    entryFile: entryPath,
    libFiles: libPaths,
  });

  if (args.mode === 'build') {
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (args.target === 'linux-x64' && !outPath.endsWith('.o')) {
      linkLinuxExecutable(compiled, outPath);
    } else {
      fs.writeFileSync(outPath, compiled.object);
    }
    return 0;
  }

  // mode === 'run'
  if (process.platform === 'linux' && process.arch === 'x64') {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-native-run-'));
    try {
      const exePath = path.join(tmp, 'runelle-app');
      linkLinuxExecutable(compiled, exePath);
      const runArgs = ['--fuel', String(args.fuel)];
      if (args.inputHex !== null) runArgs.push('--input-hex', args.inputHex);
      if (args.inputText !== null) runArgs.push('--input-text', args.inputText);
      const res = spawnSync(exePath, runArgs, { encoding: 'utf8' });
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      return res.status ?? 1;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // Non-linux-x64 host fallback: execute via direct Wasm.
  const input = args.inputHex !== null
    ? Buffer.from(args.inputHex.replace(/\s+/g, ''), 'hex')
    : args.inputText !== null
      ? Buffer.from(args.inputText, 'utf8')
      : new Uint8Array(0);
  const wasm = mb.bindWasmModuleBytes(entrySource, libSources, args.extended ? { profile: 'extended' } : undefined);
  const result = wasm.execute(input, args.fuel);
  if (result.ok) {
    process.stdout.write(`${result.value} (remaining=${result.remaining})\n`);
    return 0;
  }
  process.stderr.write(`${result.fault} (remaining=${result.remaining})\n`);
  return FAULT_EXIT_CODES[result.fault] || 1;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    process.stderr.write((err?.message || String(err)) + '\n');
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, compileArtifact, main, FAULT_EXIT_CODES };
