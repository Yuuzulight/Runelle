'use strict';

const {
  MAX_FUEL,
  PURE_OPS,
  BINARY_ARITH_OPS,
  BINARY_CMP_OPS,
  checkedArith,
  cloneModule,
} = require('./schema');
const { validateModule } = require('./validator');
const { evaluateModule } = require('./evaluator');

function rewriteRefs(inst, resolve) {
  switch (inst.op) {
    case 'copy': {
      const src = resolve(inst.src);
      return src === inst.src ? inst : { ...inst, src };
    }
    case 'not': {
      const operand = resolve(inst.operand);
      return operand === inst.operand ? inst : { ...inst, operand };
    }
    case 'add':
    case 'sub':
    case 'mul':
    case 'div':
    case 'lt':
    case 'eq': {
      const lhs = resolve(inst.lhs);
      const rhs = resolve(inst.rhs);
      return lhs === inst.lhs && rhs === inst.rhs ? inst : { ...inst, lhs, rhs };
    }
    case 'if': {
      const cond = resolve(inst.cond);
      return cond === inst.cond ? inst : { ...inst, cond };
    }
    case 'call': {
      let modified = false;
      const args = inst.args.map(a => {
        const r = resolve(a);
        if (r !== a) modified = true;
        return r;
      });
      return modified ? { ...inst, args } : inst;
    }
    case 'repeat': {
      const count = resolve(inst.count);
      const seed = resolve(inst.seed);
      return count === inst.count && seed === inst.seed ? inst : { ...inst, count, seed };
    }
    default:
      return inst;
  }
}

function collectUsedInBlock(block, used) {
  used.add(block.terminator.value);
  for (const inst of block.instructions) {
    switch (inst.op) {
      case 'copy':
        used.add(inst.src);
        break;
      case 'not':
        used.add(inst.operand);
        break;
      case 'add':
      case 'sub':
      case 'mul':
      case 'div':
      case 'lt':
      case 'eq':
        used.add(inst.lhs);
        used.add(inst.rhs);
        break;
      case 'if':
        used.add(inst.cond);
        collectUsedInBlock(inst.then, used);
        collectUsedInBlock(inst.else, used);
        break;
      case 'call':
        for (const arg of inst.args) used.add(arg);
        break;
      case 'repeat':
        used.add(inst.count);
        used.add(inst.seed);
        break;
      default:
        break;
    }
  }
}

function foldConstantInstruction(inst, constMap) {
  if (inst.op === 'not') {
    const c = constMap.get(inst.operand);
    if (c && c.type === 'Bool') {
      return { op: 'const', id: inst.id, type: 'Bool', value: 1 - c.value, cost: inst.cost };
    }
    return null;
  }
  if (BINARY_CMP_OPS.has(inst.op)) {
    const l = constMap.get(inst.lhs);
    const r = constMap.get(inst.rhs);
    if (l && r && l.type === 'Int' && r.type === 'Int') {
      const value = inst.op === 'lt' ? (l.value < r.value ? 1 : 0) : (l.value === r.value ? 1 : 0);
      return { op: 'const', id: inst.id, type: 'Bool', value, cost: inst.cost };
    }
    return null;
  }
  if (BINARY_ARITH_OPS.has(inst.op)) {
    const l = constMap.get(inst.lhs);
    const r = constMap.get(inst.rhs);
    if (l && r && l.type === 'Int' && r.type === 'Int') {
      // Legality rule: NEVER fold if the operation traps (Overflow or Division).
      const checked = checkedArith(inst.op, l.value, r.value);
      if (!checked.ok) return null;
      return { op: 'const', id: inst.id, type: 'Int', value: checked.value, cost: inst.cost };
    }
    return null;
  }
  return null;
}

function optimizeBlockPass(block, outerCopies, outerConsts, stats) {
  const copies = new Map(outerCopies);
  const consts = new Map(outerConsts);
  let changed = false;

  const resolve = id => {
    let cur = id;
    while (copies.has(cur)) cur = copies.get(cur);
    return cur;
  };

  // Pass 1: Copy propagation, conservative constant folding, dead-branch elimination.
  const out = [];
  for (const rawInst of block.instructions) {
    let inst = rewriteRefs(rawInst, resolve);
    if (inst !== rawInst) {
      changed = true;
      stats.copiesPropagated++;
    }

    if (inst.op === 'copy') {
      copies.set(inst.id, inst.src);
      if (consts.has(inst.src)) consts.set(inst.id, consts.get(inst.src));
      out.push(inst);
      continue;
    }

    if (inst.op === 'const') {
      consts.set(inst.id, { type: inst.type, value: inst.value });
      out.push(inst);
      continue;
    }

    if (inst.op === 'if') {
      const condConst = consts.get(inst.cond);
      if (condConst && condConst.type === 'Bool') {
        // Legality rule: condition is a pure known Bool constant.
        // Preserve if.cost before splicing the taken branch; discard the untaken branch.
        const chosen = condConst.value === 1 ? inst.then : inst.else;
        if (inst.cost > 0) out.push({ op: 'charge', cost: inst.cost });
        const optChosen = optimizeBlockPass(chosen, copies, consts, stats);
        for (const sub of optChosen.block.instructions) {
          if (sub.op === 'const') consts.set(sub.id, { type: sub.type, value: sub.value });
          if (sub.op === 'copy') copies.set(sub.id, sub.src);
          out.push(sub);
        }
        const yielded = resolve(optChosen.block.terminator.value);
        out.push({ op: 'copy', id: inst.id, type: inst.type, src: yielded, cost: 0 });
        copies.set(inst.id, yielded);
        if (consts.has(yielded)) consts.set(inst.id, consts.get(yielded));
        changed = true;
        stats.branchesEliminated++;
        continue;
      }

      const thenOpt = optimizeBlockPass(inst.then, copies, consts, stats);
      const elseOpt = optimizeBlockPass(inst.else, copies, consts, stats);
      if (thenOpt.changed || elseOpt.changed) changed = true;
      out.push({ ...inst, then: thenOpt.block, else: elseOpt.block });
      continue;
    }

    const folded = foldConstantInstruction(inst, consts);
    if (folded) {
      consts.set(folded.id, { type: folded.type, value: folded.value });
      out.push(folded);
      changed = true;
      stats.constantsFolded++;
      continue;
    }

    out.push(inst);
  }

  const nextTermVal = resolve(block.terminator.value);
  if (nextTermVal !== block.terminator.value) {
    changed = true;
    stats.copiesPropagated++;
  }
  const intermediateBlock = {
    instructions: out,
    terminator: { kind: block.terminator.kind, value: nextTermVal },
  };

  // Pass 2: Dead pure-binding elimination (preserving fuel charges in-place).
  // Trapping ops (add, sub, mul, div, call, repeat, if) are NEVER dropped.
  const used = new Set();
  collectUsedInBlock(intermediateBlock, used);

  const cleaned = [];
  for (const inst of intermediateBlock.instructions) {
    if (PURE_OPS.has(inst.op) && !used.has(inst.id)) {
      changed = true;
      stats.deadPureEliminated++;
      if (inst.cost > 0) {
        cleaned.push({ op: 'charge', cost: inst.cost });
      }
      continue;
    }
    cleaned.push(inst);
  }

  // Pass 3: Adjacent fuel charge coalescing without crossing any trap barrier.
  // - Forward: charge(c) immediately before any instruction inst adds c to inst.cost.
  // - Backward: charge(c) immediately after a PURE instruction (never a trapping op)
  //   adds c to that pure instruction's cost.
  const coalesced = [];
  for (let i = 0; i < cleaned.length; i++) {
    const cur = cleaned[i];
    if (cur.op === 'charge' && i + 1 < cleaned.length) {
      const next = cleaned[i + 1];
      if (cur.cost + next.cost <= MAX_FUEL) {
        cleaned[i + 1] = { ...next, cost: cur.cost + next.cost };
        changed = true;
        stats.chargesCoalesced++;
        continue;
      }
    }
    if (cur.op === 'charge' && coalesced.length > 0) {
      const prev = coalesced[coalesced.length - 1];
      if ((prev.op === 'charge' || PURE_OPS.has(prev.op)) && prev.cost + cur.cost <= MAX_FUEL) {
        coalesced[coalesced.length - 1] = { ...prev, cost: prev.cost + cur.cost };
        changed = true;
        stats.chargesCoalesced++;
        continue;
      }
    }
    coalesced.push(cur);
  }

  return {
    block: {
      instructions: coalesced,
      terminator: intermediateBlock.terminator,
    },
    changed,
  };
}

function optimizeModule(mod, options = {}) {
  validateModule(mod);
  const maxRounds = options.maxRounds === undefined ? 8 : options.maxRounds;
  const working = cloneModule(mod);
  const stats = {
    rounds: 0,
    constantsFolded: 0,
    branchesEliminated: 0,
    copiesPropagated: 0,
    deadPureEliminated: 0,
    chargesCoalesced: 0,
  };

  for (let round = 0; round < maxRounds; round++) {
    let anyChanged = false;
    stats.rounds++;
    for (const fn of working.functions) {
      const res = optimizeBlockPass(fn.body, new Map(), new Map(), stats);
      fn.body = res.block;
      if (res.changed) anyChanged = true;
    }
    if (!anyChanged) break;
  }

  validateModule(working);
  return { module: working, stats };
}

// Verify exact behavioral equivalence between an original and transformed module
// at the default fuel budget plus tight boundary fuel points around fuelUsed.
function verifyEquivalence(beforeMod, afterMod, options = {}) {
  validateModule(beforeMod);
  validateModule(afterMod);

  const beforeEntry = beforeMod.functions[beforeMod.entry];
  const afterEntry = afterMod.functions[afterMod.entry];
  if (beforeEntry.returnType !== afterEntry.returnType) {
    return {
      equivalent: false,
      reason: 'Entry return type changed: ' + beforeEntry.returnType + ' vs ' + afterEntry.returnType,
    };
  }

  const baseFuel = options.fuel === undefined ? MAX_FUEL : options.fuel;
  const baseBefore = evaluateModule(beforeMod, { fuel: baseFuel });
  const baseAfter = evaluateModule(afterMod, { fuel: baseFuel });

  const sameOutcome = (a, b) =>
    a.ok === b.ok &&
    a.value === b.value &&
    a.fault === b.fault &&
    a.fuelRemaining === b.fuelRemaining;

  if (!sameOutcome(baseBefore, baseAfter)) {
    return {
      equivalent: false,
      fuel: baseFuel,
      before: baseBefore,
      after: baseAfter,
      reason: 'Outcome mismatch at fuel ' + baseFuel,
    };
  }

  const probeFuels = new Set(options.probeFuels || [0, 1]);
  if (baseBefore.fuelUsed > 0) {
    probeFuels.add(baseBefore.fuelUsed - 1);
    probeFuels.add(baseBefore.fuelUsed);
  }
  if (baseBefore.fuelUsed < baseFuel) {
    probeFuels.add(baseBefore.fuelUsed + 1);
  }

  for (const probe of probeFuels) {
    if (!Number.isInteger(probe) || probe < 0) continue;
    const b = evaluateModule(beforeMod, { fuel: probe });
    const a = evaluateModule(afterMod, { fuel: probe });
    if (!sameOutcome(b, a)) {
      return {
        equivalent: false,
        fuel: probe,
        before: b,
        after: a,
        reason: 'Outcome mismatch at boundary fuel ' + probe,
      };
    }
  }

  return {
    equivalent: true,
    checkedFuels: [...probeFuels].sort((x, y) => x - y),
    outcome: baseBefore,
  };
}

module.exports = {
  optimizeModule,
  verifyEquivalence,
};
