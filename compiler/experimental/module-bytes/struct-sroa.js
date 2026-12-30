'use strict';

// Opt-in flat value-struct scalarization (SROA) for `profile: 'extended'`.
// Layered cleanly over unmodified runelle/pure.js and runelle/strings.js.
//
// Accepts flat `struct` / `form` declarations whose fields are all `Int` or `Bool`
// (struct-typed params, returns, `if` expressions, `repeat` accumulators, and
// `.field` projections) as well as multiple `repeat` sites in entry and library
// functions (with constant or dynamic counts).
//
// Preserves 100% exact Runelle fuel accounting matching runelle/pure.js visit():
//   - construct = 1 visit before evaluating field args left-to-right
//   - field     = 1 visit before evaluating receiver
//   - param     = 1 visit (when struct param is directly projected via s.f,
//                 emits charge(1) + param(cost:1) for 2 visits and 1 slot;
//                 when struct param is passed/returned whole, emits charge(1)
//                 plus zero-cost param reads for each field)
//   - call      = 1 visit before evaluating args left-to-right
//   - repeat    = 1 visit before evaluating count then seed, checks
//                 0 <= count <= 10000 (else Limit preserving remaining fuel),
//                 then invokes step callee per iteration (step body charges fuel)
//   - exact fault ordering (Limit, Overflow, Division, Bounds)

const { Fault } = require('../../../runelle/check');
const { tokenizePure } = require('../../../runelle/strings');

const FORBIDDEN_EXT_LIB_KEYWORDS = new Set([
  'strings',
  'enum',
  'collection',
  'trait',
  'impl',
  'wards',
  'weaves',
  'requires',
  'ensures',
]);

const SCALAR_TYPES = new Set(['Int', 'Bool']);
const isScalarType = t => SCALAR_TYPES.has(t);

function validateFlatStructDecls(source, isLibrary) {
  const unit = tokenizePure(source);
  const tokens = unit.tokens;
  if (!tokens.length) return new Map();

  const head = tokens[0].word;
  const themed = head === (isLibrary ? 'domain' : 'system');
  if (!isLibrary && head === 'system' && tokens[1]?.word === 'wards') {
    throw new Fault('UnsupportedWard', tokens[1].line);
  }
  if (!isLibrary && head === 'system' && tokens[1]?.word === 'weaves') {
    throw new Fault('UnsupportedWeave', tokens[1].line);
  }

  if (isLibrary) {
    for (const tok of tokens) {
      if (FORBIDDEN_EXT_LIB_KEYWORDS.has(tok.word)) {
        const code =
          tok.word === 'strings' ? 'UnsupportedStrings' :
          tok.word === 'enum' ? 'UnsupportedData' :
          tok.word === 'collection' ? 'UnsupportedCollection' :
          tok.word === 'trait' || tok.word === 'impl' ? 'UnsupportedTraits' :
          tok.word === 'wards' ? 'UnsupportedWard' :
          tok.word === 'weaves' ? 'UnsupportedWeave' :
          'ModuleProfile';
        throw new Fault(code, tok.line);
      }
      if (themed && tok.word === 'element') throw new Fault('UnsupportedData', tok.line);
      if (themed && tok.word === 'grant') throw new Fault('UnsupportedTraits', tok.line);
    }
  }

  let p = 0;
  const peek = () => tokens[p]?.word;
  const kw = () => {
    const w = peek();
    if (!themed) return w;
    if (w === 'form') return 'struct';
    if (w === 'element') return 'enum';
    if (w === 'access') return 'import';
    if (w === 'rune') return 'const';
    return w;
  };

  // Skip unit header
  if (isLibrary) {
    if (peek() === 'module' || peek() === 'domain') p += 2;
  } else if (peek() === 'program' || peek() === 'system') {
    p += 1;
  }
  if (!isLibrary && peek() === 'input' && tokens[p + 1]?.word === 'Bytes') p += 2;
  while (kw() === 'import') {
    // import/access M.x
    p += 4;
  }
  while (kw() === 'const') {
    p += 1;
    while (p < tokens.length && peek() !== ';') p++;
    if (peek() === ';') p++;
  }

  const structs = new Map();
  while (kw() === 'struct' || kw() === 'enum' || kw() === 'collection') {
    const declKw = kw();
    const at = tokens[p]?.line ?? unit.line;
    if (declKw === 'enum') throw new Fault('UnsupportedData', at);
    if (declKw === 'collection') throw new Fault('UnsupportedCollection', at);
    p++; // struct/form
    const name = tokens[p++]?.word;
    if (!name || peek() !== '(') throw new Fault('Syntax', at);
    p++; // (
    const fields = [];
    if (peek() !== ')') {
      for (;;) {
        const fname = tokens[p++]?.word;
        if (!fname || peek() !== ':') throw new Fault('Syntax', tokens[p]?.line ?? at);
        p++; // :
        const ftok = tokens[p++];
        if (!ftok || !isScalarType(ftok.word)) {
          throw new Fault('UnsupportedData', ftok?.line ?? at);
        }
        fields.push(ftok.word);
        if (peek() !== ',') break;
        p++; // ,
      }
    }
    if (peek() !== ')') throw new Fault('Syntax', tokens[p]?.line ?? at);
    p++; // )
    if (fields.length === 0) throw new Fault('EmptyType', at);
    structs.set(name, fields);
  }
  return structs;
}

function hasStructsInProgram(program) {
  function checkNode(n) {
    if (!n) return false;
    if (n.kind === 'construct' || n.kind === 'field') return true;
    if (!isScalarType(n.type) && n.type !== 'Bytes') return true;
    for (const a of n.args || []) {
      if (checkNode(a)) return true;
    }
    return false;
  }
  for (const fn of program.functions.values()) {
    if (fn.types.some(t => !isScalarType(t))) return true;
    if (checkNode(fn.body)) return true;
  }
  return checkNode(program.root);
}

// Lower a parsed module-bytes program containing flat Int/Bool structs into
// scalarized multi-output frames ready for linux-x64, wasm, win64-x64, arm64,
// and linux-x64-opt-v3.
function planStructModule(program, limits) {
  const ordered = [...program.functions.values()];
  const fnCount = ordered.length;
  const entryIndex = fnCount; // pseudo-function for entry.root
  const fnId = new Map();
  for (let i = 0; i < fnCount; i++) fnId.set(ordered[i], i);

  // Disjoint-set union groups functions that share struct-typed call/repeat
  // boundaries so unit-private structs with identical nominal names never collide.
  const totalNodes = fnCount + 1;
  const parent = Array.from({ length: totalNodes }, (_, i) => i);
  const find = x => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  function connectNode(nodeId, n) {
    if ((n.kind === 'call' || n.kind === 'repeat') && n.fn) {
      const calleeId = fnId.get(n.fn);
      if (calleeId === undefined) throw new Fault('ModuleProfile');
      const hasStructSig =
        !isScalarType(n.fn.body.type) || n.fn.types.some(t => !isScalarType(t));
      if (hasStructSig) union(nodeId, calleeId);
    }
    for (const a of n.args || []) connectNode(nodeId, a);
  }
  for (let i = 0; i < fnCount; i++) connectNode(i, ordered[i].body);
  connectNode(entryIndex, program.root);

  // Collect exact struct field layouts per connected component from construct nodes.
  const compLayouts = new Map();
  const getLayoutMap = nodeId => {
    const root = find(nodeId);
    let m = compLayouts.get(root);
    if (!m) { m = new Map(); compLayouts.set(root, m); }
    return m;
  };

  function recordNode(nodeId, n) {
    if (n.kind === 'construct') {
      if (n.tag !== undefined) throw new Fault('UnsupportedData');
      const ftypes = (n.args || []).map(a => a.type);
      if (!ftypes.length || ftypes.some(t => !isScalarType(t))) {
        throw new Fault('UnsupportedData');
      }
      const m = getLayoutMap(nodeId);
      const prev = m.get(n.type);
      if (prev) {
        if (prev.length !== ftypes.length || prev.some((t, i) => t !== ftypes[i])) {
          throw new Fault('UnsupportedData');
        }
      } else {
        m.set(n.type, ftypes);
      }
    }
    for (const a of n.args || []) recordNode(nodeId, a);
  }
  for (let i = 0; i < fnCount; i++) recordNode(i, ordered[i].body);
  recordNode(entryIndex, program.root);

  function fieldTypesOf(nodeId, typeName) {
    if (isScalarType(typeName)) return [typeName];
    const layout = getLayoutMap(nodeId).get(typeName);
    if (!layout) throw new Fault('UnsupportedData');
    return layout;
  }

  // Enforce function count limit (ordered functions + entry).
  if (totalNodes > limits.maxFunctions) {
    throw Error('Module bytes profile requires at most ' + limits.maxFunctions + ' functions with entry last');
  }

  const fnParamTypes = ordered.map((fn, id) => {
    const flat = [];
    for (const t of fn.types) flat.push(...fieldTypesOf(id, t));
    if (flat.length > limits.maxParams) {
      throw Error('Module bytes parameter limit exceeds ' + limits.maxParams);
    }
    return flat;
  });
  const fnReturnTypes = ordered.map((fn, id) => fieldTypesOf(id, fn.body.type));
  const entryReturnTypes = fieldTypesOf(entryIndex, program.root.type);
  if (entryReturnTypes.length !== 1) throw new Fault('ScalarRoot');

  const sites = { remaining: limits.maxRepeats };

  function lowerFrame(nodeId, origParamTypes, rootExpr, returnTypes) {
    const paramBases = [];
    const flatParams = [];
    for (const t of origParamTypes) {
      paramBases.push(flatParams.length);
      flatParams.push(...fieldTypesOf(nodeId, t));
    }

    const slots = [];
    let instrCount = 0;

    function countIns() {
      if (++instrCount > limits.maxInstructions) {
        throw Error('Module bytes instruction limit exceeds ' + limits.maxInstructions);
      }
    }
    function allocSlot(type) {
      if (slots.length >= limits.maxSlots) {
        throw Error('Module bytes slot limit exceeds ' + limits.maxSlots);
      }
      const id = slots.length;
      slots.push({ id: 'v' + id, type });
      return id;
    }

    function lowerBlock(expr, depth) {
      if (depth > limits.maxBranchDepth) {
        throw Error('Module bytes branch depth exceeds ' + limits.maxBranchDepth);
      }
      const steps = [];
      const charge = (cost = 1) => {
        countIns();
        steps.push({ op: 'charge', cost });
      };

      function emit(n, curDepth) {
        if (n.kind === 'const') {
          countIns();
          const out = allocSlot(n.type);
          steps.push({ op: 'const', cost: 1, value: n.value, out });
          return [out];
        }
        if (n.kind === 'input') {
          countIns();
          const out = allocSlot('Bytes');
          steps.push({ op: 'input', cost: 1, out });
          return [out];
        }
        if (n.kind === 'param') {
          const base = paramBases[n.index];
          const ftypes = fieldTypesOf(nodeId, n.type);
          if (ftypes.length === 1) {
            countIns();
            const out = allocSlot(ftypes[0]);
            steps.push({ op: 'param', cost: 1, param: base, out });
            return [out];
          }
          // Whole struct parameter value: 1 visit total, zero extra fuel per field.
          charge(1);
          const outs = [];
          for (let j = 0; j < ftypes.length; j++) {
            countIns();
            const out = allocSlot(ftypes[j]);
            steps.push({ op: 'param', cost: 0, param: base + j, out });
            outs.push(out);
          }
          return outs;
        }
        if (n.kind === 'construct') {
          // 1 visit for construct before evaluating field arguments left-to-right.
          charge(1);
          const outs = [];
          for (const arg of n.args) {
            outs.push(...emit(arg, curDepth));
          }
          return outs;
        }
        if (n.kind === 'field') {
          // 1 visit for field before evaluating receiver.
          charge(1);
          const recv = n.args[0];
          if (recv.kind === 'param') {
            // Direct projection on a struct parameter: 1 visit for field + 1 for param.
            const ftypes = fieldTypesOf(nodeId, recv.type);
            countIns();
            const out = allocSlot(ftypes[n.index]);
            steps.push({ op: 'param', cost: 1, param: paramBases[recv.index] + n.index, out });
            return [out];
          }
          const recvSlots = emit(recv, curDepth);
          if (!Number.isInteger(n.index) || n.index < 0 || n.index >= recvSlots.length) {
            throw new Fault('UnknownField');
          }
          return [recvSlots[n.index]];
        }
        if (n.kind === 'length') {
          charge(1);
          const [inp] = emit(n.args[0], curDepth);
          countIns();
          const out = allocSlot('Int');
          steps.push({ op: 'length', cost: 0, input: inp, out });
          return [out];
        }
        if (n.kind === 'byte') {
          charge(1);
          const [inp] = emit(n.args[0], curDepth);
          const [idx] = emit(n.args[1], curDepth);
          countIns();
          const out = allocSlot('Int');
          steps.push({ op: 'byte', cost: 0, input: inp, right: idx, out });
          return [out];
        }
        if (n.kind === 'not') {
          charge(1);
          const [left] = emit(n.args[0], curDepth);
          countIns();
          const out = allocSlot('Bool');
          steps.push({ op: 'not', cost: 0, left, out });
          return [out];
        }
        if (
          n.kind === 'add' || n.kind === 'sub' || n.kind === 'mul' ||
          n.kind === 'div' || n.kind === 'eq' || n.kind === 'lt'
        ) {
          charge(1);
          const [left] = emit(n.args[0], curDepth);
          const [right] = emit(n.args[1], curDepth);
          countIns();
          const out = allocSlot(n.type);
          steps.push({ op: n.kind, cost: 0, left, right, out });
          return [out];
        }
        if (n.kind === 'if') {
          charge(1);
          const [cond] = emit(n.args[0], curDepth);
          const yes = lowerBlock(n.args[1], curDepth + 1);
          const no = lowerBlock(n.args[2], curDepth + 1);
          const ftypes = fieldTypesOf(nodeId, n.type);
          countIns();
          if (ftypes.length === 1) {
            const out = allocSlot(ftypes[0]);
            steps.push({ op: 'if', cost: 0, left: cond, yes, no, out });
            return [out];
          }
          const outs = ftypes.map(t => allocSlot(t));
          steps.push({ op: 'if', cost: 0, left: cond, yes, no, outs });
          return outs;
        }
        if (n.kind === 'call') {
          charge(1);
          const argSlots = [];
          for (const arg of n.args) argSlots.push(...emit(arg, curDepth));
          const callee = fnId.get(n.fn);
          const retTypes = fnReturnTypes[callee];
          countIns();
          if (retTypes.length === 1) {
            const out = allocSlot(retTypes[0]);
            steps.push({ op: 'call', cost: 0, callee, args: argSlots, out });
            return [out];
          }
          const outs = retTypes.map(t => allocSlot(t));
          steps.push({ op: 'call', cost: 0, callee, args: argSlots, outs });
          return outs;
        }
        if (n.kind === 'repeat') {
          if (sites.remaining === 0) {
            throw Error('Unsupported module bytes instruction: repeat');
          }
          sites.remaining--;
          charge(1);
          const [count] = emit(n.args[0], curDepth);
          const seedSlots = emit(n.args[1], curDepth);
          const callee = fnId.get(n.fn);
          const retTypes = fnReturnTypes[callee];
          countIns();
          if (retTypes.length === 1) {
            const out = allocSlot(retTypes[0]);
            steps.push({ op: 'repeat', cost: 0, callee, count, seed: seedSlots[0], out });
            return [out];
          }
          const outs = retTypes.map(t => allocSlot(t));
          steps.push({ op: 'repeat', cost: 0, callee, count, seeds: seedSlots, outs });
          return outs;
        }
        throw Error('Unsupported module bytes instruction: ' + n.kind);
      }

      const results = emit(expr, depth);
      if (results.length === 1) {
        return { steps, result: results[0] };
      }
      return { steps, results };
    }

    const body = lowerBlock(rootExpr, 0);
    const frame = {
      params: flatParams,
      type: returnTypes.length === 1 ? returnTypes[0] : 'Struct',
      slots,
      body,
    };
    if (returnTypes.length > 1) frame.returnArity = returnTypes.length;
    return frame;
  }

  const frames = ordered.map((fn, id) =>
    lowerFrame(id, fn.types, fn.body, fnReturnTypes[id])
  );
  frames.push(lowerFrame(entryIndex, [], program.root, entryReturnTypes));

  const depths = [];
  function depthOf(block) {
    let peak = 1;
    for (const s of block.steps) {
      if (s.op === 'call' || s.op === 'repeat') peak = Math.max(peak, 1 + depths[s.callee]);
      if (s.op === 'if') peak = Math.max(peak, depthOf(s.yes), depthOf(s.no));
    }
    return peak;
  }
  for (const frame of frames) {
    const peak = depthOf(frame.body);
    if (peak > limits.maxCallDepth) {
      throw Error('Module bytes call depth exceeds ' + limits.maxCallDepth + ' frames');
    }
    depths.push(peak);
  }

  return { entry: entryIndex, frames, depths, sroa: true };
}

module.exports = {
  FORBIDDEN_EXT_LIB_KEYWORDS,
  validateFlatStructDecls,
  hasStructsInProgram,
  planStructModule,
};
