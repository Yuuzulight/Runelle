'use strict';

const {
  INT32_MIN,
  INT32_MAX,
  countIRNodes,
  exprKey,
  mayTrap,
  cloneNode,
  cloneIR,
} = require('./ir');

function stripFuel(node) {
  if (!node || node.fuelCost === undefined) return node;
  const copy = { ...node };
  delete copy.fuelCost;
  return copy;
}

function addFuel(node, extra) {
  if (!extra) return node;
  return { ...node, fuelCost: (node.fuelCost ?? 1) + extra };
}

function fuelExprKey(node) {
  const fc = node.fuelCost !== undefined ? '@' + node.fuelCost : '';
  switch (node.kind) {
    case 'const': return 'C:' + node.type + ':' + node.value + fc;
    case 'param': return 'P:' + node.type + ':' + node.index + fc;
    case 'var': return 'V:' + node.type + ':' + node.name + fc;
    case 'trap': return 'T:' + node.type + ':' + node.code + fc;
    case 'let': return 'L' + fc + '(' + node.name + '=' + fuelExprKey(node.value) + ';' + fuelExprKey(node.body) + ')';
    default: {
      const meta = [];
      if (node.fnId !== undefined) meta.push('f=' + node.fnId);
      if (node.tag !== undefined) meta.push('t=' + node.tag);
      if (node.index !== undefined) meta.push('i=' + node.index);
      if (node.capacity !== undefined) meta.push('c=' + node.capacity);
      if (node.parts !== undefined) meta.push('p=' + JSON.stringify(node.parts));
      const argStr = (node.args ?? []).map(fuelExprKey).join(',');
      return node.kind + fc + '[' + node.type + (meta.length ? ';' + meta.join(';') : '') + '](' + argStr + ')';
    }
  }
}

function substituteVar(node, name, replacement) {
  if (node.kind === 'var') {
    if (node.name !== name) return node;
    const rep = cloneNode(replacement);
    if (node.fuelCost !== undefined) rep.fuelCost = node.fuelCost;
    return rep;
  }
  if (node.kind === 'let') {
    const value = substituteVar(node.value, name, replacement);
    const body = node.name === name ? node.body : substituteVar(node.body, name, replacement);
    return { ...node, value, body };
  }
  if (!node.args) return node;
  return { ...node, args: node.args.map(a => substituteVar(a, name, replacement)) };
}

function countVarRefs(node, name) {
  if (node.kind === 'var') return node.name === name ? 1 : 0;
  if (node.kind === 'let') {
    const inVal = countVarRefs(node.value, name);
    const inBody = node.name === name ? 0 : countVarRefs(node.body, name);
    return inVal + inBody;
  }
  let count = 0;
  if (node.args) {
    for (const a of node.args) count += countVarRefs(a, name);
  }
  return count;
}

function foldExpr(node, functions, stats) {
  if (node.kind === 'const' || node.kind === 'param' || node.kind === 'var' || node.kind === 'trap') {
    return node;
  }
  const ownCost = node.fuelCost ?? 1;
  if (node.kind === 'let') {
    const value = foldExpr(node.value, functions, stats);
    if (value.kind === 'trap') {
      stats.folded++;
      return { kind: 'trap', type: node.type, code: value.code, fuelCost: ownCost + (value.fuelCost ?? 1) };
    }
    if (value.kind === 'const') {
      stats.folded++;
      const cleanVal = stripFuel(value);
      const foldedBody = foldExpr(substituteVar(node.body, node.name, cleanVal), functions, stats);
      return addFuel(foldedBody, ownCost + (value.fuelCost ?? 1));
    }
    const body = foldExpr(node.body, functions, stats);
    return { ...node, value, body };
  }

  const args = (node.args ?? []).map(a => foldExpr(a, functions, stats));
  const rebuilt = { ...node, args };

  // Strict left-to-right trap propagation for eager operators (preserving fuel).
  const eager = [
    'add', 'sub', 'mul', 'div', 'lt', 'eq', 'not',
    'construct', 'field', 'size', 'length', 'at', 'byte', 'push', 'call',
  ];
  if (eager.includes(rebuilt.kind)) {
    for (let i = 0; i < args.length; i++) {
      if (args[i].kind === 'trap') {
        const prefix = args.slice(0, i);
        const prefixPure = prefix.every(prev => !mayTrap(prev, functions));
        if (prefixPure) {
          let prefixCost = 0;
          let staticOk = true;
          for (const prev of prefix) {
            const c = staticEvalCost(prev);
            if (c === null) { staticOk = false; break; }
            prefixCost += c;
          }
          if (staticOk) {
            stats.folded++;
            return {
              kind: 'trap',
              type: rebuilt.type,
              code: args[i].code,
              fuelCost: ownCost + prefixCost + (args[i].fuelCost ?? 1),
            };
          }
        }
        break;
      }
    }
  }

  if (rebuilt.kind === 'if' && args[0].kind === 'trap') {
    stats.folded++;
    return { kind: 'trap', type: rebuilt.type, code: args[0].code, fuelCost: ownCost + (args[0].fuelCost ?? 1) };
  }
  if (rebuilt.kind === 'match' && args[0].kind === 'trap') {
    stats.folded++;
    return { kind: 'trap', type: rebuilt.type, code: args[0].code, fuelCost: ownCost + (args[0].fuelCost ?? 1) };
  }

  if (rebuilt.kind === 'not') {
    const [a] = args;
    if (a.kind === 'const') {
      stats.folded++;
      return { kind: 'const', type: 'Bool', value: 1 - a.value, fuelCost: ownCost + (a.fuelCost ?? 1) };
    }
    if (a.kind === 'not') {
      stats.folded++;
      return addFuel(a.args[0], ownCost + (a.fuelCost ?? 1));
    }
    return rebuilt;
  }

  if (rebuilt.kind === 'lt' || rebuilt.kind === 'eq') {
    const [a, b] = args;
    if (a.kind === 'const' && b.kind === 'const') {
      stats.folded++;
      const res = rebuilt.kind === 'lt' ? Number(a.value < b.value) : Number(a.value === b.value);
      return { kind: 'const', type: 'Bool', value: res, fuelCost: ownCost + (a.fuelCost ?? 1) + (b.fuelCost ?? 1) };
    }
    return rebuilt;
  }

  if (['add', 'sub', 'mul', 'div'].includes(rebuilt.kind)) {
    const [a, b] = args;
    if (a.kind === 'const' && b.kind === 'const') {
      stats.folded++;
      const totalFuel = ownCost + (a.fuelCost ?? 1) + (b.fuelCost ?? 1);
      if (rebuilt.kind === 'div' && b.value === 0) {
        return { kind: 'trap', type: 'Int', code: 'Division', fuelCost: totalFuel };
      }
      let res;
      if (rebuilt.kind === 'add') res = a.value + b.value;
      else if (rebuilt.kind === 'sub') res = a.value - b.value;
      else if (rebuilt.kind === 'mul') res = a.value * b.value;
      else res = Math.trunc(a.value / b.value);
      if (res < INT32_MIN || res > INT32_MAX) {
        return { kind: 'trap', type: 'Int', code: 'Overflow', fuelCost: totalFuel };
      }
      return { kind: 'const', type: 'Int', value: res | 0, fuelCost: totalFuel };
    }
    // Trap- and fuel-preserving algebraic identities.
    if (rebuilt.kind === 'add') {
      if (b.kind === 'const' && b.value === 0 && !mayTrap(a, functions)) {
        stats.folded++;
        return addFuel(a, ownCost + (b.fuelCost ?? 1));
      }
      if (a.kind === 'const' && a.value === 0) {
        stats.folded++;
        return addFuel(b, ownCost + (a.fuelCost ?? 1));
      }
    }
    if (rebuilt.kind === 'sub') {
      if (b.kind === 'const' && b.value === 0 && !mayTrap(a, functions)) {
        stats.folded++;
        return addFuel(a, ownCost + (b.fuelCost ?? 1));
      }
    }
    if (rebuilt.kind === 'mul') {
      if (b.kind === 'const' && b.value === 1 && !mayTrap(a, functions)) {
        stats.folded++;
        return addFuel(a, ownCost + (b.fuelCost ?? 1));
      }
      if (a.kind === 'const' && a.value === 1) {
        stats.folded++;
        return addFuel(b, ownCost + (a.fuelCost ?? 1));
      }
      if (b.kind === 'const' && b.value === 0 && !mayTrap(a, functions)) {
        const aCost = staticEvalCost(a);
        if (aCost !== null) {
          stats.folded++;
          return { kind: 'const', type: 'Int', value: 0, fuelCost: ownCost + aCost + (b.fuelCost ?? 1) };
        }
      }
      if (a.kind === 'const' && a.value === 0 && !mayTrap(b, functions)) {
        const bCost = staticEvalCost(b);
        if (bCost !== null) {
          stats.folded++;
          return { kind: 'const', type: 'Int', value: 0, fuelCost: ownCost + (a.fuelCost ?? 1) + bCost };
        }
      }
    }
    if (rebuilt.kind === 'div') {
      if (b.kind === 'const' && b.value === 1 && !mayTrap(a, functions)) {
        stats.folded++;
        return addFuel(a, ownCost + (b.fuelCost ?? 1));
      }
      if (b.kind === 'const' && b.value === 0 && !mayTrap(a, functions)) {
        const aCost = staticEvalCost(a);
        if (aCost !== null) {
          stats.folded++;
          return { kind: 'trap', type: 'Int', code: 'Division', fuelCost: ownCost + aCost + (b.fuelCost ?? 1) };
        }
      }
    }
    return rebuilt;
  }

  if (rebuilt.kind === 'field' && args[0].kind === 'construct') {
    const fields = args[0].args;
    const othersPure = fields.every((f, idx) => idx === rebuilt.index || !mayTrap(f, functions));
    const trailingSafe = rebuilt.index === fields.length - 1 || !mayTrap(fields[rebuilt.index], functions);
    if (othersPure && trailingSafe) {
      let extra = ownCost + (args[0].fuelCost ?? 1);
      let staticOk = true;
      for (let i = 0; i < fields.length; i++) {
        if (i === rebuilt.index) continue;
        const c = staticEvalCost(fields[i]);
        if (c === null) { staticOk = false; break; }
        extra += c;
      }
      if (staticOk) {
        stats.folded++;
        return addFuel(fields[rebuilt.index], extra);
      }
    }
  }

  return rebuilt;
}

function foldConstants(ir) {
  const next = cloneIR(ir);
  const stats = { folded: 0 };
  for (const fn of next.functions.values()) {
    fn.body = foldExpr(fn.body, next.functions, stats);
  }
  next.root = foldExpr(next.root, next.functions, stats);
  return { ir: next, stats };
}

function dceExpr(node, functions, stats) {
  if (node.kind === 'const' || node.kind === 'param' || node.kind === 'var' || node.kind === 'trap') {
    return node;
  }
  const ownCost = node.fuelCost ?? 1;
  if (node.kind === 'let') {
    const value = dceExpr(node.value, functions, stats);
    const body = dceExpr(node.body, functions, stats);
    const refs = countVarRefs(body, node.name);
    if (refs === 0 && !mayTrap(value, functions)) {
      const valCost = staticEvalCost(value);
      if (valCost !== null) {
        stats.eliminatedBindings++;
        return addFuel(body, ownCost + valCost);
      }
    }
    if (refs === 1 && ['const', 'param', 'var'].includes(value.kind)) {
      stats.eliminatedBindings++;
      const cleanVal = stripFuel(value);
      return addFuel(substituteVar(body, node.name, cleanVal), ownCost + (value.fuelCost ?? 1));
    }
    return { ...node, value, body };
  }

  const args = (node.args ?? []).map(a => dceExpr(a, functions, stats));
  const rebuilt = { ...node, args };

  if (rebuilt.kind === 'if') {
    const [cond, yes, no] = args;
    if (cond.kind === 'const') {
      stats.eliminatedBranches++;
      return addFuel(cond.value ? yes : no, ownCost + (cond.fuelCost ?? 1));
    }
    if (fuelExprKey(yes) === fuelExprKey(no) && !mayTrap(cond, functions)) {
      const condCost = staticEvalCost(cond);
      if (condCost !== null) {
        stats.eliminatedBranches++;
        return addFuel(yes, ownCost + condCost);
      }
    }
    return rebuilt;
  }

  if (rebuilt.kind === 'match') {
    const [subject, ...arms] = args;
    if (subject.kind === 'construct' && subject.args.length === 0) {
      stats.eliminatedBranches++;
      return addFuel(arms[subject.tag], ownCost + (subject.fuelCost ?? 1));
    }
    return rebuilt;
  }

  if (rebuilt.kind === 'repeat') {
    const [count, seed] = args;
    if (count.kind === 'const' && count.value === 0) {
      stats.eliminatedLoops++;
      return addFuel(seed, ownCost + (count.fuelCost ?? 1));
    }
    return rebuilt;
  }

  return rebuilt;
}

function collectReachableFns(node, functions, reachable) {
  if (!node) return;
  if (node.kind === 'let') {
    collectReachableFns(node.value, functions, reachable);
    collectReachableFns(node.body, functions, reachable);
    return;
  }
  if (node.fnId !== undefined && !reachable.has(node.fnId)) {
    reachable.add(node.fnId);
    const fn = functions.get(node.fnId);
    if (fn) collectReachableFns(fn.body, functions, reachable);
  }
  if (node.args) {
    for (const arg of node.args) collectReachableFns(arg, functions, reachable);
  }
}

function eliminateDeadCode(ir) {
  const next = cloneIR(ir);
  const stats = {
    eliminatedBranches: 0,
    eliminatedBindings: 0,
    eliminatedLoops: 0,
    eliminatedFunctions: 0,
  };
  for (const fn of next.functions.values()) {
    fn.body = dceExpr(fn.body, next.functions, stats);
  }
  next.root = dceExpr(next.root, next.functions, stats);

  const reachable = new Set();
  collectReachableFns(next.root, next.functions, reachable);
  for (const id of [...next.functions.keys()]) {
    if (!reachable.has(id)) {
      next.functions.delete(id);
      stats.eliminatedFunctions++;
    }
  }
  return { ir: next, stats };
}

const CSE_ELIGIBLE = new Set([
  'add', 'sub', 'mul', 'div', 'lt', 'eq', 'not',
  'construct', 'field',
]);

// Returns true if `node` (or any transitively invoked function) performs
// storage/text allocations or dynamic loops that affect resource traps.
function hasResourceEffect(node, functions, seen = new Set()) {
  if (!node) return false;
  switch (node.kind) {
    case 'push':
    case 'map':
    case 'filter':
    case 'string':
    case 'repeat':
    case 'fold':
    case 'any':
    case 'all':
      return true;
    case 'let':
      return hasResourceEffect(node.value, functions, seen) ||
        hasResourceEffect(node.body, functions, seen);
    case 'call': {
      if ((node.args ?? []).some(a => hasResourceEffect(a, functions, seen))) return true;
      if (!functions || !functions.has(node.fnId) || seen.has(node.fnId)) return true;
      seen.add(node.fnId);
      const res = hasResourceEffect(functions.get(node.fnId).body, functions, seen);
      seen.delete(node.fnId);
      return res;
    }
    default:
      return (node.args ?? []).some(a => hasResourceEffect(a, functions, seen));
  }
}

// Exact straight-line fuel/step cost, or null if evaluation cost is dynamic/allocating/reads bytes.
function staticEvalCost(node) {
  if (!node) return null;
  switch (node.kind) {
    case 'const':
    case 'param':
    case 'var':
      return node.fuelCost ?? 1;
    case 'add':
    case 'sub':
    case 'mul':
    case 'div':
    case 'lt':
    case 'eq':
    case 'not':
    case 'construct':
    case 'field': {
      let total = node.fuelCost ?? 1;
      for (const a of node.args ?? []) {
        const sub = staticEvalCost(a);
        if (sub === null) return null;
        total += sub;
      }
      return total;
    }
    default:
      return null;
  }
}

function collectAllVarNames(ir) {
  const names = new Set();
  function walk(n) {
    if (!n) return;
    if (n.kind === 'var') names.add(n.name);
    if (n.kind === 'let') {
      names.add(n.name);
      walk(n.value);
      walk(n.body);
      return;
    }
    if (n.args) {
      for (const a of n.args) walk(a);
    }
  }
  for (const fn of ir.functions.values()) walk(fn.body);
  walk(ir.root);
  return names;
}

// Verify the very first left-to-right occurrence of `targetKey` inside `node`
// is in an unconditional position (never inside a conditional or match arm).
function isFirstOccurrenceUnconditional(node, targetKey) {
  let result = null;
  function walk(n, inConditional, blockedVars) {
    if (result !== null || !n) return;
    if (n.kind === 'let') {
      walk(n.value, inConditional, blockedVars);
      if (result !== null) return;
      const nextBlocked = new Set(blockedVars);
      nextBlocked.add(n.name);
      walk(n.body, inConditional, nextBlocked);
      return;
    }
    const fvs = freeVars(n);
    let shadowed = false;
    for (const v of fvs) if (blockedVars.has(v)) { shadowed = true; break; }
    if (!shadowed && exprKey(n) === targetKey) {
      result = inConditional ? 'conditional' : 'unconditional';
      return;
    }
    if (n.kind === 'if') {
      walk(n.args[0], inConditional, blockedVars);
      walk(n.args[1], true, blockedVars);
      walk(n.args[2], true, blockedVars);
      return;
    }
    if (n.kind === 'match') {
      walk(n.args[0], inConditional, blockedVars);
      return;
    }
    if (n.args) {
      for (const a of n.args) {
        walk(a, inConditional, blockedVars);
        if (result !== null) return;
      }
    }
  }
  walk(node, false, new Set());
  return result === 'unconditional';
}

// Move fuelCost from unconditional spine/prefix nodes visited before the first
// unconditional occurrence of `targetKey` into the hoisted `let`, preserving
// exact Limit vs trap ordering at every fuel budget.
function shiftPrefixFuel(node, targetKey) {
  let shifted = 0;
  let reached = false;
  function walk(n, blockedVars) {
    if (reached || !n) return n;
    if (n.kind === 'let') {
      const own = n.fuelCost ?? 1;
      shifted += own;
      const val = walk(n.value, blockedVars);
      if (reached) return { ...n, fuelCost: 0, value: val };
      const nextBlocked = new Set(blockedVars);
      nextBlocked.add(n.name);
      const body = walk(n.body, nextBlocked);
      return { ...n, fuelCost: 0, value: val, body };
    }
    const fvs = freeVars(n);
    let shadowed = false;
    for (const v of fvs) if (blockedVars.has(v)) { shadowed = true; break; }
    if (!shadowed && exprKey(n) === targetKey) {
      reached = true;
      return n;
    }
    const own = n.fuelCost ?? 1;
    shifted += own;
    if (n.kind === 'if' || n.kind === 'match') {
      const cond = walk(n.args[0], blockedVars);
      return { ...n, fuelCost: 0, args: [cond, ...n.args.slice(1)] };
    }
    if (!n.args) return { ...n, fuelCost: 0 };
    const nextArgs = [];
    for (const a of n.args) {
      if (reached) nextArgs.push(a);
      else nextArgs.push(walk(a, blockedVars));
    }
    return { ...n, fuelCost: 0, args: nextArgs };
  }
  const rewritten = walk(node, new Set());
  return { node: rewritten, prefixFuel: shifted };
}

// Minimum number of times `targetKey` executes across every control-flow path of `node`.
function minPathOccurrences(node, targetKey, blockedVars = new Set()) {
  if (!node) return 0;
  if (node.kind === 'let') {
    const inVal = minPathOccurrences(node.value, targetKey, blockedVars);
    const nextBlocked = new Set(blockedVars);
    nextBlocked.add(node.name);
    return inVal + minPathOccurrences(node.body, targetKey, nextBlocked);
  }
  if (node.kind === 'if') {
    return minPathOccurrences(node.args[0], targetKey, blockedVars) +
      Math.min(
        minPathOccurrences(node.args[1], targetKey, blockedVars),
        minPathOccurrences(node.args[2], targetKey, blockedVars),
      );
  }
  if (node.kind === 'match') {
    return minPathOccurrences(node.args[0], targetKey, blockedVars);
  }
  const fvs = freeVars(node);
  for (const v of fvs) if (blockedVars.has(v)) return 0;
  if (exprKey(node) === targetKey) return 1;
  let sum = 0;
  if (node.args) {
    for (const a of node.args) sum += minPathOccurrences(a, targetKey, blockedVars);
  }
  return sum;
}

function freeVars(node, out = new Set()) {
  if (!node) return out;
  if (node.kind === 'var') { out.add(node.name); return out; }
  if (node.kind === 'let') {
    freeVars(node.value, out);
    const inner = freeVars(node.body, new Set());
    inner.delete(node.name);
    for (const v of inner) out.add(v);
    return out;
  }
  if (node.args) {
    for (const a of node.args) freeVars(a, out);
  }
  return out;
}

function containsParam(node) {
  if (!node) return false;
  if (node.kind === 'param') return true;
  if (node.kind === 'let') return containsParam(node.value) || containsParam(node.body);
  return (node.args ?? []).some(containsParam);
}

// Collect subexpressions that are unconditionally evaluated when `node` runs,
// in exact left-to-right execution order (do not descend into conditional arms or match arms).
function collectMustEval(node, out = [], blockedVars = new Set()) {
  if (!node) return out;
  if (node.kind === 'let') {
    collectMustEval(node.value, out, blockedVars);
    const nextBlocked = new Set(blockedVars);
    nextBlocked.add(node.name);
    collectMustEval(node.body, out, nextBlocked);
    return out;
  }
  if (node.kind === 'if' || node.kind === 'match') {
    collectMustEval(node.args[0], out, blockedVars);
    return out;
  }
  if (node.args) {
    for (const a of node.args) collectMustEval(a, out, blockedVars);
  }
  if (CSE_ELIGIBLE.has(node.kind)) {
    const fvs = freeVars(node);
    let shadowed = false;
    for (const v of fvs) if (blockedVars.has(v)) { shadowed = true; break; }
    if (!shadowed) out.push(node);
  }
  return out;
}

function countOccurrences(node, targetKey, blockedVars = new Set()) {
  if (!node) return 0;
  if (node.kind === 'let') {
    const inVal = countOccurrences(node.value, targetKey, blockedVars);
    const nextBlocked = new Set(blockedVars);
    nextBlocked.add(node.name);
    return inVal + countOccurrences(node.body, targetKey, nextBlocked);
  }
  if (node.kind === 'match') {
    // Do not cross match arm boundaries for expressions with params (payload shifts env).
    return countOccurrences(node.args[0], targetKey, blockedVars);
  }
  const fvs = freeVars(node);
  let shadowed = false;
  for (const v of fvs) if (blockedVars.has(v)) { shadowed = true; break; }
  if (!shadowed && exprKey(node) === targetKey) {
    return 1;
  }
  let count = 0;
  if (node.args) {
    for (const a of node.args) count += countOccurrences(a, targetKey, blockedVars);
  }
  return count;
}

function replaceExprByKey(node, targetKey, varNode, blockedVars = new Set(), state = { count: 0, dupFuelCost: 1 }) {
  if (!node) return node;
  if (node.kind === 'let') {
    const value = replaceExprByKey(node.value, targetKey, varNode, blockedVars, state);
    const nextBlocked = new Set(blockedVars);
    nextBlocked.add(node.name);
    const body = replaceExprByKey(node.body, targetKey, varNode, nextBlocked, state);
    return { ...node, value, body };
  }
  if (node.kind === 'match') {
    return {
      ...node,
      args: [replaceExprByKey(node.args[0], targetKey, varNode, blockedVars, state), ...node.args.slice(1)],
    };
  }
  const fvs = freeVars(node);
  let shadowed = false;
  for (const v of fvs) if (blockedVars.has(v)) { shadowed = true; break; }
  if (!shadowed && exprKey(node) === targetKey) {
    const isFirst = state.count++ === 0;
    const replacement = cloneNode(varNode);
    replacement.fuelCost = isFirst ? 0 : state.dupFuelCost;
    return replacement;
  }
  if (!node.args) return node;
  return {
    ...node,
    args: node.args.map(a => replaceExprByKey(a, targetKey, varNode, blockedVars, state)),
  };
}

function hasCustomFuel(node) {
  if (!node) return false;
  if (node.fuelCost !== undefined) return true;
  if (node.kind === 'let') return hasCustomFuel(node.value) || hasCustomFuel(node.body);
  return (node.args ?? []).some(hasCustomFuel);
}

// Check if `targetKey` can be hoisted to the front of `node` without changing trap or fuel order.
function canHoistSafely(node, targetNode, targetKey, functions) {
  if (!isFirstOccurrenceUnconditional(node, targetKey)) return false;
  if (hasCustomFuel(targetNode)) return false;
  // Walk strictly left-to-right to the first occurrence of targetKey:
  // EVERY preceding sibling/binding must have deterministic straight-line cost
  // AND must not be able to trap (otherwise hoisting runs target's fuel before
  // the preceding sibling's trap, turning e.g. Division into Limit).
  let found = false;
  function check(n, blockedVars) {
    if (found) return true;
    if (n.kind === 'let') {
      if (!check(n.value, blockedVars)) return false;
      if (found) return true;
      if (staticEvalCost(n.value) === null || mayTrap(n.value, functions)) return false;
      const nextBlocked = new Set(blockedVars);
      nextBlocked.add(n.name);
      return check(n.body, nextBlocked);
    }
    const fvs = freeVars(n);
    let shadowed = false;
    for (const v of fvs) if (blockedVars.has(v)) { shadowed = true; break; }
    if (!shadowed && exprKey(n) === targetKey) { found = true; return true; }
    if (n.kind === 'if' || n.kind === 'match') {
      return check(n.args[0], blockedVars);
    }
    if (n.args) {
      for (const a of n.args) {
        if (!check(a, blockedVars)) return false;
        if (found) return true;
        if (staticEvalCost(a) === null || mayTrap(a, functions)) return false;
      }
    }
    return !mayTrap(n, functions);
  }
  return check(node, new Set()) && found;
}

function allOccurrencesHaveCleanFuel(node, targetKey, blockedVars = new Set()) {
  if (!node) return true;
  if (node.kind === 'let') {
    if (!allOccurrencesHaveCleanFuel(node.value, targetKey, blockedVars)) return false;
    const nextBlocked = new Set(blockedVars);
    nextBlocked.add(node.name);
    return allOccurrencesHaveCleanFuel(node.body, targetKey, nextBlocked);
  }
  if (node.kind === 'match') {
    return allOccurrencesHaveCleanFuel(node.args[0], targetKey, blockedVars);
  }
  const fvs = freeVars(node);
  let shadowed = false;
  for (const v of fvs) if (blockedVars.has(v)) { shadowed = true; break; }
  if (!shadowed && exprKey(node) === targetKey) {
    return !hasCustomFuel(node);
  }
  return (node.args ?? []).every(a => allOccurrencesHaveCleanFuel(a, targetKey, blockedVars));
}

function cseExpr(node, functions, available, nextTemp, stats) {
  if (node.kind === 'const' || node.kind === 'param' || node.kind === 'var' || node.kind === 'trap') {
    return node;
  }

  // First check if the entire expression is already available in scope.
  const fullKey = exprKey(node);
  if (CSE_ELIGIBLE.has(node.kind) && available.has(fullKey) && !hasResourceEffect(node, functions)) {
    const entry = available.get(fullKey);
    const origCost = staticEvalCost(node);
    if (origCost !== null) {
      stats.cseEliminations++;
      const reused = cloneNode(entry.varNode);
      if (origCost !== 1) reused.fuelCost = origCost;
      return reused;
    }
  }

  if (node.kind === 'let') {
    const value = cseExpr(node.value, functions, available, nextTemp, stats);
    const innerAvail = new Map();
    for (const [k, entry] of available.entries()) {
      // Drop any entry whose bound variable or free-variable dependencies are shadowed.
      if (entry.varNode.name !== node.name && !entry.deps.has(node.name)) {
        innerAvail.set(k, entry);
      }
    }
    const valDeps = freeVars(value);
    // Never bind `exprKey(value) -> var(node.name)` when `value` itself references
    // the shadowed outer binding `node.name`, or when `value` has resource/dynamic effects.
    if (CSE_ELIGIBLE.has(value.kind) &&
        !valDeps.has(node.name) &&
        !hasResourceEffect(value, functions) &&
        staticEvalCost(value) !== null) {
      innerAvail.set(exprKey(value), {
        varNode: { kind: 'var', type: value.type, name: node.name },
        deps: valDeps,
      });
    }
    const body = cseExpr(node.body, functions, innerAvail, nextTemp, stats);
    return { ...node, value, body };
  }

  // Look for unconditionally evaluated subexpressions repeated within `node`.
  // Prefer largest/outermost eligible subexpressions first so inner CSE never
  // interferes with or inflates fuel of larger repeated subtrees.
  const mustEval = collectMustEval(node)
    .map((cand, idx) => ({ cand, idx, cost: staticEvalCost(cand) }))
    .filter(item => item.cost !== null)
    .sort((a, b) => (b.cost - a.cost) || (a.idx - b.idx));

  for (const { cand, cost: candCost } of mustEval) {
    const key = exprKey(cand);
    if (key === fullKey) continue;
    if (available.has(key)) continue;
    if (hasResourceEffect(cand, functions)) continue;
    if (!allOccurrencesHaveCleanFuel(node, key)) continue;
    const total = countOccurrences(node, key);
    if (total < 2) continue;
    const minPath = minPathOccurrences(node, key);
    // Require hoisted let + references to consume <= unoptimized steps on every path.
    if (minPath < 2 || (1 + candCost + minPath) > (minPath * candCost)) continue;
    if (canHoistSafely(node, cand, key, functions)) {
      const tempName = nextTemp();
      const varNode = { kind: 'var', type: cand.type, name: tempName };
      const { node: shiftedNode, prefixFuel } = shiftPrefixFuel(node, key);
      const replaced = replaceExprByKey(shiftedNode, key, varNode, new Set(), { count: 0, dupFuelCost: candCost });
      stats.cseEliminations += total - 1;
      const innerAvail = new Map(available);
      innerAvail.set(key, { varNode, deps: freeVars(cand) });
      const optVal = cseExpr(cand, functions, available, nextTemp, stats);
      const optBody = cseExpr(replaced, functions, innerAvail, nextTemp, stats);
      return { kind: 'let', type: optBody.type, name: tempName, value: optVal, body: optBody, fuelCost: prefixFuel };
    }
  }

  // Otherwise recurse into children.
  if (node.kind === 'match') {
    const subject = cseExpr(node.args[0], functions, available, nextTemp, stats);
    // Payload shifts param indices inside arms; only propagate param-free available entries.
    const armAvail = new Map();
    for (const [k, entry] of available.entries()) {
      if (!k.includes('P:')) armAvail.set(k, entry);
    }
    const arms = node.args.slice(1).map(arm => cseExpr(arm, functions, armAvail, nextTemp, stats));
    return { ...node, args: [subject, ...arms] };
  }

  if (!node.args) return node;
  return {
    ...node,
    args: node.args.map(a => cseExpr(a, functions, available, nextTemp, stats)),
  };
}

function eliminateCommonSubexpressions(ir) {
  const next = cloneIR(ir);
  const stats = { cseEliminations: 0 };
  const usedNames = collectAllVarNames(next);
  let tempId = 0;
  const nextTemp = () => {
    let name;
    do {
      name = '__cse_' + (tempId++);
    } while (usedNames.has(name));
    usedNames.add(name);
    return name;
  };

  for (const fn of next.functions.values()) {
    fn.body = cseExpr(fn.body, next.functions, new Map(), nextTemp, stats);
  }
  next.root = cseExpr(next.root, next.functions, new Map(), nextTemp, stats);
  return { ir: next, stats };
}

function irFingerprint(ir) {
  const fnParts = [...ir.functions.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, fn]) => id + ':' + fuelExprKey(fn.body));
  return fuelExprKey(ir.root) + '|' + fnParts.join('|');
}

function optimize(ir, { maxIterations = 8, passes = ['fold', 'dce', 'cse'] } = {}) {
  const nodesBefore = countIRNodes(ir);
  let current = cloneIR(ir);
  const totals = {
    iterations: 0,
    folded: 0,
    eliminatedBranches: 0,
    eliminatedBindings: 0,
    eliminatedLoops: 0,
    eliminatedFunctions: 0,
    cseEliminations: 0,
    nodesBefore,
    nodesAfter: nodesBefore,
  };

  for (let i = 0; i < maxIterations; i++) {
    const beforeKey = irFingerprint(current);
    totals.iterations++;
    if (passes.includes('fold')) {
      const r = foldConstants(current);
      current = r.ir;
      totals.folded += r.stats.folded;
    }
    if (passes.includes('dce')) {
      const r = eliminateDeadCode(current);
      current = r.ir;
      totals.eliminatedBranches += r.stats.eliminatedBranches;
      totals.eliminatedBindings += r.stats.eliminatedBindings;
      totals.eliminatedLoops += r.stats.eliminatedLoops;
      totals.eliminatedFunctions += r.stats.eliminatedFunctions;
    }
    if (passes.includes('cse')) {
      const r = eliminateCommonSubexpressions(current);
      current = r.ir;
      totals.cseEliminations += r.stats.cseEliminations;
    }
    if (irFingerprint(current) === beforeKey) break;
  }

  totals.nodesAfter = countIRNodes(current);
  return { ir: current, stats: totals };
}

module.exports = {
  foldConstants,
  eliminateDeadCode,
  eliminateCommonSubexpressions,
  optimize,
  containsParam,
};
