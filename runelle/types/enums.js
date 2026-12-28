'use strict';

const { Fault } = require('../check');
const {
  PRIMITIVE_TYPES,
  encodePrimitiveBytes,
  decodePrimitiveBytes,
  normalizeFloat,
  toBigIntChecked,
  fromBigIntForType,
} = require('./primitives');
const { computeTypeLayout, computeEnumLayout } = require('./layout');

const MAX_ESCAPE_DEPTH = 16;
const MAX_ESCAPE_BYTES = 4096;

function defineEnum(name, variants, options = {}) {
  if (typeof name !== 'string' || !/^[A-Za-z_]\w*$/.test(name)) throw new Fault('Syntax');
  if (Object.hasOwn(PRIMITIVE_TYPES, name) || ['Int', 'match', 'result'].includes(name)) {
    throw new Fault('Reserved');
  }
  const spec = Object.freeze({
    kind: 'enum',
    name,
    tagType: options.tagType ?? 'UInt32',
    variants: Object.freeze(variants.map(v => Object.freeze({
      name: v.name,
      payload: v.payload ?? null,
    }))),
  });
  // Validate layout eagerly (rejects empty/duplicate/invalid/recursive specs).
  const layout = computeEnumLayout(spec, options.backend ?? 'arm64-apple-darwin');
  const byName = new Map();
  const byTag = new Map();
  for (const variant of layout.variants) {
    byName.set(variant.name, variant);
    byTag.set(variant.tag, variant);
  }
  return Object.freeze({ spec, layout, byName, byTag });
}

function materializeValue(typeSpec, value, state, depth) {
  if (depth > state.maxDepth) throw new Fault('Limit');

  // Reject any borrowed/non-escaping handle marker before copying.
  if (value && typeof value === 'object' && value.borrowed === true) {
    throw new Fault('EscapingBorrow');
  }

  if (typeof typeSpec === 'string') {
    const desc = PRIMITIVE_TYPES[typeSpec];
    if (!desc) throw new Fault('Type');
    state.bytes += desc.size;
    if (state.bytes > state.maxBytes) throw new Fault('Limit');
    if (desc.kind === 'bool') {
      if (typeof value !== 'boolean') throw new Fault('Type');
      return value;
    }
    if (desc.kind === 'float') {
      return normalizeFloat(typeSpec, value, state.floatPolicy);
    }
    return fromBigIntForType(typeSpec, toBigIntChecked(typeSpec, value));
  }

  if (typeSpec.kind === 'struct') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Fault('Type');
    const out = {};
    for (const field of typeSpec.fields) {
      if (!Object.hasOwn(value, field.name)) throw new Fault('Type');
      out[field.name] = materializeValue(field.type, value[field.name], state, depth + 1);
    }
    return Object.freeze(out);
  }

  if (typeSpec.kind === 'array') {
    if (!Array.isArray(value) || value.length !== typeSpec.length) throw new Fault('Type');
    const out = value.map(item => materializeValue(typeSpec.element, item, state, depth + 1));
    return Object.freeze(out);
  }

  if (typeSpec.kind === 'enum') {
    const def = defineEnum(typeSpec.name, typeSpec.variants, { tagType: typeSpec.tagType });
    return escapeEnumValueInternal(def, value, state, depth + 1);
  }

  throw new Fault('Type');
}

function escapeEnumValueInternal(enumDef, value, state, depth) {
  if (depth > state.maxDepth) throw new Fault('Limit');
  if (!value || typeof value !== 'object') throw new Fault('Type');
  if (value.borrowed === true) throw new Fault('EscapingBorrow');

  let variant;
  let rawPayload;
  let hasPayloadProp = false;

  if (typeof value.variant === 'string') {
    variant = enumDef.byName.get(value.variant);
    if (!variant) throw new Fault('UnknownVariant');
    hasPayloadProp = Object.hasOwn(value, 'payload') && value.payload !== undefined;
    rawPayload = value.payload;
  } else if (Number.isSafeInteger(value.tag) && Array.isArray(value.fields)) {
    // Compatible with runelle/pure.js internal enum representation { tag, fields }.
    variant = enumDef.byTag.get(value.tag);
    if (!variant) throw new Fault('UnknownVariant');
    if (variant.payload === null) {
      if (value.fields.length !== 0) throw new Fault('Type');
    } else {
      if (value.fields.length !== 1) throw new Fault('Type');
      hasPayloadProp = true;
      rawPayload = value.fields[0];
    }
  } else {
    throw new Fault('Type');
  }

  state.bytes += enumDef.layout.tagSize;
  if (state.bytes > state.maxBytes) throw new Fault('Limit');

  let payload = null;
  if (variant.payload === null) {
    if (hasPayloadProp && rawPayload !== null) throw new Fault('Type');
  } else {
    if (!hasPayloadProp) throw new Fault('Type');
    payload = materializeValue(variant.payload, rawPayload, state, depth + 1);
  }

  return Object.freeze({
    enumName: enumDef.spec.name,
    variant: variant.name,
    tag: variant.tag,
    payload,
    escaped: true,
  });
}

function constructEnum(enumDef, variantName, payload, options = {}) {
  const input = payload === undefined ? { variant: variantName } : { variant: variantName, payload };
  return escapeEnumValue(enumDef, input, options);
}

function escapeEnumValue(enumDef, value, options = {}) {
  const state = {
    bytes: 0,
    maxBytes: options.maxBytes ?? MAX_ESCAPE_BYTES,
    maxDepth: options.maxDepth ?? MAX_ESCAPE_DEPTH,
    floatPolicy: options.floatPolicy,
  };
  return escapeEnumValueInternal(enumDef, value, state, 0);
}

function writeTypedValue(typeSpec, value, targetBytes, baseOffset, backend, floatPolicy) {
  if (typeof typeSpec === 'string') {
    const encoded = encodePrimitiveBytes(typeSpec, value, floatPolicy);
    targetBytes.set(encoded, baseOffset);
    return;
  }
  const layout = computeTypeLayout(typeSpec, backend);
  if (typeSpec.kind === 'struct') {
    for (const field of layout.fields) {
      writeTypedValue(field.type, value[field.name], targetBytes, baseOffset + field.offset, backend, floatPolicy);
    }
    return;
  }
  if (typeSpec.kind === 'array') {
    for (let i = 0; i < layout.length; i++) {
      writeTypedValue(typeSpec.element, value[i], targetBytes, baseOffset + i * layout.stride, backend, floatPolicy);
    }
    return;
  }
  if (typeSpec.kind === 'enum') {
    const nested = defineEnum(typeSpec.name, typeSpec.variants, { tagType: typeSpec.tagType, backend });
    const bytes = encodeEnumBytes(nested, value, { backend, floatPolicy });
    targetBytes.set(bytes, baseOffset);
    return;
  }
  throw new Fault('Type');
}

function readTypedValue(typeSpec, sourceBytes, baseOffset, backend, floatPolicy) {
  if (typeof typeSpec === 'string') {
    return decodePrimitiveBytes(typeSpec, sourceBytes, baseOffset, floatPolicy);
  }
  const layout = computeTypeLayout(typeSpec, backend);
  if (typeSpec.kind === 'struct') {
    const out = {};
    for (const field of layout.fields) {
      out[field.name] = readTypedValue(field.type, sourceBytes, baseOffset + field.offset, backend, floatPolicy);
    }
    return Object.freeze(out);
  }
  if (typeSpec.kind === 'array') {
    const out = [];
    for (let i = 0; i < layout.length; i++) {
      out.push(readTypedValue(typeSpec.element, sourceBytes, baseOffset + i * layout.stride, backend, floatPolicy));
    }
    return Object.freeze(out);
  }
  if (typeSpec.kind === 'enum') {
    const nested = defineEnum(typeSpec.name, typeSpec.variants, { tagType: typeSpec.tagType, backend });
    return decodeEnumBytes(nested, sourceBytes.subarray(baseOffset, baseOffset + layout.size), { backend, floatPolicy });
  }
  throw new Fault('Type');
}

function encodeEnumBytes(enumDef, value, options = {}) {
  const backend = options.backend ?? enumDef.layout.backend;
  const escaped = escapeEnumValue(enumDef, value, options);
  const layout = computeEnumLayout(enumDef.spec, backend);
  // Zero-initialized buffer guarantees deterministic padding bytes across backends.
  const out = new Uint8Array(layout.size);
  const tagBytes = encodePrimitiveBytes(layout.tagType, escaped.tag);
  out.set(tagBytes, 0);
  const variant = enumDef.byTag.get(escaped.tag);
  if (variant.payload !== null) {
    writeTypedValue(variant.payload, escaped.payload, out, layout.payloadOffset, backend, options.floatPolicy);
  }
  return out;
}

function decodeEnumBytes(enumDef, bytes, options = {}) {
  const backend = options.backend ?? enumDef.layout.backend;
  const layout = computeEnumLayout(enumDef.spec, backend);
  if (!(bytes instanceof Uint8Array)) throw new Fault('Type');
  if (bytes.byteLength !== layout.size) throw new Fault('Bounds');
  const tag = decodePrimitiveBytes(layout.tagType, bytes, 0);
  const variant = enumDef.byTag.get(tag);
  if (!variant) throw new Fault('UnknownVariant');
  const payload = variant.payload === null
    ? null
    : readTypedValue(variant.payload, bytes, layout.payloadOffset, backend, options.floatPolicy);
  return Object.freeze({
    enumName: enumDef.spec.name,
    variant: variant.name,
    tag: variant.tag,
    payload,
    escaped: true,
  });
}

module.exports = {
  MAX_ESCAPE_DEPTH,
  MAX_ESCAPE_BYTES,
  defineEnum,
  constructEnum,
  escapeEnumValue,
  encodeEnumBytes,
  decodeEnumBytes,
};
