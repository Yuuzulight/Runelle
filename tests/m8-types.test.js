'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { run: runPure } = require('../runelle/pure');
const {
  BACKENDS,
  INT_TYPES,
  FLOAT_TYPES,
  FLOAT_POLICIES,
  getPrimitiveLayout,
  floatToBits,
  bitsToFloat,
  normalizeFloat,
  encodePrimitiveBytes,
  decodePrimitiveBytes,
  checkedAdd,
  checkedSub,
  checkedMul,
  checkedDiv,
  checkedRem,
  checkedNeg,
  checkedShl,
  checkedShr,
  checkedCast,
  checkedIntCompare,
  checkedFloatAdd,
  checkedFloatSub,
  checkedFloatMul,
  checkedFloatDiv,
  checkedFloatNeg,
  checkedFloatSqrt,
  deterministicFloatEquals,
  deterministicFloatCompare,
  computeStructLayout,
  computeArrayLayout,
  computeEnumLayout,
  verifyCrossBackendLayout,
  defineEnum,
  constructEnum,
  escapeEnumValue,
  encodeEnumBytes,
  decodeEnumBytes,
} = require('../runelle/types');

function expectFault(fn, code) {
  assert.throws(fn, err => err?.detail?.code === code, `expected Fault(${code})`);
}

test('M8: fixed-width integer descriptors and checked arithmetic bounds', () => {
  const expectedSizes = {
    Int8: [1, -128, 127],
    Int16: [2, -32768, 32767],
    Int32: [4, -2147483648, 2147483647],
    Int64: [8, -9223372036854775808n, 9223372036854775807n],
    UInt8: [1, 0, 255],
    UInt16: [2, 0, 65535],
    UInt32: [4, 0, 4294967295],
    UInt64: [8, 0n, 18446744073709551615n],
  };

  for (const [name, [size, min, max]] of Object.entries(expectedSizes)) {
    const desc = INT_TYPES[name];
    assert.equal(desc.size, size);
    assert.equal(desc.align, size);
    assert.equal(desc.bits, size * 8);

    const one = desc.bits === 64 ? 1n : 1;
    const zero = desc.bits === 64 ? 0n : 0;

    // Boundary overflow / underflow fail closed
    expectFault(() => checkedAdd(name, max, one), 'Overflow');
    expectFault(() => checkedSub(name, min, one), 'Underflow');
    expectFault(() => checkedDiv(name, one, zero), 'Division');
    expectFault(() => checkedRem(name, one, zero), 'Division');

    if (desc.signed) {
      const negOne = desc.bits === 64 ? -1n : -1;
      expectFault(() => checkedDiv(name, min, negOne), 'Overflow');
      expectFault(() => checkedRem(name, min, negOne), 'Overflow');
      expectFault(() => checkedNeg(name, min), 'Overflow');
      assert.equal(checkedAdd(name, min, max), negOne);
    } else {
      expectFault(() => checkedNeg(name, one), 'Underflow');
      assert.equal(checkedSub(name, max, max), zero);
    }

    // Encode / decode byte round-trip for min, zero, max
    for (const sample of [min, zero, max]) {
      const bytes = encodePrimitiveBytes(name, sample);
      assert.equal(bytes.byteLength, size);
      assert.equal(decodePrimitiveBytes(name, bytes), sample);
    }
  }

  // Exact 64-bit precision checks beyond JS Number.MAX_SAFE_INTEGER
  assert.equal(checkedAdd('Int64', 9223372036854775800n, 7n), 9223372036854775807n);
  assert.equal(checkedMul('UInt64', 4294967296n, 4294967295n), 18446744069414584320n);
  assert.equal(checkedDiv('Int32', -7, 2), -3); // truncates toward zero
  assert.equal(checkedRem('Int32', -7, 2), -1);
  assert.equal(checkedShl('UInt16', 1, 15), 32768);
  expectFault(() => checkedShl('UInt16', 1, 16), 'ShiftRange');
  expectFault(() => checkedShr('Int8', 8, -1), 'ShiftRange');
  assert.equal(checkedShr('Int8', -8, 1), -4);
  assert.equal(checkedIntCompare('UInt64', 18446744073709551614n, 18446744073709551615n), -1);

  // Checked casts
  assert.equal(checkedCast('Int16', 'Int64', -32768), -32768n);
  assert.equal(checkedCast('UInt8', 'UInt32', 255), 255);
  assert.equal(checkedCast('Bool', 'UInt8', true), 1);
  expectFault(() => checkedCast('Int8', 'UInt8', -1), 'Underflow');
  expectFault(() => checkedCast('UInt16', 'UInt8', 256), 'Overflow');
  expectFault(() => checkedCast('Int64', 'Float32', 16777217n), 'Precision');
  assert.equal(checkedCast('Int32', 'Float32', 16777216), 16777216);
  expectFault(() => checkedCast('Float64', 'Int32', 1.5), 'Precision');
  assert.equal(checkedCast('Float64', 'Int32', -42.0), -42);
});

test('M8: deterministic IEEE-754 Float32 and Float64 policies', () => {
  assert.equal(FLOAT_TYPES.Float32.size, 4);
  assert.equal(FLOAT_TYPES.Float64.size, 8);

  // Default reject policy: fail closed on NaN, +/-Infinity, div-by-zero, overflow
  expectFault(() => normalizeFloat('Float32', Number.NaN), 'FloatNaN');
  expectFault(() => normalizeFloat('Float64', Number.POSITIVE_INFINITY), 'FloatInfinity');
  expectFault(() => normalizeFloat('Float64', Number.NEGATIVE_INFINITY), 'FloatInfinity');
  expectFault(() => checkedFloatDiv('Float64', 1.0, 0.0), 'Division');
  expectFault(() => checkedFloatSqrt('Float64', -1.0), 'FloatNaN');
  expectFault(() => checkedFloatMul('Float32', 3.4e38, 2.0), 'FloatInfinity');

  // -0.0 canonicalizes to +0.0 by default for deterministic bit identity
  assert.equal(floatToBits('Float32', -0), 0x00000000);
  assert.equal(floatToBits('Float64', -0), 0x0000000000000000n);
  assert.equal(deterministicFloatEquals('Float64', -0, 0), true);

  // Float32 single rounding matches IEEE-754 binary32
  const f32 = checkedFloatAdd('Float32', 1.0, 1e-7);
  assert.equal(f32, Math.fround(1.0 + Math.fround(1e-7)));
  const encoded32 = encodePrimitiveBytes('Float32', f32);
  assert.equal(decodePrimitiveBytes('Float32', encoded32), f32);

  // Canonicalize policy collapses distinct NaN payloads & signs to one canonical quiet NaN
  const nanF32A = bitsToFloat('Float32', 0x7fc00001, FLOAT_POLICIES.CANONICALIZE);
  const nanF32B = bitsToFloat('Float32', 0xffc0beef, FLOAT_POLICIES.CANONICALIZE);
  assert.equal(Number.isNaN(nanF32A), true);
  assert.equal(floatToBits('Float32', nanF32A, FLOAT_POLICIES.CANONICALIZE), 0x7fc00000);
  assert.equal(floatToBits('Float32', nanF32B, FLOAT_POLICIES.CANONICALIZE), 0x7fc00000);
  assert.equal(deterministicFloatEquals('Float32', nanF32A, nanF32B, FLOAT_POLICIES.CANONICALIZE), true);

  const nanF64A = bitsToFloat('Float64', 0x7ff8000000000001n, FLOAT_POLICIES.CANONICALIZE);
  const nanF64B = bitsToFloat('Float64', 0xfff8deadbeef1234n, FLOAT_POLICIES.CANONICALIZE);
  assert.equal(floatToBits('Float64', nanF64A, FLOAT_POLICIES.CANONICALIZE), 0x7ff8000000000000n);
  assert.equal(floatToBits('Float64', nanF64B, FLOAT_POLICIES.CANONICALIZE), 0x7ff8000000000000n);
  assert.equal(deterministicFloatCompare('Float64', 1.0, nanF64A, FLOAT_POLICIES.CANONICALIZE), -1);
  assert.equal(deterministicFloatCompare('Float64', nanF64A, nanF64B, FLOAT_POLICIES.CANONICALIZE), 0);

  // Reject policy rejects raw NaN bit patterns during decode
  const rawNanBytes = new Uint8Array([0x01, 0x00, 0xc0, 0x7f]);
  expectFault(() => decodePrimitiveBytes('Float32', rawNanBytes, 0, FLOAT_POLICIES.REJECT), 'FloatNaN');
  assert.equal(Number.isNaN(decodePrimitiveBytes('Float32', rawNanBytes, 0, FLOAT_POLICIES.CANONICALIZE)), true);
  assert.equal(checkedFloatSub('Float64', 5.5, 2.25), 3.25);
  assert.equal(checkedFloatNeg('Float64', 3.5), -3.5);
});

test('M8: cross-backend size and alignment layout verification', () => {
  for (const name of [...Object.keys(INT_TYPES), ...Object.keys(FLOAT_TYPES), 'Bool']) {
    const check = verifyCrossBackendLayout(name, BACKENDS);
    assert.equal(check.consistent, true);
    assert.equal(check.mismatches.length, 0);
    for (const backend of BACKENDS) {
      const l = getPrimitiveLayout(name, backend);
      assert.equal(l.size, check.size);
      assert.equal(l.align, check.align);
      assert.equal(l.endianness, 'little');
    }
  }

  const packet = {
    kind: 'struct',
    name: 'Packet',
    fields: [
      { name: 'version', type: 'UInt8' },
      { name: 'flags', type: 'UInt16' },
      { name: 'seq', type: 'UInt64' },
      { name: 'score', type: 'Float32' },
      { name: 'ok', type: 'Bool' },
    ],
  };
  const layout = computeStructLayout(packet, 'arm64-apple-darwin');
  assert.equal(layout.align, 8);
  assert.equal(layout.size, 24);
  assert.deepEqual(layout.fields.map(f => [f.name, f.offset, f.size]), [
    ['version', 0, 1],
    ['flags', 2, 2],
    ['seq', 8, 8],
    ['score', 16, 4],
    ['ok', 20, 1],
  ]);
  assert.equal(layout.tailPadding, 3);

  const crossStruct = verifyCrossBackendLayout(packet, BACKENDS);
  assert.equal(crossStruct.consistent, true);
  assert.equal(crossStruct.size, 24);
  assert.equal(crossStruct.align, 8);

  const arrLayout = computeArrayLayout({ kind: 'array', element: packet, length: 4 }, 'arm64-apple-darwin');
  assert.equal(arrLayout.stride, 24);
  assert.equal(arrLayout.size, 96);
  assert.equal(verifyCrossBackendLayout({ kind: 'array', element: packet, length: 4 }, BACKENDS).consistent, true);
});

test('M8: escaping enum values layout, isolation, codec, and runelle/pure compatibility', () => {
  const spanStruct = {
    kind: 'struct',
    name: 'Span',
    fields: [
      { name: 'start', type: 'UInt32' },
      { name: 'width', type: 'UInt32' },
    ],
  };
  const tokenEnum = defineEnum('Token', [
    { name: 'End' },
    { name: 'Number', payload: 'Int64' },
    { name: 'Word', payload: spanStruct },
  ]);

  assert.equal(tokenEnum.layout.tagSize, 4);
  assert.equal(tokenEnum.layout.payloadOffset, 8);
  assert.equal(tokenEnum.layout.payloadSize, 8);
  assert.equal(tokenEnum.layout.size, 16);
  assert.equal(tokenEnum.layout.align, 8);
  assert.equal(verifyCrossBackendLayout(tokenEnum.spec, BACKENDS).consistent, true);

  // Escaping enum value is deeply frozen and detached from caller mutations
  const mutableSpan = { start: 8, width: 5 };
  const escaped = constructEnum(tokenEnum, 'Word', mutableSpan);
  mutableSpan.start = 999;
  assert.equal(escaped.escaped, true);
  assert.equal(escaped.variant, 'Word');
  assert.equal(escaped.tag, 2);
  assert.equal(escaped.payload.start, 8);
  assert.equal(escaped.payload.width, 5);
  assert.equal(Object.isFrozen(escaped), true);
  assert.equal(Object.isFrozen(escaped.payload), true);

  // Compatible with runelle/pure.js { tag, fields } representation
  const fromPureShape = escapeEnumValue(tokenEnum, { tag: 1, fields: [42n] });
  assert.equal(fromPureShape.variant, 'Number');
  assert.equal(fromPureShape.payload, 42n);

  // Binary round-trip with deterministic zero padding
  const bytes = encodeEnumBytes(tokenEnum, escaped, { backend: 'arm64-apple-darwin' });
  assert.equal(bytes.byteLength, 16);
  // Padding bytes 4..7 between 4-byte tag and 8-byte aligned payload must be zero
  assert.deepEqual([...bytes.subarray(4, 8)], [0, 0, 0, 0]);
  const decoded = decodeEnumBytes(tokenEnum, bytes, { backend: 'x86_64-unknown-linux-gnu' });
  assert.deepEqual(decoded, escaped);

  // Fail-closed checks: borrowed handle cannot escape, unknown tag/variant rejected
  expectFault(() => escapeEnumValue(tokenEnum, { variant: 'Word', payload: { start: 1, width: 2, borrowed: true } }), 'EscapingBorrow');
  expectFault(() => constructEnum(tokenEnum, 'Missing'), 'UnknownVariant');
  expectFault(() => constructEnum(tokenEnum, 'End', 1), 'Type');
  expectFault(() => constructEnum(tokenEnum, 'Number'), 'Type');
  const badTagBytes = new Uint8Array(16);
  badTagBytes[0] = 99;
  expectFault(() => decodeEnumBytes(tokenEnum, badTagBytes), 'UnknownVariant');

  // Verify escaping enum values through runelle/pure.js functions, match arms,
  // repeat accumulators, structs, collections, and generic selection.
  const pureEscapingEnum = `
    program
    struct Span(start: Int, width: Int)
    enum Outcome(Empty, Ready: Span, Error: Int)
    collection Results(Outcome, 8)
    fn choose<T>(flag: Bool, a: T, b: T) -> T {
      return if flag { a } else { b }
    }
    fn make(flag: Bool, n: Int) -> Outcome {
      return if flag { Outcome.Ready(Span(n, 3)) } else { Outcome.Error(n) }
    }
    fn step(acc: Outcome, i: Int) -> Outcome {
      return match(acc) {
        Empty() -> make(true, i),
        Ready(s) -> Outcome.Ready(Span(add(s.start, i), add(s.width, 1))),
        Error(e) -> Outcome.Error(e)
      }
    }
    fn score(o: Outcome) -> Int {
      return match(o) {
        Empty() -> 0,
        Ready(s) -> add(s.start, s.width),
        Error(e) -> sub(0, e)
      }
    }
    return score(
      choose<Outcome>(
        true,
        Results().push(repeat(4, Outcome.Empty(), step)).at(0),
        Outcome.Error(99)
      )
    )
  `;
  // Iteration 0: Empty -> Ready(0,3); i=1: (1,4); i=2: (3,5); i=3: (6,6) -> 6+6 = 12
  assert.equal(runPure(pureEscapingEnum), 12);
});
