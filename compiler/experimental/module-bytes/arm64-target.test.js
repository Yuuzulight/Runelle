'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { profilePure } = require('../../../tools/profiler');
const mb = require('./index');
const { executeArm64 } = require('./arm64-decode');
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
  FAULT_PROGRAMS,
} = require('./json-corpus');

test('arm64-macho and arm64-elf achieve 1,723/1,723 offline parity via independent decoder/emulator', () => {
  function verifySuite(name, entry, libs, jobs) {
    const macho = mb.compileArm64ModuleBytes(entry, libs, 'arm64-macho');
    const elf = mb.compileArm64ModuleBytes(entry, libs, 'arm64-elf');
    assert(macho.text.equals(elf.text), name + ': Mach-O and ELF64 .text differ');
    const mInfo = mb.validateArm64MachO(macho.object, macho.text);
    const eInfo = mb.validateArm64Elf(elf.object, elf.text);
    assert.equal(mInfo.cputype, 0x0100000c);
    assert.equal(mInfo.symbol, '_runelle_bytes');
    assert.equal(mInfo.relocations, 0);
    assert.equal(eInfo.machine, 183);
    assert.equal(eInfo.symbol, 'runelle_bytes');
    assert.equal(eInfo.relocations, 0);

    const wasm = mb.bindWasmModuleBytes(entry, libs);
    for (const job of jobs) {
      const arm = executeArm64(macho.text, job.fuel, job.frame, macho.type);
      const w = wasm.executeFrame(job.frame, job.fuel);
      assert.deepEqual(arm, w, `${name} ${job.label}: arm64 vs wasm`);
    }
    return jobs.length;
  }

  let total = 0;

  // 1. Streaming JSON (614 observations)
  const jsonJobs = [];
  for (const tc of JSON_CORPUS) {
    const frame = mb.encodeFrame(tc.bytes);
    const full = profilePure(STREAMING_JSON_ENTRY, { sources: [STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
    const used = full.fuel.used;
    const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
    for (const fuel of fuels) jsonJobs.push({ label: `${tc.name}@${fuel}`, frame, fuel });
  }
  total += verifySuite('json', STREAMING_JSON_ENTRY, [STDLIB_JSON], jsonJobs);

  // 2. Competing faults (66 observations)
  for (const fp of FAULT_PROGRAMS) {
    const frame = mb.encodeFrame(fp.input);
    const full = profilePure(fp.entry, { sources: fp.libs, input: fp.input, maxFuel: 10000, maxTraceEvents: 0 });
    const used = full.fuel.used;
    const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
    total += verifySuite('fault:' + fp.name, fp.entry, fp.libs, fuels.map(fuel => ({ label: `${fp.name}@${fuel}`, frame, fuel })));
  }

  // 3. Synthetic parcel (1,043 observations: 1,025 vectors + fuel cuts)
  const parcelJobs = [];
  for (let n = 0; n <= 256; n++) {
    parcelJobs.push({ label: `len-${n}`, frame: mb.encodeFrame(new Uint8Array(n).fill(255)), fuel: 10000 });
  }
  const sample = Uint8Array.of(13, 34, 7);
  for (let i = 0; i < 3; i++) {
    for (let b = 0; b <= 255; b++) {
      const inp = sample.slice();
      inp[i] = b;
      parcelJobs.push({ label: `sub-${i}-${b}`, frame: mb.encodeFrame(inp), fuel: 10000 });
    }
  }
  for (const fuel of [0, 5, 6, 7, 63, 64, 65, 10000, 10001]) {
    parcelJobs.push({ label: `sample@${fuel}`, frame: mb.encodeFrame(sample), fuel });
    parcelJobs.push({ label: `empty@${fuel}`, frame: mb.encodeFrame(new Uint8Array(0)), fuel });
  }
  total += verifySuite('parcel', SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, parcelJobs);
  assert.equal(total, 1723);

  // Structural mutation checks
  const macho = mb.compileArm64ModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'arm64-macho');
  const elf = mb.compileArm64ModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'arm64-elf');
  const badMacho = Buffer.from(macho.object); badMacho[0] ^= 1;
  assert.throws(() => mb.validateArm64MachO(badMacho), /magic/);
  const badCpu = Buffer.from(macho.object); badCpu[4] ^= 1;
  assert.throws(() => mb.validateArm64MachO(badCpu), /CPU_TYPE_ARM64/);
  const badElf = Buffer.from(elf.object); badElf[18] ^= 1;
  assert.throws(() => mb.validateArm64Elf(badElf), /EM_AARCH64/);
});
