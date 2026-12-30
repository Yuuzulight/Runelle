'use strict';

// Isolated opt-in bytes module linker layered directly over unmodified
// runelle/pure.js (parse) and runelle/strings.js (tokenizePure) so historical
// SHA-256 pins for runelle/pure.js and runelle/scalar-modules.js stay intact.
//
// Enforces the exact same invariants as module-bytes's linkScalarBytes:
//   - entry unit must declare `input Bytes`;
//   - `input()` / `length()` / `byte()` are allowed only in the entry unit;
//   - Bytes never crosses module boundaries;
//   - unit-local `const` declarations are permitted;
//   - strings, traits, generics, data/collections, wards, weaves, and contracts
//     are rejected across entry and all library units;
//   - unreachable functions are pruned in deterministic DFS post-order so the
//     lowered graph is invariant to library supply order.
const { Fault } = require('../../../runelle/check');
const { parse } = require('../../../runelle/pure');
const { tokenizePure } = require('../../../runelle/strings');

const FORBIDDEN_LIB_KEYWORDS = new Map([
  ['strings', 'UnsupportedStrings'],
  ['struct', 'UnsupportedData'],
  ['enum', 'UnsupportedData'],
  ['collection', 'UnsupportedCollection'],
  ['trait', 'UnsupportedTraits'],
  ['impl', 'UnsupportedTraits'],
  ['wards', 'UnsupportedWard'],
  ['weaves', 'UnsupportedWeave'],
  ['requires', 'ModuleProfile'],
  ['ensures', 'ModuleProfile'],
]);

function checkEntryTokens(source) {
  const unit = tokenizePure(source);
  if (unit.tokens[0]?.word === 'system' && unit.tokens[1]?.word === 'wards') {
    throw new Fault('UnsupportedWard', unit.tokens[1].line);
  }
  if (unit.tokens[0]?.word === 'system' && unit.tokens[1]?.word === 'weaves') {
    throw new Fault('UnsupportedWeave', unit.tokens[1].line);
  }
}

function checkLibraryTokens(sources) {
  if (!Array.isArray(sources)) return;
  for (const text of sources) {
    if (typeof text !== 'string') continue;
    const unit = tokenizePure(text);
    for (const tok of unit.tokens) {
      const code = FORBIDDEN_LIB_KEYWORDS.get(tok.word);
      if (code) throw new Fault(code, tok.line);
    }
  }
}

function parseScalarModulesBytes(source, sources) {
  checkEntryTokens(source);
  const entry = parse(source, sources);
  checkLibraryTokens(sources);

  if (entry.hasStrings) throw new Fault('UnsupportedStrings');
  if (entry.hasTraits) throw new Fault('UnsupportedTraits');
  if (entry.hasGenerics) throw new Fault('UnsupportedGenerics');
  if (entry.data?.size) {
    const hasCollection = [...entry.data.values()].some(d => d.kind === 'collection');
    throw new Fault(hasCollection ? 'UnsupportedCollection' : 'UnsupportedData');
  }
  if (!entry.hasInput) throw new Fault('UnsupportedBytes');

  const scalar = t => t === 'Int' || t === 'Bool';
  const scalarOps = new Set(['const', 'param', 'call', 'repeat', 'if', 'lt', 'eq', 'not', 'add', 'sub', 'mul', 'div']);
  const bytesOps = new Set(['input', 'length', 'byte']);
  function invariant(ok) { if (!ok) throw new Fault('ModuleProfile'); }

  function validateNode(n) {
    invariant(n && (scalarOps.has(n.kind) || bytesOps.has(n.kind)));
    if (n.kind === 'input') {
      invariant(n.type === 'Bytes' && (!n.args || n.args.length === 0) && !n.fn);
      return;
    }
    invariant(scalar(n.type));
    if (n.kind === 'length') {
      invariant(n.args?.length === 1 && n.args[0].kind === 'input' && n.args[0].type === 'Bytes' && !n.fn);
    } else if (n.kind === 'byte') {
      invariant(n.args?.length === 2 && n.args[0].kind === 'input' && n.args[0].type === 'Bytes' && n.args[1].type === 'Int' && !n.fn);
    }
    for (const arg of n.args || []) validateNode(arg);
  }

  for (const fn of entry.functions.values()) {
    invariant(fn.types.every(scalar) && !fn.generic &&
      !fn.requires.length && !fn.ensures.length);
    validateNode(fn.body);
  }
  validateNode(entry.root);

  // Deterministic DFS post-order walk from entry.root prunes unreachable
  // functions and yields a topological order independent of library order.
  const seen = new Set();
  const ordered = [];
  function walk(n) {
    if ((n.kind === 'call' || n.kind === 'repeat') && !seen.has(n.fn)) {
      seen.add(n.fn);
      walk(n.fn.body);
      ordered.push(n.fn);
    }
    for (const arg of n.args || []) walk(arg);
  }
  walk(entry.root);

  const functions = new Map();
  const remapped = new Map();
  let budget = 32768;
  function clone(n) {
    if (--budget < 0) throw new Fault('Limit');
    invariant(n && (scalarOps.has(n.kind) || bytesOps.has(n.kind)));
    invariant(n.kind === 'input' ? n.type === 'Bytes' : scalar(n.type));
    const copy = { ...n };
    if (n.args) copy.args = n.args.map(arg => clone(arg));
    if (n.kind === 'call' || n.kind === 'repeat') {
      invariant(remapped.has(n.fn));
      copy.fn = remapped.get(n.fn);
    } else invariant(!n.fn);
    return copy;
  }
  for (const original of ordered) {
    if (functions.size >= 32767) throw new Fault('Limit');
    invariant(original.types.every(scalar) && !original.generic &&
      !original.requires.length && !original.ensures.length);
    const fn = {
      index: functions.size,
      types: [...original.types],
      body: clone(original.body),
      requires: [],
      ensures: [],
    };
    remapped.set(original, fn);
    functions.set(fn.index, fn);
  }
  return { functions, root: clone(entry.root), hasInput: true };
}

function parseStructModulesBytes(source, sources) {
  const { validateFlatStructDecls } = require('./struct-sroa');
  let hasStructDecl = validateFlatStructDecls(source, false).size > 0;
  if (Array.isArray(sources)) {
    for (const text of sources) {
      if (typeof text === 'string' && validateFlatStructDecls(text, true).size > 0) {
        hasStructDecl = true;
      }
    }
  }
  const entry = parse(source, sources);

  if (entry.hasStrings) throw new Fault('UnsupportedStrings');
  if (entry.hasTraits) throw new Fault('UnsupportedTraits');
  if (entry.hasGenerics) throw new Fault('UnsupportedGenerics');
  if (entry.data?.size) {
    for (const d of entry.data.values()) {
      if (d.kind === 'collection') throw new Fault('UnsupportedCollection');
      if (d.kind !== 'struct') throw new Fault('UnsupportedData');
      for (const m of d.members.values()) {
        if (m.type !== 'Int' && m.type !== 'Bool') throw new Fault('UnsupportedData');
      }
    }
  }
  if (!entry.hasInput) throw new Fault('UnsupportedBytes');

  const scalar = t => t === 'Int' || t === 'Bool';
  const nonBytes = t => typeof t === 'string' && t !== 'Bytes' && t !== 'String';
  const allowedOps = new Set([
    'const', 'param', 'call', 'repeat', 'if', 'lt', 'eq', 'not',
    'add', 'sub', 'mul', 'div', 'construct', 'field',
  ]);
  const bytesOps = new Set(['input', 'length', 'byte']);
  function invariant(ok) { if (!ok) throw new Fault('ModuleProfile'); }

  function validateNode(n) {
    invariant(n && (allowedOps.has(n.kind) || bytesOps.has(n.kind)));
    if (n.kind === 'input') {
      invariant(n.type === 'Bytes' && (!n.args || n.args.length === 0) && !n.fn);
      return;
    }
    if (n.kind === 'construct' && n.tag !== undefined) {
      throw new Fault('UnsupportedData');
    }
    invariant(nonBytes(n.type));
    if (n.kind === 'length') {
      invariant(n.args?.length === 1 && n.args[0].kind === 'input' && n.args[0].type === 'Bytes' && !n.fn);
    } else if (n.kind === 'byte') {
      invariant(n.args?.length === 2 && n.args[0].kind === 'input' && n.args[0].type === 'Bytes' && n.args[1].type === 'Int' && !n.fn);
    } else if (n.kind === 'construct') {
      invariant(Array.isArray(n.args) && n.args.length > 0 && n.args.every(a => scalar(a.type)));
    } else if (n.kind === 'field') {
      invariant(n.args?.length === 1 && Number.isInteger(n.index) && n.index >= 0 && scalar(n.type));
    }
    for (const arg of n.args || []) validateNode(arg);
  }

  for (const fn of entry.functions.values()) {
    invariant(fn.types.every(nonBytes) && !fn.generic &&
      !fn.requires.length && !fn.ensures.length);
    validateNode(fn.body);
  }
  validateNode(entry.root);

  const seen = new Set();
  const ordered = [];
  function walk(n) {
    if ((n.kind === 'call' || n.kind === 'repeat') && !seen.has(n.fn)) {
      seen.add(n.fn);
      walk(n.fn.body);
      ordered.push(n.fn);
    }
    for (const arg of n.args || []) walk(arg);
  }
  walk(entry.root);

  const functions = new Map();
  const remapped = new Map();
  let budget = 32768;
  function clone(n) {
    if (--budget < 0) throw new Fault('Limit');
    invariant(n && (allowedOps.has(n.kind) || bytesOps.has(n.kind)));
    invariant(n.kind === 'input' ? n.type === 'Bytes' : nonBytes(n.type));
    const copy = { ...n };
    if (n.args) copy.args = n.args.map(arg => clone(arg));
    if (n.kind === 'call' || n.kind === 'repeat') {
      invariant(remapped.has(n.fn));
      copy.fn = remapped.get(n.fn);
    } else invariant(!n.fn);
    return copy;
  }
  for (const original of ordered) {
    if (functions.size >= 32767) throw new Fault('Limit');
    invariant(original.types.every(nonBytes) && !original.generic &&
      !original.requires.length && !original.ensures.length);
    const fn = {
      index: functions.size,
      types: [...original.types],
      body: clone(original.body),
      requires: [],
      ensures: [],
    };
    remapped.set(original, fn);
    functions.set(fn.index, fn);
  }
  return { functions, root: clone(entry.root), hasInput: true, data: entry.data, hasStructDecl };
}

module.exports = { parseScalarModulesBytes, parseStructModulesBytes };
