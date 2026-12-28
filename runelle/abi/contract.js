'use strict';

const { FFI_ERROR_CODES, FfiFault, getAbiTarget } = require('./targets');
const { classifyCallSignature, computeAbiLayout } = require('./layout');
const {
  MAX_FFI_BUFFER_BYTES,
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
} = require('./marshal');
const { encodePrimitiveBytes, decodePrimitiveBytes } = require('../types/primitives');

const DEFAULT_MAX_CALL_BYTES = 131072; // 128 KiB total per-call marshaling cap

function defineFfiContract(spec) {
  if (!spec || typeof spec !== 'object' || typeof spec.name !== 'string' || !/^[A-Za-z_]\w*$/.test(spec.name)) {
    throw new FfiFault('FFI_CONTRACT_VIOLATION', { reason: 'invalid contract name' });
  }
  const target = getAbiTarget(spec.target ?? 'arm64-apple-darwin');
  const maxCallBytes = spec.maxCallBytes ?? DEFAULT_MAX_CALL_BYTES;
  if (!Number.isSafeInteger(maxCallBytes) || maxCallBytes < 0 || maxCallBytes > MAX_FFI_BUFFER_BYTES) {
    throw new FfiFault('FFI_BUDGET_EXCEEDED', { maxCallBytes });
  }
  const params = (spec.params ?? []).map((p, idx) => {
    if (!p || typeof p !== 'object') throw new FfiFault('FFI_CONTRACT_VIOLATION', { paramIndex: idx });
    const direction = p.direction ?? 'in';
    if (!['in', 'out', 'inout'].includes(direction)) {
      throw new FfiFault('FFI_CONTRACT_VIOLATION', { param: p.name, direction });
    }
    return Object.freeze({
      name: p.name ?? `arg${idx}`,
      type: p.type,
      direction,
    });
  });

  const abiPlan = classifyCallSignature({
    name: spec.name,
    variadic: spec.variadic ?? false,
    params,
    returns: spec.returns ?? 'Void',
  }, target.triple);

  return Object.freeze({
    name: spec.name,
    target: target.triple,
    params: Object.freeze(params),
    returns: spec.returns ?? 'Void',
    maxCallBytes,
    floatPolicy: spec.floatPolicy,
    abiPlan,
  });
}

function invokeFfiContract(contract, args, implementation) {
  if (!contract || !contract.abiPlan) {
    throw new FfiFault('FFI_CONTRACT_VIOLATION', { reason: 'invalid contract' });
  }
  if (typeof implementation !== 'function') {
    throw new FfiFault('FFI_CONTRACT_VIOLATION', { reason: 'missing implementation' });
  }
  if (!Array.isArray(args) || args.length !== contract.params.length) {
    return Object.freeze({
      ok: false,
      code: FFI_ERROR_CODES.FFI_CONTRACT_VIOLATION,
      symbol: 'FFI_CONTRACT_VIOLATION',
      detail: { expectedArgs: contract.params.length, actualArgs: args?.length ?? 0 },
    });
  }

  const scratchBuffers = [];
  const mutSeen = new Set();
  const anySeen = new Set();
  let bytesMarshaled = 0;

  function charge(bytes) {
    bytesMarshaled += bytes;
    if (bytesMarshaled > contract.maxCallBytes) {
      throw new FfiFault('FFI_BUDGET_EXCEEDED', { bytesMarshaled, maxCallBytes: contract.maxCallBytes });
    }
  }

  try {
    const marshaledArgs = [];
    const outEntries = [];

    for (let i = 0; i < contract.params.length; i++) {
      const param = contract.params[i];
      const raw = args[i];
      const typeSpec = param.type;

      // Enforce non-aliasing for mutable out/inout buffers.
      if (raw instanceof Uint8Array) {
        const key = raw.buffer;
        if (param.direction !== 'in') {
          if (mutSeen.has(key) || anySeen.has(key)) {
            throw new FfiFault('FFI_ALIASING_VIOLATION', { param: param.name });
          }
          mutSeen.add(key);
        } else if (mutSeen.has(key)) {
          throw new FfiFault('FFI_ALIASING_VIOLATION', { param: param.name });
        }
        anySeen.add(key);
      }

      if (typeof typeSpec === 'string') {
        const layout = computeAbiLayout(typeSpec, contract.target);
        const eff = typeSpec === 'SizeT' ? (layout.size === 8 ? 'UInt64' : 'UInt32') : typeSpec;
        const wire = encodePrimitiveBytes(eff, raw, contract.floatPolicy);
        scratchBuffers.push(wire);
        charge(wire.byteLength);
        marshaledArgs.push(decodePrimitiveBytes(eff, wire, 0, contract.floatPolicy));
      } else if (typeSpec.kind === 'struct') {
        const wire = marshalStruct(typeSpec, raw, contract.target, { floatPolicy: contract.floatPolicy });
        scratchBuffers.push(wire);
        charge(wire.byteLength);
        marshaledArgs.push(Object.freeze({ kind: 'struct_bytes', layout: contract.abiPlan.params[i].layout, bytes: wire }));
      } else if (typeSpec.kind === 'bounded_bytes') {
        if (param.direction === 'out') {
          const buf = new Uint8Array(typeSpec.maxBytes);
          scratchBuffers.push(buf);
          charge(buf.byteLength);
          const desc = { kind: 'bounded_bytes', cap: typeSpec.maxBytes, readonly: false, bytes: buf, written: 0 };
          marshaledArgs.push(desc);
          outEntries.push({ name: param.name, typeSpec, desc });
        } else {
          const m = marshalBoundedBytes(raw, { maxBytes: typeSpec.maxBytes, readonly: param.direction === 'in' });
          scratchBuffers.push(m.bytes);
          charge(m.bytes.byteLength);
          const desc = { kind: 'bounded_bytes', len: m.len, cap: m.cap, readonly: m.readonly, bytes: m.bytes, written: m.len };
          marshaledArgs.push(desc);
          if (param.direction === 'inout') outEntries.push({ name: param.name, typeSpec, desc });
        }
      } else if (typeSpec.kind === 'bounded_utf8') {
        const m = marshalBoundedUtf8(raw, {
          maxBytes: typeSpec.maxBytes,
          cString: Boolean(typeSpec.cString),
          readonly: true,
        });
        scratchBuffers.push(m.bytes);
        charge(m.bytes.byteLength);
        marshaledArgs.push(m);
      } else if (typeSpec.kind === 'array' || typeSpec.kind === 'enum' ||
                 typeSpec.kind === 'union' || typeSpec.kind === 'bounded_slice') {
        const layout = contract.abiPlan.params[i].layout;
        const wire = new Uint8Array(layout.size);
        scratchBuffers.push(wire);
        if (typeSpec.kind === 'bounded_slice' &&
            (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.hasOwn(raw, 'len'))) {
          throw new FfiFault('FFI_TYPE_MISMATCH', { param: param.name, expected: 'bounded_slice' });
        }
        writeAbiValue(typeSpec, raw, wire, 0, contract.target, { floatPolicy: contract.floatPolicy });
        charge(wire.byteLength);
        marshaledArgs.push(Object.freeze({ kind: `${typeSpec.kind}_bytes`, layout, bytes: wire }));
      } else {
        throw new FfiFault('FFI_TYPE_MISMATCH', { param: param.name });
      }
    }

    const rawReturn = implementation(...marshaledArgs);

    let resultValue = undefined;
    const retSpec = contract.returns;
    const retLayout = contract.abiPlan.returns.layout;
    const marshalOpts = { floatPolicy: contract.floatPolicy };

    if (retSpec === 'Void' || retSpec === null) {
      if (rawReturn !== undefined) {
        throw new FfiFault('FFI_CONTRACT_VIOLATION', { reason: 'void contract returned value' });
      }
    } else if (typeof retSpec === 'string') {
      const eff = retSpec === 'SizeT' ? (retLayout.size === 8 ? 'UInt64' : 'UInt32') : retSpec;
      const wire = encodePrimitiveBytes(eff, rawReturn, contract.floatPolicy);
      scratchBuffers.push(wire);
      charge(wire.byteLength);
      resultValue = decodePrimitiveBytes(eff, wire, 0, contract.floatPolicy);
    } else if (retSpec.kind === 'struct') {
      if (!(rawReturn instanceof Uint8Array)) {
        throw new FfiFault('FFI_TYPE_MISMATCH', { expected: 'struct Uint8Array return' });
      }
      assertNoSharedBuffer(rawReturn);
      if (rawReturn.byteLength !== retLayout.size) {
        throw new FfiFault('FFI_LENGTH_EXCEEDED', { expected: retLayout.size, actual: rawReturn.byteLength });
      }
      charge(rawReturn.byteLength);
      resultValue = unmarshalStruct(retSpec, rawReturn, contract.target, marshalOpts);
    } else if (retSpec.kind === 'bounded_bytes') {
      resultValue = unmarshalBoundedBytes(rawReturn, { maxBytes: retSpec.maxBytes });
      charge(resultValue.byteLength);
    } else if (retSpec.kind === 'bounded_utf8') {
      resultValue = unmarshalBoundedUtf8(rawReturn, {
        maxBytes: retSpec.maxBytes,
        cString: Boolean(retSpec.cString),
      });
      charge(Buffer.byteLength(resultValue, 'utf8'));
    } else if (retSpec.kind === 'bounded_slice') {
      if (rawReturn instanceof Uint8Array) {
        assertNoSharedBuffer(rawReturn);
        if (rawReturn.byteLength !== retLayout.size) {
          throw new FfiFault('FFI_LENGTH_EXCEEDED', { expected: retLayout.size, actual: rawReturn.byteLength });
        }
        charge(rawReturn.byteLength);
        resultValue = readAbiValue(retSpec, rawReturn, 0, contract.target, marshalOpts);
      } else if (rawReturn && typeof rawReturn === 'object' && !Array.isArray(rawReturn) &&
                 Object.hasOwn(rawReturn, 'len')) {
        const wire = new Uint8Array(retLayout.size);
        scratchBuffers.push(wire);
        writeAbiValue(retSpec, rawReturn, wire, 0, contract.target, marshalOpts);
        charge(wire.byteLength);
        resultValue = readAbiValue(retSpec, wire, 0, contract.target, marshalOpts);
      } else {
        throw new FfiFault('FFI_TYPE_MISMATCH', { expected: 'bounded_slice' });
      }
    } else if (retSpec.kind === 'array') {
      if (rawReturn instanceof Uint8Array) {
        assertNoSharedBuffer(rawReturn);
        if (rawReturn.byteLength !== retLayout.size) {
          throw new FfiFault('FFI_LENGTH_EXCEEDED', { expected: retLayout.size, actual: rawReturn.byteLength });
        }
        charge(rawReturn.byteLength);
        resultValue = readAbiValue(retSpec, rawReturn, 0, contract.target, marshalOpts);
      } else if (Array.isArray(rawReturn)) {
        const wire = new Uint8Array(retLayout.size);
        scratchBuffers.push(wire);
        writeAbiValue(retSpec, rawReturn, wire, 0, contract.target, marshalOpts);
        charge(wire.byteLength);
        resultValue = readAbiValue(retSpec, wire, 0, contract.target, marshalOpts);
      } else {
        throw new FfiFault('FFI_TYPE_MISMATCH', { expected: `array(${retLayout.length})` });
      }
    } else if (retSpec.kind === 'enum') {
      if (rawReturn instanceof Uint8Array) {
        assertNoSharedBuffer(rawReturn);
        if (rawReturn.byteLength !== retLayout.size) {
          throw new FfiFault('FFI_LENGTH_EXCEEDED', { expected: retLayout.size, actual: rawReturn.byteLength });
        }
        charge(rawReturn.byteLength);
        resultValue = readAbiValue(retSpec, rawReturn, 0, contract.target, marshalOpts);
      } else if (rawReturn && typeof rawReturn === 'object' && !Array.isArray(rawReturn)) {
        const wire = new Uint8Array(retLayout.size);
        scratchBuffers.push(wire);
        writeAbiValue(retSpec, rawReturn, wire, 0, contract.target, marshalOpts);
        charge(wire.byteLength);
        resultValue = readAbiValue(retSpec, wire, 0, contract.target, marshalOpts);
      } else {
        throw new FfiFault('FFI_TYPE_MISMATCH', { enum: retSpec.name });
      }
    } else if (retSpec.kind === 'union') {
      if (rawReturn instanceof Uint8Array) {
        assertNoSharedBuffer(rawReturn);
        if (rawReturn.byteLength !== retLayout.size) {
          throw new FfiFault('FFI_LENGTH_EXCEEDED', { expected: retLayout.size, actual: rawReturn.byteLength });
        }
        charge(rawReturn.byteLength);
        resultValue = readAbiValue(retSpec, rawReturn, 0, contract.target, marshalOpts);
      } else if (rawReturn && typeof rawReturn === 'object' && !Array.isArray(rawReturn)) {
        const { field, fieldValue } = resolveUnionSelection(retLayout, rawReturn, retSpec.name);
        const wire = new Uint8Array(retLayout.size);
        scratchBuffers.push(wire);
        writeAbiValue(field.type, fieldValue, wire, 0, contract.target, marshalOpts);
        charge(wire.byteLength);
        const decoded = readAbiValue(field.type, wire, 0, contract.target, marshalOpts);
        resultValue = Object.freeze({ field: field.name, value: decoded });
      } else {
        throw new FfiFault('FFI_TYPE_MISMATCH', { union: retSpec.name });
      }
    } else {
      throw new FfiFault('FFI_TYPE_MISMATCH', { returns: retSpec?.kind ?? String(retSpec) });
    }

    const outBuffers = {};
    for (const entry of outEntries) {
      const written = entry.desc.written;
      if (!Number.isSafeInteger(written) || written < 0 || written > entry.typeSpec.maxBytes ||
          written > entry.desc.bytes.byteLength) {
        throw new FfiFault('FFI_LENGTH_EXCEEDED', { param: entry.name, written, maxBytes: entry.typeSpec.maxBytes });
      }
      outBuffers[entry.name] = unmarshalBoundedBytes(entry.desc.bytes.subarray(0, written), {
        maxBytes: entry.typeSpec.maxBytes,
      });
    }

    return Object.freeze({
      ok: true,
      code: FFI_ERROR_CODES.FFI_OK,
      symbol: 'FFI_OK',
      value: resultValue,
      outBuffers: Object.freeze(outBuffers),
      bytesMarshaled,
      abiPlan: contract.abiPlan,
    });
  } catch (err) {
    const fault = err instanceof FfiFault
      ? err
      : (err?.detail?.code === 'FloatNaN' || err?.detail?.code === 'FloatInfinity' || err?.detail?.code === 'FloatNonFinite')
        ? new FfiFault('FFI_FLOAT_NONFINITE', { cause: err.detail.code })
        : (err?.detail?.code === 'Overflow' || err?.detail?.code === 'Underflow' || err?.detail?.code === 'Range' || err?.detail?.code === 'Precision')
          ? new FfiFault('FFI_RANGE_ERROR', { cause: err.detail.code })
          : err?.detail?.code === 'Type'
            ? new FfiFault('FFI_TYPE_MISMATCH', { cause: err.detail.code })
            : new FfiFault('FFI_CONTRACT_VIOLATION', { cause: err?.detail?.code ?? err?.message });
    return Object.freeze({
      ok: false,
      code: fault.errno,
      symbol: fault.symbol,
      detail: fault.detail,
    });
  } finally {
    // Zero all transient marshaling buffers before returning.
    for (const buf of scratchBuffers) buf.fill(0);
  }
}

module.exports = {
  DEFAULT_MAX_CALL_BYTES,
  defineFfiContract,
  invokeFfiContract,
};
