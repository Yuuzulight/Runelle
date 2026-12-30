#!/usr/bin/env node
'use strict';

// Standalone, hang-proof full verification harness for any self-hosted
// bootstrap/linux/x64/runellec.runelle candidate.
//
// Usage:
//   node bootstrap/linux/x64/verify-runellec-full.js \
//     [--compiler <path/to/runellec.runelle>] \
//     [--stdlib-root <path/to/repo-with-all-9-stdlib>] \
//     [--json-out <path/to/report.json>] \
//     [--verbose]
//
// Guarantees:
//   - NEVER modifies the candidate compiler's directory or worktree.
//   - Enforces timeout=15000ms (SIGKILL) AND /usr/bin/prlimit --cpu=5 on EVERY
//     stage compiler (s0/hist/s1/s3/rc1/rc2/rc3), runellec-build.sh invocation,
//     Mode A binary, and Mode B native probe so an infinite loop can never hang.
//   - Runs Stages 2 & 3 and runellec-build.sh under PATH=/usr/bin:/bin (zero
//     Node, zero Rust, zero GNU `as`).
//   - Verifies:
//       1. Source size <= 65,536 B (Stage-1 #219 limit).
//       2. Stage-1 #219 compilation + 3-stage bit-identical fixed point
//          (rc2.o === rc3.o, rc2 === rc3, runA === runB), zero relocations,
//          non-executable GNU_STACK RW.
//       3. Mode A via runellec-build.sh (comments, long identifiers, recursion,
//          spell-syntax `geis` pass + trap, signed Int32 overflow traps).
//       4. All 9/9 unchanged stdlib/*.runelle modules:
//            json (all 103 corpus docs + boundary cuts + exhaustive 0..250 fuel sweep),
//            csv, utf8, bounds, scalar, ascii, decimal,
//            math (all 22 exports), signed (all 4 exports),
//          matching profilePure on BOTH exact result value AND exact remaining fuel.
//       5. SYNTHETIC_PARCEL (1,025/1,025 vectors + exhaustive 0..250 fuel sweep).
//       6. Mode B spell-syntax `geis` (pass + trap + fuel boundaries).
//       7. All 11/11 FAULT_PROGRAMS (exact value + exact remaining fuel).
//       8. Strict ELF64 validation (`validateElf`), hardware `mprotect(PROT_READ)`
//          frame enforcement, static `assertReadOnlyR13`, zero executable `idiv`
//          on JSON & Parcel, and exact static disassembly metrics
//          (`idiv`, `call`, `jo`, `cmp [r13+4]`, `.text` / code / jump-table bytes).

const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const DRIVER = path.join(__dirname, 'runellec-build.sh');
const DEFAULT_COMPILER = path.join(__dirname, 'runellec.runelle');

const SOURCE_LIMIT_BYTES = 65536;
const EXEC_TIMEOUT_MS = 15000;
const PRLIMIT_CPU_SEC = 5;
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};
const FAULT_NAME_BY_CODE = new Map(Object.entries(FAULT_CODE).map(([k, v]) => [v, k]));

const STDLIB_LIB_FILES = {
  'stdlib/json.runelle': { key: 'json', libs: ['json.runelle'], requireZeroIdiv: true, extended: false },
  'stdlib/csv.runelle': { key: 'csv', libs: ['csv.runelle'], requireZeroIdiv: false, extended: false },
  'stdlib/utf8.runelle': { key: 'utf8', libs: ['utf8.runelle'], requireZeroIdiv: false, extended: false },
  'stdlib/bounds.runelle': { key: 'bounds', libs: ['bounds.runelle'], requireZeroIdiv: false, extended: false },
  'stdlib/scalar.runelle': { key: 'scalar', libs: ['scalar.runelle'], requireZeroIdiv: false, extended: false },
  'stdlib/ascii.runelle': { key: 'ascii', libs: ['ascii.runelle', 'bounds.runelle'], requireZeroIdiv: false, extended: false },
  'stdlib/decimal.runelle': { key: 'decimal', libs: ['decimal.runelle', 'ascii.runelle', 'bounds.runelle', 'scalar.runelle'], requireZeroIdiv: false, extended: false },
  'stdlib/math.runelle': { key: 'math', libs: ['math.runelle'], requireZeroIdiv: false, extended: true, exportsCovered: 22 },
  'stdlib/signed.runelle': { key: 'signed', libs: ['signed.runelle', 'decimal.runelle', 'ascii.runelle', 'bounds.runelle', 'scalar.runelle'], requireZeroIdiv: false, extended: true, exportsCovered: 4 },
};

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function parseArgs(argv) {
  let compilerPath = DEFAULT_COMPILER;
  let stdlibRoot = null;
  let jsonOut = null;
  let verbose = false;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--compiler') {
      if (i + 1 >= argv.length) throw new Error('--compiler requires a path');
      compilerPath = path.resolve(argv[++i]);
    } else if (arg === '--stdlib-root') {
      if (i + 1 >= argv.length) throw new Error('--stdlib-root requires a path');
      stdlibRoot = path.resolve(argv[++i]);
    } else if (arg === '--json-out') {
      if (i + 1 >= argv.length) throw new Error('--json-out requires a path');
      jsonOut = path.resolve(argv[++i]);
    } else if (arg === '--verbose') {
      verbose = true;
    } else if (arg === '-h' || arg === '--help') {
      process.stderr.write(
        'Usage: node bootstrap/linux/x64/verify-runellec-full.js ' +
        '[--compiler <path/to/runellec.runelle>] [--stdlib-root <path>] [--json-out <path>] [--verbose]\n'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!stdlibRoot) {
    stdlibRoot = REPO_ROOT;
  }
  return { compilerPath, stdlibRoot, jsonOut, verbose };
}

function encFrame(bytes) {
  const b = Buffer.alloc(264);
  b.writeUInt32LE(1, 0);
  b.writeUInt32LE(bytes.length, 4);
  Buffer.from(bytes).copy(b, 8);
  return b;
}

function formatRunFailure(label, res) {
  const parts = [label];
  if (res.error) parts.push(`error=${res.error.code || res.error.message}`);
  if (res.signal) parts.push(`signal=${res.signal}`);
  if (res.status !== null && res.status !== undefined) parts.push(`exit=${res.status}`);
  const errTxt = res.stderr ? res.stderr.toString('utf8').trim() : '';
  if (errTxt) parts.push(`stderr=${errTxt.slice(0, 300)}`);
  return parts.join(' ');
}

function execChecked(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    input: opts.input,
    timeout: opts.timeout ?? EXEC_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: opts.maxBuffer ?? (32 << 20),
  });
  if (res.error) {
    throw new Error(formatRunFailure(`${cmd} ${args.join(' ')}`, res));
  }
  if (res.signal) {
    throw new Error(formatRunFailure(`${cmd} ${args.join(' ')}`, res));
  }
  const wantStatus = opts.wantStatus ?? 0;
  if (res.status !== wantStatus) {
    throw new Error(`${formatRunFailure(`${cmd} ${args.join(' ')}`, res)} (want exit ${wantStatus})`);
  }
  return res;
}

// Run a stage compiler or Mode A executable under strict setpriv + prlimit --cpu=5 + timeout=15s.
function runSandboxedExe(exe, input, wantStatus, cwd, label = path.basename(exe)) {
  const t0 = Date.now();
  const res = spawnSync(
    '/usr/bin/setpriv',
    [
      '--no-new-privs',
      '/usr/bin/prlimit',
      '--core=0',
      '--as=67108864',
      '--stack=2097152',
      `--cpu=${PRLIMIT_CPU_SEC}`,
      '--fsize=1048576',
      '--nofile=16',
      '--',
      exe,
    ],
    {
      cwd,
      env: { ...CLEAN_ENV, TMPDIR: cwd },
      input,
      timeout: EXEC_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 32 << 20,
    }
  );
  const elapsedMs = Date.now() - t0;
  if (res.error || res.signal) {
    throw new Error(formatRunFailure(label, res));
  }
  if (res.stderr && res.stderr.length > 0) {
    throw new Error(`${label} wrote stderr: ${res.stderr.toString('utf8').trim().slice(0, 300)}`);
  }
  if (res.status !== wantStatus) {
    throw new Error(`${label} exited ${res.status}, want ${wantStatus}`);
  }
  return { stdout: res.stdout, elapsedMs };
}

// Run runellec-build.sh under PATH=/usr/bin:/bin, prlimit --cpu=5, and timeout=15s.
function runBuildDriver(args, cwd, label) {
  const t0 = Date.now();
  const res = spawnSync(
    '/usr/bin/prlimit',
    [`--cpu=${PRLIMIT_CPU_SEC}`, '--', '/bin/sh', DRIVER, ...args],
    {
      cwd,
      env: { ...CLEAN_ENV, TMPDIR: cwd },
      timeout: EXEC_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 16 << 20,
    }
  );
  const elapsedMs = Date.now() - t0;
  if (res.error || res.signal || res.status !== 0) {
    throw new Error(formatRunFailure(`runellec-build.sh (${label})`, res));
  }
  return { elapsedMs };
}

// Run a linked Mode B native probe under prlimit --cpu=5 + timeout=15s.
function runNativeProbe(exePath, batchPath, outPath, cwd, label) {
  const res = spawnSync(
    '/usr/bin/prlimit',
    [`--cpu=${PRLIMIT_CPU_SEC}`, '--', exePath, batchPath, outPath],
    {
      cwd,
      env: { ...CLEAN_ENV, TMPDIR: cwd },
      timeout: EXEC_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 16 << 20,
    }
  );
  if (res.error || res.signal || res.status !== 0) {
    throw new Error(formatRunFailure(`probe ${label}`, res));
  }
}

function buildStages(root, label, rcSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc, state = {}) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir);
  const env = { ...CLEAN_ENV, TMPDIR: dir };
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);
  execChecked(
    'cc',
    [
      '-c', 'entry.S', '-D__exit=_exit',
      ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
      '-o', 'entry.o',
    ],
    { cwd: dir, env }
  );
  execChecked('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd: dir, env });
  const runtimeObj = path.join(dir, 'runtime.o');
  const entryObj = path.join(dir, 'entry.o');

  // Stage 0 seed (only step using Node).
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execChecked(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, env: process.env });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, name + '.raw'), raw);
    execChecked('as', ['--64', '-o', name + '.o'], {
      cwd: dir,
      env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
    });
    execChecked('cc', [runtimeObj, entryObj, name + '.o', '-Wl,-z,noexecstack', '-o', name], { cwd: dir, env });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', runSandboxedExe(s0, histSrc, 0, dir, `${label}:s0`).stdout);
  const s1 = wrapLink('s1', runSandboxedExe(hist, snapSrc, 0, dir, `${label}:hist`).stdout);
  const s3 = wrapLink('s3', runSandboxedExe(s1, snapSrc, 0, dir, `${label}:s1`).stdout);

  // Stage 1 (#219 compiles runellec.runelle -> rc1)
  const st1 = runSandboxedExe(s3, rcSrc, 0, dir, `${label}:stage3(#219)->rc1`);
  const rc1Raw = st1.stdout;
  const rc1 = wrapLink('rc1', rc1Raw);
  state.stage1Passed = true;

  // Stage 2 (rc1 compiles runellec.runelle -> rc2.o, ZERO Node / Rust / GNU as!)
  const st2 = runSandboxedExe(rc1, rcSrc, 0, dir, `${label}:rc1->rc2.o`);
  const rc2Obj = st2.stdout;
  const rc2ObjPath = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2ObjPath, rc2Obj);
  execChecked('cc', [runtimeObj, entryObj, rc2ObjPath, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env });
  const rc2Exe = path.join(dir, 'rc2');

  // Stage 3 (rc2 compiles runellec.runelle -> rc3.o, ZERO Node / Rust / GNU as!)
  const st3 = runSandboxedExe(rc2Exe, rcSrc, 0, dir, `${label}:rc2->rc3.o`);
  const rc3Obj = st3.stdout;
  const rc3ObjPath = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3ObjPath, rc3Obj);
  execChecked('cc', [runtimeObj, entryObj, rc3ObjPath, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env });
  const rc3Exe = path.join(dir, 'rc3');

  const rc2Bin = fs.readFileSync(rc2Exe);
  const rc3Bin = fs.readFileSync(rc3Exe);

  const relocsOut = execChecked('readelf', ['-rW', rc3ObjPath], { cwd: dir, env }).stdout.toString('utf8');
  const zeroRelocations = !/R_X86_64_/.test(relocsOut);
  const phdrsOut = execChecked('readelf', ['-lW', rc3Exe], { cwd: dir, env }).stdout.toString('utf8');
  const nonExecStack = /GNU_STACK.* RW /.test(phdrsOut);

  return {
    dir,
    runtimeObj,
    entryObj,
    rc3Exe,
    objFixedPoint: rc2Obj.equals(rc3Obj),
    exeFixedPoint: rc2Bin.equals(rc3Bin),
    zeroRelocations,
    nonExecStack,
    timingsMs: {
      stage1: st1.elapsedMs,
      stage2: st2.elapsedMs,
      stage3: st3.elapsedMs,
    },
    digests: {
      rc1RawSha: sha256(rc1Raw),
      rc2ObjSha: sha256(rc2Obj),
      rc3ObjSha: sha256(rc3Obj),
      rc2ExeSha: sha256(rc2Bin),
      rc3ExeSha: sha256(rc3Bin),
      rc1RawBytes: rc1Raw.length,
      rc3ObjBytes: rc3Obj.length,
      rc3ExeBytes: rc3Bin.length,
    },
  };
}

// Parse objdump -d -M intel lines into { addr, ins }.
function parseDisasmLines(disasmText) {
  const lines = [];
  for (const raw of disasmText.split('\n')) {
    const m = raw.match(/^\s*([0-9a-f]+):\s+(?:[0-9a-f]{2}\s+)+\s+(.+)$/);
    if (m) lines.push({ addr: parseInt(m[1], 16), ins: m[2].trim() });
  }
  return lines;
}

// Identify executable code vs non-executable PIC jump-table data in .text, then
// disassemble ONLY executable code and compute exact static instruction counts.
function analyzeExecutableObject(objPath, textBytes, env, assertReadOnlyR13) {
  const fullDisasm = execChecked('objdump', ['-d', '-M', 'intel', objPath], { env }).stdout.toString('utf8');
  const fullLines = parseDisasmLines(fullDisasm);

  // Detect deferred PIC jump tables at the tail of .text (referenced by RIP-relative lea).
  let minTableAddr = textBytes;
  const ripRefs = [];
  for (const line of fullLines) {
    if (line.addr >= minTableAddr) break;
    const lm = line.ins.match(/^lea\s+\w+,\s*\[rip[+-]0x[0-9a-f]+\]\s*#\s*([0-9a-f]+)/);
    if (lm) {
      const target = parseInt(lm[1], 16);
      if (target > line.addr && target < textBytes) {
        ripRefs.push({ at: line.addr, target });
        if (target < minTableAddr) minTableAddr = target;
      }
    }
  }

  let codeEnd = textBytes;
  let execDisasm = fullDisasm;
  let execLines = fullLines;
  let jumpTableBytes = 0;

  if (minTableAddr < textBytes) {
    const prefixLines = fullLines.filter(l => l.addr < minTableAddr);
    // Confirm no direct branch/call in [0, minTableAddr) targets >= minTableAddr.
    let branchIntoTail = false;
    for (const l of prefixLines) {
      const bm = l.ins.match(/^(?:jmp|j[a-z]+|call)\s+([0-9a-f]+)\b/);
      if (bm) {
        const tgt = parseInt(bm[1], 16);
        if (tgt >= minTableAddr && tgt < textBytes) {
          branchIntoTail = true;
          break;
        }
      }
    }
    // Confirm the last non-nop instruction before minTableAddr terminates fallthrough.
    let lastNonNop = null;
    for (let i = prefixLines.length - 1; i >= 0; i--) {
      if (!/^nop\b/.test(prefixLines[i].ins)) {
        lastNonNop = prefixLines[i].ins;
        break;
      }
    }
    const terminated = lastNonNop !== null && /^(?:ret|jmp|ud2|int3|hlt)\b/.test(lastNonNop);

    if (!branchIntoTail && terminated) {
      codeEnd = minTableAddr;
      jumpTableBytes = textBytes - codeEnd;
      execDisasm = execChecked(
        'objdump',
        ['-d', '-M', 'intel', `--stop-address=${codeEnd}`, objPath],
        { env }
      ).stdout.toString('utf8');
      execLines = parseDisasmLines(execDisasm);
    } else if (branchIntoTail && ripRefs.length > 0) {
      // Fallback for inline jump tables: exclude [tableStart, nextBranchTarget) ranges
      // that immediately follow an unconditional indirect `jmp <reg>`.
      const allBranchTargets = new Set();
      for (const l of fullLines) {
        const bm = l.ins.match(/^(?:jmp|j[a-z]+|call)\s+([0-9a-f]+)\b/);
        if (bm) allBranchTargets.add(parseInt(bm[1], 16));
      }
      const sortedTargets = [...allBranchTargets].sort((a, b) => a - b);
      const excluded = [];
      for (const ref of ripRefs) {
        const nextTgt = sortedTargets.find(t => t > ref.target && t < textBytes) ?? textBytes;
        if (nextTgt > ref.target) excluded.push([ref.target, nextTgt]);
      }
      // Merge excluded intervals and disassemble executable slices.
      excluded.sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const [s, e] of excluded) {
        if (!merged.length || s > merged[merged.length - 1][1]) merged.push([s, e]);
        else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
      }
      const slices = [];
      let cur = 0;
      for (const [s, e] of merged) {
        if (s > cur) slices.push([cur, s]);
        jumpTableBytes += e - s;
        cur = e;
      }
      if (cur < textBytes) slices.push([cur, textBytes]);
      const disParts = [];
      for (const [s, e] of slices) {
        disParts.push(
          execChecked(
            'objdump',
            ['-d', '-M', 'intel', `--start-address=${s}`, `--stop-address=${e}`, objPath],
            { env }
          ).stdout.toString('utf8')
        );
      }
      execDisasm = disParts.join('\n');
      execLines = parseDisasmLines(execDisasm);
      codeEnd = textBytes - jumpTableBytes;
    }
  }

  let readOnlyR13 = false;
  let r13 = null;
  let r13Error = null;
  try {
    r13 = assertReadOnlyR13(execDisasm);
    readOnlyR13 = true;
  } catch (err) {
    r13Error = err.message;
  }

  let idiv = 0;
  let call = 0;
  let jo = 0;
  let cmpR13_4 = 0;
  let movR13_4 = 0;
  for (const { ins } of execLines) {
    if (/^idiv\b/.test(ins)) idiv++;
    if (/^call\b/.test(ins)) call++;
    if (/^jo\b/.test(ins)) jo++;
    if (/^cmp\b.*\[r13\+(?:0x4|4)\]/.test(ins)) cmpR13_4++;
    if (/^mov\b.*\[r13\+(?:0x4|4)\]/.test(ins)) movR13_4++;
  }

  return {
    readOnlyR13,
    r13Error,
    stats: {
      textBytes,
      codeBytes: codeEnd,
      jumpTableBytes,
      insns: execLines.length,
      idiv,
      call,
      jo,
      cmpR13_4,
      movR13_4,
      r13,
    },
  };
}

// Compile a self-contained Mode B C host harness that enforces hardware
// mprotect(PROT_READ) on every 264-byte frame page before calling runelle_bytes.
function compileProtReadHost(tmp, env) {
  const hostO = path.join(tmp, 'host_verify.o');
  const hostC = `
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>

typedef struct {
  int64_t result;
  uint64_t remaining;
} observation;

extern observation runelle_bytes(uint32_t fuel, const uint8_t *frame);

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  FILE *in = fopen(argv[1], "rb");
  if (!in) return 3;
  uint32_t count = 0;
  if (fread(&count, 4, 1, in) != 1) { fclose(in); return 4; }
  uint8_t *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE,
                       MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (page == MAP_FAILED) { fclose(in); return 5; }
  observation *out = count ? malloc((size_t)count * sizeof(observation)) : NULL;
  if (count && !out) { fclose(in); return 6; }

  uint8_t local[264];
  for (uint32_t i = 0; i < count; i++) {
    uint32_t fuel = 0;
    if (fread(&fuel, 4, 1, in) != 1) { fclose(in); return 7; }
    if (fread(local, 1, 264, in) != 264) { fclose(in); return 8; }
    if (mprotect(page, 4096, PROT_READ | PROT_WRITE) != 0) { fclose(in); return 9; }
    memcpy(page, local, 264);
    if (mprotect(page, 4096, PROT_READ) != 0) { fclose(in); return 10; }
    out[i] = runelle_bytes(fuel, page);
  }
  fclose(in);

  FILE *of = fopen(argv[2], "wb");
  if (!of) return 11;
  if (count && fwrite(out, sizeof(observation), count, of) != count) {
    fclose(of);
    return 12;
  }
  int rc = fclose(of) != 0 ? 13 : 0;
  free(out);
  munmap(page, 4096);
  return rc;
}
`;
  execChecked(
    'gcc',
    ['-std=c11', '-Wall', '-Werror', '-O2', '-c', '-x', 'c', '-', '-o', hostO],
    { cwd: tmp, env, input: hostC }
  );
  return hostO;
}

function profileResultToExpected(p) {
  const val = p.fault
    ? FAULT_CODE[p.fault.code]
    : BigInt(typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value);
  return { wantVal: val, wantRem: BigInt(p.fuel.remaining) };
}

// Exact Mode B fuel oracle derived from profilePure(..., maxFuel: 10000).
// Every Mode B AST visit in tools/profiler/profiler.js consumes strictly 1 fuel
// before performing the operation, so for any fuel in 0..10000:
//   fuel < full.fuel.used  => Limit, remaining = 0
//   fuel >= full.fuel.used => identical outcome to full, remaining = fuel - full.fuel.used
//   fuel > 10000           => Limit, remaining = 0 (Mode B ABI)
function predictFromFull(full, fuel) {
  if (fuel > 10000) return { wantVal: FAULT_CODE.Limit, wantRem: 0n };
  const used = full.fuel.used;
  if (fuel < used) return { wantVal: FAULT_CODE.Limit, wantRem: 0n };
  const wantVal = full.fault
    ? FAULT_CODE[full.fault.code]
    : BigInt(typeof full.value === 'boolean' ? (full.value ? 1 : 0) : full.value);
  return { wantVal, wantRem: BigInt(fuel - used) };
}

function fmtVal(v) {
  const fn = FAULT_NAME_BY_CODE.get(v);
  return fn ? `${fn}(${v.toString()})` : v.toString();
}

function runVerification(opts) {
  const tStart = Date.now();
  const log = msg => { if (opts.verbose) process.stderr.write(`[verify] ${msg}\n`); };

  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error(`Requires linux-x64, got ${process.platform}-${process.arch}`);
  }

  const stdlibDir = path.join(opts.stdlibRoot, 'stdlib');
  const mbDir = path.join(opts.stdlibRoot, 'compiler', 'experimental', 'module-bytes');
  const { profilePure } = require(path.join(opts.stdlibRoot, 'tools', 'profiler'));
  const jc = require(path.join(mbDir, 'json-corpus'));
  const { STDLIB_SPECS } = require(path.join(mbDir, 'stdlib-proof'));
  const { validateElf, assertReadOnlyR13 } = require(path.join(mbDir, 'linux-object-check'));
  const { MAX_TEXT, MAX_TEXT_EXTENDED } = require(path.join(mbDir, 'linux-x64'));

  if (!fs.existsSync(opts.compilerPath)) {
    throw new Error(`Compiler source not found: ${opts.compilerPath}`);
  }
  const rcSrc = fs.readFileSync(opts.compilerPath);
  const withinLimit = rcSrc.length <= SOURCE_LIMIT_BYTES;

  const report = {
    schema: 'runelle.selfhost-verify-full.v1',
    timestamp: new Date().toISOString(),
    compiler: {
      path: opts.compilerPath,
      sourceBytes: rcSrc.length,
      sourceLimit: SOURCE_LIMIT_BYTES,
      withinLimit,
      sourceSha256: sha256(rcSrc),
    },
    stdlibRoot: opts.stdlibRoot,
    limits: {
      timeoutMs: EXEC_TIMEOUT_MS,
      prlimitCpuSec: PRLIMIT_CPU_SEC,
      cleanPath: CLEAN_ENV.PATH,
    },
    bootstrap: { passed: false },
    modeA: { passed: false, checks: {} },
    stdlib: { passedCount: 0, totalCount: 9, passed: false, modules: {} },
    parcel: { passed: false },
    modeBGeis: { passed: false },
    faultPrograms: { passedCount: 0, totalCount: jc.FAULT_PROGRAMS.length, passed: false, programs: {} },
    summary: {},
  };

  if (!withinLimit) {
    report.bootstrap.error = `Source exceeds Stage-1 #219 limit: ${rcSrc.length} B > ${SOURCE_LIMIT_BYTES} B`;
    report.summary = buildSummary(report, tStart);
    return report;
  }

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const entrySrc = Buffer.from(
    fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm')
  );
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runellec-verify-'));
  const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };

  try {
    // 1. Two independent clean 3-stage builds (runA === runB, rc2 === rc3).
    log('Running 3-stage bootstrap runA and runB...');
    let runA, runB;
    const bootState = { stage1Passed: false };
    try {
      runA = buildStages(tmp, 'runA', rcSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc, bootState);
      runB = buildStages(tmp, 'runB', rcSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc, bootState);
      const reproducible = JSON.stringify(runA.digests) === JSON.stringify(runB.digests);
      const bootPassed =
        runA.objFixedPoint &&
        runA.exeFixedPoint &&
        runB.objFixedPoint &&
        runB.exeFixedPoint &&
        reproducible &&
        runA.zeroRelocations &&
        runA.nonExecStack;
      report.bootstrap = {
        passed: bootPassed,
        stage1Passed: true,
        objFixedPoint: runA.objFixedPoint && runB.objFixedPoint,
        exeFixedPoint: runA.exeFixedPoint && runB.exeFixedPoint,
        reproducibleRunAEqualsRunB: reproducible,
        zeroRelocations: runA.zeroRelocations && runB.zeroRelocations,
        nonExecStack: runA.nonExecStack && runB.nonExecStack,
        digests: runA.digests,
        timingsMs: { runA: runA.timingsMs, runB: runB.timingsMs },
      };
      if (!bootPassed) {
        report.bootstrap.error = 'Fixed-point, reproducibility, relocation, or stack check failed';
        report.summary = buildSummary(report, tStart);
        return report;
      }
    } catch (err) {
      report.bootstrap = { passed: false, stage1Passed: bootState.stage1Passed, error: err.message };
      report.summary = buildSummary(report, tStart);
      return report;
    }

    const { rc3Exe, runtimeObj, entryObj } = runA;

    // 2. Mode A verification via runellec-build.sh (PATH=/usr/bin:/bin + prlimit --cpu=5).
    log('Verifying Mode A...');
    const runModeACheck = (name, fn) => {
      try {
        const detail = fn();
        report.modeA.checks[name] = { passed: true, ...detail };
      } catch (err) {
        report.modeA.checks[name] = { passed: false, error: err.message };
      }
    };

    runModeACheck('factorialAndOverflow', () => {
      const srcPath = path.join(tmp, 'modea.runelle');
      const exePath = path.join(tmp, 'modea');
      const objPath = path.join(tmp, 'modea.o');
      fs.writeFileSync(
        srcPath,
        [
          '// Mode A self-hosting extensions: comments, long identifiers, geis',
          'system',
          'art factorial_checked_v1(n_value:Int)->Int {',
          '  geis lt(-1, n_value)',
          '  if eq(n_value, 0) {',
          '    put(0, 1)',
          '  } else {',
          '    put(0, mul(n_value, factorial_checked_v1(sub(n_value, 1))))',
          '  }',
          '  return get(0)',
          '}',
          'art main()->Int {',
          '  write(add(48, band(factorial_checked_v1(read()), 15)))',
          '  return 0',
          '}',
        ].join('\n')
      );
      runBuildDriver(
        ['--runellec', rc3Exe, '--runtime-obj', runtimeObj, '--entry-obj', entryObj,
          '--in', srcPath, '--out', exePath, '--emit-obj', objPath],
        tmp,
        'modea-factorial'
      );
      const relocs = execChecked('readelf', ['-rW', objPath], { env: cleanEnv }).stdout.toString('utf8');
      if (/R_X86_64_/.test(relocs)) throw new Error('Mode A object contains relocations');
      const phdrs = execChecked('readelf', ['-lW', exePath], { env: cleanEnv }).stdout.toString('utf8');
      if (!/GNU_STACK.* RW /.test(phdrs)) throw new Error('Mode A binary missing GNU_STACK RW');
      const okOut = runSandboxedExe(exePath, Buffer.from([3]), 0, tmp, 'modea(3)').stdout;
      if (!okOut.equals(Buffer.from('6'))) throw new Error(`modea(3) got ${JSON.stringify(okOut.toString())}, want "6"`);
      runSandboxedExe(exePath, Buffer.from([13]), 3, tmp, 'modea(13-overflow)');
      return { zeroRelocations: true, nonExecStack: true, okInput3: '6', overflowInput13Exit: 3 };
    });

    runModeACheck('geisPassAndTrap', () => {
      const srcPath = path.join(tmp, 'modea-geis.runelle');
      const exePath = path.join(tmp, 'modea-geis');
      fs.writeFileSync(
        srcPath,
        'system\n// geis guard\nart check_pos(x_val:Int)->Int { geis lt(0, x_val) return x_val }\nart main()->Int { write(add(64, check_pos(read()))) return 0 }\n'
      );
      runBuildDriver(
        ['--runellec', rc3Exe, '--runtime-obj', runtimeObj, '--entry-obj', entryObj,
          '--in', srcPath, '--out', exePath],
        tmp,
        'modea-geis'
      );
      const passOut = runSandboxedExe(exePath, Buffer.from([1]), 0, tmp, 'modea-geis(1)').stdout;
      if (!passOut.equals(Buffer.from('A'))) throw new Error(`modea-geis(1) got ${JSON.stringify(passOut.toString())}, want "A"`);
      runSandboxedExe(exePath, Buffer.from([0]), 2, tmp, 'modea-geis(0-trap)');
      return { passInput1: 'A', trapInput0Exit: 2 };
    });

    runModeACheck('intMinMulOverflow', () => {
      const srcPath = path.join(tmp, 'modea-ovf.runelle');
      const exePath = path.join(tmp, 'modea-ovf');
      fs.writeFileSync(srcPath, 'system\nart main()->Int { return mul(-2147483648, -1) }\n');
      runBuildDriver(
        ['--runellec', rc3Exe, '--runtime-obj', runtimeObj, '--entry-obj', entryObj,
          '--in', srcPath, '--out', exePath],
        tmp,
        'modea-ovf'
      );
      runSandboxedExe(exePath, Buffer.alloc(0), 3, tmp, 'modea-ovf');
      return { trapExit: 3 };
    });

    report.modeA.passed = Object.values(report.modeA.checks).every(c => c.passed);

    // 3. Compile mprotect(PROT_READ) Mode B probe host once.
    const hostO = compileProtReadHost(tmp, cleanEnv);

    // Shared Mode B compiler + ELF + r13 + static + execution verifier.
    function verifyModeB(label, libPaths, entrySrc, jobs, options = {}) {
      const {
        requireZeroIdiv = false,
        maxText = MAX_TEXT,
        sourcesForConfirm = null,
      } = options;
      const entryPath = path.join(tmp, `${label}-entry.runelle`);
      const objPath = path.join(tmp, `${label}.o`);
      const exePath = path.join(tmp, `${label}.probe`);
      const batchPath = path.join(tmp, `${label}.batch.bin`);
      const outPath = path.join(tmp, `${label}.out.bin`);
      fs.writeFileSync(entryPath, entrySrc);

      const res = {
        passed: false,
        observations: jobs.length,
        validateElf: false,
        zeroRelocations: false,
        nonExecStack: false,
        readOnlyR13: false,
        mprotectProtRead: false,
        zeroExecutableIdiv: null,
        static: null,
      };

      try {
        const { elapsedMs: compileMs } = runBuildDriver(
          [
            '--runellec', rc3Exe,
            ...libPaths.flatMap(p => ['--lib', p]),
            '--in', entryPath,
            '--emit-obj', objPath,
          ],
          tmp,
          label
        );
        res.compileMs = compileMs;

        const obj = fs.readFileSync(objPath);
        if (obj.length <= 496) {
          throw new Error(`Emitted ELF too small: ${obj.length} B`);
        }
        const text = obj.subarray(496);
        validateElf(obj, text, maxText);
        res.validateElf = true;

        const relocs = execChecked('readelf', ['-rW', objPath], { env: cleanEnv }).stdout.toString('utf8');
        res.zeroRelocations = !/R_X86_64_/.test(relocs);
        if (!res.zeroRelocations) throw new Error(`${label}.o contains ELF relocations`);

        const analysis = analyzeExecutableObject(objPath, text.length, cleanEnv, assertReadOnlyR13);
        res.readOnlyR13 = analysis.readOnlyR13;
        res.static = analysis.stats;
        res.zeroExecutableIdiv = analysis.stats.idiv === 0;
        if (!analysis.readOnlyR13) {
          throw new Error(`assertReadOnlyR13 failed: ${analysis.r13Error}`);
        }
        if (requireZeroIdiv && analysis.stats.idiv !== 0) {
          throw new Error(`${label} emitted ${analysis.stats.idiv} executable idiv instructions (want 0)`);
        }

        execChecked(
          'gcc',
          [hostO, objPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', exePath],
          { cwd: tmp, env: cleanEnv }
        );
        const phdrs = execChecked('readelf', ['-lW', exePath], { env: cleanEnv }).stdout.toString('utf8');
        res.nonExecStack = /GNU_STACK.* RW /.test(phdrs);
        if (!res.nonExecStack) throw new Error(`${label}.probe missing GNU_STACK RW`);

        const batch = Buffer.alloc(4 + jobs.length * 268);
        batch.writeUInt32LE(jobs.length, 0);
        for (let i = 0; i < jobs.length; i++) {
          batch.writeUInt32LE(jobs[i].fuel >>> 0, 4 + i * 268);
          encFrame(jobs[i].bytes).copy(batch, 8 + i * 268);
        }
        fs.writeFileSync(batchPath, batch);

        runNativeProbe(exePath, batchPath, outPath, tmp, label);
        res.mprotectProtRead = true;

        const out = fs.readFileSync(outPath);
        if (out.length !== jobs.length * 16) {
          throw new Error(`${label} probe output length ${out.length} !== ${jobs.length * 16}`);
        }

        const mismatches = [];
        for (let i = 0; i < jobs.length; i++) {
          const gotVal = out.readBigInt64LE(i * 16);
          const gotRem = out.readBigUInt64LE(i * 16 + 8);
          const job = jobs[i];
          const valBad = gotVal !== job.wantVal;
          const remBad = job.wantRem !== undefined && gotRem !== job.wantRem;
          if (valBad || remBad) {
            if (mismatches.length < 5) {
              const entryMismatch = {
                name: job.name,
                fuel: job.fuel,
                gotVal: fmtVal(gotVal),
                wantVal: fmtVal(job.wantVal),
                gotRem: gotRem.toString(),
                wantRem: job.wantRem !== undefined ? job.wantRem.toString() : null,
              };
              if (sourcesForConfirm && job.fuel <= 10000) {
                const direct = profilePure(entrySrc, {
                  sources: sourcesForConfirm,
                  input: job.bytes,
                  maxFuel: job.fuel,
                  maxTraceEvents: 0,
                });
                const exp = profileResultToExpected(direct);
                entryMismatch.directProfilePureVal = fmtVal(exp.wantVal);
                entryMismatch.directProfilePureRem = exp.wantRem.toString();
              }
              mismatches.push(entryMismatch);
            }
          }
        }
        if (mismatches.length > 0) {
          res.mismatches = mismatches;
          throw new Error(
            `${label} parity mismatch (${mismatches.length}+ failures, first: ${mismatches[0].name} ` +
            `val ${mismatches[0].gotVal} vs ${mismatches[0].wantVal}, rem ${mismatches[0].gotRem} vs ${mismatches[0].wantRem})`
          );
        }

        res.passed = true;
      } catch (err) {
        res.error = err.message;
      }
      return res;
    }

    // 4. Verify ALL 9/9 unchanged stdlib/*.runelle modules.
    log('Verifying all 9/9 unchanged stdlib/*.runelle modules...');
    for (const spec of STDLIB_SPECS) {
      const meta = STDLIB_LIB_FILES[spec.name];
      if (!meta) throw new Error(`Unexpected stdlib spec: ${spec.name}`);
      const libPaths = meta.libs.map(f => path.join(stdlibDir, f));
      const libSources = libPaths.map(p => fs.readFileSync(p, 'utf8'));
      // Assert file-on-disk matches stdlib-proof.js unchanged source exactly.
      for (let i = 0; i < libSources.length; i++) {
        if (libSources[i] !== spec.libs[i]) {
          throw new Error(`Stdlib source mismatch for ${spec.name} lib[${i}]`);
        }
      }

      const jobs = [];
      let directProfileChecks = 0;
      let extraMeta = {};

      if (meta.key === 'json') {
        // ALL 103 corpus docs + boundary cuts (direct profilePure) + exhaustive 0..250 fuel sweep.
        for (const tc of jc.JSON_CORPUS) {
          const full = profilePure(spec.entry, {
            sources: libSources,
            input: tc.bytes,
            maxFuel: 10000,
            maxTraceEvents: 0,
          });
          directProfileChecks++;
          const used = full.fuel.used;
          const seenFuels = new Set();

          // Direct profilePure verification on boundary fuels [0, used-1, used, used+1, 10000] + ABI 10001.
          const boundaryFuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
          for (const fuel of boundaryFuels) {
            seenFuels.add(fuel);
            if (fuel > 10000) {
              jobs.push({ name: `${tc.name}@${fuel}`, bytes: tc.bytes, fuel, wantVal: FAULT_CODE.Limit, wantRem: 0n });
            } else if (fuel === 10000) {
              const exp = profileResultToExpected(full);
              jobs.push({ name: `${tc.name}@${fuel}`, bytes: tc.bytes, fuel, ...exp });
            } else {
              const p = profilePure(spec.entry, {
                sources: libSources,
                input: tc.bytes,
                maxFuel: fuel,
                maxTraceEvents: 0,
              });
              directProfileChecks++;
              const exp = profileResultToExpected(p);
              jobs.push({ name: `${tc.name}@${fuel}`, bytes: tc.bytes, fuel, ...exp });
            }
          }

          // Exhaustive 0..250 fuel sweep on every corpus doc.
          for (let fuel = 0; fuel <= 250; fuel++) {
            if (seenFuels.has(fuel)) continue;
            seenFuels.add(fuel);
            const exp = predictFromFull(full, fuel);
            jobs.push({ name: `${tc.name}@${fuel}`, bytes: tc.bytes, fuel, ...exp });
          }
        }
        extraMeta = {
          corpusDocs: jc.JSON_CORPUS.length,
          fuelSweepRange: '0..250',
          fuelSweepDocs: jc.JSON_CORPUS.length,
          directProfileChecks,
        };
      } else {
        for (const vec of spec.vectors) {
          const full = profilePure(spec.entry, {
            sources: libSources,
            input: vec.input,
            maxFuel: 10000,
            maxTraceEvents: 0,
          });
          directProfileChecks++;
          const used = full.fuel.used;
          const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
          for (const fuel of fuels) {
            if (fuel > 10000) {
              jobs.push({ name: `${vec.name}@${fuel}`, bytes: vec.input, fuel, wantVal: FAULT_CODE.Limit, wantRem: 0n });
            } else if (fuel === 10000) {
              const exp = profileResultToExpected(full);
              jobs.push({ name: `${vec.name}@${fuel}`, bytes: vec.input, fuel, ...exp });
            } else {
              const p = profilePure(spec.entry, {
                sources: libSources,
                input: vec.input,
                maxFuel: fuel,
                maxTraceEvents: 0,
              });
              directProfileChecks++;
              const exp = profileResultToExpected(p);
              jobs.push({ name: `${vec.name}@${fuel}`, bytes: vec.input, fuel, ...exp });
            }
          }
        }
        extraMeta = {
          vectors: spec.vectors.length,
          directProfileChecks,
          ...(meta.exportsCovered ? { exportsCovered: meta.exportsCovered } : {}),
        };
      }

      log(`  stdlib/${meta.key} (${jobs.length} obs)...`);
      const modRes = verifyModeB(`stdlib-${meta.key}`, libPaths, spec.entry, jobs, {
        requireZeroIdiv: meta.requireZeroIdiv,
        maxText: meta.extended ? MAX_TEXT_EXTENDED : MAX_TEXT,
        sourcesForConfirm: libSources,
      });
      report.stdlib.modules[meta.key] = {
        file: spec.name,
        profile: meta.extended ? 'extended' : 'default',
        ...extraMeta,
        ...modRes,
      };
      if (modRes.passed) report.stdlib.passedCount++;
    }
    report.stdlib.passed = report.stdlib.passedCount === report.stdlib.totalCount;

    // 5. SYNTHETIC_PARCEL (1,025/1,025 vectors + exhaustive 0..250 fuel sweep, zero idiv).
    log('Verifying SYNTHETIC_PARCEL (1,025 vectors + 0..250 fuel sweep)...');
    const parcelLibPaths = jc.SYNTHETIC_PARCEL.libs.map((src, i) => {
      const p = path.join(tmp, `parcel-lib-${i}.runelle`);
      fs.writeFileSync(p, src);
      return p;
    });
    const parcelJobs = [];
    const parcelInputs = [];
    for (let n = 0; n <= 256; n++) parcelInputs.push({ name: `len-${n}`, bytes: new Uint8Array(n).fill(255) });
    const sample = Uint8Array.of(13, 34, 7);
    for (let i = 0; i < 3; i++) {
      for (let b = 0; b <= 255; b++) {
        const c = sample.slice();
        c[i] = b;
        parcelInputs.push({ name: `sub-${i}-${b}`, bytes: c });
      }
    }
    for (const inp of parcelInputs) {
      const p = profilePure(jc.SYNTHETIC_PARCEL.entry, {
        sources: jc.SYNTHETIC_PARCEL.libs,
        input: inp.bytes,
        maxFuel: 10000,
        maxTraceEvents: 0,
      });
      parcelJobs.push({ name: `${inp.name}@10000`, bytes: inp.bytes, fuel: 10000, ...profileResultToExpected(p) });
    }
    const parcelSweepInputs = [
      { name: 'sweep-empty', bytes: new Uint8Array(0) },
      { name: 'sweep-len1', bytes: Uint8Array.of(1) },
      { name: 'sweep-len2', bytes: Uint8Array.of(1, 2) },
      { name: 'sweep-sample', bytes: sample },
      { name: 'sweep-zeros3', bytes: Uint8Array.of(0, 0, 0) },
      { name: 'sweep-max3', bytes: Uint8Array.of(255, 255, 255) },
      { name: 'sweep-len4', bytes: Uint8Array.of(1, 2, 3, 4) },
      { name: 'sweep-len256', bytes: new Uint8Array(256).fill(255) },
    ];
    for (const inp of parcelSweepInputs) {
      for (let fuel = 0; fuel <= 250; fuel++) {
        const p = profilePure(jc.SYNTHETIC_PARCEL.entry, {
          sources: jc.SYNTHETIC_PARCEL.libs,
          input: inp.bytes,
          maxFuel: fuel,
          maxTraceEvents: 0,
        });
        parcelJobs.push({ name: `${inp.name}@${fuel}`, bytes: inp.bytes, fuel, ...profileResultToExpected(p) });
      }
      parcelJobs.push({ name: `${inp.name}@10001`, bytes: inp.bytes, fuel: 10001, wantVal: FAULT_CODE.Limit, wantRem: 0n });
    }
    report.parcel = {
      vectors: parcelInputs.length,
      fuelSweepRange: '0..250',
      fuelSweepInputs: parcelSweepInputs.length,
      ...verifyModeB('parcel', parcelLibPaths, jc.SYNTHETIC_PARCEL.entry, parcelJobs, {
        requireZeroIdiv: true,
        sourcesForConfirm: jc.SYNTHETIC_PARCEL.libs,
      }),
    };

    // 6. Mode B spell-syntax geis guard (pass + trap + fuel boundaries).
    log('Verifying Mode B spell-syntax geis...');
    const geisEntry =
      'system input Bytes art checked(v:Int)->Int { geis lt(0, v) return add(v, 10) } return checked(byte(input(), 0))';
    report.modeBGeis = verifyModeB('geis-b', [], geisEntry, [
      { name: 'pass', bytes: Buffer.from([5]), fuel: 10000, wantVal: 15n },
      { name: 'trap', bytes: Buffer.from([0]), fuel: 10000, wantVal: FAULT_CODE.Limit },
      { name: 'zero-fuel', bytes: Buffer.from([5]), fuel: 0, wantVal: FAULT_CODE.Limit, wantRem: 0n },
      { name: 'over-limit', bytes: Buffer.from([5]), fuel: 10001, wantVal: FAULT_CODE.Limit, wantRem: 0n },
    ]);

    // 7. All 11/11 FAULT_PROGRAMS (exact value + exact remaining fuel across boundary cuts).
    log('Verifying all 11/11 FAULT_PROGRAMS...');
    for (const fp of jc.FAULT_PROGRAMS) {
      const libPaths = fp.libs.map((src, i) => {
        const p = path.join(tmp, `flt-${fp.name}-${i}.runelle`);
        fs.writeFileSync(p, src);
        return p;
      });
      const full = profilePure(fp.entry, {
        sources: fp.libs,
        input: fp.input,
        maxFuel: 10000,
        maxTraceEvents: 0,
      });
      const used = full.fuel.used;
      const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
      const jobs = fuels.map(fuel => {
        if (fuel > 10000) {
          return { name: `${fp.name}@${fuel}`, bytes: fp.input, fuel, wantVal: FAULT_CODE.Limit, wantRem: 0n };
        }
        const p = fuel === 10000
          ? full
          : profilePure(fp.entry, { sources: fp.libs, input: fp.input, maxFuel: fuel, maxTraceEvents: 0 });
        return { name: `${fp.name}@${fuel}`, bytes: fp.input, fuel, ...profileResultToExpected(p) };
      });
      const fpRes = verifyModeB(`flt-${fp.name}`, libPaths, fp.entry, jobs, {
        sourcesForConfirm: fp.libs,
      });
      report.faultPrograms.programs[fp.name] = fpRes;
      if (fpRes.passed) report.faultPrograms.passedCount++;
    }
    report.faultPrograms.passed = report.faultPrograms.passedCount === report.faultPrograms.totalCount;

    report.summary = buildSummary(report, tStart);
    return report;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function buildSummary(report, tStart) {
  let totalObs = 0;
  for (const m of Object.values(report.stdlib.modules || {})) totalObs += m.observations || 0;
  totalObs += report.parcel.observations || 0;
  totalObs += report.modeBGeis.observations || 0;
  for (const p of Object.values(report.faultPrograms.programs || {})) totalObs += p.observations || 0;

  const overallPassed = Boolean(
    report.compiler.withinLimit &&
    report.bootstrap.passed &&
    report.modeA.passed &&
    report.stdlib.passed &&
    report.parcel.passed &&
    report.modeBGeis.passed &&
    report.faultPrograms.passed
  );

  return {
    overallPassed,
    sourceWithinLimit: report.compiler.withinLimit,
    bootstrapFixedPoint: Boolean(report.bootstrap.passed),
    modeAPassed: Boolean(report.modeA.passed),
    stdlibPassed: `${report.stdlib.passedCount}/${report.stdlib.totalCount}`,
    stdlibFailedModules: Object.entries(report.stdlib.modules || {})
      .filter(([, m]) => !m.passed)
      .map(([k]) => k),
    parcelPassed: Boolean(report.parcel.passed),
    modeBGeisPassed: Boolean(report.modeBGeis.passed),
    faultProgramsPassed: `${report.faultPrograms.passedCount}/${report.faultPrograms.totalCount}`,
    totalModeBObservations: totalObs,
    jsonStatic: report.stdlib.modules?.json?.static || null,
    parcelStatic: report.parcel?.static || null,
    elapsedMs: Date.now() - tStart,
  };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(2);
  }

  let report;
  try {
    report = runVerification(opts);
  } catch (err) {
    report = {
      schema: 'runelle.selfhost-verify-full.v1',
      timestamp: new Date().toISOString(),
      compiler: { path: opts.compilerPath },
      fatalError: err.message,
      summary: { overallPassed: false },
    };
  }

  const outJson = JSON.stringify(report, null, 2) + '\n';
  if (opts.jsonOut) {
    fs.writeFileSync(opts.jsonOut, outJson);
  }
  process.stdout.write(outJson);
  process.exit(report.summary?.overallPassed ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = { runVerification, analyzeExecutableObject };
