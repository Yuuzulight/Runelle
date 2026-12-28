'use strict';

const { PRIMITIVE_TYPES, alignUp } = require('../types/primitives');
const { FfiFault, getAbiTarget } = require('./targets');

const MAX_FFI_PARAMS = 16;
const MAX_FFI_FIELDS = 32;
const MAX_FFI_STRUCT_BYTES = 65536;
const MAX_FFI_ARRAY_LEN = 4096;
const MAX_FFI_DEPTH = 16;

const RAW_POINTER_NAMES = new Set([
  'Pointer', 'RawPointer', 'RawPtr', 'void*', 'char*', 'uint8_t*', 'int*', 'uintptr_raw',
]);

function rejectIfRawPointer(typeSpec) {
  if (typeof typeSpec === 'string') {
    if (RAW_POINTER_NAMES.has(typeSpec) || typeSpec.includes('*')) {
      throw new FfiFault('FFI_RAW_POINTER_FORBIDDEN', { type: typeSpec });
    }
    return;
  }
  if (typeSpec && typeof typeSpec === 'object') {
    if (['pointer', 'raw_ptr', 'raw_pointer', 'c_ptr'].includes(typeSpec.kind)) {
      throw new FfiFault('FFI_RAW_POINTER_FORBIDDEN', { type: typeSpec.kind });
    }
  }
}

function boundedSliceStructSpec(target) {
  const wordType = target.pointerSize === 8 ? 'UInt64' : 'UInt32';
  return Object.freeze({
    kind: 'struct',
    name: 'RunelleBoundedSlice',
    fields: Object.freeze([
      Object.freeze({ name: 'ptr_handle', type: wordType }),
      Object.freeze({ name: 'len', type: wordType }),
      Object.freeze({ name: 'cap', type: wordType }),
    ]),
  });
}

function computeAbiLayout(typeSpec, targetTriple = 'arm64-apple-darwin', depth = 0) {
  const target = getAbiTarget(targetTriple);
  if (depth > MAX_FFI_DEPTH) throw new FfiFault('FFI_BUDGET_EXCEEDED', { metric: 'typeDepth' });
  rejectIfRawPointer(typeSpec);

  if (typeSpec === 'Void' || typeSpec === null) {
    return Object.freeze({
      kind: 'void',
      target: target.triple,
      size: 0,
      align: 1,
      cType: 'void',
    });
  }

  if (typeof typeSpec === 'string') {
    if (typeSpec === 'SizeT') {
      return Object.freeze({
        kind: 'int',
        name: 'SizeT',
        signed: false,
        target: target.triple,
        size: target.sizeTSize,
        align: target.sizeTAlign,
        cType: 'size_t',
      });
    }
    if (!Object.hasOwn(PRIMITIVE_TYPES, typeSpec)) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { type: typeSpec });
    }
    const desc = PRIMITIVE_TYPES[typeSpec];
    return Object.freeze({
      kind: desc.kind,
      name: desc.name,
      signed: desc.signed,
      target: target.triple,
      size: desc.size,
      align: desc.align,
      cType: desc.cType,
    });
  }

  if (!typeSpec || typeof typeSpec !== 'object') {
    throw new FfiFault('FFI_TYPE_MISMATCH', { type: String(typeSpec) });
  }

  if (typeSpec.kind === 'bounded_bytes' || typeSpec.kind === 'bounded_utf8' || typeSpec.kind === 'bounded_slice') {
    if (!Number.isSafeInteger(typeSpec.maxBytes) || typeSpec.maxBytes < 0 || typeSpec.maxBytes > 2 ** 20) {
      throw new FfiFault('FFI_LENGTH_EXCEEDED', { maxBytes: typeSpec.maxBytes });
    }
    const sliceLayout = computeAbiLayout(boundedSliceStructSpec(target), target.triple, depth + 1);
    return Object.freeze({
      ...sliceLayout,
      kind: typeSpec.kind,
      maxBytes: typeSpec.maxBytes,
      readonly: Boolean(typeSpec.readonly ?? true),
      cType: 'RunelleBoundedSlice',
    });
  }

  if (typeSpec.kind === 'array') {
    if (!Number.isSafeInteger(typeSpec.length) || typeSpec.length < 1 || typeSpec.length > MAX_FFI_ARRAY_LEN) {
      throw new FfiFault('FFI_LENGTH_EXCEEDED', { length: typeSpec.length });
    }
    const element = computeAbiLayout(typeSpec.element, target.triple, depth + 1);
    const stride = alignUp(element.size, element.align);
    const size = stride * typeSpec.length;
    if (size > MAX_FFI_STRUCT_BYTES) throw new FfiFault('FFI_BUDGET_EXCEEDED', { size });
    return Object.freeze({
      kind: 'array',
      target: target.triple,
      element,
      length: typeSpec.length,
      stride,
      size,
      align: element.align,
    });
  }

  if (typeSpec.kind === 'union') {
    if (typeof typeSpec.name !== 'string' || !Array.isArray(typeSpec.fields) || typeSpec.fields.length === 0) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { type: 'union' });
    }
    if (typeSpec.fields.length > MAX_FFI_FIELDS) throw new FfiFault('FFI_BUDGET_EXCEEDED');
    const seen = new Set();
    let maxSize = 0;
    let maxAlign = 1;
    const fields = [];
    for (const f of typeSpec.fields) {
      if (!f || typeof f.name !== 'string' || seen.has(f.name)) {
        throw new FfiFault('FFI_TYPE_MISMATCH', { field: f?.name });
      }
      seen.add(f.name);
      const layout = computeAbiLayout(f.type, target.triple, depth + 1);
      if (layout.size > maxSize) maxSize = layout.size;
      if (layout.align > maxAlign) maxAlign = layout.align;
      fields.push(Object.freeze({ name: f.name, type: f.type, layout, offset: 0, size: layout.size, align: layout.align }));
    }
    const size = alignUp(maxSize, maxAlign);
    if (size > MAX_FFI_STRUCT_BYTES) throw new FfiFault('FFI_BUDGET_EXCEEDED', { size });
    return Object.freeze({
      kind: 'union',
      name: typeSpec.name,
      target: target.triple,
      size,
      align: maxAlign,
      fields: Object.freeze(fields),
    });
  }

  if (typeSpec.kind === 'struct') {
    if (typeof typeSpec.name !== 'string' || !/^[A-Za-z_]\w*$/.test(typeSpec.name) ||
        !Array.isArray(typeSpec.fields) || typeSpec.fields.length === 0) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { type: 'struct' });
    }
    if (typeSpec.fields.length > MAX_FFI_FIELDS) throw new FfiFault('FFI_BUDGET_EXCEEDED');
    const seen = new Set();
    let offset = 0;
    let maxAlign = 1;
    const fields = [];
    for (const f of typeSpec.fields) {
      if (!f || typeof f.name !== 'string' || !/^[A-Za-z_]\w*$/.test(f.name) ||
          f.name === '__proto__' || seen.has(f.name)) {
        throw new FfiFault('FFI_TYPE_MISMATCH', { field: f?.name });
      }
      seen.add(f.name);
      const layout = computeAbiLayout(f.type, target.triple, depth + 1);
      const aligned = alignUp(offset, layout.align);
      fields.push(Object.freeze({
        name: f.name,
        type: f.type,
        layout,
        offset: aligned,
        size: layout.size,
        align: layout.align,
        paddingBefore: aligned - offset,
      }));
      offset = aligned + layout.size;
      if (layout.align > maxAlign) maxAlign = layout.align;
    }
    const size = alignUp(offset, maxAlign);
    if (size > MAX_FFI_STRUCT_BYTES) throw new FfiFault('FFI_BUDGET_EXCEEDED', { size });
    return Object.freeze({
      kind: 'struct',
      name: typeSpec.name,
      target: target.triple,
      size,
      align: maxAlign,
      tailPadding: size - offset,
      fields: Object.freeze(fields),
    });
  }

  if (typeSpec.kind === 'enum') {
    if (typeof typeSpec.name !== 'string' || !Array.isArray(typeSpec.variants) || typeSpec.variants.length === 0) {
      throw new FfiFault('FFI_TYPE_MISMATCH', { type: 'enum' });
    }
    const tagType = typeSpec.tagType ?? 'UInt32';
    const payloadFields = typeSpec.variants
      .filter(v => v.payload !== undefined && v.payload !== null)
      .map(v => ({ name: v.name, type: v.payload }));
    if (payloadFields.length === 0) {
      return computeAbiLayout({
        kind: 'struct',
        name: typeSpec.name,
        fields: [{ name: 'tag', type: tagType }],
      }, target.triple, depth + 1);
    }
    return computeAbiLayout({
      kind: 'struct',
      name: typeSpec.name,
      fields: [
        { name: 'tag', type: tagType },
        { name: 'payload', type: { kind: 'union', name: typeSpec.name + '_Payload', fields: payloadFields } },
      ],
    }, target.triple, depth + 1);
  }

  throw new FfiFault('FFI_TYPE_MISMATCH', { kind: typeSpec.kind });
}

// Detect AAPCS64 Homogeneous Floating-point Aggregate (HFA):
// 1..4 identical float or double leaf elements with no padding gaps.
function detectHfa(layout) {
  const leaves = [];
  function collect(node) {
    if (node.kind === 'float') {
      leaves.push(node.name);
      return true;
    }
    if (node.kind === 'array') {
      for (let i = 0; i < node.length; i++) {
        if (!collect(node.element)) return false;
      }
      return true;
    }
    if (node.kind === 'struct') {
      for (const f of node.fields) {
        if (!collect(f.layout)) return false;
      }
      return true;
    }
    return false;
  }
  if (!collect(layout)) return null;
  if (leaves.length < 1 || leaves.length > 4) return null;
  const base = leaves[0];
  if (!leaves.every(x => x === base)) return null;
  return Object.freeze({ element: base, count: leaves.length });
}

// Classify SysV AMD64 eightbytes (for aggregates <= 16 bytes): INTEGER vs SSE.
function classifySysVEightbytes(layout) {
  if (layout.size === 0) return [];
  if (layout.size > 16) return ['MEMORY'];
  const slots = layout.size <= 8 ? [null] : [null, null];

  function merge(idx, cls) {
    if (slots[idx] === null) slots[idx] = cls;
    else if (slots[idx] !== cls) slots[idx] = 'INTEGER';
  }

  function walk(node, baseOffset) {
    if (node.kind === 'float') {
      merge(Math.floor(baseOffset / 8), 'SSE');
      return;
    }
    if (node.kind === 'int' || node.kind === 'bool') {
      merge(Math.floor(baseOffset / 8), 'INTEGER');
      return;
    }
    if (node.kind === 'array') {
      for (let i = 0; i < node.length; i++) {
        walk(node.element, baseOffset + i * node.stride);
      }
      return;
    }
    if (node.kind === 'struct' || node.kind === 'bounded_bytes' ||
        node.kind === 'bounded_utf8' || node.kind === 'bounded_slice') {
      for (const f of node.fields) {
        walk(f.layout, baseOffset + f.offset);
      }
      return;
    }
    if (node.kind === 'union') {
      for (const f of node.fields) {
        walk(f.layout, baseOffset);
      }
    }
  }

  walk(layout, 0);
  return slots.map(s => s ?? 'INTEGER');
}

function classifyCallSignature(signature, targetTriple = 'arm64-apple-darwin') {
  const target = getAbiTarget(targetTriple);
  if (!signature || typeof signature !== 'object') {
    throw new FfiFault('FFI_CONTRACT_VIOLATION', { reason: 'invalid signature' });
  }
  if (signature.variadic === true) {
    throw new FfiFault('FFI_VARIADIC_FORBIDDEN', { name: signature.name });
  }
  const params = signature.params ?? [];
  if (!Array.isArray(params) || params.length > MAX_FFI_PARAMS) {
    throw new FfiFault('FFI_BUDGET_EXCEEDED', { metric: 'params', count: params?.length });
  }

  const cc = target.callingConvention;
  let nextInt = 0;
  let nextFloat = 0;
  let stackOffset = 0;

  const returnLayout = computeAbiLayout(signature.returns ?? 'Void', target.triple);
  let returnPassing;

  if (returnLayout.kind === 'void') {
    returnPassing = Object.freeze({ mode: 'void', registers: Object.freeze([]) });
  } else if (target.triple === 'arm64-apple-darwin') {
    const hfa = returnLayout.kind === 'struct' || returnLayout.kind === 'array' ? detectHfa(returnLayout) : null;
    if (returnLayout.kind === 'float') {
      returnPassing = Object.freeze({ mode: 'register', class: 'float', registers: Object.freeze(['v0']) });
    } else if (hfa) {
      returnPassing = Object.freeze({
        mode: 'register-hfa',
        class: 'hfa',
        hfa,
        registers: Object.freeze(cc.floatRetRegs.slice(0, hfa.count)),
      });
    } else if (returnLayout.size <= 16) {
      const regCount = returnLayout.size <= 8 ? 1 : 2;
      returnPassing = Object.freeze({
        mode: 'register',
        class: 'int',
        registers: Object.freeze(cc.intRetRegs.slice(0, regCount)),
      });
    } else {
      returnPassing = Object.freeze({
        mode: 'indirect',
        class: 'memory',
        indirectReg: cc.indirectReturnReg,
        registers: Object.freeze([cc.indirectReturnReg]),
      });
    }
  } else if (target.triple === 'x86_64-unknown-linux-gnu') {
    if (returnLayout.kind === 'float') {
      returnPassing = Object.freeze({ mode: 'register', class: 'sse', registers: Object.freeze(['xmm0']) });
    } else if (returnLayout.size <= 16) {
      const classes = classifySysVEightbytes(returnLayout);
      let ri = 0, rf = 0;
      const regs = classes.map(cls => cls === 'SSE' ? cc.floatRetRegs[rf++] : cc.intRetRegs[ri++]);
      returnPassing = Object.freeze({
        mode: 'register',
        class: classes.join('+'),
        registers: Object.freeze(regs),
      });
    } else {
      // SysV AMD64 reserves rdi for the hidden sret pointer!
      nextInt = 1;
      returnPassing = Object.freeze({
        mode: 'indirect',
        class: 'memory',
        indirectReg: cc.indirectReturnReg,
        registers: Object.freeze([cc.indirectReturnReg]),
      });
    }
  } else {
    returnPassing = Object.freeze({
      mode: returnLayout.size <= 8 && (returnLayout.kind === 'int' || returnLayout.kind === 'float' || returnLayout.kind === 'bool')
        ? 'wasm-value'
        : 'indirect-linear-stack',
      registers: Object.freeze([]),
    });
  }

  const paramPlans = [];
  for (let i = 0; i < params.length; i++) {
    const param = params[i];
    const pName = typeof param === 'object' && param.name ? param.name : `arg${i}`;
    const pType = typeof param === 'object' && Object.hasOwn(param, 'type') ? param.type : param;
    const layout = computeAbiLayout(pType, target.triple);
    if (layout.kind === 'void') throw new FfiFault('FFI_TYPE_MISMATCH', { param: pName });

    let location;
    if (target.triple === 'arm64-apple-darwin') {
      const hfa = layout.kind === 'struct' || layout.kind === 'array' ? detectHfa(layout) : null;
      if (layout.kind === 'float') {
        if (nextFloat < cc.floatArgRegs.length) {
          location = { mode: 'register', registers: [cc.floatArgRegs[nextFloat++]] };
        } else {
          stackOffset = alignUp(stackOffset, layout.align);
          location = { mode: 'stack', offset: stackOffset, size: layout.size };
          stackOffset += layout.size;
        }
      } else if (hfa) {
        if (nextFloat + hfa.count <= cc.floatArgRegs.length) {
          const regs = cc.floatArgRegs.slice(nextFloat, nextFloat + hfa.count);
          nextFloat += hfa.count;
          location = { mode: 'register-hfa', hfa, registers: regs };
        } else {
          nextFloat = cc.floatArgRegs.length;
          stackOffset = alignUp(stackOffset, layout.align);
          location = { mode: 'stack', offset: stackOffset, size: layout.size };
          stackOffset += layout.size;
        }
      } else if (layout.size <= 16) {
        const needed = layout.size <= 8 ? 1 : 2;
        if (nextInt + needed <= cc.intArgRegs.length) {
          const regs = cc.intArgRegs.slice(nextInt, nextInt + needed);
          nextInt += needed;
          location = { mode: 'register', registers: regs };
        } else {
          nextInt = cc.intArgRegs.length;
          stackOffset = alignUp(stackOffset, Math.max(layout.align, 1));
          location = { mode: 'stack', offset: stackOffset, size: layout.size };
          stackOffset += layout.size;
        }
      } else {
        // AAPCS64 passes composite > 16 bytes by indirect reference pointer in xN or stack.
        if (nextInt < cc.intArgRegs.length) {
          location = { mode: 'indirect-pointer', registers: [cc.intArgRegs[nextInt++]] };
        } else {
          stackOffset = alignUp(stackOffset, 8);
          location = { mode: 'indirect-stack', offset: stackOffset, size: 8 };
          stackOffset += 8;
        }
      }
    } else if (target.triple === 'x86_64-unknown-linux-gnu') {
      if (layout.kind === 'float') {
        if (nextFloat < cc.floatArgRegs.length) {
          location = { mode: 'register', registers: [cc.floatArgRegs[nextFloat++]] };
        } else {
          stackOffset = alignUp(stackOffset, 8);
          location = { mode: 'stack', offset: stackOffset, size: 8 };
          stackOffset += 8;
        }
      } else if (layout.size <= 16) {
        const classes = classifySysVEightbytes(layout);
        const needInt = classes.filter(c => c === 'INTEGER').length;
        const needFloat = classes.filter(c => c === 'SSE').length;
        if (nextInt + needInt <= cc.intArgRegs.length && nextFloat + needFloat <= cc.floatArgRegs.length) {
          const regs = classes.map(cls => cls === 'SSE' ? cc.floatArgRegs[nextFloat++] : cc.intArgRegs[nextInt++]);
          location = { mode: 'register', classes, registers: regs };
        } else {
          stackOffset = alignUp(stackOffset, Math.max(8, layout.align));
          location = { mode: 'stack', offset: stackOffset, size: alignUp(layout.size, 8) };
          stackOffset += alignUp(layout.size, 8);
        }
      } else {
        stackOffset = alignUp(stackOffset, Math.max(8, layout.align));
        location = { mode: 'memory-stack', offset: stackOffset, size: alignUp(layout.size, 8) };
        stackOffset += alignUp(layout.size, 8);
      }
    } else {
      location = {
        mode: layout.size <= 8 && ['int', 'float', 'bool'].includes(layout.kind) ? 'wasm-value' : 'indirect-linear-stack',
        registers: [],
      };
    }

    paramPlans.push(Object.freeze({
      name: pName,
      layout,
      location: Object.freeze(location),
    }));
  }

  return Object.freeze({
    name: signature.name ?? 'anonymous',
    target: target.triple,
    abi: target.abi,
    variadic: false,
    params: Object.freeze(paramPlans),
    returns: Object.freeze({ layout: returnLayout, passing: returnPassing }),
    stackBytes: alignUp(stackOffset, target.stackAlign),
  });
}

function cFieldDecl(fieldName, typeSpec) {
  if (typeof typeSpec === 'string') {
    if (typeSpec === 'SizeT') return `size_t ${fieldName}`;
    return `${PRIMITIVE_TYPES[typeSpec].cType} ${fieldName}`;
  }
  if (typeSpec.kind === 'array') {
    if (typeof typeSpec.element === 'string') {
      const cType = typeSpec.element === 'SizeT' ? 'size_t' : PRIMITIVE_TYPES[typeSpec.element].cType;
      return `${cType} ${fieldName}[${typeSpec.length}]`;
    }
    if (typeSpec.element.kind === 'struct' || typeSpec.element.kind === 'enum') {
      return `${typeSpec.element.name} ${fieldName}[${typeSpec.length}]`;
    }
  }
  if (typeSpec.kind === 'struct' || typeSpec.kind === 'enum') {
    return `${typeSpec.name} ${fieldName}`;
  }
  if (typeSpec.kind === 'union') {
    return `${typeSpec.name} ${fieldName}`;
  }
  if (['bounded_bytes', 'bounded_utf8', 'bounded_slice'].includes(typeSpec.kind)) {
    return `RunelleBoundedSlice ${fieldName}`;
  }
  throw new FfiFault('FFI_TYPE_MISMATCH', { field: fieldName });
}

// Emit C11 header with exact struct/union definitions and compile-time
// _Static_assert checks for sizeof, _Alignof, and offsetof.
function emitCHeader(typeSpecs, options = {}) {
  const target = getAbiTarget(options.target ?? 'arm64-apple-darwin');
  const freestanding = Boolean(options.freestanding);
  const lines = [];

  if (freestanding) {
    lines.push(
      'typedef __INT8_TYPE__ int8_t;',
      'typedef __INT16_TYPE__ int16_t;',
      'typedef __INT32_TYPE__ int32_t;',
      'typedef __INT64_TYPE__ int64_t;',
      'typedef __UINT8_TYPE__ uint8_t;',
      'typedef __UINT16_TYPE__ uint16_t;',
      'typedef __UINT32_TYPE__ uint32_t;',
      'typedef __UINT64_TYPE__ uint64_t;',
      'typedef __SIZE_TYPE__ size_t;',
      'typedef _Bool bool;',
      '#define offsetof(t, m) __builtin_offsetof(t, m)',
    );
  } else {
    lines.push('#include <stdint.h>', '#include <stddef.h>', '#include <stdbool.h>');
  }

  const wordC = target.pointerSize === 8 ? 'uint64_t' : 'uint32_t';
  lines.push(
    '',
    'typedef struct {',
    `  ${wordC} ptr_handle;`,
    `  ${wordC} len;`,
    `  ${wordC} cap;`,
    '} RunelleBoundedSlice;',
    `_Static_assert(sizeof(RunelleBoundedSlice) == ${target.pointerSize * 3}, "RunelleBoundedSlice size");`,
    `_Static_assert(_Alignof(RunelleBoundedSlice) == ${target.pointerAlign}, "RunelleBoundedSlice align");`,
  );

  const emitted = new Set(['RunelleBoundedSlice']);

  function emitOne(spec) {
    if (!spec || typeof spec !== 'object' || emitted.has(spec.name)) return;
    if (spec.kind === 'struct') {
      for (const f of spec.fields) {
        if (typeof f.type === 'object') {
          if (f.type.kind === 'array' && typeof f.type.element === 'object') emitOne(f.type.element);
          else emitOne(f.type);
        }
      }
      const layout = computeAbiLayout(spec, target.triple);
      lines.push('', `typedef struct {`);
      for (const f of spec.fields) {
        lines.push(`  ${cFieldDecl(f.name, f.type)};`);
      }
      lines.push(`} ${spec.name};`);
      lines.push(`_Static_assert(sizeof(${spec.name}) == ${layout.size}, "${spec.name} sizeof");`);
      lines.push(`_Static_assert(_Alignof(${spec.name}) == ${layout.align}, "${spec.name} alignof");`);
      for (const f of layout.fields) {
        lines.push(`_Static_assert(offsetof(${spec.name}, ${f.name}) == ${f.offset}, "${spec.name}.${f.name} offsetof");`);
      }
      emitted.add(spec.name);
      return;
    }
    if (spec.kind === 'union') {
      for (const f of spec.fields) {
        if (typeof f.type === 'object') emitOne(f.type);
      }
      const layout = computeAbiLayout(spec, target.triple);
      lines.push('', `typedef union {`);
      for (const f of spec.fields) {
        lines.push(`  ${cFieldDecl(f.name, f.type)};`);
      }
      lines.push(`} ${spec.name};`);
      lines.push(`_Static_assert(sizeof(${spec.name}) == ${layout.size}, "${spec.name} sizeof");`);
      lines.push(`_Static_assert(_Alignof(${spec.name}) == ${layout.align}, "${spec.name} alignof");`);
      emitted.add(spec.name);
      return;
    }
    if (spec.kind === 'enum') {
      const payloadFields = spec.variants
        .filter(v => v.payload !== undefined && v.payload !== null)
        .map(v => ({ name: v.name, type: v.payload }));
      const tagType = spec.tagType ?? 'UInt32';
      if (payloadFields.length === 0) {
        emitOne({ kind: 'struct', name: spec.name, fields: [{ name: 'tag', type: tagType }] });
      } else {
        const unionSpec = { kind: 'union', name: spec.name + '_Payload', fields: payloadFields };
        emitOne(unionSpec);
        emitOne({
          kind: 'struct',
          name: spec.name,
          fields: [
            { name: 'tag', type: tagType },
            { name: 'payload', type: unionSpec },
          ],
        });
      }
      emitted.add(spec.name);
    }
  }

  for (const spec of typeSpecs) emitOne(spec);
  return lines.join('\n') + '\n';
}

module.exports = {
  MAX_FFI_PARAMS,
  MAX_FFI_FIELDS,
  MAX_FFI_STRUCT_BYTES,
  MAX_FFI_ARRAY_LEN,
  MAX_FFI_DEPTH,
  rejectIfRawPointer,
  computeAbiLayout,
  detectHfa,
  classifySysVEightbytes,
  classifyCallSignature,
  emitCHeader,
};
