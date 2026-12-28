'use strict';

const { Fault } = require('../check');
const {
  getPrimitiveDescriptor,
  toBigIntChecked,
  fromBigIntForType,
  normalizeFloat,
  floatToBits,
  resolveFloatPolicy,
  FLOAT_POLICIES,
} = require('./primitives');

function checkedAdd(typeName, a, b) {
  const x = toBigIntChecked(typeName, a);
  const y = toBigIntChecked(typeName, b);
  return fromBigIntForType(typeName, x + y);
}

function checkedSub(typeName, a, b) {
  const x = toBigIntChecked(typeName, a);
  const y = toBigIntChecked(typeName, b);
  return fromBigIntForType(typeName, x - y);
}

function checkedMul(typeName, a, b) {
  const x = toBigIntChecked(typeName, a);
  const y = toBigIntChecked(typeName, b);
  return fromBigIntForType(typeName, x * y);
}

function checkedDiv(typeName, a, b) {
  const x = toBigIntChecked(typeName, a);
  const y = toBigIntChecked(typeName, b);
  if (y === 0n) throw new Fault('Division');
  // BigInt division truncates toward zero, matching Runelle's scalar semantics.
  // MIN / -1 overflows for signed integers and is caught by fromBigIntForType.
  return fromBigIntForType(typeName, x / y);
}

function checkedRem(typeName, a, b) {
  const desc = getPrimitiveDescriptor(typeName);
  const x = toBigIntChecked(typeName, a);
  const y = toBigIntChecked(typeName, b);
  if (y === 0n) throw new Fault('Division');
  if (desc.signed && x === desc.min && y === -1n) throw new Fault('Overflow');
  return fromBigIntForType(typeName, x % y);
}

function checkedNeg(typeName, a) {
  const x = toBigIntChecked(typeName, a);
  return fromBigIntForType(typeName, -x);
}

function checkedShl(typeName, a, shift) {
  const desc = getPrimitiveDescriptor(typeName);
  const x = toBigIntChecked(typeName, a);
  if (!Number.isSafeInteger(shift) || shift < 0 || shift >= desc.bits) {
    throw new Fault('ShiftRange');
  }
  const shifted = x << BigInt(shift);
  return fromBigIntForType(typeName, shifted);
}

function checkedShr(typeName, a, shift) {
  const desc = getPrimitiveDescriptor(typeName);
  const x = toBigIntChecked(typeName, a);
  if (!Number.isSafeInteger(shift) || shift < 0 || shift >= desc.bits) {
    throw new Fault('ShiftRange');
  }
  // Arithmetic right shift for signed, logical right shift for unsigned.
  return fromBigIntForType(typeName, x >> BigInt(shift));
}

function checkedCast(fromType, toType, value) {
  const src = getPrimitiveDescriptor(fromType);
  const dst = getPrimitiveDescriptor(toType);
  if (src.kind === 'int' && dst.kind === 'int') {
    const n = toBigIntChecked(fromType, value);
    return fromBigIntForType(toType, n);
  }
  if (src.kind === 'bool' && dst.kind === 'int') {
    if (typeof value !== 'boolean') throw new Fault('Type');
    return fromBigIntForType(toType, value ? 1n : 0n);
  }
  if (src.kind === 'int' && dst.kind === 'float') {
    const n = toBigIntChecked(fromType, value);
    const num = Number(n);
    // Reject lossy integer-to-float conversions where exact round-trip fails.
    if (dst.name === 'Float32') {
      const f = Math.fround(num);
      if (!Number.isFinite(f) || BigInt(Math.trunc(f)) !== n) throw new Fault('Precision');
      return normalizeFloat('Float32', f);
    }
    if (!Number.isSafeInteger(num) && BigInt(num) !== n) throw new Fault('Precision');
    return normalizeFloat('Float64', num);
  }
  if (src.kind === 'float' && dst.kind === 'float') {
    const v = normalizeFloat(fromType, value);
    return normalizeFloat(toType, v);
  }
  if (src.kind === 'float' && dst.kind === 'int') {
    const v = normalizeFloat(fromType, value, FLOAT_POLICIES.REJECT);
    if (!Number.isInteger(v)) throw new Fault('Precision');
    const n = BigInt(v);
    return fromBigIntForType(toType, n);
  }
  throw new Fault('Type');
}

function checkedIntCompare(typeName, a, b) {
  const x = toBigIntChecked(typeName, a);
  const y = toBigIntChecked(typeName, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function checkedFloatOp(typeName, op, a, b, policy) {
  const resolved = resolveFloatPolicy(policy);
  const x = normalizeFloat(typeName, a, resolved);
  const y = b === undefined ? undefined : normalizeFloat(typeName, b, resolved);
  let result;
  switch (op) {
    case 'add': result = x + y; break;
    case 'sub': result = x - y; break;
    case 'mul': result = x * y; break;
    case 'div':
      if (y === 0) {
        if (resolved.mode === FLOAT_POLICIES.REJECT) throw new Fault('Division');
        result = x / y;
      } else {
        result = x / y;
      }
      break;
    case 'neg': result = -x; break;
    case 'sqrt':
      if (x < 0 && resolved.mode === FLOAT_POLICIES.REJECT) throw new Fault('FloatNaN');
      result = Math.sqrt(x);
      break;
    default:
      throw new Fault('Unknown');
  }
  return normalizeFloat(typeName, result, resolved);
}

function checkedFloatAdd(typeName, a, b, policy) { return checkedFloatOp(typeName, 'add', a, b, policy); }
function checkedFloatSub(typeName, a, b, policy) { return checkedFloatOp(typeName, 'sub', a, b, policy); }
function checkedFloatMul(typeName, a, b, policy) { return checkedFloatOp(typeName, 'mul', a, b, policy); }
function checkedFloatDiv(typeName, a, b, policy) { return checkedFloatOp(typeName, 'div', a, b, policy); }
function checkedFloatNeg(typeName, a, policy) { return checkedFloatOp(typeName, 'neg', a, undefined, policy); }
function checkedFloatSqrt(typeName, a, policy) { return checkedFloatOp(typeName, 'sqrt', a, undefined, policy); }

function deterministicFloatEquals(typeName, a, b, policy) {
  return floatToBits(typeName, a, policy) === floatToBits(typeName, b, policy);
}

function deterministicFloatCompare(typeName, a, b, policy) {
  const resolved = resolveFloatPolicy(policy);
  const x = normalizeFloat(typeName, a, resolved);
  const y = normalizeFloat(typeName, b, resolved);
  const xNaN = Number.isNaN(x);
  const yNaN = Number.isNaN(y);
  if (xNaN && yNaN) return 0;
  if (xNaN) return 1;
  if (yNaN) return -1;
  return x < y ? -1 : x > y ? 1 : 0;
}

module.exports = {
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
};
