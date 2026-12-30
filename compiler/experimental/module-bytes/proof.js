'use strict';

// 3-way parity proof runner on Linux x64:
//   Stock Interpreter (runelle/pure.js + tools/profiler.js + cli.js run-modules)
//   === Linux x64 Native (read-only mmap PROT_READ 264-byte frame in r13)
//   === Direct Wasm (import-free, 1-page memory, frame validated before entry)
//
// Proves exact result value AND exact remaining fuel on:
//   1. Unchanged stdlib/json.runelle streaming JSON entry (31 reachable functions)
//   2. Full streaming JSON corpus + fuel cuts (0, used-1, used, used+1, 10000, 10001)
//   3. Competing Bounds / Division / Overflow / Limit fault order programs
//   4. Synthetic PARCEL_INPUT.md parcel snapshot shape (all 1025 vectors + fuel cuts)
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { profilePure } = require('../../../tools/profiler');
const { run } = require('../../../runelle/pure');
const mb = require('./index');
const { assembly } = require('./linux-assembly');
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
  FAULT_PROGRAMS,
} = require('./json-corpus');

assert.equal(process.platform + '-' + process.arch, 'linux-x64', 'Requires linux-x64');

const CLI = path.resolve(__dirname, '../../../cli.js');
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-module-bytes-'));
const write = (file, data) => fs.writeFileSync(path.join(cwd, file), data);
const read = file => fs.readFileSync(path.join(cwd, file));
const opts = { cwd, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 20000, maxBuffer: 16 * 1024 * 1024 };
const tool = (name, args, input) => execFileSync(name, args, { ...opts, input });

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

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

function buildNativeProbe(name, entry, libs) {
  const lin = mb.compileLinuxModuleBytes(entry, libs, 'linux-x64');
  const asmText = assembly(lin.plan.mod);
  const refO = name + '.ref.o';
  const refBin = name + '.ref.bin';
  const slotsO = name + '.slots.o';
  const probe = name + '.probe';

  tool('as', ['--64', '-o', refO], asmText);
  assert.match(tool('readelf', ['-r', refO]).toString(), /There are no relocations/);
  tool('objcopy', ['-O', 'binary', '-j', '.text', refO, refBin]);
  const refCode = read(refBin);
  assert(refCode.equals(lin.text), name + ': machine code differs from GNU as');
  mb.validateElf(lin.object, refCode);

  const disasm = tool('objdump', ['-d', '-M', 'intel', refO]).toString();
  const r13 = mb.assertReadOnlyR13(disasm);

  write(slotsO, lin.object);
  tool('cc', ['host.o', slotsO, '-Wl,-z,noexecstack,--fatal-warnings', '-o', probe]);

  // Verify final linked executable has GNU_STACK RW (non-executable) and exact symbol bytes.
  const progHdrs = tool('readelf', ['-W', '-l', probe]).toString();
  assert.match(progHdrs, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/);
  const info = tool('readelf', ['-W', '-S', '-s', probe]).toString();
  const sym = info.match(new RegExp('^\\s*\\d+:\\s+([0-9a-f]+)\\s+(\\d+)\\s+FUNC\\s+GLOBAL\\s+DEFAULT\\s+(\\d+)\\s+' + mb.SYMBOL_NAME + '$', 'm'));
  const text = info.match(/^\s*\[\s*(\d+)\]\s+\.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+\w+\s+AX\s/m);
  assert(sym && text && sym[3] === text[1] && Number(sym[2]) === refCode.length);
  const delta = parseInt(sym[1], 16) - parseInt(text[2], 16);
  const offset = parseInt(text[3], 16) + delta;
  assert(delta >= 0 && delta + refCode.length <= parseInt(text[4], 16));
  assert.deepEqual(read(probe).subarray(offset, offset + refCode.length), refCode);

  return {
    lin,
    r13,
    runBatch(jobs) {
      // Binary request: u32 count, then count * (u32 fuel, 264-byte frame).
      const req = Buffer.alloc(4 + jobs.length * (4 + mb.FRAME_BYTES));
      req.writeUInt32LE(jobs.length, 0);
      for (let i = 0; i < jobs.length; i++) {
        const at = 4 + i * (4 + mb.FRAME_BYTES);
        req.writeUInt32LE(jobs[i].fuel >>> 0, at);
        jobs[i].frame.copy ? jobs[i].frame.copy(req, at + 4) : Buffer.from(jobs[i].frame).copy(req, at + 4);
      }
      const out = tool('./' + probe, [], req);
      assert.equal(out.length, jobs.length * 16);
      return jobs.map((_, i) => decodeNative(
        out.readBigInt64LE(16 * i),
        out.readBigUInt64LE(16 * i + 8),
        lin.type
      ));
    },
  };
}

function runCliModules(entryPath, libPaths, inputBytes) {
  const inputFile = path.join(cwd, 'cli.input');
  fs.writeFileSync(inputFile, inputBytes);
  const p = spawnSync(process.execPath, [CLI, 'run-modules', entryPath, '--input', inputFile, ...libPaths], {
    ...opts,
    encoding: 'utf8',
  });
  return { status: p.status, text: (p.stdout + p.stderr).trim() };
}

function assertInterpMatches(entry, libs, inputBytes, fuel, compiled, label) {
  if (fuel > 10000) {
    assert.equal(compiled.ok, false, label);
    assert.equal(compiled.fault, 'Limit', label);
    assert.equal(compiled.remaining, 0, label);
    return;
  }
  const p = profilePure(entry, { sources: libs, input: inputBytes, maxFuel: fuel, maxTraceEvents: 0 });
  const interpRemaining = p.fuel.remaining;
  assert.equal(compiled.remaining, interpRemaining, label + ' remaining fuel mismatch');
  if (p.fault) {
    assert.equal(compiled.ok, false, label + ' expected fault ' + p.fault.code);
    assert.equal(compiled.fault, p.fault.code, label + ' fault code mismatch');
  } else {
    assert.equal(compiled.ok, true, label + ' expected value ' + p.value);
    assert.equal(compiled.value, p.value, label + ' value mismatch');
  }
}

try {
  // Compile C host harness that maps the 264-byte frame on a hardware PROT_READ page
  // before every call to runelle_bytes(uint32_t fuel, const uint8_t *frame).
  tool('cc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', '-x', 'c', '-', '-o', 'host.o'], `
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
typedef struct { int64_t result; uint64_t remaining; } observation;
extern observation runelle_bytes(uint32_t fuel, const uint8_t *frame);
int main(void) {
  uint32_t count = 0;
  if (fread(&count, 4, 1, stdin) != 1) return 2;
  uint8_t *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (page == MAP_FAILED) return 3;
  for (uint32_t i = 0; i < count; i++) {
    uint32_t fuel = 0;
    uint8_t local[264];
    if (fread(&fuel, 4, 1, stdin) != 1) return 4;
    if (fread(local, 1, 264, stdin) != 264) return 5;
    if (mprotect(page, 4096, PROT_READ | PROT_WRITE) != 0) return 6;
    memcpy(page, local, 264);
    if (mprotect(page, 4096, PROT_READ) != 0) return 7;
    observation o = runelle_bytes(fuel, page);
    if (fwrite(&o, sizeof o, 1, stdout) != 1) return 8;
  }
  return fflush(stdout) != 0 ? 9 : 0;
}`);

  // 1. Streaming JSON over unchanged stdlib/json.runelle (31 reachable functions)
  const jsonProbe = buildNativeProbe('json', STREAMING_JSON_ENTRY, [STDLIB_JSON]);
  const jsonWasm = mb.bindWasmModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON]);
  assert.equal(jsonProbe.lin.plan.frames.length, 31);
  assert.equal(jsonWasm.plan.frames.length, 31);

  const jsonEntryFile = path.join(cwd, 'json_entry.runelle');
  const jsonLibFile = path.join(cwd, 'json_lib.runelle');
  fs.writeFileSync(jsonEntryFile, STREAMING_JSON_ENTRY);
  fs.writeFileSync(jsonLibFile, STDLIB_JSON);

  const jsonJobs = [];
  for (const tc of JSON_CORPUS) {
    const frame = mb.encodeFrame(tc.bytes);
    const full = profilePure(STREAMING_JSON_ENTRY, { sources: [STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
    const used = full.fuel.used;
    // Check exact expected outcome from corpus.
    if (tc.expected === 'Limit') {
      assert.equal(full.fault?.code, 'Limit', tc.name);
    } else {
      assert.equal(full.fault, undefined, tc.name);
      assert.equal(full.value, tc.expected, tc.name);
    }
    // Check stock CLI run-modules agreement on every corpus entry.
    const cliOut = runCliModules(jsonEntryFile, [jsonLibFile], tc.bytes);
    if (tc.expected === 'Limit') {
      assert.equal(cliOut.status, 1, tc.name);
      assert.equal(cliOut.text, 'Limit', tc.name);
    } else {
      assert.equal(cliOut.status, 0, tc.name + ': ' + cliOut.text);
      assert.equal(cliOut.text, String(tc.expected), tc.name);
    }
    // Test default + boundary fuel cuts: 0, used-1, used, used+1, 10000, 10001.
    const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
    for (const fuel of fuels) {
      jsonJobs.push({ label: `${tc.name}@fuel=${fuel}`, bytes: tc.bytes, frame, fuel });
    }
  }

  const jsonNativeResults = jsonProbe.runBatch(jsonJobs);
  for (let i = 0; i < jsonJobs.length; i++) {
    const job = jsonJobs[i];
    const nat = jsonNativeResults[i];
    const wasm = jsonWasm.executeFrame(job.frame, job.fuel);
    assert.deepEqual(nat, wasm, job.label + ' native vs wasm');
    assertInterpMatches(STREAMING_JSON_ENTRY, [STDLIB_JSON], job.bytes, job.fuel, nat, job.label);
  }
  console.log(
    `[json] 31 frames | ${JSON_CORPUS.length} corpus cases | ${jsonJobs.length} 3-way observations | ` +
    `x64 .text=${jsonProbe.lin.text.length}B ELF=${jsonProbe.lin.object.length}B | ` +
    `wasm=${jsonWasm.bytes.length}B | r13=${JSON.stringify(jsonProbe.r13)}`
  );

  // 2. Competing faults (Bounds / Division / Overflow / Limit)
  let faultObs = 0;
  for (let idx = 0; idx < FAULT_PROGRAMS.length; idx++) {
    const fp = FAULT_PROGRAMS[idx];
    const probe = buildNativeProbe('fault' + idx, fp.entry, fp.libs);
    const wasm = mb.bindWasmModuleBytes(fp.entry, fp.libs);
    const frame = mb.encodeFrame(fp.input);
    const full = profilePure(fp.entry, { sources: fp.libs, input: fp.input, maxFuel: 10000, maxTraceEvents: 0 });
    const used = full.fuel.used;
    const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
    const jobs = fuels.map(fuel => ({ fuel, frame }));
    const nats = probe.runBatch(jobs);
    for (let i = 0; i < jobs.length; i++) {
      const label = `${fp.name}@fuel=${jobs[i].fuel}`;
      const w = wasm.executeFrame(frame, jobs[i].fuel);
      assert.deepEqual(nats[i], w, label + ' native vs wasm');
      assertInterpMatches(fp.entry, fp.libs, fp.input, jobs[i].fuel, nats[i], label);
      faultObs++;
    }
  }
  console.log(`[faults] ${FAULT_PROGRAMS.length} programs | ${faultObs} 3-way observations`);

  // 3. Synthetic PARCEL_INPUT.md parcel snapshot shape (all 1025 vectors + fuel cuts)
  const parcelProbe = buildNativeProbe('parcel', SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs);
  const parcelWasm = mb.bindWasmModuleBytes(SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs);
  assert.equal(parcelProbe.lin.plan.frames.length, 5);
  const parcelJobs = [];
  for (let n = 0; n <= 256; n++) {
    const input = new Uint8Array(n).fill(255);
    parcelJobs.push({ input, frame: mb.encodeFrame(input), fuel: 10000, label: `parcel-len-${n}` });
  }
  const sample = Uint8Array.of(13, 34, 7);
  for (let i = 0; i < 3; i++) {
    for (let b = 0; b <= 255; b++) {
      const input = sample.slice();
      input[i] = b;
      parcelJobs.push({ input, frame: mb.encodeFrame(input), fuel: 10000, label: `parcel-sub-${i}-${b}` });
    }
  }
  // Fuel cuts on sample (length 3, 64 visits) and empty (length 0, 6 visits)
  for (const fuel of [0, 5, 6, 7, 63, 64, 65, 10000, 10001]) {
    parcelJobs.push({ input: sample, frame: mb.encodeFrame(sample), fuel, label: `parcel-sample@${fuel}` });
    parcelJobs.push({ input: new Uint8Array(0), frame: mb.encodeFrame(new Uint8Array(0)), fuel, label: `parcel-empty@${fuel}` });
  }
  const parcelNats = parcelProbe.runBatch(parcelJobs);
  for (let i = 0; i < parcelJobs.length; i++) {
    const job = parcelJobs[i];
    const w = parcelWasm.executeFrame(job.frame, job.fuel);
    assert.deepEqual(parcelNats[i], w, job.label + ' native vs wasm');
    if (job.fuel === 10000) {
      const want = job.input.length === 3
        ? 570 + 65 * Array.from(job.input, x => Math.ceil(x / 10)).reduce((a, b) => a + b)
        : -1;
      assert.equal(run(SYNTHETIC_PARCEL.entry, job.input, SYNTHETIC_PARCEL.libs), want, job.label);
      assert.equal(parcelNats[i].ok, true);
      assert.equal(parcelNats[i].value, want);
    } else {
      assertInterpMatches(SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, job.input, job.fuel, parcelNats[i], job.label);
    }
  }
  console.log(
    `[parcel] 5 frames | ${parcelJobs.length} 3-way observations (1025 vectors + fuel cuts) | ` +
    `x64 ELF=${parcelProbe.lin.object.length}B | wasm=${parcelWasm.bytes.length}B`
  );
  console.log('ALL 3-WAY PARITY CHECKS PASSED (Stock Interpreter === Linux x64 Native === Direct Wasm)');
} finally {
  fs.rmSync(cwd, { recursive: true, force: true });
}
