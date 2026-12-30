'use strict';

const { Fault } = require('../../runelle/check');
const { parse, parseScalar, MAX_BYTES } = require('../../runelle/pure');
const strings = require('../../runelle/strings');

const PROFILE_SCHEMA = 'runelle.profile/v1';
const DEFAULT_FUEL = 10000;
const COLLECTION_SLOTS = 4096;
const DEFAULT_MAX_TRACE_EVENTS = 2048;

const BUILTIN_OPS = new Set(['add', 'sub', 'mul', 'div', 'lt', 'eq', 'not']);
const THEMED_ALIASES = new Map([
  ['art', 'fn'],
  ['form', 'struct'],
  ['element', 'enum'],
  ['access', 'import'],
  ['rune', 'const'],
  ['grant', 'impl'],
]);

function extractUnitMeta(text) {
  const { tokens } = strings.tokenizePure(text);
  let p = 0;
  const peek = (off = 0) => tokens[p + off]?.word;
  const head = peek();
  const isLibrary = head === 'module' || head === 'domain';
  const themed = head === 'domain' || head === 'system';
  const kw = () => (themed && THEMED_ALIASES.get(peek())) || peek();

  p++;
  const moduleName = isLibrary ? tokens[p++]?.word ?? null : null;
  const hasWards = themed && !isLibrary && peek() === 'wards';
  if (hasWards) p++;
  const hasWeaves = themed && !isLibrary && !hasWards && peek() === 'weaves';
  if (hasWeaves) p++;
  if (!isLibrary && peek() === 'input') {
    p += 2; // input Bytes
  }
  if (peek() === 'strings') {
    p++;
  }

  const imports = new Map();
  let slotCount = 0;
  while (kw() === 'import') {
    p++;
    const from = tokens[p++]?.word;
    p++; // '.'
    const key = tokens[p++]?.word;
    if (from && key) {
      imports.set(key, { module: from, name: key });
      slotCount++;
    }
  }

  const constants = new Set();
  while (kw() === 'const') {
    p++;
    const cname = tokens[p++]?.word;
    if (cname) constants.add(cname);
    while (p < tokens.length && peek() !== ';') p++;
    if (peek() === ';') p++;
  }

  const dataNames = new Set();
  const enums = new Map();
  const enumByVariant = new Map();
  while (['struct', 'enum', 'collection'].includes(kw())) {
    const kind = kw();
    p++;
    const name = tokens[p++]?.word;
    if (name) dataNames.add(name);
    if (peek() === '(') {
      p++;
      if (kind === 'enum') {
        const variants = new Map();
        while (p < tokens.length && peek() !== ')') {
          const vname = tokens[p++]?.word;
          if (vname) {
            const vIdx = variants.size;
            variants.set(vname, vIdx);
            if (!enumByVariant.has(vname)) enumByVariant.set(vname, variants);
          }
          if (peek() === ':') {
            p += 2; // ':' Type
          }
          if (peek() === ',') p++;
        }
        if (name) enums.set(name, variants);
      } else {
        let depth = 1;
        while (p < tokens.length && depth > 0) {
          if (peek() === '(') depth++;
          else if (peek() === ')') depth--;
          p++;
        }
        continue;
      }
      if (peek() === ')') p++;
    }
  }

  const traits = new Map();
  const localFns = new Map();
  const fnByIndex = new Map();
  while (p < tokens.length && (['fn', 'trait', 'impl'].includes(kw()) || (isLibrary && peek() === 'export') ||
      (hasWeaves && peek() === 'weave'))) {
    if (hasWeaves && peek() === 'weave') {
      p++;
      const name = tokens[p++]?.word;
      const index = slotCount++;
      while (p < tokens.length && peek() !== ';') p++;
      if (peek() === ';') p++;
      // All stages are already-known standalone scalar function objects.
      // The checked AST holds their nested calls; no tokens need replaying.
      const decl = { name, index, exported: false, generic: false, bodyTokens: null };
      localFns.set(name,decl);
      fnByIndex.set(index,decl);
      continue;
    }
    if (peek() === 'trait') {
      p++;
      const tname = tokens[p++]?.word;
      let method = null;
      while (p < tokens.length && peek() !== '}') {
        if (kw() === 'fn') {
          p++;
          method = tokens[p++]?.word ?? null;
        } else {
          p++;
        }
      }
      if (peek() === '}') p++;
      if (tname) traits.set(tname, { method, impls: new Map() });
      continue;
    }
    if (kw() === 'impl') {
      p++;
      const tname = tokens[p++]?.word;
      p++; // 'for'
      const concrete = tokens[p++]?.word;
      p++; // '='
      const fnName = tokens[p++]?.word;
      if (peek() === ';') p++;
      if (tname && concrete && fnName && traits.has(tname)) {
        traits.get(tname).impls.set(concrete, fnName);
      }
      continue;
    }
    const exported = peek() === 'export';
    if (exported) p++;
    p++; // 'fn'
    const fnName = tokens[p++]?.word;
    const index = slotCount++;
    let generic = false;
    let traitName = null;
    if (peek() === '<') {
      generic = true;
      p++;
      p++; // type var
      if (peek() === ':') {
        p++;
        traitName = tokens[p++]?.word ?? null;
      }
      if (peek() === '>') p++;
    }
    // Skip params (...) and return type / contracts up to '{'
    while (p < tokens.length && peek() !== '{') p++;
    if (peek() === '{') p++;
    if (peek() === 'return') p++;
    const bodyStart = p;
    let braceDepth = 1;
    while (p < tokens.length && braceDepth > 0) {
      if (peek() === '{') braceDepth++;
      else if (peek() === '}') braceDepth--;
      if (braceDepth > 0) p++;
    }
    const bodyTokens = tokens.slice(bodyStart, p);
    if (peek() === '}') p++;
    const decl = { name: fnName, index, exported, generic, traitName, bodyTokens };
    if (fnName) {
      localFns.set(fnName, decl);
      if (!generic) fnByIndex.set(index, decl);
    }
  }

  let rootTokens = null;
  if (!isLibrary && peek() === 'return') {
    p++;
    rootTokens = tokens.slice(p);
  }

  return {
    moduleName,
    themed,
    hasWards,
    imports,
    constants,
    dataNames,
    enums,
    enumByVariant,
    traits,
    localFns,
    fnByIndex,
    rootTokens,
  };
}

function extractCallRefs(tokens, unit) {
  if (!tokens || tokens.length === 0) return [];
  let p = 0;
  const peek = (off = 0) => tokens[p + off]?.word;
  const out = [];

  function parseList(sink) {
    if (peek() !== '(') return;
    p++;
    if (peek() !== ')') {
      for (;;) {
        parseExpr(sink);
        if (peek() === ',') p++;
        else break;
      }
    }
    if (peek() === ')') p++;
  }

  function parseExpr(sink) {
    parsePrimary(sink);
    while (peek() === '.') {
      p++;
      const prop = tokens[p++]?.word;
      if (peek() === '(') {
        if (prop === 'size') {
          p++;
          if (peek() === ')') p++;
        } else if (prop === 'push' || prop === 'at') {
          parseList(sink);
        } else if (prop === 'map') {
          p++; // '('
          let cb = tokens[p++]?.word;
          if (peek() === ',') {
            p++;
            cb = tokens[p++]?.word;
          }
          if (peek() === ')') p++;
          if (cb) sink.push({ kind: 'map', name: cb });
        } else if (prop === 'filter' || prop === 'any' || prop === 'all') {
          p++; // '('
          const cb = tokens[p++]?.word;
          if (peek() === ')') p++;
          if (cb) sink.push({ kind: prop, name: cb });
        } else if (prop === 'fold') {
          p++; // '('
          parseExpr(sink);
          if (peek() === ',') p++;
          const cb = tokens[p++]?.word;
          if (peek() === ')') p++;
          if (cb) sink.push({ kind: 'fold', name: cb });
        } else {
          parseList(sink);
        }
      }
    }
  }

  function parsePrimary(sink) {
    if (p >= tokens.length) return;
    if (unit.themed && peek() === 'generate') p++;
    if (unit.hasWards && peek() === 'invoke' && /^[A-Za-z_]\\w*$/.test(peek(1) ?? '') &&
        ['(', '<'].includes(peek(2))) p++;
    if (unit.hasWards && peek() === 'ward' && peek(1) === '[') {
      p += 2; parseExpr(sink);
      if (peek() === ']') p++;
      if (peek() === '{') p++;
      parseExpr(sink);
      if (peek() === '}') p++;
      return;
    }
    const word = peek();
    if (!word) return;
    if (word === '"') { p++; return; }
    if (word === 'true' || word === 'false') { p++; return; }
    if (word === '-' || /^\d+$/.test(word)) {
      p++;
      if (word === '-' && /^\d+$/.test(peek() ?? '')) p++;
      return;
    }
    if (word === 'if') {
      p++;
      parseExpr(sink);
      if (peek() === '{') p++;
      parseExpr(sink);
      if (peek() === '}') p++;
      if (peek() === 'else') p++;
      if (peek() === '{') p++;
      parseExpr(sink);
      if (peek() === '}') p++;
      return;
    }
    if (word === 'repeat') {
      p++;
      if (peek() === '(') p++;
      parseExpr(sink);
      if (peek() === ',') p++;
      parseExpr(sink);
      if (peek() === ',') p++;
      const stepName = tokens[p++]?.word;
      if (peek() === ')') p++;
      if (stepName) sink.push({ kind: 'repeat', name: stepName });
      return;
    }
    if (word === 'match' && unit.dataNames.size > 0 && peek(1) === '(') {
      p++;
      p++; // '('
      parseExpr(sink);
      if (peek() === ')') p++;
      if (peek() === '{') p++;
      const armEntries = [];
      let variantMap = null;
      while (p < tokens.length && peek() !== '}') {
        const vname = tokens[p++]?.word;
        if (!variantMap && vname && unit.enumByVariant.has(vname)) {
          variantMap = unit.enumByVariant.get(vname);
        }
        if (peek() === '(') {
          p++;
          while (p < tokens.length && peek() !== ')') p++;
          if (peek() === ')') p++;
        }
        if (peek() === '->') p++;
        const armSink = [];
        parseExpr(armSink);
        armEntries.push({ vname, armSink });
        if (peek() === ',') p++;
      }
      if (peek() === '}') p++;
      if (variantMap) {
        armEntries.sort((a, b) => (variantMap.get(a.vname) ?? 0) - (variantMap.get(b.vname) ?? 0));
      }
      for (const entry of armEntries) {
        for (const item of entry.armSink) sink.push(item);
      }
      return;
    }
    if (unit.dataNames.has(word)) {
      p++;
      if (peek() === '.') {
        p++;
        p++; // variant name
      }
      parseList(sink);
      return;
    }
    if (word === 'input' || word === 'length' || word === 'byte' || BUILTIN_OPS.has(word)) {
      p++;
      if (peek() === '(') parseList(sink);
      return;
    }
    p++;
    if (peek() === '<') {
      p++;
      const concrete = tokens[p++]?.word;
      if (peek() === '>') p++;
      sink.push({ kind: 'call', name: `${word}<${concrete}>`, genericName: word, concrete });
      parseList(sink);
      return;
    }
    if (peek() === '(') {
      sink.push({ kind: 'call', name: word });
      parseList(sink);
    }
  }

  parseExpr(out);
  return out;
}

function collectAstCallNodes(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.kind === 'call' && node.fn) {
    out.push(node);
  }
  if (Array.isArray(node.args)) {
    for (let i = 0; i < node.args.length; i++) {
      collectAstCallNodes(node.args[i], out);
    }
  }
  if (node.fn && (node.kind === 'repeat' || node.kind === 'map' ||
      node.kind === 'filter' || node.kind === 'any' ||
      node.kind === 'all' || node.kind === 'fold')) {
    out.push(node);
  }
  return out;
}

function buildFunctionNaming(program, source, sources) {
  const entryUnit = extractUnitMeta(source);
  const moduleUnits = new Map();
  for (const src of sources) {
    const meta = extractUnitMeta(src);
    if (meta.moduleName) moduleUnits.set(meta.moduleName, meta);
  }

  const fnNameByObj = new Map();
  const fnOwnerByObj = new Map();
  const usedNames = new Set();
  const queue = [];

  function registerFn(fnObj, displayName, moduleName, localName, genericInfo = null) {
    if (!fnObj || fnNameByObj.has(fnObj)) return;
    let uniqueName = displayName;
    if (usedNames.has(uniqueName)) {
      let suffix = 1;
      while (usedNames.has(`${uniqueName}#${suffix}`)) suffix++;
      uniqueName = `${uniqueName}#${suffix}`;
    }
    usedNames.add(uniqueName);
    fnNameByObj.set(fnObj, uniqueName);
    const owner = { moduleName, localName, genericInfo };
    fnOwnerByObj.set(fnObj, owner);
    queue.push(fnObj);
  }

  for (const [name, fn] of program.functions.entries()) {
    if (fn.generic) {
      if (fn.instances instanceof Map) {
        const decl = entryUnit.localFns.get(name);
        for (const [concrete, inst] of fn.instances.entries()) {
          registerFn(inst, `${name}<${concrete}>`, null, `${name}<${concrete}>`, {
            traitName: decl?.traitName ?? null,
            concrete,
          });
        }
      }
      continue;
    }
    const imp = entryUnit.imports.get(name);
    if (imp) {
      registerFn(fn, name, imp.module, imp.name);
    } else {
      registerFn(fn, name, null, name);
    }
  }

  function linkBody(astRoot, bodyTokens, moduleName) {
    const unit = moduleName === null ? entryUnit : moduleUnits.get(moduleName);
    if (!unit) return;
    const astCalls = collectAstCallNodes(astRoot);
    const tokenCalls = bodyTokens ? extractCallRefs(bodyTokens, unit) : [];
    const aligned = astCalls.length === tokenCalls.length;
    for (let i = 0; i < astCalls.length; i++) {
      const calleeObj = astCalls[i].fn;
      if (!calleeObj || fnNameByObj.has(calleeObj)) continue;
      if (aligned) {
        const ref = tokenCalls[i];
        if (ref.genericName) {
          const genDecl = unit.localFns.get(ref.genericName);
          const display = moduleName ? `${moduleName}.${ref.name}` : ref.name;
          registerFn(calleeObj, display, moduleName, ref.name, {
            traitName: genDecl?.traitName ?? null,
            concrete: ref.concrete,
          });
          continue;
        }
        const imp = unit.imports.get(ref.name);
        if (imp) {
          registerFn(calleeObj, `${imp.module}.${imp.name}`, imp.module, imp.name);
        } else {
          const display = moduleName ? `${moduleName}.${ref.name}` : ref.name;
          registerFn(calleeObj, display, moduleName, ref.name);
        }
      } else {
        const localDecl = calleeObj.index !== undefined ? unit.fnByIndex.get(calleeObj.index) : null;
        const localName = localDecl ? localDecl.name : ('fn_' + (calleeObj.index ?? 'anon'));
        const display = moduleName ? `${moduleName}.${localName}` : localName;
        registerFn(calleeObj, display, moduleName, localName);
      }
    }
  }

  linkBody(program.root, entryUnit.rootTokens, null);

  while (queue.length > 0) {
    const fnObj = queue.shift();
    const owner = fnOwnerByObj.get(fnObj);
    if (!owner) continue;
    const unit = owner.moduleName === null ? entryUnit : moduleUnits.get(owner.moduleName);
    if (!unit) continue;
    if (owner.genericInfo && owner.genericInfo.traitName) {
      const trait = unit.traits.get(owner.genericInfo.traitName);
      const implName = trait?.impls.get(owner.genericInfo.concrete);
      const astCalls = collectAstCallNodes(fnObj.body);
      if (implName && astCalls.length === 1 && astCalls[0].fn) {
        const display = owner.moduleName ? `${owner.moduleName}.${implName}` : implName;
        registerFn(astCalls[0].fn, display, owner.moduleName, implName);
      }
      continue;
    }
    const decl = unit.localFns.get(owner.localName);
    linkBody(fnObj.body, decl?.bodyTokens ?? null, owner.moduleName);
  }

  return { fnNameByObj, fnOwnerByObj, usedNames };
}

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

function profilePure(source, options = {}) {
  return profile(source, options);
}

// Internal inspector path. The scalar gate excludes host operations, inputs,
// imports and mutable data. Environments are immutable arrays of scalars.
function traceScalar(source) {
  const trace = { program: parseScalar(source), visits: [], failure: null };
  const report = profile(source, { maxTraceEvents: 0 }, trace);
  return { ...trace, report };
}

function profile(source, {
  input,
  sources = [],
  maxFuel = DEFAULT_FUEL,
  maxTraceEvents = DEFAULT_MAX_TRACE_EVENTS,
} = {}, traceState) {
  if (!Number.isSafeInteger(maxFuel) || maxFuel < 0 || maxFuel > 1000000) {
    throw new Fault('Limit');
  }
  const program = traceState?.program ?? parse(source, sources);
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

  const { fnNameByObj, fnOwnerByObj, usedNames } = buildFunctionNaming(program, source, sources);
  const moduleStack = [null];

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

  function resolveFnName(fn) {
    if (fnNameByObj.has(fn)) return fnNameByObj.get(fn);
    const currentMod = moduleStack[moduleStack.length - 1];
    const base = `${currentMod ? currentMod + '.' : ''}fn_${fn.index ?? 'anon'}`;
    let name = base;
    if (usedNames.has(name)) {
      let suffix = 1;
      while (usedNames.has(`${base}#${suffix}`)) suffix++;
      name = `${base}#${suffix}`;
    }
    usedNames.add(name);
    fnNameByObj.set(fn, name);
    fnOwnerByObj.set(fn, { moduleName: currentMod, localName: name });
    return name;
  }

  function invokeFn(fn, args) {
    const name = resolveFnName(fn);
    const owner = fnOwnerByObj.get(fn);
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
    moduleStack.push(owner ? owner.moduleName : moduleStack[moduleStack.length - 1]);
    try {
      return visit(fn.body, args);
    } finally {
      moduleStack.pop();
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
    if (fuel <= 0) {
      if (traceState) traceState.failure = { node: n, env, depth: callDepth };
      throw new Fault('Limit');
    }
    if (traceState) traceState.visits.push({ node: n, env, depth: callDepth });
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
      if (n.kind === 'ward') {
        if (!at(0)) throw new Fault('WardFailed',n.line);
        return at(1);
      }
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
    } catch (error) {
      // Capture the operation which failed before its callers unwind.
      if (traceState) traceState.failure ??= { node: n, env, depth: callDepth };
      throw error;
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
  traceScalar,
};
