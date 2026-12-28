'use strict';

const { Fault } = require('../check');

// Lexical lifetime hierarchy:
//   depth 0 = caller/parameter region ('in), outlives the function body
//   depth 1 = function root body scope
//   depth k = nested lexical blocks (k > 1)
// Region A outlives region B iff A is an ancestor of B (including A === B).

class LifetimeEnv {
  constructor() {
    this.regions = new Map();
    this.stack = [];
    this.nextId = 1;
    // Region 0 is the caller-supplied input lifetime ('in).
    this.callerRegion = Object.freeze({ id: 0, parent: null, depth: 0, label: "'in" });
    this.regions.set(0, this.callerRegion);
    this.stack.push(0);
  }

  current() {
    return this.stack[this.stack.length - 1];
  }

  currentDepth() {
    return this.regions.get(this.current()).depth;
  }

  pushScope(label) {
    const parent = this.current();
    const depth = this.regions.get(parent).depth + 1;
    const id = this.nextId++;
    const region = Object.freeze({ id, parent, depth, label: label ?? `'scope_${id}` });
    this.regions.set(id, region);
    this.stack.push(id);
    return id;
  }

  popScope() {
    if (this.stack.length <= 1) throw new Fault('Syntax');
    return this.stack.pop();
  }

  // Returns true iff `longerId` strictly outlives or equals `shorterId`.
  outlives(longerId, shorterId) {
    let cursor = shorterId;
    while (cursor !== null && cursor !== undefined) {
      if (cursor === longerId) return true;
      const region = this.regions.get(cursor);
      if (!region) return false;
      cursor = region.parent;
    }
    return false;
  }

  // Verify storing a reference whose target lives in `referentRegion` into a
  // container/slot living in `slotRegion`: referent must outlive the slot.
  assertOutlives(referentRegion, slotRegion, line) {
    if (!this.outlives(referentRegion, slotRegion)) {
      const err = new Fault('ESC02', line);
      err.detail = {
        code: 'ESC02',
        line,
        referentRegion: this.regions.get(referentRegion)?.label ?? String(referentRegion),
        slotRegion: this.regions.get(slotRegion)?.label ?? String(slotRegion),
      };
      throw err;
    }
  }

  // Verify a returned reference does not escape a local scope.
  // Only references rooted in callerRegion (depth 0) may be returned as refs.
  assertCanReturnRef(referentRegion, line) {
    if (referentRegion !== this.callerRegion.id) {
      const err = new Fault('ESC01', line);
      err.detail = {
        code: 'ESC01',
        line,
        referentRegion: this.regions.get(referentRegion)?.label ?? String(referentRegion),
      };
      throw err;
    }
  }
}

module.exports = { LifetimeEnv };
