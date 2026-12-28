'use strict';

const { Fault } = require('../check');

const DEFAULT_MEMORY_LIMITS = Object.freeze({
  maxLiveBytes: 2 ** 21,       // 2 MiB, matching Runelle's runner cap
  maxCopyBytes: 2 ** 20,       // 1 MiB cumulative copy/compaction budget
  maxTraversalNodes: 4096,     // Bounded verification/graph traversal cap
  maxSlots: 16,                // Matching compiler/core.rs fixed [Slot; 16]
  maxScopeDepth: 32,           // Matching Runelle expression/scope depth cap
  maxLoopIterations: 10000,    // Matching Runelle repeat bound
});

function createBudgetFault(code, line, metric, used, limit) {
  const err = new Fault(code, line);
  err.detail = { code, line, metric, used, limit };
  return err;
}

function resolveMemoryLimits(overrides = {}) {
  if (!overrides || typeof overrides !== 'object') throw new Fault('Limit');
  const resolved = {};
  for (const [key, cap] of Object.entries(DEFAULT_MEMORY_LIMITS)) {
    const val = Object.hasOwn(overrides, key) ? overrides[key] : cap;
    if (!Number.isSafeInteger(val) || val < 0) throw new Fault('Limit');
    resolved[key] = Math.min(val, cap);
  }
  return Object.freeze(resolved);
}

class MemoryBudget {
  constructor(limits = {}) {
    this.limits = resolveMemoryLimits(limits);
    this.liveBytes = 0;
    this.peakLiveBytes = 0;
    this.copyBytes = 0;
    this.traversalNodes = 0;
    this.activeSlots = 0;
    this.peakSlots = 0;
    this.scopeDepth = 0;
    this.maxScopeDepth = 0;
  }

  visitNode(count = 1, line) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Fault('Limit', line);
    const next = this.traversalNodes + count;
    if (next > this.limits.maxTraversalNodes) {
      throw createBudgetFault('MEM_BUDGET_TRAVERSAL', line, 'traversalNodes', next, this.limits.maxTraversalNodes);
    }
    this.traversalNodes = next;
  }

  enterScope(line) {
    const next = this.scopeDepth + 1;
    if (next > this.limits.maxScopeDepth) {
      throw createBudgetFault('MEM_BUDGET_DEPTH', line, 'scopeDepth', next, this.limits.maxScopeDepth);
    }
    this.scopeDepth = next;
    if (next > this.maxScopeDepth) this.maxScopeDepth = next;
  }

  exitScope() {
    if (this.scopeDepth > 0) this.scopeDepth--;
  }

  allocate(bytes, line) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Fault('Limit', line);
    const nextSlots = this.activeSlots + 1;
    if (nextSlots > this.limits.maxSlots) {
      throw createBudgetFault('MEM_BUDGET_SLOTS', line, 'slots', nextSlots, this.limits.maxSlots);
    }
    const nextLive = this.liveBytes + bytes;
    if (nextLive > this.limits.maxLiveBytes) {
      throw createBudgetFault('MEM_BUDGET_LIVE', line, 'liveBytes', nextLive, this.limits.maxLiveBytes);
    }
    this.activeSlots = nextSlots;
    if (nextSlots > this.peakSlots) this.peakSlots = nextSlots;
    this.liveBytes = nextLive;
    if (nextLive > this.peakLiveBytes) this.peakLiveBytes = nextLive;
  }

  release(bytes) {
    if (this.activeSlots > 0) this.activeSlots--;
    this.liveBytes = Math.max(0, this.liveBytes - bytes);
  }

  chargeCopy(bytes, line) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Fault('Limit', line);
    const nextCopy = this.copyBytes + bytes;
    if (nextCopy > this.limits.maxCopyBytes) {
      throw createBudgetFault('MEM_BUDGET_COPY', line, 'copyBytes', nextCopy, this.limits.maxCopyBytes);
    }
    this.copyBytes = nextCopy;
  }

  snapshot() {
    return Object.freeze({
      liveBytes: this.liveBytes,
      peakLiveBytes: this.peakLiveBytes,
      copyBytes: this.copyBytes,
      traversalNodes: this.traversalNodes,
      activeSlots: this.activeSlots,
      peakSlots: this.peakSlots,
      maxScopeDepth: this.maxScopeDepth,
    });
  }
}

// GC-free fixed-capacity arena matching compiler/core.rs Frame/Slot semantics:
// contiguous storage, deterministic compaction on release, zero-fill on drop.
class BoundedArena {
  constructor(capacityBytes, limits = {}) {
    if (!Number.isSafeInteger(capacityBytes) || capacityBytes <= 0) throw new Fault('Limit');
    this.budget = new MemoryBudget({ ...limits, maxLiveBytes: Math.min(capacityBytes, limits.maxLiveBytes ?? capacityBytes) });
    this.capacity = capacityBytes;
    this.buffer = new Uint8Array(capacityBytes);
    this.slots = new Map();
    this.nextId = 1;
    this.used = 0;
    this.dropped = false;
  }

  alloc(data, line) {
    if (this.dropped) throw new Fault('OWN02', line);
    if (typeof data === 'number' && (!Number.isSafeInteger(data) || data < 0)) {
      throw new Fault('Limit', line);
    }
    const bytes = typeof data === 'number'
      ? new Uint8Array(data)
      : (data instanceof Uint8Array ? data : null);
    if (!bytes) throw new Fault('Type', line);
    const len = bytes.byteLength;
    if (this.used + len > this.capacity) {
      throw createBudgetFault('MEM_BUDGET_LIVE', line, 'liveBytes', this.used + len, this.capacity);
    }
    const prevActiveSlots = this.budget.activeSlots;
    const prevPeakSlots = this.budget.peakSlots;
    const prevLiveBytes = this.budget.liveBytes;
    const prevPeakLiveBytes = this.budget.peakLiveBytes;
    this.budget.allocate(len, line);
    const start = this.used;
    if (data instanceof Uint8Array && len > 0) {
      try {
        this.budget.chargeCopy(len, line);
      } catch (err) {
        this.budget.activeSlots = prevActiveSlots;
        this.budget.peakSlots = prevPeakSlots;
        this.budget.liveBytes = prevLiveBytes;
        this.budget.peakLiveBytes = prevPeakLiveBytes;
        throw err;
      }
      this.buffer.set(bytes, start);
    } else if (len > 0) {
      this.buffer.fill(0, start, start + len);
    }
    this.used += len;
    const id = this.nextId++;
    this.slots.set(id, { id, start, len, live: true });
    return id;
  }

  slice(id, line) {
    if (this.dropped) throw new Fault('OWN02', line);
    const slot = this.slots.get(id);
    if (!slot || !slot.live) throw new Fault('OWN02', line);
    // Return an isolated copy so compaction or release never aliases another live slot.
    return this.buffer.slice(slot.start, slot.start + slot.len);
  }

  release(id, line) {
    if (this.dropped) throw new Fault('OWN02', line);
    const slot = this.slots.get(id);
    if (!slot || !slot.live) throw new Fault('OWN02', line);
    const end = slot.start + slot.len;
    const tailBytes = this.used - end;
    if (tailBytes > 0) {
      this.budget.chargeCopy(tailBytes, line);
      this.buffer.copyWithin(slot.start, end, this.used);
    }
    this.buffer.fill(0, this.used - slot.len, this.used);
    this.used -= slot.len;
    slot.live = false;
    this.slots.delete(id);
    for (const other of this.slots.values()) {
      if (other.live && other.start >= end) {
        other.start -= slot.len;
      }
    }
    this.budget.release(slot.len);
  }

  dropAll() {
    this.buffer.fill(0);
    for (const slot of this.slots.values()) {
      if (slot.live) {
        slot.live = false;
        this.budget.release(slot.len);
      }
    }
    this.slots.clear();
    this.used = 0;
    this.dropped = true;
  }
}

module.exports = {
  DEFAULT_MEMORY_LIMITS,
  resolveMemoryLimits,
  createBudgetFault,
  MemoryBudget,
  BoundedArena,
};
