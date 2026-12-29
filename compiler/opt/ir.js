'use strict';

const { Fault } = require('../../runelle/check');
const { parse } = require('../../runelle/pure');
const strings = require('../../runelle/strings');

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const COLLECTION_SLOTS = 4096;

function checkedI32(value) {
  if (value < INT32_MIN || value > INT32_MAX) throw new Fault('Overflow');
  return value | 0;
}

function lowerFromPure(sourceOrProgram, sources = []) {
  const program = typeof sourceOrProgram === 'string'
    ? parse(sourceOrProgram, sources)
    : sourceOrProgram;
  if (program.numericV1) throw new Fault('UnsupportedNumericV1');

  const fnIds = new Map();
  const fnNames = new Map();
  if (program.functions) {
    for (const [name, fn] of program.functions.entries()) {
      if (!fn.generic) fnNames.set(fn, name);
    }
  }
  const functions = new Map();
  let nextFnId = 0;

  function lowerFn(fn) {
    if (fnIds.has(fn)) return fnIds.get(fn);
    const id = nextFnId++;
    fnIds.set(fn, id);
    const body = lowerNode(fn.body);
    functions.set(id, {
      id,
      name: fnNames.get(fn) ?? ('fn_' + id),
      types: [...fn.types],
      returnType: body.type,
      body,
    });
    return id;
  }

  function lowerNode(n) {
    if (n.kind === 'const') {
      return { kind: 'const', type: n.type, value: n.value };
    }
    if (n.kind === 'param') {
      return { kind: 'param', type: n.type, index: n.index };
    }
    const args = (n.args ?? []).map(lowerNode);
    const out = { kind: n.kind, type: n.type, args };
    if (n.fn) out.fnId = lowerFn(n.fn);
    if (n.tag !== undefined) out.tag = n.tag;
    if (n.index !== undefined) out.index = n.index;
    if (n.capacity !== undefined) out.capacity = n.capacity;
    if (n.parts !== undefined) out.parts = [...n.parts];
    if (n.bytes !== undefined) out.bytes = n.bytes;
    if (n.line !== undefined) out.line = n.line;
    return out;
  }

  // Lower declared functions in deterministic order first so unreachable functions
  // are visible to DCE, then lower root.
  if (program.functions) {
    for (const fn of program.functions.values()) {
      if (!fn.generic) lowerFn(fn);
    }
  }
  const root = lowerNode(program.root);
  return {
    functions,
    root,
    hasInput: Boolean(program.hasInput),
    hasStrings: Boolean(program.hasStrings),
  };
}

function evalIR(ir, { inputs = [], snapshot = undefined, maxFuel = 10000 } = {}) {
  if (!Number.isSafeInteger(maxFuel) || maxFuel < 0) {
    throw new Fault('Limit');
  }
  let fuel = maxFuel;
  let steps = 0;
  let slots = COLLECTION_SLOTS;
  let remainingText = strings.MAX_TEXT;

  function visit(n, env, locals) {
    const cost = n.fuelCost ?? 1;
    if (fuel < cost) throw new Fault('Limit');
    fuel -= cost;
    steps++;
    switch (n.kind) {
      case 'const':
        return n.value;
      case 'param':
        return env[n.index];
      case 'var':
        if (!locals.has(n.name)) throw new Fault('Unknown');
        return locals.get(n.name);
      case 'trap':
        throw new Fault(n.code);
      case 'let': {
        const bound = visit(n.value, env, locals);
        const nextLocals = new Map(locals);
        nextLocals.set(n.name, bound);
        return visit(n.body, env, nextLocals);
      }
      case 'if':
        return visit(n.args[0], env, locals)
          ? visit(n.args[1], env, locals)
          : visit(n.args[2], env, locals);
      case 'match': {
        const subject = visit(n.args[0], env, locals);
        return visit(n.args[1 + subject.tag], env.concat(subject.fields), locals);
      }
      default:
        break;
    }

    const args = n.args.map(arg => visit(arg, env, locals));
    const [a, b] = args;
    switch (n.kind) {
      case 'string': {
        let size = n.bytes;
        for (let i = 0; i < args.length; i++) size += strings.width(n.args[i].type, args[i]);
        if (size > remainingText) throw new Fault('StringLimit', n.line);
        if (size > fuel) throw new Fault('Limit', n.line);
        remainingText -= size;
        fuel -= size;
        return strings.render(n, args);
      }
      case 'empty': return [];
      case 'size': return a.length;
      case 'push': {
        if (a.length >= n.capacity) throw new Fault('Capacity');
        const cost = a.length + 1;
        if (cost > slots) throw new Fault('Storage');
        slots -= cost;
        return [...a, b];
      }
      case 'at':
        if (b < 0 || b >= a.length) throw new Fault('Bounds');
        return a[b];
      case 'map':
      case 'filter': {
        const fn = ir.functions.get(n.fnId);
        const kept = [];
        for (let i = 0; i < a.length; i++) {
          const item = visit(fn.body, [a[i], i], new Map());
          if (n.kind === 'filter' && !item) continue;
          if (!slots) throw new Fault('Storage');
          slots--;
          kept.push(n.kind === 'map' ? item : a[i]);
        }
        return kept;
      }
      case 'any':
      case 'all': {
        const fn = ir.functions.get(n.fnId);
        const decisive = n.kind === 'any' ? 1 : 0;
        for (let i = 0; i < a.length; i++) {
          if (visit(fn.body, [a[i], i], new Map()) === decisive) return decisive;
        }
        return 1 - decisive;
      }
      case 'fold': {
        const fn = ir.functions.get(n.fnId);
        let acc = b;
        for (let i = 0; i < a.length; i++) {
          acc = visit(fn.body, [acc, a[i], i], new Map());
        }
        return acc;
      }
      case 'input': return snapshot;
      case 'length': return a.length;
      case 'byte':
        if (b < 0 || b >= a.length) throw new Fault('Bounds');
        return a[b];
      case 'construct': return { tag: n.tag, fields: args };
      case 'field': return a.fields[n.index];
      case 'call': {
        const fn = ir.functions.get(n.fnId);
        return visit(fn.body, args, new Map());
      }
      case 'repeat': {
        if (a < 0 || a > 10000) throw new Fault('Limit');
        const fn = ir.functions.get(n.fnId);
        let acc = b;
        for (let i = 0; i < a; i++) {
          acc = visit(fn.body, [acc, i], new Map());
        }
        return acc;
      }
      case 'lt': return Number(a < b);
      case 'eq': return Number(a === b);
      case 'not': return 1 - a;
      case 'add': return checkedI32(a + b);
      case 'sub': return checkedI32(a - b);
      case 'mul': return checkedI32(a * b);
      case 'div':
        if (b === 0) throw new Fault('Division');
        return checkedI32(Math.trunc(a / b));
      default:
        throw new Fault('Engine');
    }
  }

  const raw = visit(ir.root, inputs, new Map());
  const value = ir.root.type === 'Bool' ? Boolean(raw) : raw;
  return {
    value,
    raw,
    steps,
    fuelUsed: maxFuel - fuel,
  };
}

function countExprNodes(node) {
  if (!node) return 0;
  if (node.kind === 'let') {
    return 1 + countExprNodes(node.value) + countExprNodes(node.body);
  }
  let total = 1;
  if (node.args) {
    for (const arg of node.args) total += countExprNodes(arg);
  }
  return total;
}

function countIRNodes(ir) {
  let total = countExprNodes(ir.root);
  for (const fn of ir.functions.values()) {
    total += countExprNodes(fn.body);
  }
  return total;
}

function exprKey(node) {
  switch (node.kind) {
    case 'const': return 'C:' + node.type + ':' + node.value;
    case 'param': return 'P:' + node.type + ':' + node.index;
    case 'var': return 'V:' + node.type + ':' + node.name;
    case 'trap': return 'T:' + node.type + ':' + node.code;
    case 'let': return 'L(' + node.name + '=' + exprKey(node.value) + ';' + exprKey(node.body) + ')';
    default: {
      const meta = [];
      if (node.fnId !== undefined) meta.push('f=' + node.fnId);
      if (node.tag !== undefined) meta.push('t=' + node.tag);
      if (node.index !== undefined) meta.push('i=' + node.index);
      if (node.capacity !== undefined) meta.push('c=' + node.capacity);
      if (node.parts !== undefined) meta.push('p=' + JSON.stringify(node.parts));
      const argStr = (node.args ?? []).map(exprKey).join(',');
      return node.kind + '[' + node.type + (meta.length ? ';' + meta.join(';') : '') + '](' + argStr + ')';
    }
  }
}

function mayTrap(node, functions, seen = new Set()) {
  if (!node) return false;
  switch (node.kind) {
    case 'const':
    case 'param':
    case 'var':
    case 'empty':
    case 'input':
      return false;
    case 'trap':
    case 'add':
    case 'sub':
    case 'mul':
    case 'div':
    case 'push':
    case 'at':
    case 'byte':
    case 'string':
    case 'repeat':
    case 'map':
    case 'filter':
    case 'any':
    case 'all':
    case 'fold':
      return true;
    case 'not':
    case 'lt':
    case 'eq':
    case 'construct':
    case 'field':
    case 'size':
    case 'length':
    case 'if':
    case 'match':
      return (node.args ?? []).some(arg => mayTrap(arg, functions, seen));
    case 'let':
      return mayTrap(node.value, functions, seen) || mayTrap(node.body, functions, seen);
    case 'call': {
      if ((node.args ?? []).some(arg => mayTrap(arg, functions, seen))) return true;
      if (!functions || !functions.has(node.fnId) || seen.has(node.fnId)) return true;
      seen.add(node.fnId);
      const res = mayTrap(functions.get(node.fnId).body, functions, seen);
      seen.delete(node.fnId);
      return res;
    }
    default:
      return true;
  }
}

function cloneNode(n) {
  if (!n) return n;
  if (n.kind === 'let') {
    return { ...n, value: cloneNode(n.value), body: cloneNode(n.body) };
  }
  const copy = { ...n };
  if (n.args) copy.args = n.args.map(cloneNode);
  if (n.parts) copy.parts = [...n.parts];
  return copy;
}

function cloneIR(ir) {
  const functions = new Map();
  for (const [id, fn] of ir.functions.entries()) {
    functions.set(id, { ...fn, types: [...fn.types], body: cloneNode(fn.body) });
  }
  return {
    functions,
    root: cloneNode(ir.root),
    hasInput: ir.hasInput,
    hasStrings: ir.hasStrings,
  };
}

module.exports = {
  INT32_MIN,
  INT32_MAX,
  checkedI32,
  lowerFromPure,
  evalIR,
  countExprNodes,
  countIRNodes,
  exprKey,
  mayTrap,
  cloneNode,
  cloneIR,
};
