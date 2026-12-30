'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { profilePure } = require('../../../tools/profiler');
const mb = require('./index');
const { compileLinuxModuleBytesOpt } = require('./linux-x64-opt');
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
  FAULT_PROGRAMS,
} = require('./json-corpus');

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

function verifyOptProgram(cwd, hostO, name, entry, libs, jobs) {
  const opt = compileLinuxModuleBytesOpt(entry, libs, 'linux-x64');
  const base = mb.compileLinuxModuleBytes(entry, libs, 'linux-x64');
  mb.validateElf(opt.object, opt.text);
  assert(opt.text.length <= base.text.length, `${name}: opt text (${opt.text.length}) larger than base (${base.text.length})`);

  const oPath = path.join(cwd, name + '.opt.o');
  const probePath = path.join(cwd, name + '.opt.probe');
  fs.writeFileSync(oPath, opt.object);
  const disasm = execFileSync('objdump', ['-d', '-M', 'intel', oPath], { encoding: 'utf8' });
  mb.assertReadOnlyR13(disasm);
  execFileSync('gcc', [hostO, oPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', probePath]);

  const req = Buffer.alloc(4 + jobs.length * 268);
  req.writeUInt32LE(jobs.length, 0);
  for (let i = 0; i < jobs.length; i++) {
    req.writeUInt32LE(jobs[i].fuel >>> 0, 4 + i * 268);
    Buffer.from(jobs[i].frame).copy(req, 8 + i * 268);
  }
  const out = execFileSync(probePath, [], { input: req, maxBuffer: 16 * 1024 * 1024 });
  const wasm = mb.bindWasmModuleBytes(entry, libs);

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const nat = decodeNative(out.readBigInt64LE(16 * i), out.readBigUInt64LE(16 * i + 8), opt.type);
    const w = wasm.executeFrame(job.frame, job.fuel);
    assert.deepEqual(nat, w, `${name} #${i} (${job.label}) opt vs wasm`);
    if (job.fuel <= 10000) {
      const p = profilePure(entry, { sources: libs, input: job.bytes, maxFuel: job.fuel, maxTraceEvents: 0 });
      assert.equal(nat.remaining, p.fuel.remaining, `${name} #${i} (${job.label}) remaining fuel`);
      if (p.fault) {
        assert.equal(nat.ok, false, `${name} #${i} (${job.label}) expected fault ${p.fault.code}`);
        assert.equal(nat.fault, p.fault.code, `${name} #${i} (${job.label}) fault code`);
      } else {
        assert.equal(nat.ok, true, `${name} #${i} (${job.label}) expected value ${p.value}`);
        assert.equal(nat.value, p.value, `${name} #${i} (${job.label}) value`);
      }
    }
  }
}

test('linux-x64-opt matches Wasm and interpreter exactly across JSON, faults, parcel, and edge cases', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-opt-test-'));
  try {
    const hostO = path.join(cwd, 'host.o');
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', '-x', 'c', '-', '-o', hostO], {
      input: `
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
typedef struct { int64_t result; uint64_t remaining; } obs;
extern obs runelle_bytes(uint32_t fuel, const uint8_t *frame);
int main(void) {
  uint32_t count = 0;
  if (fread(&count, 4, 1, stdin) != 1) return 2;
  uint8_t *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  for (uint32_t i = 0; i < count; i++) {
    uint32_t fuel = 0; uint8_t local[264];
    if (fread(&fuel, 4, 1, stdin) != 1) return 4;
    if (fread(local, 1, 264, stdin) != 264) return 5;
    mprotect(page, 4096, PROT_READ | PROT_WRITE);
    memcpy(page, local, 264);
    mprotect(page, 4096, PROT_READ);
    obs o = runelle_bytes(fuel, page);
    fwrite(&o, sizeof o, 1, stdout);
  }
  return 0;
}`,
    });

    // 1. Streaming JSON (all 103 corpus entries + boundary fuel cuts = 614 obs)
    const jsonJobs = [];
    for (const tc of JSON_CORPUS) {
      const frame = mb.encodeFrame(tc.bytes);
      const used = profilePure(STREAMING_JSON_ENTRY, { sources: [STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 }).fuel.used;
      for (const fuel of [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])]) {
        jsonJobs.push({ label: `${tc.name}@${fuel}`, bytes: tc.bytes, frame, fuel });
      }
    }
    verifyOptProgram(cwd, hostO, 'json', STREAMING_JSON_ENTRY, [STDLIB_JSON], jsonJobs);

    // 2. All 11 competing fault programs + boundary fuel cuts (66 obs)
    for (let idx = 0; idx < FAULT_PROGRAMS.length; idx++) {
      const fp = FAULT_PROGRAMS[idx];
      const frame = mb.encodeFrame(fp.input);
      const used = profilePure(fp.entry, { sources: fp.libs, input: fp.input, maxFuel: 10000, maxTraceEvents: 0 }).fuel.used;
      const jobs = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])].map(fuel => ({
        label: `${fp.name}@${fuel}`,
        bytes: fp.input,
        frame,
        fuel,
      }));
      verifyOptProgram(cwd, hostO, 'fault' + idx, fp.entry, fp.libs, jobs);
    }

    // 3. Parcel (all 1,025 vectors + fuel cuts = 1,043 obs)
    const parcelJobs = [];
    for (let n = 0; n <= 256; n++) {
      const b = new Uint8Array(n).fill(255);
      parcelJobs.push({ label: `len-${n}`, bytes: b, frame: mb.encodeFrame(b), fuel: 10000 });
    }
    const sample = Uint8Array.of(13, 34, 7);
    for (let i = 0; i < 3; i++) {
      for (let v = 0; v <= 255; v++) {
        const b = sample.slice();
        b[i] = v;
        parcelJobs.push({ label: `sub-${i}-${v}`, bytes: b, frame: mb.encodeFrame(b), fuel: 10000 });
      }
    }
    for (const fuel of [0, 5, 6, 7, 63, 64, 65, 10000, 10001]) {
      parcelJobs.push({ label: `sample@${fuel}`, bytes: sample, frame: mb.encodeFrame(sample), fuel });
      parcelJobs.push({ label: `empty@${fuel}`, bytes: new Uint8Array(0), frame: mb.encodeFrame(new Uint8Array(0)), fuel });
    }
    verifyOptProgram(cwd, hostO, 'parcel', SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, parcelJobs);

    // 4. Targeted optimizer edge cases:
    //    - div by -1, 0, +2 (including INT_MIN via sub(-2147483647, 1))
    //    - lt(imm, x) operand swap + fused `if`
    //    - not(...) fused into `if`
    //    - sub(spilled, eax) non-commutative rhs-in-eax
    //    - high slot count (>32 spilled/disp32)
    //    - repeat with computed count
    const edgeCases = [
      {
        name: 'div-neg1-intmin',
        entry: 'program input Bytes fn d(x:Int,y:Int)->Int{return div(x,y)} return if eq(byte(input(),0),0){d(-2147483648,-1)}else{if eq(byte(input(),0),1){d(-2147483648,2)}else{d(byte(input(),0),0)}}',
        libs: [],
        inputs: [Uint8Array.of(0), Uint8Array.of(1), Uint8Array.of(5)],
      },
      {
        name: 'lt-swap-and-not-if',
        entry: 'program input Bytes fn f(x:Int)->Int{return if not(lt(10,x)){if lt(100,add(x,200)){11}else{22}}else{33}} return f(byte(input(),0))',
        libs: [],
        inputs: [Uint8Array.of(0), Uint8Array.of(10), Uint8Array.of(11), Uint8Array.of(255)],
      },
      {
        name: 'sub-rhs-in-eax',
        entry: 'program input Bytes return sub(add(byte(input(),0),100),mul(byte(input(),1),3))',
        libs: [],
        inputs: [Uint8Array.of(50, 20), Uint8Array.of(0, 100)],
      },
      {
        name: 'repeat-computed-count',
        entry: 'program input Bytes fn step(s:Int,i:Int)->Int{return add(s,byte(input(),i))} return repeat(sub(length(input()),1),10,step)',
        libs: [],
        inputs: [Uint8Array.of(1, 2, 3, 4), Uint8Array.of(9), new Uint8Array(0)],
      },
      {
        name: 'multi-arg-call-eax-last',
        entry: 'program input Bytes fn combine(a:Int,b:Int,c:Int)->Int{return add(mul(a,100),add(mul(b,10),c))} return combine(byte(input(),0),byte(input(),1),add(byte(input(),2),7))',
        libs: [],
        inputs: [Uint8Array.of(1, 2, 3), Uint8Array.of(9, 8, 7)],
      },
      {
        name: 'high-slots-disp32',
        entry: 'program input Bytes return ' + (() => {
          const leaves = Array.from({ length: 16 }, (_, i) =>
            i === 0 ? 'byte(input(), 0)' : i % 2 === 0 ? 'add(1, 2)' : 'length(input())'
          );
          const sumTree = arr => arr.length === 1 ? arr[0] : `add(${sumTree(arr.slice(0, arr.length >> 1))}, ${sumTree(arr.slice(arr.length >> 1))})`;
          return sumTree([...leaves, ...leaves.slice(1).map(() => 'add(2, 3)')]);
        })(),
        libs: [],
        inputs: [Uint8Array.of(5, 6, 7), Uint8Array.of(255)],
      },
    ];
    for (const ec of edgeCases) {
      const jobs = [];
      for (const inp of ec.inputs) {
        const frame = mb.encodeFrame(inp);
        const used = profilePure(ec.entry, { sources: ec.libs, input: inp, maxFuel: 10000, maxTraceEvents: 0 }).fuel.used;
        for (const fuel of [...new Set([0, Math.max(0, used - 1), used, 10000])]) {
          jobs.push({ label: `${ec.name}@${fuel}`, bytes: inp, frame, fuel });
        }
      }
      verifyOptProgram(cwd, hostO, ec.name, ec.entry, ec.libs, jobs);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
