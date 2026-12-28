'use strict';

const { isUtf8 } = require('node:buffer');
const { types } = require('node:util');
const {
  PRIMITIVE_TYPES,
  encodePrimitiveBytes,
  decodePrimitiveBytes,
} = require('../types/primitives');
const { FfiFault, getAbiTarget } = require('./targets');
const { computeAbiLayout } = require('./layout');

const MAX_FFI_BUFFER_BYTES = 2 ** 20; // 1 MiB absolute cap
const DEFAULT_FFI_BUFFER_CAP = 65536; // 64 KiB default cap

function assertNoSharedBuffer(view) {
  if (!types.isUint8Array(view)) {
    throw new FfiFault('FFI_TYPE_MISMATCH', { expected: 'Uint8Array' });
  }
  const proto = Object.getPrototypeOf(Uint8Array.prototype);
  const buffer = Object.getOwnPropertyDescriptor(proto, 'buffer').get.call(view);
  if (types.isSharedArrayBuffer(buffer)) {
    throw new FfiFault('FFI_SHARED_BUFFER_FORBIDDEN');
  }
  const len = Object.getOwnPropertyDescriptor(proto, 'length').get.call(view);
  return len;
}

function mapTypeFault(err, context = {}) {
  if (err instanceof FfiFault) return err;
  const code = err?.detail?.code;
  if (code === 'FloatNaN' || code === 'FloatInfinity' || code === 'FloatNonFinite') {
    return new FfiFault('FFI_FLOAT_NONFINITE', { cause: code, ...context });
  }
  if (code === 'Overflow' || code === 'Underflow' || code === 'Range' || code === 'Precision') {
    return new FfiFault('FFI_RANGE_ERROR', { cause: code, ...context });
  }
  if (code === 'Bounds') {
    return new FfiFault('FFI_LENGTH_EXCEEDED', { cause: code, ...context });
  }
  return new FfiFault('FFI_TYPE_MISMATCH', { cause: code ?? err?.message, ...context });
}

function marshalBoundedBytes(input, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_FFI_BUFFER_CAP;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_FFI_BUFFER_BYTES) {
    throw new FfiFault('FFI_LENGTH_EXCEEDED', { maxBytes, limit: MAX_FFI_BUFFER_BYTES });
  }
  const len = assertNoSharedBuffer(input);
  if (len > maxBytes) {
    throw new FfiFault('FFI_LENGTH_EXCEEDED', { length: len, maxBytes });
  }
  // Copy into an isolated, zero-initialized bounded buffer.
  const isolated = new Uint8Array(len);
  isolated.set(input);
  return Object.freeze({
    kind: 'bounded_bytes',
    len,
    cap: maxBytes,
    readonly: Boolean(options.readonly ?? true),
    bytes: isolated,
  });
}

function unmarshalBoundedBytes(bytes, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_FFI_BUFFER_CAP;
  const len = assertNoSharedBuffer(bytes);
  if (len > maxBytes) {
    throw new FfiFault('FFI_LENGTH_EXCEEDED', { length: len, maxBytes });
  }
  const out = new Uint8Array(len);
  out.set(bytes);
  return out;
}

function marshalBoundedUtf8(text, options = {}) {
  if (typeof text !== 'string') {
    throw new FfiFault('FFI_TYPE_MISMATCH', { expected: 'string' });
  }
  const maxBytes = options.maxBytes ?? DEFAULT_FFI_BUFFER_CAP;
  const cString = Boolean(options.cString ?? false);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_FFI_BUFFER_BYTES) {
    throw new FfiFault('FFI_LENGTH_EXCEEDED', { maxBytes, limit: MAX_FFI_BUFFER_BYTES });
  }
  const encoded = Buffer.from(text, 'utf8');
  if (cString && encoded.includes(0)) {
    throw new FfiFault('FFI_INTERIOR_NUL');
  }
  const needed = encoded.byteLength + (cString ? 1 : 0);
  if (needed > maxBytes) {
    throw new FfiFault('FFI_LENGTH_EXCEEDED', { length: needed, maxBytes });
  }
  const out = new Uint8Array(needed);
  out.set(encoded, 0);
  if (cString) out[encoded.byteLength] = 0;
  return Object.freeze({
    kind: 'bounded_utf8',
    len: encoded.byteLength,
    wireLen: needed,
    cap: maxBytes,
    cString,
    readonly: Boolean(options.readonly ?? true),
    bytes: out,
  });
}

function unmarshalBoundedUtf8(bytes, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_FFI_BUFFER_CAP;
  const cString = Boolean(options.cString ?? false);
  const len = assertNoSharedBuffer(bytes);
  if (len > maxBytes) {
    throw new FfiFault('FFI_LENGTH_EXCEEDED', { length: len, maxBytes });
  }
  let slice = bytes;
  if (cString) {
    const nulIdx = bytes.indexOf(0);
    if (nulIdx === -1) throw new FfiFault('FFI_CONTRACT_VIOLATION', { reason: 'missing NUL terminator' });
    slice = bytes.subarray(0, nulIdx);
  }
  if (!isUtf8(slice)) {
    throw new FfiFault('FFI_INVALID_UTF8');
  }
  return Buffer.from(slice).toString('utf8');
}

function encodeEnumTag(tagType, tagIndex) {
  if (tagType === 'Int64' || tagType === 'UInt64') return BigInt(tagIndex);
  return tagIndex;
}

function resolveUnionSelection(layout, value, unionName) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FfiFault('FFI_TYPE_MISMATCH', { union: unionName });
  }
  const keys = Object.keys(value);
  if (keys.length === 2 && Object.hasOwn(value, 'field') && Object.hasOwn(value, 'value') &&
      typeof value.field === 'string') {
    const f = layout.fields.find(entry => entry.name === value.field);
    if (!f) throw new FfiFault('FFI_TYPE_MISMATCH', { union: unionName, field: value.field });
    return { field: f, fieldValue: value.value };
  }
  if (keys.length === 1) {
    const f = layout.fields.find(entry => entry.name === keys[0]);
    if (!f) throw new FfiFault('FFI_TYPE_MISMATCH', { union: unionName, field: keys[0] });
    return { field: f, fieldValue: value[keys[0]] };
  }
  throw new FfiFault('FFI_TYPE_MISMATCH', { union: unionName });
}

function resolveEnumSelection(typeSpec, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name });
  }
  const hasTag = Object.hasOwn(value, 'tag') && value.tag !== undefined;
  const hasVariant = Object.hasOwn(value, 'variant') && value.variant !== undefined;
  if (!hasTag && !hasVariant) {
    throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name });
  }
  let tagIndex = -1;
  if (hasTag) {
    const rawTag = value.tag;
    if (typeof rawTag === 'bigint') {
      if (rawTag < 0n || rawTag >= BigInt(typeSpec.variants.length)) {
        throw new FfiFault('FFI_RANGE_ERROR', { enum: typeSpec.name, tag: String(rawTag) });
      }
      tagIndex = Number(rawTag);
    } else if (typeof rawTag === 'number' && Number.isSafeInteger(rawTag)) {
      if (rawTag < 0 || rawTag >= typeSpec.variants.length) {
        throw new FfiFault('FFI_RANGE_ERROR', { enum: typeSpec.name, tag: rawTag });
      }
      tagIndex = rawTag;
    } else {
      throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name, tag: rawTag });
    }
  }
  if (hasVariant) {
    if (typeof value.variant !== 'string') {
      throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name, variant: value.variant });
    }
    const found = typeSpec.variants.findIndex(v => v.name === value.variant);
    if (found === -1) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name, variant: value.variant });
    }
    if (hasTag && found !== tagIndex) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name, tag: tagIndex, variant: value.variant });
    }
    tagIndex = found;
  }
  return { tagIndex, variant: typeSpec.variants[tagIndex] };
}

function writeAbiValue(typeSpec, value, targetBytes, baseOffset, targetTriple, options) {
  const target = getAbiTarget(targetTriple);
  if (typeof typeSpec === 'string') {
    const effective = typeSpec === 'SizeT' ? (target.sizeTSize === 8 ? 'UInt64' : 'UInt32') : typeSpec;
    try {
      const encoded = encodePrimitiveBytes(effective, value, options.floatPolicy);
      targetBytes.set(encoded, baseOffset);
    } catch (err) {
      throw mapTypeFault(err, { type: typeSpec });
    }
    return;
  }

  const layout = computeAbiLayout(typeSpec, target.triple);
  if (typeSpec.kind === 'array') {
    if (!Array.isArray(value) || value.length !== layout.length) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { expected: `array(${layout.length})` });
    }
    for (let i = 0; i < layout.length; i++) {
      writeAbiValue(typeSpec.element, value[i], targetBytes, baseOffset + i * layout.stride, target.triple, options);
    }
    return;
  }

  if (typeSpec.kind === 'struct') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { struct: typeSpec.name });
    }
    for (const f of layout.fields) {
      if (!Object.hasOwn(value, f.name)) {
        throw new FfiFault('FFI_TYPE_MISMATCH', { struct: typeSpec.name, missingField: f.name });
      }
      writeAbiValue(f.type, value[f.name], targetBytes, baseOffset + f.offset, target.triple, options);
    }
    return;
  }

  if (typeSpec.kind === 'union') {
    const { field, fieldValue } = resolveUnionSelection(layout, value, typeSpec.name);
    writeAbiValue(field.type, fieldValue, targetBytes, baseOffset, target.triple, options);
    return;
  }

  if (typeSpec.kind === 'enum') {
    const { tagIndex, variant } = resolveEnumSelection(typeSpec, value);
    const tagType = typeSpec.tagType ?? 'UInt32';
    writeAbiValue(tagType, encodeEnumTag(tagType, tagIndex), targetBytes, baseOffset + layout.fields[0].offset, target.triple, options);
    if (variant.payload !== undefined && variant.payload !== null) {
      if (!Object.hasOwn(value, 'payload')) {
        throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name, variant: variant.name, missingField: 'payload' });
      }
      writeAbiValue(variant.payload, value.payload, targetBytes, baseOffset + layout.fields[1].offset, target.triple, options);
    } else if (Object.hasOwn(value, 'payload') && value.payload !== undefined) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { enum: typeSpec.name, variant: variant.name, reason: 'unexpected payload' });
    }
    return;
  }

  if (['bounded_bytes', 'bounded_utf8', 'bounded_slice'].includes(typeSpec.kind)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { kind: typeSpec.kind });
    }
    const wordType = target.pointerSize === 8 ? 'UInt64' : 'UInt32';
    const rawPtr = value.ptr_handle ?? 0n;
    const rawLen = value.len ?? 0;
    const rawCap = value.cap ?? typeSpec.maxBytes;
    if ((typeof rawPtr !== 'number' && typeof rawPtr !== 'bigint') ||
        (typeof rawLen !== 'number' && typeof rawLen !== 'bigint') ||
        (typeof rawCap !== 'number' && typeof rawCap !== 'bigint')) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { kind: typeSpec.kind });
    }
    if ((typeof rawPtr === 'number' && !Number.isSafeInteger(rawPtr)) ||
        (typeof rawLen === 'number' && !Number.isSafeInteger(rawLen)) ||
        (typeof rawCap === 'number' && !Number.isSafeInteger(rawCap))) {
      throw new FfiFault('FFI_RANGE_ERROR', { kind: typeSpec.kind });
    }
    const ptrHandle = BigInt(rawPtr);
    const len = BigInt(rawLen);
    const cap = BigInt(rawCap);
    if (ptrHandle < 0n || len < 0n || cap < 0n || len > cap || cap > BigInt(typeSpec.maxBytes)) {
      throw new FfiFault('FFI_LENGTH_EXCEEDED', { len: Number(len), cap: Number(cap), maxBytes: typeSpec.maxBytes });
    }
    writeAbiValue(wordType, wordType === 'UInt64' ? ptrHandle : Number(ptrHandle), targetBytes, baseOffset, target.triple, options);
    writeAbiValue(wordType, wordType === 'UInt64' ? len : Number(len), targetBytes, baseOffset + target.pointerSize, target.triple, options);
    writeAbiValue(wordType, wordType === 'UInt64' ? cap : Number(cap), targetBytes, baseOffset + target.pointerSize * 2, target.triple, options);
    return;
  }

  throw new FfiFault('FFI_TYPE_MISMATCH', { kind: typeSpec.kind });
}

function readAbiValue(typeSpec, sourceBytes, baseOffset, targetTriple, options) {
  const target = getAbiTarget(targetTriple);
  if (typeof typeSpec === 'string') {
    const effective = typeSpec === 'SizeT' ? (target.sizeTSize === 8 ? 'UInt64' : 'UInt32') : typeSpec;
    try {
      return decodePrimitiveBytes(effective, sourceBytes, baseOffset, options.floatPolicy);
    } catch (err) {
      throw mapTypeFault(err, { type: typeSpec });
    }
  }

  const layout = computeAbiLayout(typeSpec, target.triple);
  if (typeSpec.kind === 'array') {
    const out = [];
    for (let i = 0; i < layout.length; i++) {
      out.push(readAbiValue(typeSpec.element, sourceBytes, baseOffset + i * layout.stride, target.triple, options));
    }
    return Object.freeze(out);
  }

  if (typeSpec.kind === 'struct') {
    const out = {};
    for (const f of layout.fields) {
      out[f.name] = readAbiValue(f.type, sourceBytes, baseOffset + f.offset, target.triple, options);
    }
    return Object.freeze(out);
  }

  if (typeSpec.kind === 'union') {
    return sourceBytes.slice(baseOffset, baseOffset + layout.size);
  }

  if (typeSpec.kind === 'enum') {
    const tagType = typeSpec.tagType ?? 'UInt32';
    const rawTag = readAbiValue(tagType, sourceBytes, baseOffset + layout.fields[0].offset, target.triple, options);
    const tagBig = BigInt(rawTag);
    if (tagBig < 0n || tagBig >= BigInt(typeSpec.variants.length)) {
      throw new FfiFault('FFI_RANGE_ERROR', { enum: typeSpec.name, tag: String(rawTag) });
    }
    const tag = Number(tagBig);
    const variant = typeSpec.variants[tag];
    if (variant.payload !== undefined && variant.payload !== null) {
      const payload = readAbiValue(variant.payload, sourceBytes, baseOffset + layout.fields[1].offset, target.triple, options);
      return Object.freeze({ tag, variant: variant.name, payload });
    }
    return Object.freeze({ tag, variant: variant.name });
  }

  if (['bounded_bytes', 'bounded_utf8', 'bounded_slice'].includes(typeSpec.kind)) {
    const wordType = target.pointerSize === 8 ? 'UInt64' : 'UInt32';
    const ptr_handle = readAbiValue(wordType, sourceBytes, baseOffset, target.triple, options);
    const len = readAbiValue(wordType, sourceBytes, baseOffset + target.pointerSize, target.triple, options);
    const cap = readAbiValue(wordType, sourceBytes, baseOffset + target.pointerSize * 2, target.triple, options);
    if (BigInt(len) > BigInt(cap) || BigInt(cap) > BigInt(typeSpec.maxBytes)) {
      throw new FfiFault('FFI_LENGTH_EXCEEDED', { len: Number(len), cap: Number(cap), maxBytes: typeSpec.maxBytes });
    }
    return Object.freeze({ ptr_handle, len, cap });
  }

  throw new FfiFault('FFI_TYPE_MISMATCH', { kind: typeSpec.kind });
}

function marshalStruct(structSpec, value, targetTriple = 'arm64-apple-darwin', options = {}) {
  const layout = computeAbiLayout(structSpec, targetTriple);
  // Zero-initialized output ensures all interior & tail padding bytes are 0x00.
  const bytes = new Uint8Array(layout.size);
  writeAbiValue(structSpec, value, bytes, 0, targetTriple, options);
  return bytes;
}

function unmarshalStruct(structSpec, bytes, targetTriple = 'arm64-apple-darwin', options = {}) {
  const layout = computeAbiLayout(structSpec, targetTriple);
  const len = assertNoSharedBuffer(bytes);
  if (len !== layout.size) {
    throw new FfiFault('FFI_LENGTH_EXCEEDED', { expected: layout.size, actual: len });
  }
  if (bytes.byteOffset % layout.align !== 0 && options.strictAlignment === true) {
    throw new FfiFault('FFI_ALIGNMENT_ERROR', { byteOffset: bytes.byteOffset, align: layout.align });
  }
  return readAbiValue(structSpec, bytes, 0, targetTriple, options);
}

function isSupportedPrimitive(name) {
  return name === 'SizeT' || Object.hasOwn(PRIMITIVE_TYPES, name);
}

module.exports = {
  MAX_FFI_BUFFER_BYTES,
  DEFAULT_FFI_BUFFER_CAP,
  assertNoSharedBuffer,
  resolveUnionSelection,
  writeAbiValue,
  readAbiValue,
  marshalBoundedBytes,
  unmarshalBoundedBytes,
  marshalBoundedUtf8,
  unmarshalBoundedUtf8,
  marshalStruct,
  unmarshalStruct,
  isSupportedPrimitive,
};
