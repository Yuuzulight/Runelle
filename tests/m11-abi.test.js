'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  FFI_ERROR_CODES,
  ABI_TARGETS,
  getAbiTarget,
  computeAbiLayout,
  detectHfa,
  classifyCallSignature,
  emitCHeader,
  marshalBoundedBytes,
  unmarshalBoundedBytes,
  marshalBoundedUtf8,
  unmarshalBoundedUtf8,
  marshalStruct,
  unmarshalStruct,
  defineFfiContract,
  invokeFfiContract,
} = require('../runelle/abi');

function expectFfiFault(fn, symbol) {
  assert.throws(fn, err => err?.symbol === symbol && err?.errno === FFI_ERROR_CODES[symbol],
    `expected FfiFault(${symbol})`);
}

const vec3Struct = {
  kind: 'struct',
  name: 'Vec3f',
  fields: [
    { name: 'x', type: 'Float32' },
    { name: 'y', type: 'Float32' },
    { name: 'z', type: 'Float32' },
  ],
};

const mixedHeaderStruct = {
  kind: 'struct',
  name: 'MixedHeader',
  fields: [
    { name: 'tag', type: 'UInt8' },
    { name: 'flags', type: 'UInt16' },
    { name: 'timestamp', type: 'Int64' },
    { name: 'ratio', type: 'Float64' },
    { name: 'active', type: 'Bool' },
    { name: 'count', type: 'Int32' },
    { name: 'tail', type: 'Int8' },
  ],
};

const envelopeStruct = {
  kind: 'struct',
  name: 'Envelope',
  fields: [
    { name: 'header', type: mixedHeaderStruct },
    { name: 'pos', type: vec3Struct },
    { name: 'samples', type: { kind: 'array', element: 'Int16', length: 3 } },
    { name: 'payload', type: { kind: 'bounded_bytes', maxBytes: 256, readonly: true } },
  ],
};

const statusEnum = {
  kind: 'enum',
  name: 'StatusResult',
  tagType: 'UInt32',
  variants: [
    { name: 'ok_val', payload: 'Int64' },
    { name: 'err_code', payload: 'UInt16' },
  ],
};

test('M11: macOS arm64 (AAPCS64-Darwin) and Linux x86_64 (SysV-AMD64) target & calling conventions', () => {
  const arm64 = getAbiTarget('arm64-apple-darwin');
  const x64 = getAbiTarget('x86_64-unknown-linux-gnu');
  assert.equal(arm64.abi, 'AAPCS64-Darwin');
  assert.equal(arm64.cTypes['long double'].size, 8);
  assert.equal(x64.abi, 'SysV-AMD64');
  assert.equal(x64.cTypes['long double'].size, 16);
  assert.equal(arm64.callingConvention.intArgRegs.length, 8);
  assert.equal(x64.callingConvention.intArgRegs.length, 6);

  // HFA detection for AAPCS64
  const vec3Layout = computeAbiLayout(vec3Struct, 'arm64-apple-darwin');
  assert.deepEqual(detectHfa(vec3Layout), { element: 'Float32', count: 3 });

  // AAPCS64-Darwin calling convention: HFA in v0..v2, >16B return uses x8 (does not consume x0)
  const armPlan = classifyCallSignature({
    name: 'compute_envelope',
    params: [
      { name: 'id', type: 'UInt64' },
      { name: 'pos', type: vec3Struct },
      { name: 'env', type: envelopeStruct },
    ],
    returns: mixedHeaderStruct,
  }, 'arm64-apple-darwin');
  assert.equal(armPlan.returns.passing.mode, 'indirect');
  assert.deepEqual(armPlan.returns.passing.registers, ['x8']);
  assert.deepEqual(armPlan.params[0].location.registers, ['x0']);
  assert.equal(armPlan.params[1].location.mode, 'register-hfa');
  assert.deepEqual(armPlan.params[1].location.registers, ['v0', 'v1', 'v2']);
  assert.equal(armPlan.params[2].location.mode, 'indirect-pointer');
  assert.deepEqual(armPlan.params[2].location.registers, ['x1']);

  // SysV-AMD64 calling convention: >16B return consumes hidden rdi, so first integer arg moves to rsi
  const x64Plan = classifyCallSignature({
    name: 'compute_envelope',
    params: [
      { name: 'id', type: 'UInt64' },
      { name: 'pos', type: vec3Struct },
      { name: 'env', type: envelopeStruct },
    ],
    returns: mixedHeaderStruct,
  }, 'x86_64-unknown-linux-gnu');
  assert.equal(x64Plan.returns.passing.mode, 'indirect');
  assert.deepEqual(x64Plan.returns.passing.registers, ['rdi']);
  assert.deepEqual(x64Plan.params[0].location.registers, ['rsi']);
  assert.deepEqual(x64Plan.params[1].location.registers, ['xmm0', 'xmm1']);
  assert.equal(x64Plan.params[2].location.mode, 'memory-stack');

  // Register spill to stack when >8 int args on arm64 or >6 int args on x86_64
  const manyParams = Array.from({ length: 10 }, (_, i) => ({ name: 'p' + i, type: 'Int64' }));
  const armSpill = classifyCallSignature({ name: 'many', params: manyParams, returns: 'Int64' }, 'arm64-apple-darwin');
  const x64Spill = classifyCallSignature({ name: 'many', params: manyParams, returns: 'Int64' }, 'x86_64-unknown-linux-gnu');
  assert.equal(armSpill.params[7].location.mode, 'register');
  assert.equal(armSpill.params[8].location.mode, 'stack');
  assert.equal(x64Spill.params[5].location.mode, 'register');
  assert.equal(x64Spill.params[6].location.mode, 'stack');
  assert.equal(armSpill.stackBytes % 16, 0);
  assert.equal(x64Spill.stackBytes % 16, 0);

  // Raw pointers and variadics are unconditionally rejected
  for (const raw of ['Pointer', 'void*', 'char*', { kind: 'raw_ptr' }]) {
    expectFfiFault(() => computeAbiLayout(raw, 'arm64-apple-darwin'), 'FFI_RAW_POINTER_FORBIDDEN');
  }
  expectFfiFault(() => classifyCallSignature({
    name: 'printf_like',
    variadic: true,
    params: [{ name: 'x', type: 'Int32' }],
    returns: 'Int32',
  }, 'arm64-apple-darwin'), 'FFI_VARIADIC_FORBIDDEN');
  assert.ok(ABI_TARGETS['wasm32-unknown-unknown'].pointerSize === 4);
});

test('M11: bounded FFI marshaling, zeroed padding, and fail-closed validation', () => {
  // Bounded bytes isolation & length cap
  const raw = new Uint8Array([10, 20, 30, 40]);
  const mBytes = marshalBoundedBytes(raw, { maxBytes: 8 });
  raw[0] = 99;
  assert.deepEqual([...mBytes.bytes], [10, 20, 30, 40]);
  assert.deepEqual([...unmarshalBoundedBytes(mBytes.bytes, { maxBytes: 8 })], [10, 20, 30, 40]);
  expectFfiFault(() => marshalBoundedBytes(new Uint8Array(9), { maxBytes: 8 }), 'FFI_LENGTH_EXCEEDED');

  // SharedArrayBuffer rejected to prevent cross-boundary data races
  const sab = new SharedArrayBuffer(8);
  expectFfiFault(() => marshalBoundedBytes(new Uint8Array(sab), { maxBytes: 16 }), 'FFI_SHARED_BUFFER_FORBIDDEN');

  // Bounded UTF-8 & C-string NUL/UTF-8 checks
  const mStr = marshalBoundedUtf8('runelle', { maxBytes: 16, cString: true });
  assert.equal(mStr.wireLen, 8);
  assert.equal(mStr.bytes[7], 0);
  assert.equal(unmarshalBoundedUtf8(mStr.bytes, { maxBytes: 16, cString: true }), 'runelle');
  expectFfiFault(() => marshalBoundedUtf8('ab\0cd', { maxBytes: 16, cString: true }), 'FFI_INTERIOR_NUL');
  expectFfiFault(() => marshalBoundedUtf8('12345678', { maxBytes: 8, cString: true }), 'FFI_LENGTH_EXCEEDED');
  expectFfiFault(() => unmarshalBoundedUtf8(new Uint8Array([0xff, 0xfe, 0x00]), { maxBytes: 8, cString: true }), 'FFI_INVALID_UTF8');

  // Struct marshaling zeroes all padding bytes and rejects non-finite floats
  const sample = {
    tag: 7,
    flags: 0x1234,
    timestamp: -9876543210n,
    ratio: 3.25,
    active: true,
    count: -42,
    tail: -5,
  };
  const wire = marshalStruct(mixedHeaderStruct, sample, 'arm64-apple-darwin');
  const layout = computeAbiLayout(mixedHeaderStruct, 'arm64-apple-darwin');
  assert.equal(wire.byteLength, layout.size);
  // Check interior padding (offset 1, offsets 4..7, offsets 25..27) and tail padding (offsets 33..39) are 0
  assert.equal(wire[1], 0);
  assert.deepEqual([...wire.subarray(4, 8)], [0, 0, 0, 0]);
  assert.deepEqual([...wire.subarray(25, 28)], [0, 0, 0, 0].slice(0, 3));
  assert.deepEqual([...wire.subarray(33, 40)], [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(unmarshalStruct(mixedHeaderStruct, wire, 'arm64-apple-darwin'), sample);

  // Unaligned view fails under strictAlignment
  const unalignedBuf = new Uint8Array(layout.size + 1);
  unalignedBuf.set(wire, 1);
  expectFfiFault(() => unmarshalStruct(mixedHeaderStruct, unalignedBuf.subarray(1), 'arm64-apple-darwin', { strictAlignment: true }),
    'FFI_ALIGNMENT_ERROR');

  // Non-finite float fails closed
  expectFfiFault(() => marshalStruct(mixedHeaderStruct, { ...sample, ratio: Number.NaN }, 'arm64-apple-darwin'),
    'FFI_FLOAT_NONFINITE');
});

test('M11: offline FFI contract enforcement, aliasing prevention, and scratch zeroing', () => {
  const contract = defineFfiContract({
    name: 'checksum_copy',
    target: 'arm64-apple-darwin',
    maxCallBytes: 128,
    params: [
      { name: 'input', type: { kind: 'bounded_bytes', maxBytes: 32 }, direction: 'in' },
      { name: 'out', type: { kind: 'bounded_bytes', maxBytes: 32 }, direction: 'out' },
    ],
    returns: 'UInt32',
  });

  let observedScratch = null;
  const input = new Uint8Array([1, 2, 3, 4, 5]);
  const res = invokeFfiContract(contract, [input, undefined], (inSlice, outSlice) => {
    observedScratch = inSlice.bytes;
    let sum = 0;
    for (let i = 0; i < inSlice.len; i++) {
      outSlice.bytes[i] = inSlice.bytes[i] * 2;
      sum += inSlice.bytes[i];
    }
    outSlice.written = inSlice.len;
    return sum;
  });

  assert.equal(res.ok, true);
  assert.equal(res.code, FFI_ERROR_CODES.FFI_OK);
  assert.equal(res.value, 15);
  assert.deepEqual([...res.outBuffers.out], [2, 4, 6, 8, 10]);
  // Transient marshaling buffer must be zeroed after call completes
  assert.equal(observedScratch.every(b => b === 0), true);

  // Over-length write by FFI callee fails closed
  const badWrite = invokeFfiContract(contract, [input, undefined], (_in, outSlice) => {
    outSlice.written = 64;
    return 0;
  });
  assert.equal(badWrite.ok, false);
  assert.equal(badWrite.symbol, 'FFI_LENGTH_EXCEEDED');

  // Mutable aliasing across inout/in buffers fails closed
  const inoutContract = defineFfiContract({
    name: 'transform_pair',
    target: 'x86_64-unknown-linux-gnu',
    params: [
      { name: 'dst', type: { kind: 'bounded_bytes', maxBytes: 16 }, direction: 'inout' },
      { name: 'src', type: { kind: 'bounded_bytes', maxBytes: 16 }, direction: 'in' },
    ],
    returns: 'Void',
  });
  const shared = new Uint8Array([1, 2, 3, 4]);
  const aliasRes = invokeFfiContract(inoutContract, [shared, shared], () => undefined);
  assert.equal(aliasRes.ok, false);
  assert.equal(aliasRes.symbol, 'FFI_ALIASING_VIOLATION');

  // Call byte budget enforcement
  const tightContract = defineFfiContract({
    name: 'tight',
    target: 'arm64-apple-darwin',
    maxCallBytes: 8,
    params: [{ name: 'input', type: { kind: 'bounded_bytes', maxBytes: 32 }, direction: 'in' }],
    returns: 'Void',
  });
  const overBudget = invokeFfiContract(tightContract, [new Uint8Array(16)], () => undefined);
  assert.equal(overBudget.ok, false);
  assert.equal(overBudget.symbol, 'FFI_BUDGET_EXCEEDED');
});

test('M11: Apple Silicon arm64 and Linux x86_64 clang C11 struct layout & binary round-trip verification', () => {
  const clangCheck = spawnSync('clang', ['--version'], { encoding: 'utf8' });
  assert.equal(clangCheck.status, 0, 'clang must be available on Apple Silicon macOS');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-m11-abi-'));
  try {
    const structs = [vec3Struct, mixedHeaderStruct, envelopeStruct, statusEnum];

    // 1. Verify C11 _Static_assert(sizeof, _Alignof, offsetof) on arm64-apple-darwin
    const armHeader = emitCHeader(structs, { target: 'arm64-apple-darwin', freestanding: false });
    const armCheckPath = path.join(tmpDir, 'check_arm64.c');
    fs.writeFileSync(armCheckPath, armHeader, 'utf8');
    const armRes = spawnSync('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-fsyntax-only', '-target', 'arm64-apple-darwin', armCheckPath], { encoding: 'utf8' });
    assert.equal(armRes.status, 0, `arm64 clang layout check failed:\n${armRes.stderr}`);

    // 2. Verify C11 _Static_assert(sizeof, _Alignof, offsetof) on x86_64-unknown-linux-gnu (freestanding)
    const x64Header = emitCHeader(structs, { target: 'x86_64-unknown-linux-gnu', freestanding: true });
    const x64CheckPath = path.join(tmpDir, 'check_x64.c');
    fs.writeFileSync(x64CheckPath, x64Header, 'utf8');
    const x64Res = spawnSync('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-fsyntax-only', '-target', 'x86_64-unknown-linux-gnu', x64CheckPath], { encoding: 'utf8' });
    assert.equal(x64Res.status, 0, `x86_64 clang layout check failed:\n${x64Res.stderr}`);

    // 3. Compile & execute native arm64 C binary that reads Node-marshaled MixedHeader bytes,
    // validates every field in C, mutates them, and writes back raw bytes for Node to unmarshal.
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      const driverC = `${armHeader}
#include <stdio.h>
#include <string.h>

int main(void) {
  MixedHeader h;
  if (fread(&h, 1, sizeof(h), stdin) != sizeof(h)) return 2;
  if (h.tag != 7 || h.flags != 0x1234 || h.timestamp != -9876543210LL ||
      h.ratio != 3.25 || !h.active || h.count != -42 || h.tail != -5) {
    return 3;
  }
  MixedHeader out;
  memset(&out, 0, sizeof(out));
  out.tag = (uint8_t)(h.tag + 1);
  out.flags = (uint16_t)(h.flags ^ 0x00ff);
  out.timestamp = h.timestamp + 10;
  out.ratio = h.ratio * 2.0;
  out.active = false;
  out.count = -h.count;
  out.tail = 12;
  if (fwrite(&out, 1, sizeof(out), stdout) != sizeof(out)) return 4;
  return 0;
}
`;
      const srcPath = path.join(tmpDir, 'roundtrip.c');
      const binPath = path.join(tmpDir, 'roundtrip');
      fs.writeFileSync(srcPath, driverC, 'utf8');
      const compile = spawnSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', srcPath, '-o', binPath], { encoding: 'utf8' });
      assert.equal(compile.status, 0, `clang compile failed:\n${compile.stderr}`);

      const inputStruct = {
        tag: 7,
        flags: 0x1234,
        timestamp: -9876543210n,
        ratio: 3.25,
        active: true,
        count: -42,
        tail: -5,
      };
      const inBytes = marshalStruct(mixedHeaderStruct, inputStruct, 'arm64-apple-darwin');
      const exec = spawnSync(binPath, [], { input: Buffer.from(inBytes) });
      assert.equal(exec.status, 0, `native arm64 roundtrip exited ${exec.status}`);
      const decoded = unmarshalStruct(mixedHeaderStruct, new Uint8Array(exec.stdout), 'arm64-apple-darwin');
      assert.deepEqual(decoded, {
        tag: 8,
        flags: 0x12cb,
        timestamp: -9876543200n,
        ratio: 6.5,
        active: false,
        count: 42,
        tail: 12,
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
