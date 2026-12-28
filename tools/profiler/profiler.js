'use strict';

const { Fault } = require('../../runelle/check');
const { parse, MAX_BYTES } = require('../../runelle/pure');
const strings = require('../../runelle/strings');

const PROFILE_SCHEMA = 'runelle.profile/v1';
const DEFAULT_FUEL = 10000;
const COLLECTION_SLOTS = 4096;
const DEFAULT_MAX_TRACE_EVENTS = 2048;

class TraceCollector {
  constructor({ maxEvents = DEFAULT_MAX_TRACE_EVENTS } = {}) {
    if (!Number.isSafeInteger(maxEvents) || maxEvents < 0 || maxEvents > 16384) {
      throw new Fault('Limit');
    }
    this.maxEvents = maxEvents;
    this._events = [];
    this._seq = 0;
    this._truncated = false;
  }

  record(event) {
    const seq = this._seq++;
    if (this._events.length >= this.maxEvents) {
      this._truncated = true;
      return;
    }
    this._events.push({ seq, ...event });
  }

  snapshot() {
    return {
      totalRecorded: this._seq,
      truncated: this._truncated,
      events: [...this._events],
    };
  }
}

function profilePure(source, {
  input,
  sources = [],
  maxFuel = DEFAULT_FUEL,
  maxTraceEvents = DEFAULT_MAX_TRACE_EVENTS,
} = {}) {
  if (!Number.isSafeInteger(maxFuel) || maxFuel < 0 || maxFuel > 1000000) {
    throw new Fault('Limit');
  }
  const program = parse(source, sources);
  if (program.hasInput && input === undefined) throw new Fault('MissingInput');
  if (!program.hasInput && input !== undefined) throw new Fault('UnexpectedInput');

  let snapshot;
  if (program.hasInput) {
    const { types } = require('node:util');
    if (!types.isUint8Array(input)) throw new Fault('InputType');
    const storage = new Uint8Array(MAX_BYTES);
    const proto = Object.getPrototypeOf(Uint8Array.prototype);
    const buffer = Object.getOwnPropertyDescriptor(proto, 'buffer').get.call(input);
    if (types.isSharedArrayBuffer(buffer)) throw new Fault('InputType');
    const size = Object.getOwnPropertyDescriptor(proto, 'length').get.call(input);
    if (size > MAX_BYTES) throw new Fault('InputLimit');
    try {
      // Directly calling TypedArray.prototype.set(input) rejects detached and
      // out-of-bounds resizable ArrayBuffer views with TypeError while reading
      // internal typed-array storage rather than overridden JS properties.
      storage.set(input);
    } catch {
      throw new Fault('InputType');
    }
    snapshot = storage.subarray(0, size);
  }

  const fnNameByObj = new Map();
  for (const [name, fn] of program.functions.entries()) {
    if (!fn.generic) fnNameByObj.set(fn, name);
  }

  let fuel = maxFuel;
  let slots = COLLECTION_SLOTS;
  let remainingText = strings.MAX_TEXT;
  let steps = 0;
  let callDepth = 0;
  let maxCallDepth = 0;
  let evalDepth = 0;
  let maxEvalDepth = 0;
  const opCounts = Object.create(null);
  const fnStats = Object.create(null);
  const collector = new TraceCollector({ maxEvents: maxTraceEvents });

  function bumpOp(kind) {
    opCounts[kind] = (opCounts[kind] ?? 0) + 1;
  }

  function ensureFnStat(name) {
    if (!fnStats[name]) {
      fnStats[name] = { calls: 0, inclusiveSteps: 0, maxDepth: 0 };
    }
    return fnStats[name];
  }

  function invokeFn(fn, args) {
    const name = fnNameByObj.get(fn) ?? ('fn_' + (fn.index ?? 'anon'));
    const stat = ensureFnStat(name);
    callDepth++;
    if (callDepth > maxCallDepth) maxCallDepth = callDepth;
    if (callDepth > stat.maxDepth) stat.maxDepth = callDepth;
    stat.calls++;
    const beforeSteps = steps;
    collector.record({
      kind: 'call_enter',
      fn: name,
      depth: callDepth,
      fuelUsed: maxFuel - fuel,
      slotsUsed: COLLECTION_SLOTS - slots,
      textBytesUsed: strings.MAX_TEXT - remainingText,
    });
    try {
      return visit(fn.body, args);
    } finally {
      const elapsedSteps = steps - beforeSteps;
      stat.inclusiveSteps += elapsedSteps;
      collector.record({
        kind: 'call_exit',
        fn: name,
        depth: callDepth,
        steps: elapsedSteps,
        fuelUsed: maxFuel - fuel,
        slotsUsed: COLLECTION_SLOTS - slots,
        textBytesUsed: strings.MAX_TEXT - remainingText,
      });
      callDepth--;
    }
  }

  function visit(n, env) {
    if (fuel <= 0) throw new Fault('Limit');
    fuel--;
    steps++;
    bumpOp(n.kind);
    evalDepth++;
    if (evalDepth > maxEvalDepth) maxEvalDepth = evalDepth;

    try {
      if (n.kind === 'const') return n.value;
      if (n.kind === 'param') return env[n.index];
      const at = i => visit(n.args[i], env);
      if (n.kind === 'if') return at(0) ? at(1) : at(2);
      if (n.kind === 'match') {
        const subject = at(0);
        return visit(n.args[1 + subject.tag], env.concat(subject.fields));
      }
      const args = n.args.map((_, i) => at(i));
      const [a, b] = args;
      let value;
      switch (n.kind) {
        case 'string': {
          let size = n.bytes;
          for (let i = 0; i < args.length; i++) size += strings.width(n.args[i].type, args[i]);
          if (size > remainingText) throw new Fault('StringLimit', n.line);
          if (size > fuel) throw new Fault('Limit', n.line);
          remainingText -= size;
          fuel -= size;
          collector.record({
            kind: 'alloc_text',
            bytes: size,
            textBytesUsed: strings.MAX_TEXT - remainingText,
            fuelUsed: maxFuel - fuel,
          });
          return strings.render(n, args);
        }
        case 'empty': return [];
        case 'size': return a.length;
        case 'push': {
          if (a.length >= n.capacity) throw new Fault('Capacity');
          const cost = a.length + 1;
          if (cost > slots) throw new Fault('Storage');
          slots -= cost;
          collector.record({
            kind: 'alloc_slots',
            slots: cost,
            slotsUsed: COLLECTION_SLOTS - slots,
            fuelUsed: maxFuel - fuel,
          });
          return [...a, b];
        }
        case 'at':
          if (b < 0 || b >= a.length) throw new Fault('Bounds');
          return a[b];
        case 'map':
        case 'filter': {
          const kept = [];
          for (let i = 0; i < a.length; i++) {
            const item = invokeFn(n.fn, [a[i], i]);
            if (n.kind === 'filter' && !item) continue;
            if (!slots) throw new Fault('Storage');
            slots--;
            kept.push(n.kind === 'map' ? item : a[i]);
          }
          return kept;
        }
        case 'any':
        case 'all': {
          const decisive = n.kind === 'any' ? 1 : 0;
          for (let i = 0; i < a.length; i++) {
            if (invokeFn(n.fn, [a[i], i]) === decisive) return decisive;
          }
          return 1 - decisive;
        }
        case 'fold':
          value = b;
          for (let i = 0; i < a.length; i++) value = invokeFn(n.fn, [value, a[i], i]);
          return value;
        case 'input': return snapshot;
        case 'length': return a.length;
        case 'byte':
          if (b < 0 || b >= a.length) throw new Fault('Bounds');
          return a[b];
        case 'construct': return { tag: n.tag, fields: args };
        case 'field': return a.fields[n.index];
        case 'call': return invokeFn(n.fn, args);
        case 'repeat':
          if (a < 0 || a > 10000) throw new Fault('Limit');
          value = b;
          for (let i = 0; i < a; i++) value = invokeFn(n.fn, [value, i]);
          return value;
        case 'lt': return Number(a < b);
        case 'eq': return Number(a === b);
        case 'not': return 1 - a;
        case 'add': value = a + b; break;
        case 'sub': value = a - b; break;
        case 'mul': value = a * b; break;
        case 'div':
          if (!b) throw new Fault('Division');
          value = Math.trunc(a / b);
          break;
      }
      if (value < -2147483648 || value > 2147483647) throw new Fault('Overflow');
      return value | 0;
    } finally {
      evalDepth--;
    }
  }

  let status = 'ok';
  let value;
  let fault = null;
  try {
    const raw = visit(program.root, []);
    value = program.root.type === 'Bool' ? Boolean(raw) : raw;
  } catch (err) {
    status = 'fault';
    fault = err instanceof Fault
      ? { code: err.detail.code, line: err.detail.line ?? null }
      : { code: 'Engine', line: null };
    collector.record({
      kind: 'fault',
      code: fault.code,
      step: steps,
      fuelUsed: Math.min(maxFuel, maxFuel - Math.max(0, fuel)),
    });
  }

  const sortedOps = {};
  for (const k of Object.keys(opCounts).sort()) sortedOps[k] = opCounts[k];
  const sortedFns = {};
  for (const k of Object.keys(fnStats).sort()) sortedFns[k] = fnStats[k];

  const fuelUsed = Math.min(maxFuel, maxFuel - Math.max(0, fuel));
  const slotsUsed = COLLECTION_SLOTS - slots;
  const textBytesUsed = strings.MAX_TEXT - remainingText;
  const trace = collector.snapshot();

  const report = {
    schema: PROFILE_SCHEMA,
    status,
    ...(status === 'ok' ? { value } : { fault }),
    steps,
    fuel: {
      budget: maxFuel,
      used: fuelUsed,
      remaining: maxFuel - fuelUsed,
    },
    memory: {
      slotsBudget: COLLECTION_SLOTS,
      peakSlotsUsed: slotsUsed,
      textBytesBudget: strings.MAX_TEXT,
      peakTextBytesUsed: textBytesUsed,
      inputBytes: snapshot ? snapshot.length : 0,
      maxCallDepth,
      maxEvalDepth,
    },
    opCounts: sortedOps,
    functions: sortedFns,
    trace,
  };

  return {
    ...report,
    toJSON(pretty = false) {
      return pretty ? JSON.stringify(report, null, 2) : JSON.stringify(report);
    },
  };
}

module.exports = {
  PROFILE_SCHEMA,
  TraceCollector,
  profilePure,
};
