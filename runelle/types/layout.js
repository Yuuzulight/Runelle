'use strict';

const { Fault } = require('../check');
const {
  BACKENDS,
  PRIMITIVE_TYPES,
  assertBackend,
  getPrimitiveLayout,
  alignUp,
} = require('./primitives');

const MAX_FIELDS = 16;
const MAX_ARRAY_LEN = 4096;
const MAX_LAYOUT_BYTES = 65536;
const MAX_TYPE_DEPTH = 16;

function computeTypeLayout(typeSpec, backend = 'arm64-apple-darwin', depth = 0) {
  assertBackend(backend);
  if (depth > MAX_TYPE_DEPTH) throw new Fault('Limit');

  if (typeof typeSpec === 'string') {
    return getPrimitiveLayout(typeSpec, backend);
  }
  if (!typeSpec || typeof typeSpec !== 'object') throw new Fault('Type');

  if (typeSpec.kind === 'struct') {
    return computeStructLayout(typeSpec, backend, depth);
  }
  if (typeSpec.kind === 'array') {
    return computeArrayLayout(typeSpec, backend, depth);
  }
  if (typeSpec.kind === 'enum') {
    return computeEnumLayout(typeSpec, backend, depth);
  }
  throw new Fault('Type');
}

function computeStructLayout(spec, backend = 'arm64-apple-darwin', depth = 0) {
  assertBackend(backend);
  if (depth > MAX_TYPE_DEPTH) throw new Fault('Limit');
  if (!spec || spec.kind !== 'struct' || typeof spec.name !== 'string' || !Array.isArray(spec.fields)) {
    throw new Fault('Type');
  }
  if (spec.fields.length === 0) throw new Fault('EmptyType');
  if (spec.fields.length > MAX_FIELDS) throw new Fault('Limit');

  const seen = new Set();
  const fields = [];
  let offset = 0;
  let maxAlign = 1;

  for (const field of spec.fields) {
    if (!field || typeof field.name !== 'string' || !/^[A-Za-z_]\w*$/.test(field.name) ||
        field.name === '__proto__') {
      throw new Fault('Syntax');
    }
    if (seen.has(field.name)) throw new Fault('Duplicate');
    seen.add(field.name);
    const layout = computeTypeLayout(field.type, backend, depth + 1);
    const alignedOffset = alignUp(offset, layout.align);
    const paddingBefore = alignedOffset - offset;
    fields.push(Object.freeze({
      name: field.name,
      type: field.type,
      layout,
      offset: alignedOffset,
      size: layout.size,
      align: layout.align,
      paddingBefore,
    }));
    offset = alignedOffset + layout.size;
    if (layout.align > maxAlign) maxAlign = layout.align;
  }

  const size = alignUp(offset, maxAlign);
  if (size > MAX_LAYOUT_BYTES) throw new Fault('Limit');
  const tailPadding = size - offset;

  return Object.freeze({
    kind: 'struct',
    name: spec.name,
    backend,
    size,
    align: maxAlign,
    tailPadding,
    fields: Object.freeze(fields),
  });
}

function computeArrayLayout(spec, backend = 'arm64-apple-darwin', depth = 0) {
  assertBackend(backend);
  if (depth > MAX_TYPE_DEPTH) throw new Fault('Limit');
  if (!spec || spec.kind !== 'array') throw new Fault('Type');
  if (!Number.isSafeInteger(spec.length) || spec.length < 1 || spec.length > MAX_ARRAY_LEN) {
    throw new Fault('Capacity');
  }
  const element = computeTypeLayout(spec.element, backend, depth + 1);
  const stride = alignUp(element.size, element.align);
  const size = stride * spec.length;
  if (size > MAX_LAYOUT_BYTES) throw new Fault('Limit');

  return Object.freeze({
    kind: 'array',
    backend,
    element,
    length: spec.length,
    stride,
    size,
    align: element.align,
  });
}

function computeEnumLayout(spec, backend = 'arm64-apple-darwin', depth = 0) {
  assertBackend(backend);
  if (depth > MAX_TYPE_DEPTH) throw new Fault('Limit');
  if (!spec || spec.kind !== 'enum' || typeof spec.name !== 'string' || !Array.isArray(spec.variants)) {
    throw new Fault('Type');
  }
  if (spec.variants.length === 0) throw new Fault('EmptyType');
  if (spec.variants.length > MAX_FIELDS) throw new Fault('Limit');

  // Fixed-width discriminant tag: UInt32 for C-compatible tagged unions or explicit tagType.
  const tagType = spec.tagType ?? 'UInt32';
  if (!['UInt8', 'UInt16', 'UInt32'].includes(tagType)) throw new Fault('Type');
  const tagLayout = getPrimitiveLayout(tagType, backend);

  const seen = new Set();
  const variants = [];
  let maxPayloadSize = 0;
  let maxPayloadAlign = 1;

  for (let i = 0; i < spec.variants.length; i++) {
    const variant = spec.variants[i];
    if (!variant || typeof variant.name !== 'string' || !/^[A-Za-z_]\w*$/.test(variant.name)) {
      throw new Fault('Syntax');
    }
    if (seen.has(variant.name)) throw new Fault('Duplicate');
    seen.add(variant.name);
    let payloadLayout = null;
    if (variant.payload !== undefined && variant.payload !== null) {
      payloadLayout = computeTypeLayout(variant.payload, backend, depth + 1);
      if (payloadLayout.size > maxPayloadSize) maxPayloadSize = payloadLayout.size;
      if (payloadLayout.align > maxPayloadAlign) maxPayloadAlign = payloadLayout.align;
    }
    variants.push(Object.freeze({
      name: variant.name,
      tag: i,
      payload: variant.payload ?? null,
      payloadLayout,
    }));
  }

  const hasPayload = maxPayloadSize > 0;
  const align = Math.max(tagLayout.align, maxPayloadAlign);
  const payloadOffset = hasPayload ? alignUp(tagLayout.size, maxPayloadAlign) : tagLayout.size;
  const unalignedSize = payloadOffset + maxPayloadSize;
  const size = alignUp(unalignedSize, align);
  if (size > MAX_LAYOUT_BYTES) throw new Fault('Limit');

  return Object.freeze({
    kind: 'enum',
    name: spec.name,
    backend,
    tagType,
    tagSize: tagLayout.size,
    tagAlign: tagLayout.align,
    payloadOffset,
    payloadSize: maxPayloadSize,
    payloadAlign: maxPayloadAlign,
    size,
    align,
    tailPadding: size - unalignedSize,
    variants: Object.freeze(variants),
  });
}

function verifyCrossBackendLayout(typeSpec, backends = BACKENDS) {
  if (!Array.isArray(backends) || backends.length === 0) throw new Fault('Backend');
  const layouts = new Map();
  let baseline = null;
  const mismatches = [];

  for (const backend of backends) {
    const layout = computeTypeLayout(typeSpec, backend);
    layouts.set(backend, layout);
    if (!baseline) {
      baseline = { backend, layout };
      continue;
    }
    if (layout.size !== baseline.layout.size || layout.align !== baseline.layout.align) {
      mismatches.push({
        backend,
        expectedSize: baseline.layout.size,
        actualSize: layout.size,
        expectedAlign: baseline.layout.align,
        actualAlign: layout.align,
      });
    }
    if (layout.kind === 'struct') {
      for (let i = 0; i < layout.fields.length; i++) {
        const a = baseline.layout.fields[i];
        const b = layout.fields[i];
        if (a.offset !== b.offset || a.size !== b.size || a.align !== b.align) {
          mismatches.push({ backend, field: a.name, expectedOffset: a.offset, actualOffset: b.offset });
        }
      }
    } else if (layout.kind === 'enum') {
      if (layout.payloadOffset !== baseline.layout.payloadOffset || layout.payloadSize !== baseline.layout.payloadSize) {
        mismatches.push({
          backend,
          expectedPayloadOffset: baseline.layout.payloadOffset,
          actualPayloadOffset: layout.payloadOffset,
        });
      }
    }
  }

  return Object.freeze({
    consistent: mismatches.length === 0,
    size: baseline.layout.size,
    align: baseline.layout.align,
    backends: Object.freeze([...backends]),
    layouts,
    mismatches: Object.freeze(mismatches),
  });
}

function isPrimitiveName(name) {
  return typeof name === 'string' && Object.hasOwn(PRIMITIVE_TYPES, name);
}

module.exports = {
  MAX_FIELDS,
  MAX_ARRAY_LEN,
  MAX_LAYOUT_BYTES,
  MAX_TYPE_DEPTH,
  computeTypeLayout,
  computeStructLayout,
  computeArrayLayout,
  computeEnumLayout,
  verifyCrossBackendLayout,
  isPrimitiveName,
};
