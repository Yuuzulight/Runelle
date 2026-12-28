'use strict';

// Pure arithmetic static ABI layout and call-classification calculator for
// x86-64 System V POSIX (LP64) and Darwin arm64 (Apple AAPCS64, LP64).
// Static layout/fixture computation only; makes no cross-architecture runtime claim.

const TARGETS = Object.freeze({
  'x86_64-sysv-posix': Object.freeze({
    name: 'x86_64-sysv-posix',
    pointerSize: 8,
    pointerAlign: 8,
    stackAlign: 16,
    intArgRegs: Object.freeze(['rdi', 'rsi', 'rdx', 'rcx', 'r8', 'r9']),
    intRetRegs: Object.freeze(['rax', 'rdx']),
    indirectRetReg: 'rdi',
    calleeSaved: Object.freeze(['rbx', 'rbp', 'r12', 'r13', 'r14', 'r15']),
    reservedRegs: Object.freeze([]),
    directAggregateMaxBytes: 16,
    stackScalarSlotMinBytes: 8,
    runtimeVerifiedOnDarwinArm64: false,
  }),
  'arm64-apple-darwin': Object.freeze({
    name: 'arm64-apple-darwin',
    pointerSize: 8,
    pointerAlign: 8,
    stackAlign: 16,
    intArgRegs: Object.freeze(['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7']),
    intRetRegs: Object.freeze(['x0', 'x1']),
    indirectRetReg: 'x8',
    calleeSaved: Object.freeze(['x19', 'x20', 'x21', 'x22', 'x23', 'x24', 'x25', 'x26', 'x27', 'x28', 'x29', 'x30']),
    reservedRegs: Object.freeze(['x18']),
    directAggregateMaxBytes: 16,
    stackScalarSlotMinBytes: 1, // Darwin arm64 packs non-variadic stack scalars to natural alignment
    runtimeVerifiedOnDarwinArm64: true,
  }),
});

const PRIMITIVE_LAYOUTS = Object.freeze({
  Bool: Object.freeze({ size: 1, align: 1 }),
  Byte: Object.freeze({ size: 1, align: 1 }),
  Int16: Object.freeze({ size: 2, align: 2 }),
  Int: Object.freeze({ size: 4, align: 4 }),
  Int64: Object.freeze({ size: 8, align: 8 }),
  Ptr: Object.freeze({ size: 8, align: 8 }),
  BytesView: Object.freeze({ size: 16, align: 8 }),
});

function alignUp(offset, align) {
  if (!Number.isInteger(offset) || offset < 0) throw new RangeError('Invalid offset');
  if (!Number.isInteger(align) || align <= 0 || (align & (align - 1)) !== 0) {
    throw new RangeError('Alignment must be a positive power of two');
  }
  return Math.ceil(offset / align) * align;
}

function resolveTypeLayout(typeSpec, registry = new Map()) {
  if (typeof typeSpec === 'string') {
    if (Object.prototype.hasOwnProperty.call(PRIMITIVE_LAYOUTS, typeSpec)) {
      return PRIMITIVE_LAYOUTS[typeSpec];
    }
    if (registry.has(typeSpec)) {
      return registry.get(typeSpec);
    }
    throw new Error('Unknown ABI type: ' + typeSpec);
  }
  if (typeSpec && typeof typeSpec === 'object' && Number.isInteger(typeSpec.size) && Number.isInteger(typeSpec.align)) {
    return { size: typeSpec.size, align: typeSpec.align };
  }
  throw new Error('Invalid ABI type descriptor');
}

// Compute nominal C-compatible struct layout in declaration order (no reordering).
function layoutStruct(fields, targetName, registry = new Map()) {
  if (!Object.prototype.hasOwnProperty.call(TARGETS, targetName)) {
    throw new Error('Unknown ABI target: ' + targetName);
  }
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new Error('Nominal struct must have at least one field');
  }

  let cursor = 0;
  let maxAlign = 1;
  const placed = [];

  for (const field of fields) {
    if (!field || typeof field.name !== 'string' || !field.name) {
      throw new Error('Struct field requires a non-empty name');
    }
    const { size, align } = resolveTypeLayout(field.type, registry);
    const offset = alignUp(cursor, align);
    const paddingBefore = offset - cursor;
    placed.push({
      name: field.name,
      type: typeof field.type === 'string' ? field.type : 'Aggregate',
      offset,
      size,
      align,
      paddingBefore,
    });
    cursor = offset + size;
    if (align > maxAlign) maxAlign = align;
  }

  const size = alignUp(cursor, maxAlign);
  const tailPadding = size - cursor;
  return {
    target: targetName,
    size,
    align: maxAlign,
    tailPadding,
    fields: placed,
  };
}

// Compute nominal tagged enum layout: u32 tag (size 4, align 4) + aligned payload union.
function layoutEnum(variants, targetName, registry = new Map()) {
  if (!Object.prototype.hasOwnProperty.call(TARGETS, targetName)) {
    throw new Error('Unknown ABI target: ' + targetName);
  }
  if (!Array.isArray(variants) || variants.length === 0) {
    throw new Error('Nominal enum must have at least one variant');
  }

  const tagSize = 4;
  const tagAlign = 4;
  let payloadSize = 0;
  let payloadAlign = 1;

  for (const variant of variants) {
    if (!variant || typeof variant.name !== 'string' || !variant.name) {
      throw new Error('Enum variant requires a non-empty name');
    }
    if (variant.payload !== undefined && variant.payload !== null) {
      const lay = resolveTypeLayout(variant.payload, registry);
      if (lay.size > payloadSize) payloadSize = lay.size;
      if (lay.align > payloadAlign) payloadAlign = lay.align;
    }
  }

  const align = Math.max(tagAlign, payloadAlign);
  const payloadOffset = payloadSize > 0 ? alignUp(tagSize, payloadAlign) : tagSize;
  const size = alignUp(payloadOffset + payloadSize, align);

  return {
    target: targetName,
    tagOffset: 0,
    tagSize,
    payloadOffset: payloadSize > 0 ? payloadOffset : null,
    payloadSize,
    payloadAlign,
    size,
    align,
    variantCount: variants.length,
  };
}

// Classify aggregate return and call passing mode for System V x86-64 vs Darwin arm64.
function classifyAggregateCall(layout, targetName) {
  const target = TARGETS[targetName];
  if (!target) throw new Error('Unknown ABI target: ' + targetName);
  if (layout.size <= target.directAggregateMaxBytes) {
    const regCount = layout.size <= 8 ? 1 : 2;
    return {
      target: targetName,
      passMode: 'registers',
      returnMode: 'registers',
      regCount,
      returnRegs: target.intRetRegs.slice(0, regCount),
    };
  }
  return {
    target: targetName,
    passMode: targetName === 'arm64-apple-darwin' ? 'indirect-copy-ptr' : 'stack-memory',
    returnMode: 'indirect-sret',
    regCount: 0,
    sretReg: target.indirectRetReg,
  };
}

module.exports = {
  TARGETS,
  PRIMITIVE_LAYOUTS,
  alignUp,
  layoutStruct,
  layoutEnum,
  classifyAggregateCall,
};
