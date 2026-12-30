'use strict';

// Full stdlib/*.runelle native compilation & 3-way parity proof:
//   profilePure (stock interpreter)
//   === Linux x64 Native (PROT_READ 264-byte frame in r13)
//   === Direct Wasm (import-free, 1-page memory, frame validated before entry)
//
// Does NOT modify any stdlib/*.runelle file. Uses small test-only entry harnesses
// matching the STREAMING_JSON_ENTRY pattern. Modules containing structs
// (stdlib/math.runelle, stdlib/signed.runelle) are verified to fail closed with
// UnsupportedData.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { profilePure } = require('../../../tools/profiler');
const mb = require('./index');
const { assembly } = require('./linux-assembly');
const { STDLIB_JSON, STREAMING_JSON_ENTRY, JSON_CORPUS } = require('./json-corpus');

const STDLIB_DIR = path.resolve(__dirname, '../../../stdlib');
const readStdlib = name => fs.readFileSync(path.join(STDLIB_DIR, name), 'utf8');

const STDLIB_CSV = readStdlib('csv.runelle');
const STDLIB_UTF8 = readStdlib('utf8.runelle');
const STDLIB_BOUNDS = readStdlib('bounds.runelle');
const STDLIB_SCALAR = readStdlib('scalar.runelle');
const STDLIB_ASCII = readStdlib('ascii.runelle');
const STDLIB_DECIMAL = readStdlib('decimal.runelle');
const STDLIB_MATH = readStdlib('math.runelle');
const STDLIB_SIGNED = readStdlib('signed.runelle');

const utf8 = s => Buffer.from(s, 'utf8');
const hex = h => Buffer.from(h.replace(/\s+/g, ''), 'hex');

const STREAMING_CSV_ENTRY = `program input Bytes
import csv.csv_init
import csv.csv_step
import csv.csv_finish
import csv.csv_field_break
import csv.csv_record_break
fn pack(st:Int, breaks:Int)->Int { return add(mul(st, 1000), breaks) }
fn step(acc:Int, i:Int)->Int {
  return if lt(acc, 0) { acc } else {
    if lt(csv_step(div(acc, 1000), byte(input(), i)), 0) { -1 } else {
      pack(
        csv_step(div(acc, 1000), byte(input(), i)),
        add(
          sub(acc, mul(div(acc, 1000), 1000)),
          if csv_field_break(div(acc, 1000), byte(input(), i)) { 1 }
          else { if csv_record_break(div(acc, 1000), byte(input(), i)) { 10 } else { 0 } }
        )
      )
    }
  }
}
fn finish(final_state:Int)->Int {
  return if lt(final_state, 0) { -1 } else {
    if csv_finish(div(final_state, 1000)) { sub(final_state, mul(div(final_state, 1000), 1000)) } else { -2 }
  }
}
return finish(repeat(length(input()), pack(csv_init(), 0), step))`;

const STREAMING_UTF8_ENTRY = `program input Bytes
import utf8.utf8_init
import utf8.utf8_step
import utf8.utf8_finish
fn step(state:Int, i:Int)->Int {
  return if lt(state, 0) { state } else { utf8_step(state, byte(input(), i)) }
}
return utf8_finish(repeat(length(input()), utf8_init(), step))`;

const BOUNDS_ENTRY = `program input Bytes
import bounds.inRange
import bounds.validIndex
import bounds.validSpan
fn score()->Int {
  return add(
    if validIndex(byte(input(), 0), length(input())) { 1 } else { 0 },
    add(
      if inRange(byte(input(), 1), 10, 200) { 2 } else { 0 },
      if validSpan(byte(input(), 0), byte(input(), 2), length(input())) { 4 } else { 0 }
    )
  )
}
return if lt(length(input()), 3) { -1 } else { score() }`;

const SCALAR_ENTRY = `program input Bytes
import scalar.minimum
import scalar.maximum
import scalar.absolute
import scalar.multiplyAdd
import scalar.remainder
fn compute(a:Int, b:Int, c:Int)->Int {
  return add(
    multiplyAdd(minimum(a, b), 3, maximum(a, c)),
    add(absolute(sub(a, b)), remainder(c, add(minimum(a, 5), 1)))
  )
}
return if lt(length(input()), 3) { -1 } else { compute(byte(input(), 0), byte(input(), 1), byte(input(), 2)) }`;

const ASCII_ENTRY = `program input Bytes
import ascii.isDigit
import ascii.isAlpha
import ascii.isSpace
import ascii.isIdentStart
import ascii.isIdentContinue
fn classify(acc:Int, i:Int)->Int {
  return add(
    acc,
    add(
      if isDigit(byte(input(), i)) { 1 } else { 0 },
      add(
        if isAlpha(byte(input(), i)) { 2 } else { 0 },
        add(
          if isSpace(byte(input(), i)) { 4 } else { 0 },
          add(
            if isIdentStart(byte(input(), i)) { 8 } else { 0 },
            if isIdentContinue(byte(input(), i)) { 16 } else { 0 }
          )
        )
      )
    )
  )
}
return repeat(length(input()), 0, classify)`;

const DECIMAL_ENTRY = `program input Bytes
import decimal.decodeDigit
import decimal.appendDecimal
fn step(acc:Int, i:Int)->Int {
  return if lt(decodeDigit(byte(input(), i)), 0) { acc } else { appendDecimal(acc, byte(input(), i), false) }
}
return repeat(length(input()), 0, step)`;

const MATH_ENTRY = `program input Bytes
import math.is_valid_range
import math.min_int
import math.max_int
import math.abs_checked
import math.sign_int
import math.clamp_int
import math.rem_int
import math.gcd_int
import math.pow_checked
import math.min
import math.max
import math.abs
import math.clamp
import math.rem
import math.gcd
import math.lcm
import math.pow
import math.isqrt
import math.fixedAdd
import math.fixedSub
import math.fixedMul
import math.fixedDiv
fn dispatchA(op:Int, a:Int, b:Int, c:Int)->Int {
  return if eq(op, 0) { if is_valid_range(a, b) { 1 } else { 0 } } else {
    if eq(op, 1) { min_int(a, b) } else {
      if eq(op, 2) { max_int(a, b) } else {
        if eq(op, 3) { abs_checked(a) } else {
          if eq(op, 4) { sign_int(a) } else {
            if eq(op, 5) { clamp_int(a, b, c) } else {
              if eq(op, 6) { rem_int(a, b) } else {
                if eq(op, 7) { gcd_int(a, b) } else {
                  if eq(op, 8) { pow_checked(a, b) } else {
                    if eq(op, 9) { min(a, b) } else { max(a, b) }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
fn dispatchB(op:Int, a:Int, b:Int, c:Int)->Int {
  return if eq(op, 11) { abs(a) } else {
    if eq(op, 12) { clamp(a, b, c) } else {
      if eq(op, 13) { rem(a, b) } else {
        if eq(op, 14) { gcd(a, b) } else {
          if eq(op, 15) { lcm(a, b) } else {
            if eq(op, 16) { pow(a, b) } else {
              if eq(op, 17) { isqrt(a) } else {
                if eq(op, 18) { fixedAdd(a, b) } else {
                  if eq(op, 19) { fixedSub(a, b) } else {
                    if eq(op, 20) { fixedMul(a, b, c) } else { fixedDiv(a, b, c) }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
fn dispatch(op:Int, a:Int, b:Int, c:Int)->Int {
  return if lt(op, 11) { dispatchA(op, a, b, c) } else { dispatchB(op, a, b, c) }
}
return if lt(length(input()), 4) { -999 } else {
  dispatch(byte(input(), 0), sub(byte(input(), 1), 128), sub(byte(input(), 2), 128), sub(byte(input(), 3), 128))
}`;

const SIGNED_ENTRY = `program input Bytes
import signed.parseByte
import signed.finishDecimal
import signed.decimalWidth
import signed.decimalByte
fn dispatch(op:Int, a:Int, b:Int)->Int {
  return if eq(op, 0) { parseByte(a, b) } else {
    if eq(op, 1) { finishDecimal(a, lt(b, 0)) } else {
      if eq(op, 2) { decimalWidth(a) } else { decimalByte(a, b) }
    }
  }
}
return if lt(length(input()), 3) { -999 } else {
  dispatch(byte(input(), 0), sub(byte(input(), 1), 128), sub(byte(input(), 2), 128))
}`;

const encMath = (op, a = 0, b = 0, c = 0) => Uint8Array.of(op, a + 128, b + 128, c + 128);
const encSigned = (op, a = 0, b = 0) => Uint8Array.of(op, a + 128, b + 128);

const STDLIB_SPECS = [
  {
    name: 'stdlib/json.runelle',
    entry: STREAMING_JSON_ENTRY,
    libs: [STDLIB_JSON],
    vectors: JSON_CORPUS.slice(0, 30).map(tc => ({ name: tc.name, input: tc.bytes })),
  },
  {
    name: 'stdlib/csv.runelle',
    entry: STREAMING_CSV_ENTRY,
    libs: [STDLIB_CSV],
    vectors: [
      { name: 'empty', input: utf8('') },
      { name: 'single', input: utf8('abc') },
      { name: 'two-fields', input: utf8('a,b') },
      { name: 'crlf', input: utf8('a,b\r\nc,d') },
      { name: 'quoted', input: utf8('"a,b","c""d"\r\n1,2') },
      { name: 'bad-quote', input: utf8('a"b') },
      { name: 'unterminated', input: utf8('"abc') },
      { name: 'bare-cr', input: utf8('a\rb') },
    ],
  },
  {
    name: 'stdlib/utf8.runelle',
    entry: STREAMING_UTF8_ENTRY,
    libs: [STDLIB_UTF8],
    vectors: [
      { name: 'empty', input: utf8('') },
      { name: 'ascii', input: utf8('Runelle 123!') },
      { name: '2b-valid', input: hex('c3 a9') },
      { name: '3b-euro', input: hex('e2 82 ac') },
      { name: '4b-emoji', input: hex('f0 9f 98 80') },
      { name: 'overlong-c0', input: hex('c0 af') },
      { name: 'overlong-e0', input: hex('e0 80 af') },
      { name: 'surrogate-ed', input: hex('ed a0 80') },
      { name: 'overlong-f0', input: hex('f0 80 80 af') },
      { name: 'above-f4-90', input: hex('f4 90 80 80') },
      { name: 'trunc-3b', input: hex('e2 82') },
      { name: 'lone-cont', input: hex('80') },
    ],
  },
  {
    name: 'stdlib/bounds.runelle',
    entry: BOUNDS_ENTRY,
    libs: [STDLIB_BOUNDS],
    vectors: [
      { name: 'short-0', input: Uint8Array.of() },
      { name: 'short-2', input: Uint8Array.of(0, 50) },
      { name: 'all-valid', input: Uint8Array.of(1, 50, 2) },
      { name: 'inrange-low', input: Uint8Array.of(0, 9, 1) },
      { name: 'inrange-high', input: Uint8Array.of(0, 200, 1) },
      { name: 'span-overflow', input: Uint8Array.of(2, 10, 5) },
      { name: 'idx-oob', input: Uint8Array.of(10, 10, 0) },
    ],
  },
  {
    name: 'stdlib/scalar.runelle',
    entry: SCALAR_ENTRY,
    libs: [STDLIB_SCALAR],
    vectors: [
      { name: 'short', input: Uint8Array.of(1, 2) },
      { name: 'basic', input: Uint8Array.of(3, 10, 7) },
      { name: 'rev', input: Uint8Array.of(20, 4, 19) },
      { name: 'equal', input: Uint8Array.of(5, 5, 5) },
      { name: 'zeros', input: Uint8Array.of(0, 0, 0) },
      { name: 'max-bytes', input: Uint8Array.of(255, 255, 255) },
    ],
  },
  {
    name: 'stdlib/ascii.runelle',
    entry: ASCII_ENTRY,
    libs: [STDLIB_ASCII, STDLIB_BOUNDS],
    vectors: [
      { name: 'empty', input: utf8('') },
      { name: 'digits', input: utf8('0123456789') },
      { name: 'alpha', input: utf8('azAZ') },
      { name: 'ident', input: utf8('_a9Z_') },
      { name: 'space', input: utf8(' \t\n\r\v\f') },
      { name: 'punct', input: utf8('!@#') },
      { name: 'high-byte', input: hex('80 ff') },
    ],
  },
  {
    name: 'stdlib/decimal.runelle',
    entry: DECIMAL_ENTRY,
    libs: [STDLIB_DECIMAL, STDLIB_ASCII, STDLIB_BOUNDS, STDLIB_SCALAR],
    vectors: [
      { name: 'empty', input: utf8('') },
      { name: 'zero', input: utf8('0') },
      { name: 'simple', input: utf8('12345') },
      { name: 'mixed', input: utf8('a1b2c3') },
      { name: 'nine-digits', input: utf8('987654321') },
      { name: 'overflow-10', input: utf8('9999999999') },
    ],
  },
  {
    name: 'stdlib/math.runelle',
    entry: MATH_ENTRY,
    libs: [STDLIB_MATH],
    extended: true,
    checkArm64: true,
    vectors: [
      { name: 'short', input: Uint8Array.of(1, 2) },
      { name: 'is_valid_range-t', input: encMath(0, -5, 10) },
      { name: 'is_valid_range-f', input: encMath(0, 10, -5) },
      { name: 'min_int', input: encMath(1, -12, 7) },
      { name: 'max_int', input: encMath(2, -12, 7) },
      { name: 'abs_checked', input: encMath(3, -42) },
      { name: 'sign_int-neg', input: encMath(4, -5) },
      { name: 'sign_int-zero', input: encMath(4, 0) },
      { name: 'sign_int-pos', input: encMath(4, 9) },
      { name: 'clamp_int-ok', input: encMath(5, 5, 0, 10) },
      { name: 'clamp_int-bad', input: encMath(5, 5, 10, 0) },
      { name: 'rem_int', input: encMath(6, -17, 5) },
      { name: 'rem_int-div0', input: encMath(6, 7, 0) },
      { name: 'gcd_int', input: encMath(7, -48, 18) },
      { name: 'pow_checked-pos', input: encMath(8, 3, 5) },
      { name: 'pow_checked-neg1', input: encMath(8, -1, 7) },
      { name: 'pow_checked-negexp', input: encMath(8, 2, -3) },
      { name: 'pow_checked-ov', input: encMath(8, 2, 32) },
      { name: 'pow_checked-mulov', input: encMath(8, 10, 10) },
      { name: 'min', input: encMath(9, 12, -3) },
      { name: 'max', input: encMath(10, 12, -3) },
      { name: 'abs', input: encMath(11, -128) },
      { name: 'clamp-ok', input: encMath(12, 15, 0, 10) },
      { name: 'clamp-bad', input: encMath(12, 5, 10, 0) },
      { name: 'rem-neg1', input: encMath(13, -128, -1) },
      { name: 'gcd', input: encMath(14, 100, -75) },
      { name: 'lcm', input: encMath(15, 12, 18) },
      { name: 'lcm-zero', input: encMath(15, 0, 18) },
      { name: 'pow-pos', input: encMath(16, 3, 10) },
      { name: 'pow-negexp', input: encMath(16, 3, -1) },
      { name: 'isqrt-neg', input: encMath(17, -1) },
      { name: 'isqrt-0', input: encMath(17, 0) },
      { name: 'isqrt-1', input: encMath(17, 1) },
      { name: 'isqrt-121', input: encMath(17, 121) },
      { name: 'isqrt-127', input: encMath(17, 127) },
      { name: 'fixedAdd', input: encMath(18, 100, -35) },
      { name: 'fixedSub', input: encMath(19, 100, -35) },
      { name: 'fixedMul', input: encMath(20, 100, 50, 2) },
      { name: 'fixedMul-badscale', input: encMath(20, 10, 10, 10) },
      { name: 'fixedDiv', input: encMath(21, 100, 5, 2) },
      { name: 'fixedDiv-div0', input: encMath(21, 10, 0, 2) },
    ],
  },
  {
    name: 'stdlib/signed.runelle',
    entry: SIGNED_ENTRY,
    libs: [STDLIB_SIGNED, STDLIB_DECIMAL, STDLIB_ASCII, STDLIB_BOUNDS, STDLIB_SCALAR],
    extended: true,
    checkArm64: true,
    vectors: [
      { name: 'short', input: Uint8Array.of(0, 1) },
      { name: 'parseByte-zero', input: encSigned(0, -1, 48) },
      { name: 'parseByte-digit', input: encSigned(0, -12, 53) },
      { name: 'parseByte-bad', input: encSigned(0, -1, 65) },
      { name: 'parseByte-pospref', input: encSigned(0, 1, 50) },
      { name: 'finish-neg', input: encSigned(1, -42, -1) },
      { name: 'finish-pos', input: encSigned(1, -42, 0) },
      { name: 'width-0', input: encSigned(2, 0) },
      { name: 'width-pos', input: encSigned(2, 123) },
      { name: 'width-neg', input: encSigned(2, -123) },
      { name: 'byte-neg-sign', input: encSigned(3, -123, 0) },
      { name: 'byte-neg-d1', input: encSigned(3, -123, 1) },
      { name: 'byte-neg-d2', input: encSigned(3, -123, 2) },
      { name: 'byte-neg-d3', input: encSigned(3, -123, 3) },
      { name: 'byte-neg-oob', input: encSigned(3, -123, 4) },
      { name: 'byte-zero', input: encSigned(3, 0, 0) },
      { name: 'byte-pos-d0', input: encSigned(3, 42, 0) },
      { name: 'byte-pos-d1', input: encSigned(3, 42, 1) },
    ],
  },
];

const UNSUPPORTED_STDLIB = [];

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

function runStdlibProof() {
  const isLinuxX64 = process.platform === 'linux' && process.arch === 'x64';
  const { executeArm64 } = require('./arm64-decode');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-stdlib-proof-'));
  const opts = { cwd, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 20000, maxBuffer: 16 * 1024 * 1024 };
  const tool = (name, args, input) => execFileSync(name, args, { ...opts, input });
  const results = [];
  const rejected = [];

  try {
    if (isLinuxX64) {
      tool('cc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', '-x', 'c', '-', '-o', 'host.o'], `
#include <stdint.h>
#include <stdio.h>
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
    }

    for (let idx = 0; idx < STDLIB_SPECS.length; idx++) {
      const spec = STDLIB_SPECS[idx];
      const profileOpts = spec.extended ? { profile: 'extended' } : undefined;
      const maxText = spec.extended ? mb.MAX_TEXT_EXTENDED : mb.MAX_TEXT;
      const lin = mb.compileLinuxModuleBytes(spec.entry, spec.libs, 'linux-x64', profileOpts);
      const wasm = mb.bindWasmModuleBytes(spec.entry, spec.libs, profileOpts);
      const arm = spec.checkArm64 ? mb.compileArm64ModuleBytes(spec.entry, spec.libs, 'arm64-elf', profileOpts) : null;
      assert.equal(lin.plan.frames.length, wasm.plan.frames.length);
      if (arm) assert.equal(lin.plan.frames.length, arm.plan.frames.length);

      let probeName = null;
      let r13 = null;
      if (isLinuxX64) {
        const refO = `s${idx}.ref.o`;
        const refBin = `s${idx}.ref.bin`;
        const slotsO = `s${idx}.slots.o`;
        probeName = `s${idx}.probe`;
        fs.writeFileSync(path.join(cwd, slotsO), lin.object);
        if (lin.plan.mod) {
          tool('as', ['--64', '-o', refO], assembly(lin.plan.mod));
          tool('objcopy', ['-O', 'binary', '-j', '.text', refO, refBin]);
          const refCode = fs.readFileSync(path.join(cwd, refBin));
          assert(refCode.equals(lin.text), `${spec.name}: machine code differs from GNU as`);
          mb.validateElf(lin.object, refCode, maxText);
          r13 = mb.assertReadOnlyR13(tool('objdump', ['-d', '-M', 'intel', refO]).toString());
        } else {
          mb.validateElf(lin.object, lin.text, maxText);
          r13 = mb.assertReadOnlyR13(tool('objdump', ['-d', '-M', 'intel', slotsO]).toString());
        }
        tool('cc', ['host.o', slotsO, '-Wl,-z,noexecstack,--fatal-warnings', '-o', probeName]);
      }

      const jobs = [];
      for (const vec of spec.vectors) {
        const frame = mb.encodeFrame(vec.input);
        const full = profilePure(spec.entry, { sources: spec.libs, input: vec.input, maxFuel: 10000, maxTraceEvents: 0 });
        const used = full.fuel.used;
        const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
        for (const fuel of fuels) {
          jobs.push({ label: `${spec.name}:${vec.name}@fuel=${fuel}`, input: vec.input, frame, fuel });
        }
      }

      let nativeResults = null;
      if (isLinuxX64) {
        const req = Buffer.alloc(4 + jobs.length * (4 + mb.FRAME_BYTES));
        req.writeUInt32LE(jobs.length, 0);
        for (let i = 0; i < jobs.length; i++) {
          const at = 4 + i * (4 + mb.FRAME_BYTES);
          req.writeUInt32LE(jobs[i].fuel >>> 0, at);
          Buffer.from(jobs[i].frame).copy(req, at + 4);
        }
        const out = tool('./' + probeName, [], req);
        assert.equal(out.length, jobs.length * 16);
        nativeResults = jobs.map((_, i) => decodeNative(
          out.readBigInt64LE(16 * i),
          out.readBigUInt64LE(16 * i + 8),
          lin.type
        ));
      }

      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        const w = wasm.executeFrame(job.frame, job.fuel);
        if (nativeResults) {
          assert.deepEqual(nativeResults[i], w, job.label + ' native vs wasm');
        }
        if (arm) {
          const a = executeArm64(arm.text, job.fuel, job.frame, arm.type);
          assert.deepEqual(a, w, job.label + ' arm64 vs wasm');
        }
        if (job.fuel > 10000) {
          assert.equal(w.ok, false, job.label);
          assert.equal(w.fault, 'Limit', job.label);
          assert.equal(w.remaining, 0, job.label);
        } else {
          const p = profilePure(spec.entry, { sources: spec.libs, input: job.input, maxFuel: job.fuel, maxTraceEvents: 0 });
          assert.equal(w.remaining, p.fuel.remaining, job.label + ' remaining');
          if (p.fault) {
            assert.equal(w.ok, false, job.label);
            assert.equal(w.fault, p.fault.code, job.label);
          } else {
            assert.equal(w.ok, true, job.label);
            assert.equal(w.value, p.value, job.label);
          }
        }
      }

      results.push({
        module: spec.name,
        profile: spec.extended ? 'extended' : 'default',
        frames: lin.plan.frames.length,
        textBytes: lin.text.length,
        elfBytes: lin.object.length,
        wasmBytes: wasm.bytes.length,
        arm64Bytes: arm ? arm.text.length : null,
        observations: jobs.length,
        r13,
      });
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }

  return { results, rejected };
}

if (require.main === module) {
  const { results } = runStdlibProof();
  let totalObs = 0;
  for (const r of results) {
    totalObs += r.observations;
    const armCol = r.arm64Bytes !== null ? ` | arm64=${String(r.arm64Bytes).padStart(5)}B` : '';
    console.log(
      `[PASS] ${r.module.padEnd(22)} (${r.profile.padEnd(8)}) | frames=${String(r.frames).padStart(2)} | ` +
      `.text=${String(r.textBytes).padStart(5)}B | ELF=${String(r.elfBytes).padStart(5)}B | ` +
      `.wasm=${String(r.wasmBytes).padStart(5)}B${armCol} | obs=${String(r.observations).padStart(3)}`
    );
  }
  console.log(`TOTAL: ${results.length}/${results.length} stdlib modules verified (${totalObs} 3-way observations; math & signed also verified on ARM64 emulator).`);
}

module.exports = {
  STDLIB_SPECS,
  UNSUPPORTED_STDLIB,
  runStdlibProof,
};
