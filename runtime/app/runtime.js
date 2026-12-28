'use strict';

const crypto = require('node:crypto');

const HARD_LIMITS = {
  maxEvents: 1024,
  maxEventsPerFrame: 64,
  maxCommands: 1024,
  maxFrameFuel: 50000,
  maxDepth: 32,
  maxTextBytes: 16384,
  maxStateBytes: 65536,
  maxTraceFrames: 2048,
};

const DEFAULT_LIMITS = {
  maxEvents: 64,
  maxEventsPerFrame: 16,
  maxCommands: 256,
  maxFrameFuel: 4096,
  maxDepth: 16,
  maxTextBytes: 4096,
  maxStateBytes: 16384,
  maxTraceFrames: 512,
};

class AppFault extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.name = 'AppFault';
    this.detail = { code, ...detail };
  }
}

function resolveLimits(limits = {}) {
  const out = {};
  for (const [key, hard] of Object.entries(HARD_LIMITS)) {
    const val = Object.hasOwn(limits, key) ? limits[key] : DEFAULT_LIMITS[key];
    if (!Number.isSafeInteger(val) || val < 1 || val > hard) {
      throw new AppFault('Limit', { field: key, value: val, max: hard });
    }
    out[key] = val;
  }
  return out;
}

function validatePrimitive(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new AppFault('InvalidState', { reason: 'NonFiniteNumber' });
    }
    return Object.is(value, -0) ? 0 : value;
  }
  throw new AppFault('InvalidState', { reason: 'NonJsonValue', type: typeof value });
}

function canonicalStringify(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(validatePrimitive(value));
  }
  if (seen.has(value)) {
    throw new AppFault('InvalidState', { reason: 'CyclicValue' });
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const parts = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) {
          throw new AppFault('InvalidState', { reason: 'NonJsonValue', type: 'hole' });
        }
        parts[i] = canonicalStringify(value[i], seen);
      }
      return '[' + parts.join(',') + ']';
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new AppFault('InvalidState', { reason: 'NonJsonValue', type: 'object' });
    }
    const keys = Object.keys(value).sort();
    const parts = [];
    for (const k of keys) {
      const v = value[k];
      if (v === undefined) continue;
      parts.push(JSON.stringify(k) + ':' + canonicalStringify(v, seen));
    }
    return '{' + parts.join(',') + '}';
  } finally {
    seen.delete(value);
  }
}

function hashCanonical(value) {
  const json = canonicalStringify(value);
  return {
    json,
    bytes: Buffer.byteLength(json, 'utf8'),
    hash: crypto.createHash('sha256').update(json, 'utf8').digest('hex'),
  };
}

function deepFreezeClone(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') {
    return validatePrimitive(value);
  }
  if (seen.has(value)) {
    throw new AppFault('InvalidState', { reason: 'CyclicValue' });
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const len = value.length;
      const out = new Array(len);
      for (let i = 0; i < len; i++) {
        if (!Object.hasOwn(value, i)) {
          throw new AppFault('InvalidState', { reason: 'NonJsonValue', type: 'hole' });
        }
        out[i] = deepFreezeClone(value[i], seen);
      }
      return Object.freeze(out);
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new AppFault('InvalidState', { reason: 'NonJsonValue', type: 'object' });
    }
    const copy = {};
    for (const key of Object.keys(value)) {
      const propVal = value[key];
      if (propVal === undefined) continue;
      Object.defineProperty(copy, key, {
        value: deepFreezeClone(propVal, seen),
        enumerable: true,
        writable: false,
        configurable: false,
      });
    }
    return Object.freeze(copy);
  } finally {
    seen.delete(value);
  }
}

class BoundedEventQueue {
  constructor(capacity = DEFAULT_LIMITS.maxEvents, { overflow = 'reject' } = {}) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > HARD_LIMITS.maxEvents) {
      throw new AppFault('Limit', { field: 'maxEvents', value: capacity, max: HARD_LIMITS.maxEvents });
    }
    if (overflow !== 'reject' && overflow !== 'drop_oldest') {
      throw new AppFault('InvalidAction', { field: 'overflow', value: overflow });
    }
    this.capacity = capacity;
    this.overflow = overflow;
    this._items = [];
    this._seq = 0;
    this._dropped = 0;
    this._enqueued = 0;
    this._dequeued = 0;
    this._peak = 0;
  }

  get size() { return this._items.length; }

  enqueue(event, { preserveSeq = false } = {}) {
    if (!event || typeof event !== 'object') {
      throw new AppFault('InvalidAction', { reason: 'EventRequiresType' });
    }
    let eventType;
    let rawPayload;
    let rawSeq;
    try {
      eventType = event.type;
      rawPayload = event.payload;
      rawSeq = preserveSeq ? event.seq : undefined;
    } catch {
      throw new AppFault('InvalidAction', { reason: 'EventPropertyReadFailed' });
    }
    if (typeof eventType !== 'string' || !eventType.length) {
      throw new AppFault('InvalidAction', { reason: 'EventRequiresType' });
    }
    // Clone and validate payload strictly BEFORE checking/evicting queue entries or advancing seq.
    const clonedPayload = rawPayload === undefined ? null : deepFreezeClone(rawPayload);
    canonicalStringify(clonedPayload);
    if (this._items.length >= this.capacity) {
      if (this.overflow === 'reject') {
        throw new AppFault('QueueFull', { capacity: this.capacity, type: eventType });
      }
      this._items.shift();
      this._dropped++;
    }
    let seq;
    if (preserveSeq && Number.isSafeInteger(rawSeq) && rawSeq >= 0) {
      seq = rawSeq;
      if (seq >= this._seq) this._seq = seq + 1;
    } else {
      seq = this._seq++;
    }
    const record = Object.freeze({
      seq,
      type: eventType,
      payload: clonedPayload,
    });
    this._items.push(record);
    this._enqueued++;
    if (this._items.length > this._peak) this._peak = this._items.length;
    return record;
  }

  dequeue() {
    if (this._items.length === 0) return null;
    this._dequeued++;
    return this._items.shift();
  }

  drain(limit) {
    const out = [];
    while (out.length < limit && this._items.length > 0) {
      out.push(this.dequeue());
    }
    return out;
  }

  stats() {
    return {
      capacity: this.capacity,
      size: this._items.length,
      enqueued: this._enqueued,
      dequeued: this._dequeued,
      dropped: this._dropped,
      peak: this._peak,
    };
  }
}

function validateRect(bounds) {
  if (!bounds || typeof bounds !== 'object') {
    throw new AppFault('InvalidCommand', { reason: 'MissingBounds' });
  }
  const { x, y, width, height } = bounds;
  for (const [k, v] of [['x', x], ['y', y], ['width', width], ['height', height]]) {
    if (!Number.isSafeInteger(v)) {
      throw new AppFault('InvalidCommand', { field: k, value: v });
    }
  }
  if (width < 0 || height < 0) {
    throw new AppFault('InvalidCommand', { reason: 'NegativeExtent', width, height });
  }
  return { x, y, width, height };
}

class CommandBuffer {
  constructor(limits = {}) {
    const resolved = resolveLimits(limits);
    this.maxCommands = resolved.maxCommands;
    this.maxFrameFuel = resolved.maxFrameFuel;
    this.maxDepth = resolved.maxDepth;
    this.maxTextBytes = resolved.maxTextBytes;
    this._commands = [];
    this._fuelUsed = 0;
    this._depth = 0;
    this._peakDepth = 0;
    this._textBytes = 0;
    this._finalized = false;
  }

  _charge(cost) {
    if (this._finalized) throw new AppFault('InvalidCommand', { reason: 'BufferFinalized' });
    if (this._commands.length >= this.maxCommands) {
      throw new AppFault('CommandLimit', { maxCommands: this.maxCommands });
    }
    if (this._fuelUsed + cost > this.maxFrameFuel) {
      throw new AppFault('BudgetExceeded', {
        used: this._fuelUsed,
        requested: cost,
        maxFrameFuel: this.maxFrameFuel,
      });
    }
    this._fuelUsed += cost;
  }

  beginContainer(id, bounds, { layout = 'column', gap = 0 } = {}) {
    if (typeof id !== 'string' || !id.length) {
      throw new AppFault('InvalidCommand', { field: 'id' });
    }
    if (!['row', 'column', 'stack'].includes(layout)) {
      throw new AppFault('InvalidCommand', { field: 'layout', value: layout });
    }
    if (!Number.isSafeInteger(gap) || gap < 0) {
      throw new AppFault('InvalidCommand', { field: 'gap', value: gap });
    }
    const validatedBounds = Object.freeze(validateRect(bounds));
    if (this._depth + 1 > this.maxDepth) {
      throw new AppFault('DepthLimit', { maxDepth: this.maxDepth });
    }
    this._charge(2);
    this._depth++;
    if (this._depth > this._peakDepth) this._peakDepth = this._depth;
    this._commands.push(Object.freeze({
      op: 'beginContainer',
      id,
      bounds: validatedBounds,
      layout,
      gap,
    }));
  }

  endContainer(id) {
    if (this._depth === 0) {
      throw new AppFault('InvalidCommand', { reason: 'UnbalancedEndContainer', id });
    }
    this._charge(1);
    this._depth--;
    this._commands.push(Object.freeze({ op: 'endContainer', id: id ?? null }));
  }

  rect(id, bounds, { fill = '#000000' } = {}) {
    if (typeof id !== 'string' || !id.length) {
      throw new AppFault('InvalidCommand', { field: 'id' });
    }
    if (typeof fill !== 'string' || fill.length > 32) {
      throw new AppFault('InvalidCommand', { field: 'fill' });
    }
    const validatedBounds = Object.freeze(validateRect(bounds));
    this._charge(2);
    this._commands.push(Object.freeze({
      op: 'rect',
      id,
      bounds: validatedBounds,
      fill,
    }));
  }

  text(id, bounds, content) {
    if (typeof id !== 'string' || !id.length) {
      throw new AppFault('InvalidCommand', { field: 'id' });
    }
    if (typeof content !== 'string') {
      throw new AppFault('InvalidCommand', { field: 'content' });
    }
    const validatedBounds = Object.freeze(validateRect(bounds));
    const bytes = Buffer.byteLength(content, 'utf8');
    if (this._textBytes + bytes > this.maxTextBytes) {
      throw new AppFault('TextLimit', {
        used: this._textBytes,
        requested: bytes,
        maxTextBytes: this.maxTextBytes,
      });
    }
    this._charge(2 + Math.ceil(bytes / 16));
    this._textBytes += bytes;
    this._commands.push(Object.freeze({
      op: 'text',
      id,
      bounds: validatedBounds,
      content,
      bytes,
    }));
  }

  finalize() {
    if (this._depth !== 0) {
      throw new AppFault('InvalidCommand', { reason: 'UnclosedContainer', depth: this._depth });
    }
    this._finalized = true;
    return Object.freeze({
      commands: Object.freeze([...this._commands]),
      stats: Object.freeze({
        commandCount: this._commands.length,
        fuelUsed: this._fuelUsed,
        fuelRemaining: this.maxFrameFuel - this._fuelUsed,
        peakDepth: this._peakDepth,
        textBytes: this._textBytes,
      }),
    });
  }
}

function createApp({ initialState, reducer, view, limits = {}, overflow = 'reject' }) {
  if (typeof reducer !== 'function') {
    throw new AppFault('InvalidState', { field: 'reducer' });
  }
  if (typeof view !== 'function') {
    throw new AppFault('InvalidState', { field: 'view' });
  }
  const resolved = resolveLimits(limits);
  // Clone/snapshot ONCE before measuring maxStateBytes so mutating getters cannot bypass caps.
  const frozenInitial = deepFreezeClone(initialState);
  const initialCheck = hashCanonical(frozenInitial);
  if (initialCheck.bytes > resolved.maxStateBytes) {
    throw new AppFault('StateLimit', { bytes: initialCheck.bytes, maxStateBytes: resolved.maxStateBytes });
  }

  let state = frozenInitial;
  const queue = new BoundedEventQueue(resolved.maxEvents, { overflow });
  let frameIndex = 0;
  const frames = [];

  function dispatch(event, opts) {
    return queue.enqueue(event, opts);
  }

  function stepFrame({ maxEventsPerFrame = resolved.maxEventsPerFrame } = {}) {
    if (!Number.isSafeInteger(maxEventsPerFrame) || maxEventsPerFrame < 1 ||
        maxEventsPerFrame > resolved.maxEventsPerFrame) {
      throw new AppFault('Limit', { field: 'maxEventsPerFrame', value: maxEventsPerFrame });
    }
    if (frames.length >= resolved.maxTraceFrames) {
      throw new AppFault('Limit', { field: 'maxTraceFrames', max: resolved.maxTraceFrames });
    }
    const batch = queue.drain(maxEventsPerFrame);
    let nextState = state;
    let reduceFuel = 0;
    for (const ev of batch) {
      reduceFuel += 1;
      if (reduceFuel > resolved.maxFrameFuel) {
        throw new AppFault('BudgetExceeded', { phase: 'reduce', used: reduceFuel });
      }
      const produced = reducer(nextState, ev);
      // Clone/snapshot ONCE before measuring maxStateBytes and committing.
      const snapshot = deepFreezeClone(produced);
      const checked = hashCanonical(snapshot);
      if (checked.bytes > resolved.maxStateBytes) {
        throw new AppFault('StateLimit', {
          bytes: checked.bytes,
          maxStateBytes: resolved.maxStateBytes,
          event: ev.type,
        });
      }
      nextState = snapshot;
    }

    const buffer = new CommandBuffer({
      ...resolved,
      maxFrameFuel: Math.max(1, resolved.maxFrameFuel - reduceFuel),
    });
    view(nextState, buffer);
    const rendered = buffer.finalize();
    const stateDigest = hashCanonical(nextState);
    const cmdDigest = hashCanonical(rendered.commands);

    state = nextState;
    const frame = Object.freeze({
      frameIndex: frameIndex++,
      events: Object.freeze(batch),
      state: nextState,
      stateBytes: stateDigest.bytes,
      stateHash: stateDigest.hash,
      commands: rendered.commands,
      commandsHash: cmdDigest.hash,
      stats: Object.freeze({
        eventsProcessed: batch.length,
        reduceFuel,
        renderFuel: rendered.stats.fuelUsed,
        totalFuel: reduceFuel + rendered.stats.fuelUsed,
        commandCount: rendered.stats.commandCount,
        peakDepth: rendered.stats.peakDepth,
        textBytes: rendered.stats.textBytes,
      }),
    });
    frames.push(frame);
    return frame;
  }

  function runUntilIdle({ maxFrames = 64 } = {}) {
    if (!Number.isSafeInteger(maxFrames) || maxFrames < 1) {
      throw new AppFault('Limit', { field: 'maxFrames', value: maxFrames });
    }
    const produced = [];
    while (queue.size > 0 && produced.length < maxFrames) {
      produced.push(stepFrame());
    }
    if (queue.size > 0) {
      throw new AppFault('BudgetExceeded', { reason: 'FrameCapReached', remaining: queue.size });
    }
    return produced;
  }

  function exportTrace() {
    return {
      schema: 'runelle.app.trace/v1',
      limits: { ...resolved },
      overflow,
      initialState: frozenInitial,
      frames: frames.map(f => ({
        frameIndex: f.frameIndex,
        events: f.events.map(e => ({ seq: e.seq, type: e.type, payload: e.payload })),
        stateHash: f.stateHash,
        commandsHash: f.commandsHash,
        commandCount: f.stats.commandCount,
      })),
    };
  }

  return {
    dispatch,
    stepFrame,
    runUntilIdle,
    exportTrace,
    getState: () => state,
    queueStats: () => queue.stats(),
    frameCount: () => frameIndex,
  };
}

function replayTrace(trace, { reducer, view }) {
  if (!trace || trace.schema !== 'runelle.app.trace/v1' || !Array.isArray(trace.frames)) {
    throw new AppFault('ReplayMismatch', { reason: 'InvalidTraceSchema' });
  }
  const app = createApp({
    initialState: trace.initialState,
    reducer,
    view,
    limits: trace.limits,
    overflow: trace.overflow ?? 'reject',
  });
  const replayedFrames = [];
  for (const expected of trace.frames) {
    if (!expected || typeof expected !== 'object' || !Array.isArray(expected.events)) {
      throw new AppFault('ReplayMismatch', { reason: 'InvalidFrameSchema' });
    }
    for (const ev of expected.events) {
      app.dispatch(ev, { preserveSeq: true });
    }
    const actual = app.stepFrame({
      maxEventsPerFrame: Math.max(1, expected.events.length),
    });
    if (actual.frameIndex !== expected.frameIndex) {
      throw new AppFault('ReplayMismatch', {
        field: 'frameIndex',
        expected: expected.frameIndex,
        actual: actual.frameIndex,
      });
    }
    if (actual.stateHash !== expected.stateHash) {
      throw new AppFault('ReplayMismatch', {
        frameIndex: actual.frameIndex,
        field: 'stateHash',
        expected: expected.stateHash,
        actual: actual.stateHash,
      });
    }
    if (actual.commandsHash !== expected.commandsHash) {
      throw new AppFault('ReplayMismatch', {
        frameIndex: actual.frameIndex,
        field: 'commandsHash',
        expected: expected.commandsHash,
        actual: actual.commandsHash,
      });
    }
    if (!Number.isSafeInteger(expected.commandCount) || actual.stats.commandCount !== expected.commandCount) {
      throw new AppFault('ReplayMismatch', {
        frameIndex: actual.frameIndex,
        field: 'commandCount',
        expected: expected.commandCount,
        actual: actual.stats.commandCount,
      });
    }
    replayedFrames.push(actual);
  }
  return {
    verified: true,
    frameCount: replayedFrames.length,
    finalState: app.getState(),
    frames: replayedFrames,
  };
}

module.exports = {
  AppFault,
  BoundedEventQueue,
  CommandBuffer,
  createApp,
  replayTrace,
  canonicalStringify,
  HARD_LIMITS,
  DEFAULT_LIMITS,
};
