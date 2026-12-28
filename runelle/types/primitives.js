'use strict';

const { Fault } = require('../check');

const BACKENDS = Object.freeze([
  'arm64-apple-darwin',
  'x86_64-unknown-linux-gnu',
  'wasm32-unknown-unknown',
  'js-interpreter',
]);

const INT_TYPES = Object.freeze({
  Int8: Object.freeze({
    name: 'Int8', kind: 'int', signed: true, bits: 8, size: 1, align: 1,
    min: -128n, max: 127n, cType: 'int8_t', rustType: 'i8', wasmType: 'i32',
  }),
  Int16: Object.freeze({
    name: 'Int16', kind: 'int', signed: true, bits: 16, size: 2, align: 2,
    min: -32768n, max: 32767n, cType: 'int16_t', rustType: 'i16', wasmType: 'i32',
  }),
  Int32: Object.freeze({
    name: 'Int32', kind: 'int', signed: true, bits: 32, size: 4, align: 4,
    min: -2147483648n, max: 2147483647n, cType: 'int32_t', rustType: 'i32', wasmType: 'i32',
  }),
  Int64: Object.freeze({
    name: 'Int64', kind: 'int', signed: true, bits: 64, size: 8, align: 8,
    min: -9223372036854775808n, max: 9223372036854775807n, cType: 'int64_t', rustType: 'i64', wasmType: 'i64',
  }),
  UInt8: Object.freeze({
    name: 'UInt8', kind: 'int', signed: false, bits: 8, size: 1, align: 1,
    min: 0n, max: 255n, cType: 'uint8_t', rustType: 'u8', wasmType: 'i32',
  }),
  UInt16: Object.freeze({
    name: 'UInt16', kind: 'int', signed: false, bits: 16, size: 2, align: 2,
    min: 0n, max: 65535n, cType: 'uint16_t', rustType: 'u16', wasmType: 'i32',
  }),
  UInt32: Object.freeze({
    name: 'UInt32', kind: 'int', signed: false, bits: 32, size: 4, align: 4,
    min: 0n, max: 4294967295n, cType: 'uint32_t', rustType: 'u32', wasmType: 'i32',
  }),
  UInt64: Object.freeze({
    name: 'UInt64', kind: 'int', signed: false, bits: 64, size: 8, align: 8,
    min: 0n, max: 18446744073709551615n, cType: 'uint64_t', rustType: 'u64', wasmType: 'i64',
  }),
});

const FLOAT_TYPES = Object.freeze({
  Float32: Object.freeze({
    name: 'Float32', kind: 'float', signed: true, bits: 32, size: 4, align: 4,
    cType: 'float', rustType: 'f32', wasmType: 'f32',
    canonicalNaNBits: 0x7fc00000,
    posInfBits: 0x7f800000,
    negInfBits: 0xff800000,
    posZeroBits: 0x00000000,
    negZeroBits: 0x80000000,
    maxFinite: 3.4028234663852886e+38,
    minPositiveSubnormal: 1.401298464324817e-45,
  }),
  Float64: Object.freeze({
    name: 'Float64', kind: 'float', signed: true, bits: 64, size: 8, align: 8,
    cType: 'double', rustType: 'f64', wasmType: 'f64',
    canonicalNaNBits: 0x7ff8000000000000n,
    posInfBits: 0x7ff0000000000000n,
    negInfBits: 0xfff0000000000000n,
    posZeroBits: 0x0000000000000000n,
    negZeroBits: 0x8000000000000000n,
    maxFinite: Number.MAX_VALUE,
    minPositiveSubnormal: Number.MIN_VALUE,
  }),
});

const BOOL_TYPE = Object.freeze({
  name: 'Bool', kind: 'bool', signed: false, bits: 8, size: 1, align: 1,
  min: 0n, max: 1n, cType: 'bool', rustType: 'bool', wasmType: 'i32',
});

const PRIMITIVE_TYPES = Object.freeze({
  ...INT_TYPES,
  ...FLOAT_TYPES,
  Bool: BOOL_TYPE,
});

// Deterministic float policy modes:
// - 'reject': fail closed on NaN and +/-Infinity; normalize -0.0 to +0.0 by default.
// - 'canonicalize': map every NaN payload/sign to the canonical quiet NaN bits and
//   normalize -0.0 to +0.0; preserve +/-Infinity unless rejectInfinity is true.
const FLOAT_POLICIES = Object.freeze({
  REJECT: 'reject',
  CANONICALIZE: 'canonicalize',
});

const DEFAULT_FLOAT_POLICY = Object.freeze({
  mode: FLOAT_POLICIES.REJECT,
  normalizeNegativeZero: true,
  rejectInfinity: true,
});

function resolveFloatPolicy(policy) {
  if (policy === undefined) return DEFAULT_FLOAT_POLICY;
  if (typeof policy === 'string') {
    if (policy === FLOAT_POLICIES.REJECT) return DEFAULT_FLOAT_POLICY;
    if (policy === FLOAT_POLICIES.CANONICALIZE) {
      return Object.freeze({
        mode: FLOAT_POLICIES.CANONICALIZE,
        normalizeNegativeZero: true,
        rejectInfinity: false,
      });
    }
    throw new Fault('FloatPolicy');
  }
  if (!policy || typeof policy !== 'object') throw new Fault('FloatPolicy');
  const mode = policy.mode ?? FLOAT_POLICIES.REJECT;
  if (mode !== FLOAT_POLICIES.REJECT && mode !== FLOAT_POLICIES.CANONICALIZE) {
    throw new Fault('FloatPolicy');
  }
  const normalizeNegativeZero = policy.normalizeNegativeZero ?? true;
  const rejectInfinity = policy.rejectInfinity ?? (mode === FLOAT_POLICIES.REJECT);
  if (typeof normalizeNegativeZero !== 'boolean' || typeof rejectInfinity !== 'boolean') {
    throw new Fault('FloatPolicy');
  }
  return Object.freeze({ mode, normalizeNegativeZero, rejectInfinity });
}

function getPrimitiveDescriptor(typeName) {
  if (typeof typeName !== 'string' || !Object.hasOwn(PRIMITIVE_TYPES, typeName)) {
    throw new Fault('Type');
  }
  return PRIMITIVE_TYPES[typeName];
}

function assertBackend(backend) {
  if (!BACKENDS.includes(backend)) throw new Fault('Backend');
  return backend;
}

function getPrimitiveLayout(typeName, backend = 'arm64-apple-darwin') {
  assertBackend(backend);
  const desc = getPrimitiveDescriptor(typeName);
  // All four CPU/offline targets are little-endian with natural alignment for
  // fixed-width scalars (Int8..Int64, UInt8..UInt64, Float32, Float64, Bool).
  return Object.freeze({
    name: desc.name,
    kind: desc.kind,
    backend,
    size: desc.size,
    align: desc.align,
    bits: desc.bits,
    signed: desc.signed,
    endianness: 'little',
    cType: desc.cType,
    rustType: desc.rustType,
    wasmType: desc.wasmType,
  });
}

function alignUp(offset, align) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Fault('Limit');
  if (!Number.isSafeInteger(align) || align < 1 || (align & (align - 1)) !== 0) {
    throw new Fault('Alignment');
  }
  const remainder = offset % align;
  return remainder === 0 ? offset : offset + (align - remainder);
}

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);
const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

function normalizeFloat(typeName, value, policy) {
  const desc = getPrimitiveDescriptor(typeName);
  if (desc.kind !== 'float') throw new Fault('Type');
  if (typeof value !== 'number') throw new Fault('Type');
  const resolved = resolveFloatPolicy(policy);
  let narrowed = typeName === 'Float32' ? Math.fround(value) : value;

  if (Number.isNaN(narrowed)) {
    if (resolved.mode === FLOAT_POLICIES.REJECT) throw new Fault('FloatNaN');
    return bitsToFloat(typeName, desc.canonicalNaNBits, resolved);
  }
  if (!Number.isFinite(narrowed)) {
    if (resolved.rejectInfinity) throw new Fault('FloatInfinity');
    return narrowed;
  }
  if (Object.is(narrowed, -0) && resolved.normalizeNegativeZero) {
    narrowed = 0;
  }
  return narrowed;
}

function floatToBits(typeName, value, policy) {
  const desc = getPrimitiveDescriptor(typeName);
  if (desc.kind !== 'float') throw new Fault('Type');
  const normalized = normalizeFloat(typeName, value, policy);
  if (Number.isNaN(normalized)) return desc.canonicalNaNBits;
  if (typeName === 'Float32') {
    f32View.setFloat32(0, normalized, true);
    return f32View.getUint32(0, true);
  }
  f64View.setFloat64(0, normalized, true);
  return f64View.getBigUint64(0, true);
}

function bitsToFloat(typeName, bits, policy) {
  const desc = getPrimitiveDescriptor(typeName);
  if (desc.kind !== 'float') throw new Fault('Type');
  const resolved = resolveFloatPolicy(policy);
  let value;
  if (typeName === 'Float32') {
    if (!Number.isSafeInteger(bits) || bits < 0 || bits > 0xffffffff) throw new Fault('Range');
    f32View.setUint32(0, bits >>> 0, true);
    value = f32View.getFloat32(0, true);
  } else {
    if (typeof bits !== 'bigint' || bits < 0n || bits > 0xffffffffffffffffn) throw new Fault('Range');
    f64View.setBigUint64(0, bits, true);
    value = f64View.getFloat64(0, true);
  }
  if (Number.isNaN(value)) {
    if (resolved.mode === FLOAT_POLICIES.REJECT) throw new Fault('FloatNaN');
    if (typeName === 'Float32') {
      f32View.setUint32(0, desc.canonicalNaNBits, true);
      return f32View.getFloat32(0, true);
    }
    f64View.setBigUint64(0, desc.canonicalNaNBits, true);
    return f64View.getFloat64(0, true);
  }
  if (!Number.isFinite(value) && resolved.rejectInfinity) {
    throw new Fault('FloatInfinity');
  }
  if (Object.is(value, -0) && resolved.normalizeNegativeZero) return 0;
  return value;
}

function toBigIntChecked(typeName, raw) {
  const desc = getPrimitiveDescriptor(typeName);
  if (desc.kind !== 'int') throw new Fault('Type');
  let n;
  if (typeof raw === 'bigint') {
    n = raw;
  } else if (typeof raw === 'number') {
    if (!Number.isInteger(raw)) throw new Fault('Type');
    if (desc.bits === 64 && !Number.isSafeInteger(raw)) throw new Fault('Precision');
    n = BigInt(raw);
  } else {
    throw new Fault('Type');
  }
  if (n < desc.min) throw new Fault('Underflow');
  if (n > desc.max) throw new Fault('Overflow');
  return n;
}

function fromBigIntForType(typeName, value) {
  const desc = getPrimitiveDescriptor(typeName);
  if (desc.kind !== 'int') throw new Fault('Type');
  if (value < desc.min) throw new Fault('Underflow');
  if (value > desc.max) throw new Fault('Overflow');
  return desc.bits === 64 ? value : Number(value);
}

function encodePrimitiveBytes(typeName, value, policy) {
  const desc = getPrimitiveDescriptor(typeName);
  const bytes = new Uint8Array(desc.size);
  const view = new DataView(bytes.buffer);
  if (desc.kind === 'bool') {
    if (typeof value !== 'boolean') throw new Fault('Type');
    view.setUint8(0, value ? 1 : 0);
    return bytes;
  }
  if (desc.kind === 'float') {
    const bits = floatToBits(typeName, value, policy);
    if (typeName === 'Float32') view.setUint32(0, bits, true);
    else view.setBigUint64(0, bits, true);
    return bytes;
  }
  const n = toBigIntChecked(typeName, value);
  switch (typeName) {
    case 'Int8': view.setInt8(0, Number(n)); break;
    case 'UInt8': view.setUint8(0, Number(n)); break;
    case 'Int16': view.setInt16(0, Number(n), true); break;
    case 'UInt16': view.setUint16(0, Number(n), true); break;
    case 'Int32': view.setInt32(0, Number(n), true); break;
    case 'UInt32': view.setUint32(0, Number(n), true); break;
    case 'Int64': view.setBigInt64(0, n, true); break;
    case 'UInt64': view.setBigUint64(0, n, true); break;
  }
  return bytes;
}

function decodePrimitiveBytes(typeName, bytes, offset = 0, policy) {
  const desc = getPrimitiveDescriptor(typeName);
  if (!(bytes instanceof Uint8Array)) throw new Fault('Type');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + desc.size > bytes.byteLength) {
    throw new Fault('Bounds');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, desc.size);
  if (desc.kind === 'bool') {
    const raw = view.getUint8(0);
    if (raw !== 0 && raw !== 1) throw new Fault('Range');
    return raw === 1;
  }
  if (desc.kind === 'float') {
    const bits = typeName === 'Float32' ? view.getUint32(0, true) : view.getBigUint64(0, true);
    return bitsToFloat(typeName, bits, policy);
  }
  switch (typeName) {
    case 'Int8': return view.getInt8(0);
    case 'UInt8': return view.getUint8(0);
    case 'Int16': return view.getInt16(0, true);
    case 'UInt16': return view.getUint16(0, true);
    case 'Int32': return view.getInt32(0, true);
    case 'UInt32': return view.getUint32(0, true);
    case 'Int64': return view.getBigInt64(0, true);
    case 'UInt64': return view.getBigUint64(0, true);
  }
}

module.exports = {
  BACKENDS,
  INT_TYPES,
  FLOAT_TYPES,
  BOOL_TYPE,
  PRIMITIVE_TYPES,
  FLOAT_POLICIES,
  DEFAULT_FLOAT_POLICY,
  resolveFloatPolicy,
  getPrimitiveDescriptor,
  assertBackend,
  getPrimitiveLayout,
  alignUp,
  normalizeFloat,
  floatToBits,
  bitsToFloat,
  toBigIntChecked,
  fromBigIntForType,
  encodePrimitiveBytes,
  decodePrimitiveBytes,
};
