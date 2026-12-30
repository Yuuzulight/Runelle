'use strict';

// Import-free direct Wasm binary generator for the module-bytes profile.
// Declares exactly one linear memory (min=1, max=1 page) holding the owned
// 264-byte Version-1 snapshot frame at offset 0. Contains ZERO memory store
// instructions, zero imports, zero mutable globals, zero tables, zero indirect calls.
const { MAX_FUEL, MAX_REPEAT, INT32_MAX } = require('../../../ir/schema');
const { Fault } = require('../../../runelle/check');
const { EXTENDED_LIMITS, resolveLimits, lowerModuleBytes } = require('./plan');
const { FRAME_BYTES, encodeFrame, openFrame } = require('./frame');

const targetName = 'wasm32-unknown-unknown';
const MAX_WASM = 65536;
const MAX_WASM_EXTENDED = 262144;
const tag = {
  Overflow: 2147483648,
  Division: 2147483649,
  Limit: 2147483650,
  Bounds: 2147483651,
};

function leb(value, signed = false) {
  const out = [];
  let v = BigInt(value);
  for (;;) {
    const low = Number(v & 127n);
    v >>= 7n;
    if ((v === 0n && (!signed || !(low & 64))) || (signed && v === -1n && (low & 64))) {
      return [...out, low];
    }
    out.push(low | 128);
  }
}

const sized = data => [...leb(data.length), ...data];
const section = (id, rows) => [id, ...sized([...leb(rows.length), ...rows.flat()])];
const signature = (n, retArity = 1) => retArity === 1
  ? [0x60, ...leb(n), ...Array(n).fill(0x7f), 1, 0x7e]
  : [0x60, ...leb(n), ...Array(n).fill(0x7f), ...leb(1 + retArity), 0x7e, ...Array(retArity).fill(0x7f)];
const exported = (name, kind, id) => [...sized([...Buffer.from(name)]), kind, ...leb(id)];

function maxMultiArity(block) {
  let max = 1;
  for (const s of block.steps) {
    if (s.outs && s.outs.length > max) max = s.outs.length;
    if (s.op === 'if') {
      max = Math.max(max, maxMultiArity(s.yes), maxMultiArity(s.no));
    }
  }
  return max;
}

function encodeBody(frame, isEntry, frames) {
  // Local 0 holds remaining fuel; locals 1..params hold args;
  // locals base..base+slots-1 hold immutable SSA words; then acc[0..k-1], index, wide.
  const retArity = frame.returnArity || 1;
  const accCount = maxMultiArity(frame.body);
  const base = 1 + frame.params.length;
  const acc = base + frame.slots.length;
  const index = acc + accCount;
  const wide = index + 1;
  const bytes = [2, ...leb(frame.slots.length + accCount + 1), 0x7f, 1, 0x7e];
  const emit = (...ops) => bytes.push(...ops);
  const i32 = n => emit(0x41, ...leb(n, true));
  const i64 = n => emit(0x42, ...leb(n, true));
  const get = id => emit(0x20, ...leb(id));
  const set = id => emit(0x21, ...leb(id));
  const slot = id => get(base + id);

  function pack() {
    i64(16); emit(0x86); get(0); emit(0xad, 0x84);
  }
  function pushFaultDummies() {
    if (retArity > 1) {
      for (let j = 0; j < retArity; j++) i32(0);
    }
  }
  function guard(fault, exhaust = false) {
    emit(0x04, 0x40);
    if (exhaust) { i32(0); set(0); }
    i64(tag[fault]); pack(); pushFaultDummies(); emit(0x0f, 0x0b);
  }
  function call(callee, outTargets = null) {
    const calleeArity = frames ? (frames[callee].returnArity || 1) : 1;
    if (calleeArity === 1) {
      emit(0x10, ...leb(callee), 0x22, ...leb(wide));
      i64(16); emit(0x87); i64(INT32_MAX); emit(0x55); // signed > INT32_MAX => fault
      emit(0x04, 0x40); get(wide); pushFaultDummies(); emit(0x0f, 0x0b);
      get(wide); emit(0xa7); i32(65535); emit(0x71); set(0);
      get(wide); i64(16); emit(0x87, 0xa7);
      return;
    }
    emit(0x10, ...leb(callee));
    for (let j = calleeArity - 1; j >= 0; j--) set(outTargets[j]);
    set(wide);
    get(wide); i64(16); emit(0x87); i64(INT32_MAX); emit(0x55);
    emit(0x04, 0x40); get(wide); pushFaultDummies(); emit(0x0f, 0x0b);
    get(wide); emit(0xa7); i32(65535); emit(0x71); set(0);
  }
  function checked(s) {
    if (s.op === 'div') { slot(s.right); emit(0x45); guard('Division'); }
    slot(s.left); emit(0xac); slot(s.right); emit(0xac);
    emit({ add: 0x7c, sub: 0x7d, mul: 0x7e, div: 0x7f }[s.op]);
    emit(0x22, ...leb(wide), 0xa7, 0xac); get(wide); emit(0x52);
    guard('Overflow'); get(wide); emit(0xa7);
  }
  function repeat(s) {
    slot(s.count); i32(MAX_REPEAT); emit(0x4b); guard('Limit'); // unsigned > 10000 preserves fuel
    if (s.outs) {
      const k = s.outs.length;
      const accLocals = Array.from({ length: k }, (_, j) => acc + j);
      for (let j = 0; j < k; j++) { slot(s.seeds[j]); set(accLocals[j]); }
      i32(0); set(index);
      emit(0x02, 0x40, 0x03, 0x40);
      get(index); slot(s.count); emit(0x4f, 0x0d, 1);
      get(0);
      for (let j = 0; j < k; j++) get(accLocals[j]);
      get(index);
      call(s.callee, accLocals);
      get(index); i32(1); emit(0x6a); set(index);
      emit(0x0c, 0, 0x0b, 0x0b);
      for (let j = 0; j < k; j++) { get(accLocals[j]); set(base + s.outs[j]); }
      return;
    }
    slot(s.seed); set(acc); i32(0); set(index);
    emit(0x02, 0x40, 0x03, 0x40); // block, loop
    get(index); slot(s.count); emit(0x4f, 0x0d, 1); // index >= count (unsigned)
    get(0); get(acc); get(index); call(s.callee); set(acc);
    get(index); i32(1); emit(0x6a); set(index);
    emit(0x0c, 0, 0x0b, 0x0b); get(acc);
  }
  function block({ steps, result, results }, storeOuts = null) {
    for (const s of steps) {
      if (s.cost) {
        get(0); i32(s.cost); emit(0x49); guard('Limit', true); // fuel < cost (unsigned)
        get(0); i32(s.cost); emit(0x6b); set(0);
      }
      switch (s.op) {
        case 'charge': continue;
        case 'const': i32(s.value); break;
        case 'input': i32(0); break; // frame base offset 0 in memory 0
        case 'length':
          // i32.load offset=4 align=2 from base slot (0)
          slot(s.input); emit(0x28, 0x02, 0x04);
          break;
        case 'byte':
          // Bounds fault preserves remaining fuel.
          slot(s.right); i32(0); emit(0x48); guard('Bounds');
          slot(s.right); slot(s.input); emit(0x28, 0x02, 0x04, 0x4e); guard('Bounds');
          // Zero-extend u8 at [base + idx + 8].
          slot(s.input); slot(s.right); emit(0x6a, 0x2d, 0x00, 0x08);
          break;
        case 'param': get(s.param + 1); break;
        case 'copy': slot(s.left); break;
        case 'not': slot(s.left); emit(0x45); break;
        case 'eq': case 'lt': slot(s.left); slot(s.right); emit(s.op === 'eq' ? 0x46 : 0x48); break;
        case 'if':
          if (s.outs) {
            slot(s.left); emit(0x04, 0x40);
            block(s.yes, s.outs);
            emit(0x05);
            block(s.no, s.outs);
            emit(0x0b);
            continue;
          }
          slot(s.left); emit(0x04, 0x7f); block(s.yes); emit(0x05); block(s.no); emit(0x0b);
          break;
        case 'add': case 'sub': case 'mul': case 'div': checked(s); break;
        case 'call':
          get(0); s.args.forEach(slot);
          if (s.outs) {
            call(s.callee, s.outs.map(o => base + o));
            continue;
          }
          call(s.callee);
          break;
        case 'repeat':
          repeat(s);
          if (s.outs) continue;
          break;
        default: throw Error('Unsupported Wasm bytes instruction: ' + s.op);
      }
      set(base + s.out);
    }
    if (storeOuts === null) {
      slot(result);
    } else if (Array.isArray(storeOuts)) {
      for (let j = 0; j < storeOuts.length; j++) {
        slot(results[j]);
        set(base + storeOuts[j]);
      }
    } else if (storeOuts === 'ret') {
      i64(0); pack();
      for (let j = 0; j < results.length; j++) slot(results[j]);
    }
  }

  if (isEntry) { get(0); i32(MAX_FUEL); emit(0x4b); guard('Limit', true); }
  if (retArity > 1) {
    block(frame.body, 'ret');
    emit(0x0b);
  } else {
    block(frame.body); emit(0xac); pack(); emit(0x0b);
  }
  return sized(bytes);
}

function readLebU(buf, pos) {
  let value = 0, shift = 0;
  for (;;) {
    if (pos >= buf.length || shift > 28) throw Error('Malformed LEB128');
    const b = buf[pos++];
    value |= (b & 127) << shift;
    if (!(b & 128)) return [value >>> 0, pos];
    shift += 7;
  }
}

// Strict structural check of the emitted module-bytes Wasm binary.
// Verifies header, exact section order [1, 3, 5, 7, 10], zero imports,
// memory limits (min=1, max=1), exact exports (memory, observe), and
// zero trailing bytes.
function validateWasm(bytes, expectedFnCount, maxWasm = MAX_WASM) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8 || bytes.length > maxWasm) {
    throw Error('Invalid Wasm size');
  }
  if (!WebAssembly.validate(bytes)) throw Error('Wasm validation failed');
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  for (let i = 0; i < 8; i++) if (bytes[i] !== header[i]) throw Error('Bad Wasm header');
  const sections = [];
  let pos = 8;
  while (pos < bytes.length) {
    const id = bytes[pos++];
    let size;
    [size, pos] = readLebU(bytes, pos);
    if (pos + size > bytes.length) throw Error('Truncated Wasm section');
    sections.push({ id, payload: bytes.subarray(pos, pos + size) });
    pos += size;
  }
  if (pos !== bytes.length) throw Error('Trailing Wasm bytes');
  const ids = sections.map(s => s.id);
  if (ids.join(',') !== '1,3,5,7,10') throw Error('Unexpected Wasm sections: ' + ids.join(','));
  // Section 5: Memory — 1 memory with flags=1 (has max), min=1, max=1.
  const mem = sections[2].payload;
  if (mem.length !== 4 || mem[0] !== 1 || mem[1] !== 1 || mem[2] !== 1 || mem[3] !== 1) {
    throw Error('Unexpected Wasm memory section');
  }
  // Section 1 & 3 counts match expectedFnCount (when provided).
  if (expectedFnCount !== undefined) {
    const [tCount] = readLebU(sections[0].payload, 0);
    const [fCount] = readLebU(sections[1].payload, 0);
    const [cCount] = readLebU(sections[4].payload, 0);
    if (tCount !== expectedFnCount || fCount !== expectedFnCount || cCount !== expectedFnCount) {
      throw Error('Wasm function count mismatch');
    }
  }
  const mod = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(mod).length !== 0) throw Error('Unexpected Wasm imports');
  const exps = WebAssembly.Module.exports(mod).map(e => e.name + ':' + e.kind).sort();
  if (exps.join(',') !== 'memory:memory,observe:function') {
    throw Error('Unexpected Wasm exports: ' + exps.join(','));
  }
  return mod;
}

function encodeWasm({ entry, frames }, options) {
  const limits = resolveLimits(options);
  const maxWasm = limits === EXTENDED_LIMITS ? MAX_WASM_EXTENDED : MAX_WASM;
  const types = frames.map(f => signature(f.params.length + 1, f.returnArity || 1));
  const functions = frames.map((_, i) => leb(i));
  const memories = [[0x01, 0x01, 0x01]]; // 1 page min, 1 page max
  const exports = [
    exported('memory', 0x02, 0),
    exported('observe', 0x00, entry),
  ];
  const bodies = frames.map((f, i) => encodeBody(f, i === entry, frames));
  const data = [
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, types),
    ...section(3, functions),
    ...section(5, memories),
    ...section(7, exports),
    ...section(10, bodies),
  ];
  const bytes = Buffer.from(data);
  if (bytes.length > maxWasm) throw Error('Wasm exceeds ' + maxWasm + ' bytes: ' + bytes.length);
  validateWasm(bytes, frames.length, maxWasm);
  return { type: frames[entry].type, bytes };
}

function decodePacked(packed, type) {
  const raw = packed >> 16n;
  const remaining = Number(packed & 65535n);
  const fault =
    raw === 2147483648n ? 'Overflow' :
    raw === 2147483649n ? 'Division' :
    raw === 2147483650n ? 'Limit' :
    raw === 2147483651n ? 'Bounds' : null;
  if (fault) return { ok: false, fault, raw, remaining };
  return {
    ok: true,
    value: type === 'Bool' ? raw !== 0n : Number(raw),
    raw,
    remaining,
  };
}

function compileWasmModuleBytes(entry, libs, target, options) {
  if (target !== targetName || (arguments.length !== 3 && arguments.length !== 4)) {
    throw Error('Unsupported Wasm bytes target or options');
  }
  const limits = resolveLimits(options);
  const opt = limits === EXTENDED_LIMITS ? { profile: 'extended' } : undefined;
  const plan = lowerModuleBytes(entry, libs, opt);
  return { ...encodeWasm(plan, opt), plan };
}

// Private Wasm host wrapper: validates snapshotInput / raw 264-byte frame
// BEFORE touching linear memory or invoking compiled code.
function bindWasmModuleBytes(entry, libs, options) {
  if (arguments.length !== 2 && arguments.length !== 3) throw Error('Expected module sources only');
  const limits = resolveLimits(options);
  const opt = limits === EXTENDED_LIMITS ? { profile: 'extended' } : undefined;
  const maxWasm = limits === EXTENDED_LIMITS ? MAX_WASM_EXTENDED : MAX_WASM;
  const { type, bytes, plan } = compileWasmModuleBytes(entry, libs, targetName, opt);
  const mod = validateWasm(bytes, plan.frames.length, maxWasm);
  const { memory, observe } = new WebAssembly.Instance(mod).exports;
  const memView = new Uint8Array(memory.buffer);

  function executeFrame(frame, fuel = MAX_FUEL) {
    if (!Number.isInteger(fuel) || fuel < 0 || fuel > MAX_FUEL) {
      // Preserve exact fuel-overflow Limit semantics when called with out-of-range integer uint32.
      if (Number.isInteger(fuel) && fuel > MAX_FUEL && fuel <= 0xffffffff) {
        const owner = openFrame(frame);
        if (!owner.present) throw new Fault('MissingInput');
        memView.fill(0, 0, FRAME_BYTES);
        memView.set(owner.bytes(), 0);
        return decodePacked(observe(fuel), type);
      }
      throw new RangeError('Invalid fuel budget');
    }
    const owner = openFrame(frame);
    if (!owner.present) throw new Fault('MissingInput');
    memView.fill(0, 0, FRAME_BYTES);
    memView.set(owner.bytes(), 0);
    return decodePacked(observe(fuel), type);
  }

  function execute(input, fuel = MAX_FUEL) {
    const frame = encodeFrame(input);
    return executeFrame(frame, fuel);
  }

  return Object.freeze({ type, bytes: Buffer.from(bytes), plan, execute, executeFrame });
}

module.exports = {
  targetName,
  MAX_WASM,
  MAX_WASM_EXTENDED,
  tag,
  encodeWasm,
  validateWasm,
  decodePacked,
  compileWasmModuleBytes,
  bindWasmModuleBytes,
};
