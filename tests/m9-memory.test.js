'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  verifyMemory,
  verifyRunelleJob,
  BoundedArena,
} = require('../runelle/memory');

function expectFault(fn, code, checkDetail) {
  assert.throws(fn, err => {
    if (err?.detail?.code !== code) return false;
    return checkDetail ? checkDetail(err.detail) : true;
  }, `expected Fault(${code})`);
}

test('M9 positive: ownership move, shared/mut borrows, nested scopes, loops, and return', () => {
  const result = verifyMemory({
    params: [
      { name: 'input', kind: 'shared_ref', line: 1 },
      { name: 'seed', kind: 'owned', size: 32, copyable: true, line: 1 },
    ],
    body: [
      { op: 'alloc', name: 'buf', size: 64, copyable: true, line: 2 },
      // Multiple simultaneous immutable borrows are allowed
      { op: 'borrow', mode: 'shared', target: 'buf', as: 'r1', line: 3 },
      { op: 'borrow', mode: 'shared', target: 'buf', as: 'r2', line: 4 },
      { op: 'read', target: 'r1', line: 5 },
      { op: 'read', target: 'r2', line: 6 },
      { op: 'endBorrow', name: 'r2', line: 7 },
      { op: 'endBorrow', name: 'r1', line: 8 },
      // Exclusive mutable borrow inside a nested scope auto-releases on scope exit
      {
        op: 'block',
        label: 'mutate',
        line: 9,
        body: [
          { op: 'borrow', mode: 'mut', target: 'buf', as: 'm1', line: 10 },
          { op: 'write', target: 'm1', line: 11 },
          { op: 'reborrow', mode: 'shared', from: 'm1', as: 'sub', line: 12 },
          { op: 'read', target: 'sub', line: 13 },
        ],
      },
      // Copyable owned value can be explicitly copied within budget
      { op: 'copy', from: 'seed', to: 'seedCopy', bytes: 32, line: 14 },
      { op: 'drop', target: 'seedCopy', line: 15 },
      // Bounded loop with local temporary allocation & automatic cleanup
      {
        op: 'loop',
        iterations: 5,
        line: 16,
        body: [
          { op: 'alloc', name: 'tmp', size: 16, copyable: true, line: 17 },
          { op: 'copy', from: 'tmp', to: 'tmp2', bytes: 16, line: 18 },
        ],
      },
      // Move buf to out (zero extra copy cost)
      { op: 'move', from: 'buf', to: 'out', line: 19 },
    ],
    return: { kind: 'owned', target: 'out', line: 20 },
  });

  assert.equal(result.ok, true);
  assert.equal(result.return.target, 'out');
  assert.equal(result.stats.liveBytes, 0);
  assert.equal(result.stats.activeSlots, 0);
  assert.equal(result.stats.moves, 2); // buf -> out, out -> return
  assert.equal(result.stats.copyBytes, 32 + 5 * 16);
  assert.equal(result.stats.peakLiveBytes, 32 + 64 + 32);
});

test('M9 positive: returning caller-derived borrow is allowed', () => {
  const result = verifyMemory({
    params: [{ name: 'callerRef', kind: 'shared_ref', line: 1 }],
    body: [
      { op: 'reborrow', mode: 'shared', from: 'callerRef', as: 'slice', line: 2 },
      { op: 'read', target: 'slice', line: 3 },
    ],
    return: { kind: 'ref', target: 'slice', line: 4 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.return.kind, 'ref');
  assert.equal(result.return.target, 'slice');
});

test('M9 negative: use-after-move, use-after-drop, and branch conditional move', () => {
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'a', size: 32, line: 2 },
      { op: 'move', from: 'a', to: 'b', line: 3 },
      { op: 'read', target: 'a', line: 4 },
    ],
    return: { kind: 'owned', target: 'b', line: 5 },
  }), 'OWN02', d => d.line === 4 && d.droppedAt === 3);

  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'a', size: 32, line: 2 },
      { op: 'drop', target: 'a', line: 3 },
      { op: 'drop', target: 'a', line: 4 },
    ],
  }), 'OWN02', d => d.line === 4 && d.droppedAt === 3);

  // Moved in only one branch -> unavailable after branch join
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'a', size: 16, line: 2 },
      {
        op: 'branch',
        line: 3,
        then: [{ op: 'move', from: 'a', to: 'b', line: 4 }],
        else: [{ op: 'read', target: 'a', line: 5 }],
      },
      { op: 'read', target: 'a', line: 6 },
    ],
  }), 'OWN02', d => d.line === 6 && d.droppedAt === 4);

  // Moving an outer owned value inside a multi-iteration loop is forbidden
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'outer', size: 16, line: 2 },
      {
        op: 'loop',
        iterations: 3,
        line: 3,
        body: [{ op: 'move', from: 'outer', to: 'inner', line: 4 }],
      },
    ],
  }), 'OWN05', d => d.line === 4);
});

test('M9 negative: aliased mutable borrows and mutation/move while borrowed', () => {
  // Two simultaneous &mut borrows
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 16, line: 2 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'm1', line: 3 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'm2', line: 4 },
    ],
  }), 'OWN03', d => d.line === 4);

  // Shared borrow followed by mutable borrow
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 16, line: 2 },
      { op: 'borrow', mode: 'shared', target: 'x', as: 'r1', line: 3 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'm1', line: 4 },
    ],
  }), 'OWN03', d => d.line === 4);

  // Mutable borrow followed by shared borrow
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 16, line: 2 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'm1', line: 3 },
      { op: 'borrow', mode: 'shared', target: 'x', as: 'r1', line: 4 },
    ],
  }), 'OWN03', d => d.line === 4);

  // Move while borrowed
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 16, line: 2 },
      { op: 'borrow', mode: 'shared', target: 'x', as: 'r1', line: 3 },
      { op: 'move', from: 'x', to: 'y', line: 4 },
    ],
  }), 'OWN04', d => d.line === 4);

  // Write through shared borrow
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 16, line: 2 },
      { op: 'borrow', mode: 'shared', target: 'x', as: 'r1', line: 3 },
      { op: 'write', target: 'r1', line: 4 },
    ],
  }), 'OWN08', d => d.line === 4);

  // Copy of non-copyable owned value
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'secret', size: 16, copyable: false, line: 2 },
      { op: 'copy', from: 'secret', to: 'leak', line: 3 },
    ],
  }), 'OWN07', d => d.line === 3);
});

test('M9 negative: escaping references, lifetime outlives, and dangling drop', () => {
  // Returning a reference to a local variable
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'local', size: 16, line: 2 },
      { op: 'borrow', mode: 'shared', target: 'local', as: 'ref', line: 3 },
    ],
    return: { kind: 'ref', target: 'ref', line: 4 },
  }), 'ESC01', d => d.line === 4);

  // Storing inner-scope reference into an outer-scope slot
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'outerSlot', size: 8, line: 2 },
      {
        op: 'block',
        label: 'inner',
        line: 3,
        body: [
          { op: 'alloc', name: 'innerVal', size: 16, line: 4 },
          { op: 'borrow', mode: 'shared', target: 'innerVal', as: 'innerRef', line: 5 },
          { op: 'storeRef', slot: 'outerSlot', ref: 'innerRef', line: 6 },
        ],
      },
    ],
  }), 'ESC02', d => d.line === 6);

  // Returning an owned container that holds a reference to a local binding
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'holder', size: 8, line: 2 },
      { op: 'alloc', name: 'local', size: 16, line: 3 },
      { op: 'borrow', mode: 'shared', target: 'local', as: 'r', line: 4 },
      { op: 'storeRef', slot: 'holder', ref: 'r', line: 5 },
      { op: 'endBorrow', name: 'r', line: 6 },
    ],
    return: { kind: 'owned', target: 'holder', line: 7 },
  }), 'ESC01', d => d.line === 7);

  // Dropping referent while active borrow exists
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 16, line: 2 },
      { op: 'borrow', mode: 'shared', target: 'x', as: 'r', line: 3 },
      { op: 'drop', target: 'x', line: 4 },
    ],
  }), 'ESC03', d => d.line === 4);
});

test('M9 negative: live, copy, traversal, slot, and scope-depth budgets fail closed', () => {
  // Live byte budget exceeded
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'a', size: 40, line: 2 },
      { op: 'alloc', name: 'b', size: 40, line: 3 },
    ],
  }, { limits: { maxLiveBytes: 64 } }), 'MEM_BUDGET_LIVE', d => d.used === 80 && d.limit === 64);

  // Copy byte budget exceeded inside loop
  expectFault(() => verifyMemory({
    body: [
      {
        op: 'loop',
        iterations: 10,
        line: 2,
        body: [
          { op: 'alloc', name: 'buf', size: 32, copyable: true, line: 3 },
          { op: 'copy', from: 'buf', to: 'dup', bytes: 32, line: 4 },
        ],
      },
    ],
  }, { limits: { maxCopyBytes: 128 } }), 'MEM_BUDGET_COPY', d => d.limit === 128);

  // Traversal node budget exceeded
  expectFault(() => verifyMemory({
    body: [
      {
        op: 'loop',
        iterations: 100,
        line: 2,
        body: [{ op: 'alloc', name: 'x', size: 1, line: 3 }],
      },
    ],
  }, { limits: { maxTraversalNodes: 20 } }), 'MEM_BUDGET_TRAVERSAL', d => d.limit === 20);

  // Slot budget exceeded
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 's1', size: 1, line: 2 },
      { op: 'alloc', name: 's2', size: 1, line: 3 },
      { op: 'alloc', name: 's3', size: 1, line: 4 },
    ],
  }, { limits: { maxSlots: 2 } }), 'MEM_BUDGET_SLOTS', d => d.used === 3 && d.limit === 2);

  // Scope depth budget exceeded
  expectFault(() => verifyMemory({
    body: [
      {
        op: 'block',
        line: 2,
        body: [{ op: 'block', line: 3, body: [] }],
      },
    ],
  }, { limits: { maxScopeDepth: 2 } }), 'MEM_BUDGET_DEPTH', d => d.limit === 2);
});

test('M9: GC-free BoundedArena compaction, zero-fill, and real Runelle job verification', () => {
  const arena = new BoundedArena(32, { maxCopyBytes: 64, maxSlots: 4 });
  const a = arena.alloc(Buffer.from('hello'));
  const b = arena.alloc(Buffer.from('world'));
  assert.equal(Buffer.from(arena.slice(a)).toString('utf8'), 'hello');
  assert.equal(Buffer.from(arena.slice(b)).toString('utf8'), 'world');

  // Releasing `a` compacts `b` to offset 0 and zeroes freed tail bytes
  arena.release(a);
  expectFault(() => arena.slice(a), 'OWN02');
  assert.equal(Buffer.from(arena.slice(b)).toString('utf8'), 'world');
  assert.deepEqual([...arena.buffer.subarray(5, 10)], [0, 0, 0, 0, 0]);
  assert.equal(arena.budget.copyBytes, 15); // 5 + 5 alloc copies + 5 compaction bytes

  arena.dropAll();
  assert.equal(arena.buffer.every(byte => byte === 0), true);
  assert.equal(arena.budget.liveBytes, 0);

  // Verify real Runelle job files through M9 bridge
  const root = path.resolve(__dirname, '..');
  for (const rel of ['example.runelle', 'compiler/compare.runelle', 'compiler/parallel.runelle', 'examples/system/greet.runelle']) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    const report = verifyRunelleJob(src);
    assert.equal(report.memory.ok, true, rel);
    assert.equal(report.memory.stats.liveBytes, 0, rel);
    assert.equal(report.memory.stats.activeSlots, 0, rel);
  }
});

test('M9 regression RC-P1: reborrow chains, copy-escape lifetimes, branch joins, and loop double-drop', () => {
  const a = { op: 'alloc', name: 'x', size: 4, line: 1 };
  const b = { op: 'borrow', mode: 'mut', target: 'x', as: 'b', line: 2 };
  const r = { op: 'reborrow', mode: 'mut', from: 'b', as: 'c', line: 3 };
  const end = { op: 'endBorrow', name: 'b', line: 4 };
  const u = { op: 'alloc', name: 'u', size: 8, copyable: true, line: 5 };
  const t = { op: 'storeRef', slot: 'u', ref: 'b', line: 6 };

  // 1. Reborrow chain keeps x exclusively borrowed even after parent borrow b ends
  expectFault(() => verifyMemory({
    body: [
      a, b, r, end,
      { op: 'borrow', mode: 'mut', target: 'x', as: 'd', line: 5 },
      { op: 'write', target: 'c', line: 6 },
      { op: 'write', target: 'd', line: 7 },
    ],
  }), 'OWN03', d => d.line === 5);

  // Writing parent mut borrow b while child mut reborrow c is still active is rejected
  expectFault(() => verifyMemory({
    body: [a, b, r, { op: 'write', target: 'b', line: 4 }, { op: 'write', target: 'c', line: 5 }],
  }), 'OWN03', d => d.line === 4);

  // Ending both b and child reborrow c frees x for a subsequent mutable borrow
  const chainReleased = verifyMemory({
    body: [
      a, b, r, end,
      { op: 'write', target: 'c', line: 5 },
      { op: 'endBorrow', name: 'c', line: 6 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'd', line: 7 },
      { op: 'write', target: 'd', line: 8 },
    ],
  });
  assert.equal(chainReleased.ok, true);

  // 2. Stored local reference escapes via copy return or copy op -> ESC01
  expectFault(() => verifyMemory({
    body: [a, b, u, t],
    return: { kind: 'owned', target: 'u', line: 7 },
  }), 'ESC01', d => d.line === 7);

  expectFault(() => verifyMemory({
    body: [a, b, u, t],
    return: { kind: 'copy', target: 'u', line: 7 },
  }), 'ESC01', d => d.line === 7);

  expectFault(() => verifyMemory({
    body: [a, b, u, t, { op: 'copy', from: 'u', to: 'v', line: 7 }],
    return: { kind: 'owned', target: 'v', line: 8 },
  }), 'ESC01', d => d.line === 8);

  // 3. Branch join merges borrow ends and unions stored references across then/else
  expectFault(() => verifyMemory({
    body: [
      a, b,
      { op: 'branch', then: [end], else: [], line: 3 },
      { op: 'read', target: 'b', line: 5 },
    ],
  }), 'ESC03', d => d.line === 5);

  expectFault(() => verifyMemory({
    body: [
      a, b, u,
      { op: 'branch', then: [t], else: [], line: 7 },
    ],
    return: { kind: 'owned', target: 'u', line: 8 },
  }), 'ESC01', d => d.line === 8);

  // 4. Multi-iteration loop dropping outer allocation is rejected as double-drop
  expectFault(() => verifyMemory({
    body: [
      a,
      { op: 'loop', iterations: 2, body: [{ op: 'drop', target: 'x', line: 3 }], line: 2 },
    ],
  }), 'OWN02', d => d.line === 3);

  // Single-iteration loop dropping outer allocation remains valid
  const singleIterDrop = verifyMemory({
    body: [
      a,
      { op: 'loop', iterations: 1, body: [{ op: 'drop', target: 'x', line: 3 }], line: 2 },
    ],
  });
  assert.equal(singleIterDrop.ok, true);
});

test('M9 regression RC-P1/P2: BoundedArena slice isolation, failed-alloc quota rollback, and slot pruning', () => {
  // 1. Stale slice from released slot must never alias/corrupt compacted live slot
  const ar = new BoundedArena(4);
  const i = ar.alloc(Uint8Array.of(1));
  const j = ar.alloc(Uint8Array.of(2));
  const s = ar.slice(i);
  ar.release(i);
  s[0] = 7;
  assert.equal(ar.slice(j)[0], 2);

  // 2. Failed copy-budget alloc rolls back activeSlots and liveBytes quota cleanly
  const ar2 = new BoundedArena(2, { maxCopyBytes: 0 });
  expectFault(() => ar2.alloc(Uint8Array.of(1)), 'MEM_BUDGET_COPY');
  assert.equal(ar2.budget.activeSlots, 0);
  assert.equal(ar2.budget.liveBytes, 0);
  assert.equal(ar2.used, 0);
  const fullId = ar2.alloc(2);
  assert.equal(ar2.budget.activeSlots, 1);
  assert.equal(ar2.budget.liveBytes, 2);
  assert.deepEqual([...ar2.slice(fullId)], [0, 0]);

  // 3. Released slots are pruned so repeated alloc/release cycles do not retain stale records
  const ar3 = new BoundedArena(16, { maxCopyBytes: 1024 });
  for (let k = 0; k < 100; k++) {
    const id = ar3.alloc(Uint8Array.of(k & 0xff));
    ar3.release(id);
  }
  assert.equal(ar3.slots.size, 0);
  assert.equal(ar3.budget.activeSlots, 0);
  assert.equal(ar3.budget.liveBytes, 0);
});

test('M9 regression RC-R2-P1: middle reborrow release preserves parent exclusivity and owned-param ref escape fails ESC01', () => {
  // 1. b -> c -> d: ending middle mutable reborrow c must NOT allow writes/reads via b while d is active
  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 8, line: 1 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'b', line: 2 },
      { op: 'reborrow', mode: 'mut', from: 'b', as: 'c', line: 3 },
      { op: 'reborrow', mode: 'mut', from: 'c', as: 'd', line: 4 },
      { op: 'endBorrow', name: 'c', line: 5 },
      { op: 'write', target: 'b', line: 6 },
      { op: 'write', target: 'd', line: 7 },
    ],
  }), 'OWN03', d => d.line === 6);

  expectFault(() => verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 8, line: 1 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'b', line: 2 },
      { op: 'reborrow', mode: 'mut', from: 'b', as: 'c', line: 3 },
      { op: 'reborrow', mode: 'mut', from: 'c', as: 'd', line: 4 },
      { op: 'endBorrow', name: 'c', line: 5 },
      { op: 'read', target: 'b', line: 6 },
    ],
  }), 'OWN03', d => d.line === 6);

  // Same for mut_ref parameter chain b -> c -> d
  expectFault(() => verifyMemory({
    params: [{ name: 'b', kind: 'mut_ref', line: 1 }],
    body: [
      { op: 'reborrow', mode: 'mut', from: 'b', as: 'c', line: 2 },
      { op: 'reborrow', mode: 'mut', from: 'c', as: 'd', line: 3 },
      { op: 'endBorrow', name: 'c', line: 4 },
      { op: 'write', target: 'b', line: 5 },
    ],
  }), 'OWN03', d => d.line === 5);

  // Writing d succeeds while active, and ending d cleanly restores write access to b
  const okChain = verifyMemory({
    body: [
      { op: 'alloc', name: 'x', size: 8, line: 1 },
      { op: 'borrow', mode: 'mut', target: 'x', as: 'b', line: 2 },
      { op: 'reborrow', mode: 'mut', from: 'b', as: 'c', line: 3 },
      { op: 'reborrow', mode: 'mut', from: 'c', as: 'd', line: 4 },
      { op: 'endBorrow', name: 'c', line: 5 },
      { op: 'write', target: 'd', line: 6 },
      { op: 'endBorrow', name: 'd', line: 7 },
      { op: 'write', target: 'b', line: 8 },
    ],
  });
  assert.equal(okChain.ok, true);

  // 2. Dropping an owned parameter whose reference was stored into a copied slot fails ESC01 on escape
  expectFault(() => verifyMemory({
    params: [{ name: 'p', kind: 'owned', size: 16, line: 1 }],
    body: [
      { op: 'alloc', name: 'u', size: 16, copyable: true, line: 2 },
      { op: 'borrow', mode: 'shared', target: 'p', as: 'r', line: 3 },
      { op: 'storeRef', slot: 'u', ref: 'r', line: 4 },
      { op: 'endBorrow', name: 'r', line: 5 },
      { op: 'drop', target: 'p', line: 6 },
      { op: 'copy', from: 'u', to: 'v', line: 7 },
    ],
    return: { kind: 'owned', target: 'v', line: 8 },
  }), 'ESC01', d => d.line === 8);

  expectFault(() => verifyMemory({
    params: [{ name: 'p', kind: 'owned', size: 16, line: 1 }],
    body: [
      { op: 'alloc', name: 'u', size: 16, copyable: true, line: 2 },
      { op: 'borrow', mode: 'shared', target: 'p', as: 'r', line: 3 },
      { op: 'storeRef', slot: 'u', ref: 'r', line: 4 },
      { op: 'endBorrow', name: 'r', line: 5 },
      { op: 'drop', target: 'p', line: 6 },
    ],
    return: { kind: 'copy', target: 'u', line: 7 },
  }), 'ESC01', d => d.line === 7);

  // Direct return of borrow to owned parameter also fails ESC01
  expectFault(() => verifyMemory({
    params: [{ name: 'p', kind: 'owned', size: 16, line: 1 }],
    body: [
      { op: 'borrow', mode: 'shared', target: 'p', as: 'r', line: 2 },
    ],
    return: { kind: 'ref', target: 'r', line: 3 },
  }), 'ESC01', d => d.line === 3);
});
