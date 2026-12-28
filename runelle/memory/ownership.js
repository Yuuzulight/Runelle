'use strict';

const { Fault } = require('../check');
const { MemoryBudget } = require('./budget');
const { LifetimeEnv } = require('./lifetime');

function isValidIdent(name) {
  return typeof name === 'string' && /^[A-Za-z_]\w*$/.test(name);
}

function makeFault(code, line, extra = {}) {
  const err = new Fault(code, line, extra.droppedAt);
  err.detail = { code, line, ...extra };
  return err;
}

function cloneBindings(bindings) {
  const copy = new Map();
  for (const [k, v] of bindings.entries()) {
    copy.set(k, {
      ...v,
      sharedBorrows: new Set(v.sharedBorrows),
      mutBorrows: new Set(v.mutBorrows),
      heldRefRegions: new Set(v.heldRefRegions),
    });
  }
  return copy;
}

function cloneRefs(refs) {
  const copy = new Map();
  for (const [k, v] of refs.entries()) {
    copy.set(k, {
      ...v,
      children: new Set(v.children),
    });
  }
  return copy;
}

// Verifies bounded ownership, move/borrow exclusivity, lexical lifetimes/escape
// rules, and copy/live/traversal budgets over a structured IR program:
//   {
//     params?: [{ name, kind: 'owned' | 'shared_ref' | 'mut_ref', size?, copyable? }],
//     body: [stmt, ...],
//     return?: { kind: 'owned' | 'ref' | 'copy' | 'unit', target?, line? },
//     strictDrop?: boolean,
//   }
function verifyOwnership(program, options = {}) {
  if (!program || typeof program !== 'object' || !Array.isArray(program.body)) {
    throw new Fault('Syntax');
  }

  const budget = new MemoryBudget(options.limits ?? {});
  const lifetimes = new LifetimeEnv();
  const bindings = new Map();
  const refs = new Map();
  const counters = { moves: 0, copies: 0, borrows: 0, drops: 0 };
  const trace = [];
  const strictDrop = options.strictDrop ?? program.strictDrop ?? false;

  // Enter function body root scope (depth 1) before binding owned parameters:
  // owned parameters belong to the callee frame and are dropped on exit,
  // whereas borrowed parameters (&T / &mut T) originate in callerRegion (depth 0).
  budget.enterScope(1);
  const rootRegion = lifetimes.pushScope("'body");

  const params = program.params ?? [];
  if (!Array.isArray(params) || params.length > 16) throw new Fault('Limit');
  for (const param of params) {
    budget.visitNode(1, param.line);
    if (!isValidIdent(param.name)) throw new Fault('Syntax', param.line);
    if (bindings.has(param.name) || refs.has(param.name)) {
      throw makeFault('OWN01', param.line, { name: param.name });
    }
    const kind = param.kind ?? 'owned';
    const size = param.size ?? 0;
    if (kind === 'owned') {
      budget.allocate(size, param.line);
      bindings.set(param.name, {
        name: param.name,
        size,
        copyable: Boolean(param.copyable),
        region: rootRegion,
        state: 'live',
        droppedAt: undefined,
        sharedBorrows: new Set(),
        mutBorrows: new Set(),
        isParam: true,
        heldRefRegions: new Set(),
      });
    } else if (kind === 'shared_ref' || kind === 'mut_ref') {
      // A parameter borrow originates in callerRegion and may safely be returned.
      refs.set(param.name, {
        name: param.name,
        target: null,
        mode: kind === 'mut_ref' ? 'mut' : 'shared',
        parent: null,
        children: new Set(),
        region: lifetimes.callerRegion.id,
        referentRegion: lifetimes.callerRegion.id,
        active: true,
        isParam: true,
      });
    } else {
      throw new Fault('Type', param.line);
    }
  }

  function getLiveBinding(name, line) {
    const b = bindings.get(name);
    if (!b) throw makeFault('OWN01', line, { name });
    if (b.state !== 'live') {
      throw makeFault('OWN02', line, { name, state: b.state, droppedAt: b.droppedAt });
    }
    return b;
  }

  function getActiveRef(name, line) {
    const r = refs.get(name);
    if (!r) throw makeFault('OWN01', line, { name });
    if (!r.active) {
      throw makeFault('ESC03', line, { name, target: r.target });
    }
    if (r.target !== null) {
      const target = bindings.get(r.target);
      if (!target || target.state !== 'live') {
        throw makeFault('ESC03', line, { name, target: r.target, droppedAt: target?.droppedAt });
      }
    }
    return r;
  }

  function firstMutBorrow(b) {
    for (const name of b.mutBorrows) return name;
    return null;
  }

  function hasMutChild(r) {
    for (const childName of r.children) {
      const child = refs.get(childName);
      if (child && child.mode === 'mut') return childName;
    }
    return null;
  }

  function releaseRef(refName) {
    const r = refs.get(refName);
    if (!r) return;
    r.active = false;
    let ancestorName = r.parent;
    while (ancestorName !== null) {
      const anc = refs.get(ancestorName);
      if (!anc || anc.active) break;
      ancestorName = anc.parent;
    }
    const directParent = r.parent !== null ? refs.get(r.parent) : null;
    if (directParent) directParent.children.delete(refName);
    const liveAncestor = ancestorName !== null ? refs.get(ancestorName) : null;
    if (liveAncestor) liveAncestor.children.delete(refName);
    for (const childName of r.children) {
      const child = refs.get(childName);
      if (!child) continue;
      child.parent = ancestorName;
      if (liveAncestor) liveAncestor.children.add(childName);
    }
    r.children.clear();
    if (r.target !== null) {
      const target = bindings.get(r.target);
      if (target) {
        target.sharedBorrows.delete(refName);
        target.mutBorrows.delete(refName);
      }
    }
  }

  function hasActiveBorrow(b) {
    return b.mutBorrows.size > 0 || b.sharedBorrows.size > 0;
  }

  function releaseScopeResources(scopeRegion, line) {
    // Release references created in this scope first (LIFO).
    const scopeRefs = [...refs.values()].filter(r => r.region === scopeRegion).reverse();
    for (const r of scopeRefs) {
      const wasActive = r.active;
      releaseRef(r.name);
      if (wasActive) {
        trace.push({ op: 'endBorrow', name: r.name, auto: true, line });
      }
    }
    // Drop owned bindings created in this scope (LIFO).
    const scopeBindings = [...bindings.values()].filter(b => b.region === scopeRegion).reverse();
    for (const b of scopeBindings) {
      if (b.state !== 'live') continue;
      if (hasActiveBorrow(b)) {
        // An outer-scope reference still points to a binding going out of scope!
        throw makeFault('ESC02', line, { name: b.name });
      }
      b.state = 'dropped';
      b.droppedAt = line;
      budget.release(b.size);
      counters.drops++;
      trace.push({ op: 'drop', name: b.name, auto: true, line });
    }
  }

  function checkStatements(stmts, loopDepth, loopBoundaryRegion) {
    for (const stmt of stmts) {
      if (!stmt || typeof stmt !== 'object') throw new Fault('Syntax');
      const line = stmt.line;
      budget.visitNode(1, line);

      switch (stmt.op) {
        case 'alloc': {
          if (!isValidIdent(stmt.name)) throw new Fault('Syntax', line);
          if (bindings.has(stmt.name) || refs.has(stmt.name)) {
            throw makeFault('OWN01', line, { name: stmt.name });
          }
          const size = stmt.size ?? 0;
          budget.allocate(size, line);
          bindings.set(stmt.name, {
            name: stmt.name,
            size,
            copyable: Boolean(stmt.copyable),
            region: lifetimes.current(),
            state: 'live',
            droppedAt: undefined,
            sharedBorrows: new Set(),
            mutBorrows: new Set(),
            isParam: false,
            heldRefRegions: new Set(),
          });
          trace.push({ op: 'alloc', name: stmt.name, size, line });
          break;
        }

        case 'move': {
          if (!isValidIdent(stmt.from) || !isValidIdent(stmt.to)) throw new Fault('Syntax', line);
          if (bindings.has(stmt.to) || refs.has(stmt.to)) {
            throw makeFault('OWN01', line, { name: stmt.to });
          }
          if (refs.has(stmt.from)) {
            throw makeFault('OWN05', line, { name: stmt.from, reason: 'cannot move out of borrow' });
          }
          const src = getLiveBinding(stmt.from, line);
          if (hasActiveBorrow(src)) {
            throw makeFault('OWN04', line, { name: stmt.from, reason: 'moved while borrowed' });
          }
          // Cannot move an outer owned value inside a multi-iteration loop.
          if (loopDepth > 0 && loopBoundaryRegion !== null &&
              lifetimes.outlives(src.region, loopBoundaryRegion) && src.region !== loopBoundaryRegion) {
            throw makeFault('OWN05', line, { name: stmt.from, reason: 'move of outer binding inside loop' });
          }
          src.state = 'moved';
          src.droppedAt = line;
          // Move transfers existing slot & byte allocation (zero extra copy bytes).
          bindings.set(stmt.to, {
            name: stmt.to,
            size: src.size,
            copyable: src.copyable,
            region: lifetimes.current(),
            state: 'live',
            droppedAt: undefined,
            sharedBorrows: new Set(),
            mutBorrows: new Set(),
            isParam: false,
            heldRefRegions: new Set(src.heldRefRegions),
          });
          counters.moves++;
          trace.push({ op: 'move', from: stmt.from, to: stmt.to, line });
          break;
        }

        case 'copy': {
          if (!isValidIdent(stmt.from) || !isValidIdent(stmt.to)) throw new Fault('Syntax', line);
          if (bindings.has(stmt.to) || refs.has(stmt.to)) {
            throw makeFault('OWN01', line, { name: stmt.to });
          }
          const src = getLiveBinding(stmt.from, line);
          if (!src.copyable) {
            throw makeFault('OWN07', line, { name: stmt.from, reason: 'non-copyable owned value' });
          }
          if (src.mutBorrows.size > 0) {
            throw makeFault('OWN03', line, { name: stmt.from, reason: 'copy while mutably borrowed' });
          }
          const bytes = stmt.bytes ?? src.size;
          budget.chargeCopy(bytes, line);
          budget.allocate(bytes, line);
          bindings.set(stmt.to, {
            name: stmt.to,
            size: bytes,
            copyable: src.copyable,
            region: lifetimes.current(),
            state: 'live',
            droppedAt: undefined,
            sharedBorrows: new Set(),
            mutBorrows: new Set(),
            isParam: false,
            heldRefRegions: new Set(src.heldRefRegions),
          });
          counters.copies++;
          trace.push({ op: 'copy', from: stmt.from, to: stmt.to, bytes, line });
          break;
        }

        case 'borrow': {
          if (!isValidIdent(stmt.target) || !isValidIdent(stmt.as)) throw new Fault('Syntax', line);
          if (bindings.has(stmt.as) || refs.has(stmt.as)) {
            throw makeFault('OWN01', line, { name: stmt.as });
          }
          const mode = stmt.mode === 'mut' ? 'mut' : stmt.mode === 'shared' ? 'shared' : null;
          if (!mode) throw new Fault('Type', line);
          const target = getLiveBinding(stmt.target, line);
          if (mode === 'mut') {
            if (target.mutBorrows.size > 0 || target.sharedBorrows.size > 0) {
              throw makeFault('OWN03', line, {
                target: stmt.target,
                existingMut: firstMutBorrow(target),
                existingMuts: [...target.mutBorrows],
                existingShared: [...target.sharedBorrows],
              });
            }
            target.mutBorrows.add(stmt.as);
          } else {
            if (target.mutBorrows.size > 0) {
              throw makeFault('OWN03', line, {
                target: stmt.target,
                existingMut: firstMutBorrow(target),
                existingMuts: [...target.mutBorrows],
              });
            }
            target.sharedBorrows.add(stmt.as);
          }
          refs.set(stmt.as, {
            name: stmt.as,
            target: stmt.target,
            mode,
            parent: null,
            children: new Set(),
            region: lifetimes.current(),
            referentRegion: target.region,
            active: true,
            isParam: false,
          });
          counters.borrows++;
          trace.push({ op: 'borrow', mode, target: stmt.target, as: stmt.as, line });
          break;
        }

        case 'reborrow': {
          if (!isValidIdent(stmt.from) || !isValidIdent(stmt.as)) throw new Fault('Syntax', line);
          if (bindings.has(stmt.as) || refs.has(stmt.as)) {
            throw makeFault('OWN01', line, { name: stmt.as });
          }
          const srcRef = getActiveRef(stmt.from, line);
          const mode = stmt.mode === 'mut' ? 'mut' : 'shared';
          if (mode === 'mut' && srcRef.mode !== 'mut') {
            throw makeFault('OWN08', line, { name: stmt.from, reason: 'cannot mutably reborrow shared ref' });
          }
          if (mode === 'mut' && srcRef.children.size > 0) {
            throw makeFault('OWN03', line, { name: stmt.from, reason: 'conflicting active reborrow' });
          }
          if (mode === 'shared' && hasMutChild(srcRef) !== null) {
            throw makeFault('OWN03', line, { name: stmt.from, reason: 'conflicting mutable reborrow' });
          }
          if (srcRef.target !== null) {
            const target = getLiveBinding(srcRef.target, line);
            if (mode === 'mut') {
              if (target.sharedBorrows.size > 0) {
                throw makeFault('OWN03', line, { target: srcRef.target });
              }
              target.mutBorrows.add(stmt.as);
            } else {
              target.sharedBorrows.add(stmt.as);
            }
          }
          srcRef.children.add(stmt.as);
          refs.set(stmt.as, {
            name: stmt.as,
            target: srcRef.target,
            mode,
            parent: srcRef.name,
            children: new Set(),
            region: lifetimes.current(),
            referentRegion: srcRef.referentRegion,
            active: true,
            isParam: false,
          });
          counters.borrows++;
          trace.push({ op: 'reborrow', mode, from: stmt.from, as: stmt.as, line });
          break;
        }

        case 'endBorrow': {
          if (!isValidIdent(stmt.name)) throw new Fault('Syntax', line);
          const r = getActiveRef(stmt.name, line);
          if (loopDepth > 0 && loopBoundaryRegion !== null &&
              lifetimes.outlives(r.region, loopBoundaryRegion) && r.region !== loopBoundaryRegion) {
            throw makeFault('ESC03', line, { name: stmt.name, reason: 'endBorrow of outer borrow inside loop' });
          }
          releaseRef(r.name);
          trace.push({ op: 'endBorrow', name: stmt.name, auto: false, line });
          break;
        }

        case 'read': {
          if (!isValidIdent(stmt.target)) throw new Fault('Syntax', line);
          if (refs.has(stmt.target)) {
            const r = getActiveRef(stmt.target, line);
            if (hasMutChild(r) !== null) {
              throw makeFault('OWN03', line, { name: stmt.target, reason: 'read while mutably reborrowed' });
            }
          } else {
            const b = getLiveBinding(stmt.target, line);
            if (b.mutBorrows.size > 0) {
              throw makeFault('OWN03', line, { name: stmt.target, reason: 'read while mutably borrowed' });
            }
          }
          trace.push({ op: 'read', target: stmt.target, line });
          break;
        }

        case 'write': {
          if (!isValidIdent(stmt.target)) throw new Fault('Syntax', line);
          if (refs.has(stmt.target)) {
            const r = getActiveRef(stmt.target, line);
            if (r.mode !== 'mut') {
              throw makeFault('OWN08', line, { name: stmt.target, reason: 'write through shared borrow' });
            }
            if (r.children.size > 0) {
              throw makeFault('OWN03', line, { name: stmt.target, reason: 'write while reborrowed' });
            }
          } else {
            const b = getLiveBinding(stmt.target, line);
            if (hasActiveBorrow(b)) {
              throw makeFault('OWN04', line, { name: stmt.target, reason: 'write while borrowed' });
            }
          }
          trace.push({ op: 'write', target: stmt.target, line });
          break;
        }

        case 'storeRef': {
          // Store reference `stmt.ref` into an owned container/slot `stmt.slot`.
          // Referent lifetime must outlive the destination slot's region.
          if (!isValidIdent(stmt.slot) || !isValidIdent(stmt.ref)) throw new Fault('Syntax', line);
          const slot = getLiveBinding(stmt.slot, line);
          if (hasActiveBorrow(slot)) {
            throw makeFault('OWN04', line, { name: stmt.slot, reason: 'mutate slot while borrowed' });
          }
          const r = getActiveRef(stmt.ref, line);
          lifetimes.assertOutlives(r.referentRegion, slot.region, line);
          slot.heldRefRegions.add(r.referentRegion);
          trace.push({ op: 'storeRef', slot: stmt.slot, ref: stmt.ref, line });
          break;
        }

        case 'drop': {
          if (!isValidIdent(stmt.target)) throw new Fault('Syntax', line);
          const b = getLiveBinding(stmt.target, line);
          if (hasActiveBorrow(b)) {
            throw makeFault('ESC03', line, {
              name: stmt.target,
              reason: 'drop while borrowed',
              mutBorrow: firstMutBorrow(b),
              mutBorrows: [...b.mutBorrows],
              sharedBorrows: [...b.sharedBorrows],
            });
          }
          // Cannot drop an outer owned value inside a multi-iteration loop (double-drop on iteration 2).
          if (loopDepth > 0 && loopBoundaryRegion !== null &&
              lifetimes.outlives(b.region, loopBoundaryRegion) && b.region !== loopBoundaryRegion) {
            throw makeFault('OWN02', line, {
              name: stmt.target,
              state: 'dropped',
              droppedAt: line,
              reason: 'double-drop of outer binding inside loop',
            });
          }
          b.state = 'dropped';
          b.droppedAt = line;
          budget.release(b.size);
          counters.drops++;
          trace.push({ op: 'drop', name: stmt.target, auto: false, line });
          break;
        }

        case 'block': {
          if (!Array.isArray(stmt.body)) throw new Fault('Syntax', line);
          budget.enterScope(line);
          const scopeRegion = lifetimes.pushScope(stmt.label);
          checkStatements(stmt.body, loopDepth, loopBoundaryRegion);
          releaseScopeResources(scopeRegion, line);
          lifetimes.popScope();
          budget.exitScope();
          break;
        }

        case 'branch': {
          if (!Array.isArray(stmt.then) || !Array.isArray(stmt.else)) throw new Fault('Syntax', line);
          const preBindings = cloneBindings(bindings);
          const preRefs = cloneRefs(refs);
          const preLive = budget.liveBytes;
          const preSlots = budget.activeSlots;

          // Verify then branch
          budget.enterScope(line);
          const thenRegion = lifetimes.pushScope('then');
          checkStatements(stmt.then, loopDepth, loopBoundaryRegion);
          releaseScopeResources(thenRegion, line);
          lifetimes.popScope();
          budget.exitScope();
          const thenBindings = cloneBindings(bindings);
          const thenRefs = cloneRefs(refs);
          const thenLive = budget.liveBytes;
          const thenSlots = budget.activeSlots;

          // Restore outer state for else branch while keeping monotonic peak/copy/traversal budgets.
          bindings.clear();
          for (const [k, v] of preBindings) bindings.set(k, v);
          refs.clear();
          for (const [k, v] of preRefs) refs.set(k, v);
          budget.liveBytes = preLive;
          budget.activeSlots = preSlots;

          budget.enterScope(line);
          const elseRegion = lifetimes.pushScope('else');
          checkStatements(stmt.else, loopDepth, loopBoundaryRegion);
          releaseScopeResources(elseRegion, line);
          lifetimes.popScope();
          budget.exitScope();

          // Conservative join for outer bindings:
          // - moved/dropped on EITHER path => unavailable after branch
          // - active borrows and stored references => union across both paths
          for (const [name, pre] of preBindings) {
            const a = thenBindings.get(name);
            const b = bindings.get(name);
            if (pre.state === 'live' && (a.state !== 'live' || b.state !== 'live')) {
              b.state = a.state !== 'live' ? a.state : b.state;
              b.droppedAt = a.state !== 'live' ? a.droppedAt : b.droppedAt;
            }
            for (const s of a.sharedBorrows) b.sharedBorrows.add(s);
            for (const m of a.mutBorrows) b.mutBorrows.add(m);
            for (const reg of a.heldRefRegions) b.heldRefRegions.add(reg);
          }
          // Conservative join for outer references:
          // - ended on EITHER path => inactive after branch
          // - active child reborrows => union across both paths
          for (const [name] of preRefs) {
            const a = thenRefs.get(name);
            const b = refs.get(name);
            b.active = Boolean(a.active && b.active);
            for (const child of a.children) b.children.add(child);
          }
          budget.liveBytes = Math.max(thenLive, budget.liveBytes);
          budget.activeSlots = Math.max(thenSlots, budget.activeSlots);
          break;
        }

        case 'loop': {
          if (!Array.isArray(stmt.body)) throw new Fault('Syntax', line);
          const iterations = stmt.iterations;
          if (!Number.isSafeInteger(iterations) || iterations < 0 ||
              iterations > budget.limits.maxLoopIterations) {
            throw makeFault('MEM_BUDGET_TRAVERSAL', line, {
              metric: 'loopIterations',
              used: iterations,
              limit: budget.limits.maxLoopIterations,
            });
          }
          if (iterations === 0) break;
          budget.enterScope(line);
          const loopRegion = lifetimes.pushScope('loop');
          const beforeNodes = budget.traversalNodes;
          const beforeCopies = budget.copyBytes;
          const nextLoopDepth = loopDepth + (iterations > 1 ? 1 : 0);
          const nextLoopBoundary = iterations > 1 ? loopRegion : loopBoundaryRegion;
          checkStatements(stmt.body, nextLoopDepth, nextLoopBoundary);
          releaseScopeResources(loopRegion, line);
          lifetimes.popScope();
          budget.exitScope();

          // Account for remaining (iterations - 1) executions against traversal & copy budgets.
          if (iterations > 1) {
            const perIterNodes = budget.traversalNodes - beforeNodes;
            const perIterCopies = budget.copyBytes - beforeCopies;
            budget.visitNode(perIterNodes * (iterations - 1), line);
            budget.chargeCopy(perIterCopies * (iterations - 1), line);
          }
          break;
        }

        default:
          throw new Fault('Unknown', line);
      }
    }
  }

  // Check function body statements inside rootRegion (depth 1).
  checkStatements(program.body, 0, null);

  // Validate return value / escape rules before releasing root scope.
  const ret = program.return ?? { kind: 'unit' };
  const retLine = ret.line;
  budget.visitNode(1, retLine);
  let returnSummary = { kind: ret.kind };

  if (ret.kind === 'owned') {
    if (!isValidIdent(ret.target)) throw new Fault('Syntax', retLine);
    const b = getLiveBinding(ret.target, retLine);
    if (hasActiveBorrow(b)) {
      throw makeFault('OWN04', retLine, { name: ret.target, reason: 'return moved value while borrowed' });
    }
    for (const regionId of b.heldRefRegions) {
      // An owned container holding a local reference cannot escape the function.
      lifetimes.assertCanReturnRef(regionId, retLine);
    }
    b.state = 'moved';
    b.droppedAt = retLine;
    budget.release(b.size);
    counters.moves++;
    returnSummary = { kind: 'owned', target: ret.target, size: b.size };
  } else if (ret.kind === 'ref') {
    if (!isValidIdent(ret.target)) throw new Fault('Syntax', retLine);
    const r = getActiveRef(ret.target, retLine);
    lifetimes.assertCanReturnRef(r.referentRegion, retLine);
    returnSummary = { kind: 'ref', target: ret.target, mode: r.mode };
  } else if (ret.kind === 'copy') {
    if (!isValidIdent(ret.target)) throw new Fault('Syntax', retLine);
    const b = getLiveBinding(ret.target, retLine);
    if (!b.copyable) throw makeFault('OWN07', retLine, { name: ret.target });
    if (b.mutBorrows.size > 0) {
      throw makeFault('OWN03', retLine, { name: ret.target, reason: 'return copy while mutably borrowed' });
    }
    for (const regionId of b.heldRefRegions) {
      // A copied container holding a local reference cannot escape the function.
      lifetimes.assertCanReturnRef(regionId, retLine);
    }
    budget.chargeCopy(b.size, retLine);
    counters.copies++;
    returnSummary = { kind: 'copy', target: ret.target, size: b.size };
  } else if (ret.kind !== 'unit') {
    throw new Fault('Type', retLine);
  }

  if (strictDrop) {
    const unreleased = [...bindings.values()].filter(b => b.state === 'live');
    if (unreleased.length > 0) {
      throw makeFault('OWN06', retLine, { unreleased: unreleased.map(b => b.name) });
    }
  }

  // Deterministic LIFO release of all remaining local bindings & borrows.
  releaseScopeResources(rootRegion, retLine);
  lifetimes.popScope();
  budget.exitScope();

  // Release any remaining caller-owned parameter bindings cleanly at function exit.
  for (const b of bindings.values()) {
    if (b.state === 'live' && b.isParam) {
      b.state = 'dropped';
      budget.release(b.size);
    }
  }

  return Object.freeze({
    ok: true,
    return: Object.freeze(returnSummary),
    stats: Object.freeze({
      ...budget.snapshot(),
      ...counters,
    }),
    trace: Object.freeze(trace),
  });
}

module.exports = { verifyOwnership };
