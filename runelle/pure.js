'use strict';

const { Fault, rejectPermissions } = require('./check');
const strings = require('./strings');
const MAX_BYTES = 256;
// Keep every closed scalar restriction except the gate on unit-local constants.
const MODULE_CONSTANTS = Symbol('module constants');
const MAX_CAPACITY = 64;
const COLLECTION_SLOTS = 4096;
const ops = new Map(['add','sub','mul','div','lt','eq','not'].map(k => [k, k === 'not' ? ['Bool'] : ['Int','Int']]));

function parse(source, sources = []) {
  return require('./modules').link(source, sources, parseUnit);
}

// Only the requested unit records use -> declaration token indexes.
// Keep source metadata off checked nodes and out of ordinary parse calls.
function parseForEditor(source, sources, origin, uses) {
  return require('./modules').link(source, sources, (unit, library, resolve) =>
    parseUnit(unit, library, resolve, false, false, library === origin ? uses : undefined));
}

function parseUnit({ tokens, line }, library, resolve, aggregate = false, scalarModules = false, uses = undefined) {
  const declarations = uses && new WeakMap();
  const functions = new Map();
  const exposed = new Map();
  const traits = new Map();
  let implementationCount = 0;
  let genericCount = 0;
  let instanceCount = 0;
  const constants = new Map();
  let initializing;
  let constantNodes = 256;
  const data = new Map();
  const bytes = new Map([['input',[]],['length',['Bytes']],['byte',['Bytes','Int']]]);
  let hasInput = false, hasStrings = false, hasWards = false, hasWeaves = false, inContract = false;
  let woven;
  let p = 0;
  const peek = () => tokens[p]?.word;
  const themed = peek() === (library ? 'domain' : 'system');
  if (themed) rejectPermissions(tokens);
  // Interpret aliases only at grammar positions that consume keywords.
  const aliases = new Map([
    ['art','fn'], ['form','struct'], ['element','enum'],
    ['access','import'], ['rune','const'], ['grant','impl'],
  ]);
  const keyword = () => (themed && aliases.get(peek())) || peek();
  function expect(ok, code = 'Syntax') {
    if (!ok) throw new Fault(code, tokens[p]?.line ?? line);
  }
  function take(word) { expect(peek() === word); p++; }
  function id() {
    expect(!themed || peek() !== 'generate', 'Reserved');
    expect(/^[A-Za-z_]\w*$/.test(peek() ?? ''));
    expect(!['true','false','if','else','repeat'].includes(peek()) && !ops.has(peek()), 'Reserved');
    expect(!hasStrings || peek() !== 'String', 'Reserved');
    expect(!hasInput || (!bytes.has(peek()) && peek() !== 'Bytes'), 'Reserved');
    return tokens[p++].word;
  }
  function type() {
    expect(['Int','Bool'].includes(peek()) || data.has(peek()) || (hasInput && peek() === 'Bytes') ||
      (hasStrings && peek() === 'String'), 'Type');
    if (uses && data.has(peek())) uses.set(p, declarations.get(data.get(peek())));
    return tokens[p++].word;
  }
  function list(read) {
    take('(');
    const items = [];
    if (peek() !== ')') for (;;) {
      expect(items.length < 16, 'Limit');
      items.push(read());
      if (peek() !== ',') break;
      take(',');
    }
    take(')');
    return items;
  }
  // Publish each definition only after checking its fields. This excludes
  // recursive layouts and keeps constructor types nominal.
  function declaration() {
    const kind = keyword(); p++;
    const nameIndex = p;
    const name = id();
    expect(!['Int','Bool','match','result'].includes(name), 'Reserved');
    expect(!data.has(name) && !constants.has(name), 'Duplicate');
    if (kind === 'collection') {
      take('(');
      const element = type();
      take(',');
      expect(/^\d+$/.test(peek()), 'Capacity');
      const capacity = Number(peek());
      expect(capacity >= 1 && capacity <= MAX_CAPACITY, 'Capacity');
      p++;
      take(')');
      data.set(name, { kind, element, capacity });
      declarations?.set(data.get(name), nameIndex);
      return;
    }
    const members = new Map();
    list(() => {
      const memberIndex = p;
      const key = id();
      expect(!members.has(key), 'Duplicate');
      let payload;
      if (kind === 'struct' || peek() === ':') {
        take(':');
        payload = type();
      }
      members.set(key, { index: members.size, type: payload });
      if (kind === 'struct') declarations?.set(members.get(key), memberIndex);
    });
    expect(members.size, 'EmptyType');
    data.set(name, { kind, members });
    declarations?.set(data.get(name), nameIndex);
  }

  function node(kind, type, args, fn) {
    const height = 1 + Math.max(fn?.body.height ?? 0, ...args.map(a => a.height));
    expect(height <= 64, 'Limit');
    return { kind, type, args, fn, height };
  }

  // Traits and implementations live in this unit only. A binding points to
  // an already checked function, never a runtime name or a host callback.
  function traitDefinition() {
    take('trait');
    const name = id();
    expect(!traits.has(name), 'DuplicateTrait');
    expect(traits.size < 8, 'TraitLimit');
    expect(!['Self','Int','Bool','Bytes','String'].includes(name) &&
      !functions.has(name) && !constants.has(name) && !data.has(name), 'Duplicate');
    take('{'); expect(keyword() === 'fn'); p++;
    const method = id();
    for (const part of ['(','Self',',','Self',')','->','Bool','}']) {
      expect(peek() === part, 'TraitSignature');
      p++;
    }
    traits.set(name,{ name, method, implementations: new Map() });
  }

  function implementation() {
    expect(keyword() === 'impl'); p++;
    const trait = traits.get(id());
    expect(trait, 'UnknownTrait');
    take('for');
    const concrete = type();
    expect(!trait.implementations.has(concrete), 'DuplicateImplementation');
    expect(implementationCount < 16, 'ImplementationLimit');
    take('=');
    const fn = functions.get(id());
    expect(fn, 'UnknownImplementation');
    expect(!fn.generic && fn.types.length === 2 && fn.types.every(t => t === concrete) &&
      fn.body.type === 'Bool', 'ImplementationType');
    take(';');
    trait.implementations.set(concrete,fn);
    implementationCount++;
  }

  // Parse the restricted body directly, so even unused templates are checked.
  // Store parameter slots only. No source rewriting or recursive expansion.
  function genericDefinition(name,visible) {
    expect(!visible, 'GenericExport');
    expect(++genericCount <= 16, 'GenericLimit');
    take('<');
    const variable = id();
    expect(!['Int','Bool','Bytes','String','match'].includes(variable) &&
      !data.has(variable) && !traits.has(variable) && variable !== name, 'GenericParameter');
    let trait;
    if (peek() === ':') {
      take(':');
      trait = traits.get(id());
      expect(trait, 'UnknownTrait');
    }
    expect(peek() === '>', 'GenericArity');
    take('>');
    const params = new Map();
    const types = list(() => {
      const declarationIndex = p;
      const key = id();
      expect(!params.has(key) && !constants.has(key) && !data.has(key) &&
        key !== variable && !(data.size && key === 'match'), 'Duplicate');
      take(':');
      expect(peek() === variable || peek() === 'Bool', 'GenericSignature');
      const type = tokens[p++].word;
      params.set(key,{ index: params.size, type });
      declarations?.set(params.get(key), declarationIndex);
      return type;
    });
    const identity = types.length === 1 && types[0] === variable;
    const selection = types.length === 3 && types[0] === 'Bool' &&
      types[1] === variable && types[2] === variable;
    expect(trait ? types.length === 2 && types.every(t => t === variable) :
      identity || selection, 'GenericSignature');
    take('->');
    expect(peek() === variable, 'GenericSignature');
    take(variable);
    expect(peek() === '{', 'GenericBody');
    take('{'); take('return');
    function slot(required) {
      const param = params.get(peek());
      expect(param && param.type === required, 'GenericBody');
      uses?.set(p, declarations.get(param));
      p++;
      return param.index;
    }
    let slots;
    if (!trait && identity) slots = [slot(variable)];
    else {
      take('if');
      let condition;
      if (trait) {
        expect(peek() === trait.name, 'TraitMethod');
        p++;
        take('.');
        expect(peek() === trait.method, 'TraitMethod');
        p++;
        take('(');
        const first = slot(variable);
        take(',');
        const second = slot(variable);
        expect(first !== second, 'GenericBody');
        take(')');
        condition = [first,second];
      } else condition = [slot('Bool')];
      take('{'); const yes = slot(variable); take('}');
      take('else'); take('{'); const no = slot(variable); take('}');
      expect(yes !== no, 'GenericBody');
      slots = [...condition,yes,no];
    }
    expect(peek() === '}', 'GenericBody');
    take('}');
    functions.set(name,{ generic: true, slots, trait, instances: new Map() });
  }

  function specialize(template) {
    expect(peek() === '<', 'GenericArgument');
    take('<');
    expect(peek() !== '>', 'GenericArity');
    const concrete = type();
    expect(peek() === '>', 'GenericArity');
    take('>');
    const { instances, slots, trait } = template;
    if (instances.has(concrete)) return instances.get(concrete);
    const method = trait?.implementations.get(concrete);
    if (trait) expect(method, 'MissingImplementation');
    expect(++instanceCount <= 16, 'InstantiationLimit');
    const types = trait ? [concrete,concrete] :
      slots.length === 1 ? [concrete] : ['Bool',concrete,concrete];
    const refs = slots.map(index => ({ kind: 'param', type: types[index], index, height: 1 }));
    let body;
    if (trait) {
      const test = node('call','Bool',refs.slice(0,2),method);
      body = node('if',concrete,[test,refs[2],refs[3]]);
    } else {
      body = refs.length === 1 ? refs[0] : node('if',concrete,refs);
    }
    const instance = { types, body };
    instances.set(concrete,instance);
    return instance;
  }

  function collectionOp(base, def, params, depth) {
    const op = peek();
    expect(['size','push','at','fold','any','all','filter','map'].includes(op), 'UnknownMethod');
    p++;
    take('(');
    if (op === 'size') {
      take(')');
      return node('size', 'Int', [base]);
    }
    if (op === 'any' || op === 'all' || op === 'filter' || op === 'map') {
      let result = op === 'filter' ? base.type : 'Bool';
      let output = 'Bool';
      if (op === 'map') {
        result = base.type;
        if (tokens[p + 1]?.word === ',') {
          result = id();
          take(',');
        }
        const dest = data.get(result);
        expect(dest?.kind === 'collection', 'Type');
        // Every possible receiver must fit, even on an untaken path.
        expect(dest.capacity >= def.capacity, 'Capacity');
        output = dest.element;
      }
      const fn = functions.get(id());
      expect(fn, 'Unknown');
      expect(!fn.generic, 'GenericCallback');
      take(')');
      expect(fn.types.length === 2 && fn.types[0] === def.element &&
        fn.types[1] === 'Int' && fn.body.type === output, 'Type');
      return node(op, result, [base], fn);
    }
    const arg = expr(params, depth + 1);
    if (op === 'fold') {
      take(',');
      const fn = functions.get(id());
      expect(fn, 'Unknown');
      expect(!fn.generic, 'GenericCallback');
      take(')');
      expect(fn.types.length === 3 && fn.types[0] === arg.type &&
        fn.types[1] === def.element && fn.types[2] === 'Int' &&
        fn.body.type === arg.type, 'Type');
      return node('fold', arg.type, [base,arg], fn);
    }
    take(')');
    if (op === 'at') {
      expect(arg.type === 'Int', 'Type');
      return node('at', def.element, [base,arg]);
    }
    expect(arg.type === def.element, 'Type');
    return { ...node('push', base.type, [base,arg]), capacity: def.capacity };
  }

  function expr(params, depth = 1) {
    let base = primary(params, depth);
    while (peek() === '.') {
      p++;
      const def = data.get(base.type);
      if (def?.kind === 'collection') {
        base = collectionOp(base, def, params, depth);
        continue;
      }
      expect(def?.kind === 'struct', 'Type');
      const field = def.members.get(id());
      expect(field, 'UnknownField');
      // Resolve each segment against its checked receiver, even when
      // multiple forms declare the same field at the same slot.
      uses?.set(p - 1, declarations.get(field));
      expect(base.height < 64, 'Limit');
      base = { kind: 'field', type: field.type, index: field.index,
        args: [base], height: base.height + 1 };
    }
    return base;
  }

  function primary(params, depth) {
    expect(depth <= 32, 'Limit');
    const next = () => expr(params, depth + 1);
    // Contextual call marker, not a reserved identifier. Existing invoke(...),
    // invoke<T>(...), field access and bare bindings keep their old meaning.
    const explicitCall = themed && peek() === 'invoke' &&
      /^[A-Za-z_]\w*$/.test(tokens[p+1]?.word ?? '') &&
      ['(', '<'].includes(tokens[p+2]?.word);
    if (explicitCall) p++;
    else if (themed && peek() === 'generate' && !initializing) {
      p++;
      expect(data.has(peek()), 'Type');
    }
    const word = peek();
    if (hasWards && word === 'ward' && tokens[p+1]?.word === '[') {
      const at = tokens[p].line;
      if (initializing || inContract) throw new Fault('WardContext',at);
      p++; take('['); const cond = next(); take(']');
      expect(cond.type === 'Bool', 'Type');
      take('{'); const body = next(); take('}');
      return { ...node('ward', body.type, [cond,body]), line: at };
    }
    if (initializing) {
      if (constantNodes-- <= 0) throw new Fault('ConstantLimit',tokens[p]?.line ?? line);
      // Admit only scalar syntax, even when a new runtime form is added.
      if (!ops.has(word) && !constants.has(word) &&
          !['true','false','if','-'].includes(word) && !/^\d+$/.test(word)) {
        const effect = word === 'repeat' || (hasInput && bytes.has(word)) ||
          tokens[p+1]?.word === '(';
        throw new Fault(effect ? 'ConstantEffect' : 'Unknown',tokens[p]?.line ?? line);
      }
    }
    // Only ordinary checked function calls and scalar built-ins use the marker.
    // Do not turn constructors, byte primitives or special forms into calls.
    // Constant-initializer restrictions above still apply unchanged.
    if (explicitCall) expect(functions.has(word) || ops.has(word), 'Unknown');
    if (hasStrings && word === '"') {
      const token = tokens[p++];
      const { names, parts, bytes } = token.template;
      const args = names.map(name => {
        const ref = params.has(name) ? { kind: 'param', ...params.get(name), height: 1 } :
          constants.get(name)?.literal;
        if (!ref) throw new Fault('Unknown',token.line);
        if (ref.type !== 'Int' && ref.type !== 'Bool') throw new Fault('InterpolationType',token.line);
        return ref;
      });
      return { ...node('string', 'String', args), parts, bytes, line: token.line };
    }
    if (constants.has(word)) {
      const binding = constants.get(word);
      if (initializing) initializing.dependencies.set(binding,tokens[p].line);
      p++;
      return binding.literal;
    }
    if (word === 'true' || word === 'false') {
      p++;
      return { kind: 'const', type: 'Bool', value: Number(word === 'true'), height: 1 };
    }
    if (word === '-' || /^\d+$/.test(word)) {
      if (word === '-') p++;
      expect(/^\d+$/.test(peek()));
      const value = Number(peek()) * (word === '-' ? -1 : 1);
      expect(value >= -2147483648 && value <= 2147483647, 'Range');
      p++;
      return { kind: 'const', type: 'Int', value: value | 0, height: 1 };
    }
    if (hasInput && bytes.has(word)) {
      p++;
      const args = list(next);
      const types = bytes.get(word);
      expect(args.length === types.length && args.every((a,i) => a.type === types[i]), 'Type');
      return node(word, word === 'input' ? 'Bytes' : 'Int', args);
    }
    if (data.size && word === 'match') {
      p++;
      take('('); const subject = next(); take(')');
      const def = data.get(subject.type);
      expect(def?.kind === 'enum', 'Type');
      take('{');
      const arms = new Map();
      let result;
      while (peek() !== '}') {
        if (arms.size) take(',');
        const tag = id();
        const variant = def.members.get(tag);
        expect(variant, 'UnknownVariant');
        expect(!arms.has(variant.index), 'Duplicate');
        const scope = new Map(params);
        take('(');
        if (variant.type) {
          const key = id();
          expect(!scope.has(key) && !data.has(key) && !constants.has(key) && key !== 'match', 'Duplicate');
          scope.set(key, { index: scope.size, type: variant.type });
          declarations?.set(scope.get(key), p - 1);
        }
        take(')'); take('->');
        const arm = expr(scope, depth + 1);
        result ??= arm.type;
        expect(arm.type === result, 'Type');
        arms.set(variant.index, arm);
      }
      take('}');
      expect(arms.size === def.members.size, 'NonExhaustive');
      const ordered = Array.from({ length: arms.size }, (_,i) => arms.get(i));
      const arities = Array.from(def.members.values(), v => v.type ? 1 : 0);
      return { ...node('match', result, [subject,...ordered]), arities };
    }
    if (data.has(word)) {
      p++;
      const def = data.get(word);
      if (def.kind === 'collection') {
        take('('); take(')');
        return node('empty', word, []);
      }
      let tag, types;
      if (def.kind === 'enum') {
        take('.');
        const variant = def.members.get(id());
        expect(variant, 'UnknownVariant');
        tag = variant.index;
        types = variant.type ? [variant.type] : [];
      } else {
        types = [...def.members.values()].map(field => field.type);
      }
      const args = list(next);
      expect(args.length === types.length && args.every((a,i) => a.type === types[i]), 'Type');
      return { ...node('construct', word, args), tag };
    }
    if (word === 'if') {
      p++;
      const cond = next();
      take('{'); const yes = next(); take('}');
      take('else'); take('{'); const no = next(); take('}');
      expect(cond.type === 'Bool' && yes.type === no.type, 'Type');
      return node('if', yes.type, [cond, yes, no]);
    }
    if (word === 'repeat') {
      p++;
      take('('); const count = next(); take(','); const seed = next(); take(',');
      const fn = functions.get(id());
      expect(fn, 'Unknown');
      expect(!fn.generic, 'GenericCallback');
      take(')');
      expect(count.type === 'Int' && fn.types.length === 2 && fn.types[0] === seed.type &&
        fn.types[1] === 'Int' && fn.body.type === seed.type, 'Type');
      return node('repeat', seed.type, [count, seed], fn);
    }
    if (ops.has(word)) p++;
    else id();
    if (params.has(word) && peek() !== '(' && peek() !== '<') {
      const binding = params.get(word);
      // The implicit contract result has no source declaration.
      if (declarations?.has(binding)) uses.set(p - 1, declarations.get(binding));
      return { kind: 'param', ...binding, height: 1 };
    }
    let fn = functions.get(word);
    if (fn?.generic) fn = specialize(fn);
    else expect(peek() !== '<', 'NotGeneric');
    const types = fn?.types ?? ops.get(word);
    expect(types, 'Unknown');
    const args = list(next);
    expect(args.length === types.length && args.every((a,i) => a.type === types[i]), 'Type');
    return node(fn ? 'call' : word, fn?.body.type ?? (['lt','eq','not'].includes(word) ? 'Bool' : 'Int'), args, fn);
  }

  // Headers establish types for forward references. Parse every initializer
  // once, then fill its shared literal only after all dependencies are ready.
  function constantDeclarations() {
    while (keyword() === 'const') {
      const at = tokens[p++].line;
      if (constants.size >= 32) throw new Fault('ConstantLimit',at);
      const name = id();
      expect(!['Int','Bool','match','result','const'].includes(name), 'Reserved');
      expect(!constants.has(name) && !functions.has(name), 'Duplicate');
      take(':');
      expect(['Int','Bool'].includes(peek()), 'ConstantType');
      const declared = type();
      take('=');
      const start = p;
      while (peek() && peek() !== ';') p++;
      const end = p;
      take(';');
      constants.set(name,{ at, start, end, dependencies: new Map(),
        literal: { kind: 'const', type: declared, height: 1 } });
    }
    const resume = p;
    for (const binding of constants.values()) {
      initializing = binding;
      p = binding.start;
      binding.body = expr(new Map());
      expect(p === binding.end);
      if (binding.body.type !== binding.literal.type) throw new Fault('ConstantType',binding.at);
    }
    initializing = undefined;
    p = resume;
    const order = [];
    function schedule(binding,at) {
      if (binding.active) throw new Fault('ConstantCycle',at);
      if (binding.done) return;
      binding.active = true;
      for (const [dependency,where] of binding.dependencies) schedule(dependency,where);
      binding.active = false;
      binding.done = true;
      order.push(binding);
    }
    for (const binding of constants.values()) schedule(binding,binding.at);
    for (const binding of order) {
      try {
        binding.literal.value = evaluate(binding.body,[]);
      } catch (error) {
        if (!(error instanceof Fault)) throw error;
        throw new Fault('Constant' + error.detail.code,binding.at);
      }
    }
  }

  if (library) {
    take(themed ? 'domain' : 'module');
    take(library);
  } else take(themed ? 'system' : 'program');
  if (themed && !library && peek() === 'wards') {
    expect(!scalarModules, 'UnsupportedWard');
    p++;
    hasWards = true;
    // This opt-in experiment is standalone scalar source only.
    expect(!['input','strings','import','const','struct','enum','collection','trait','impl'].includes(keyword()), 'WardProfile');
  }
  if (themed && !library && peek() === 'weaves' && !hasWards) {
    expect(!scalarModules, 'UnsupportedWeave');
    p++;
    hasWeaves = true;
    woven = new Set();
    expect(!['input','strings','import','const','struct','enum','collection','trait','impl'].includes(keyword()), 'WeaveProfile');
  }
  if (!library && peek() === 'input') {
    expect(!scalarModules, 'UnsupportedBytes');
    take('input'); take('Bytes');
    hasInput = true;
  }
  if (peek() === 'strings') {
    expect(!scalarModules, 'UnsupportedStrings');
    p++;
    hasStrings = true;
  }
  while (keyword() === 'import') {
    const at = tokens[p++].line;
    const from = id();
    take('.');
    const keyLine = tokens[p]?.line;
    const key = id();
    if (functions.has(key)) throw new Fault('DuplicateImport',keyLine);
    functions.set(key, resolve(from,key,at));
  }
  if (keyword() === 'const') {
    expect(!scalarModules || scalarModules === MODULE_CONSTANTS, 'UnsupportedConstants');
    constantDeclarations();
  }
  while (['struct','enum','collection'].includes(keyword())) {
    expect(!scalarModules, keyword() === 'collection' ? 'UnsupportedCollection' : 'UnsupportedData');
    declaration();
  }
  for (const name of functions.keys())
    expect(!data.has(name) && !(data.size && name === 'match'), 'Duplicate');
  while (['fn','trait','impl'].includes(keyword()) || (library && peek() === 'export') ||
      (hasWeaves && peek() === 'weave')) {
    const weaving = hasWeaves && peek() === 'weave';
    if (hasWards) expect(keyword() === 'fn', 'WardProfile');
    if (hasWeaves && !weaving) expect(keyword() === 'fn', 'WeaveProfile');
    if (peek() === 'trait') { expect(!scalarModules, 'UnsupportedTraits'); traitDefinition(); continue; }
    if (keyword() === 'impl') { expect(!scalarModules, 'UnsupportedTraits'); implementation(); continue; }
    const visible = peek() === 'export';
    if (visible) p++;
    expect(weaving || keyword() === 'fn'); p++;
    const name = id();
    expect(!traits.has(name), 'Duplicate');
    expect(!functions.has(name) && !constants.has(name) && !data.has(name) && !(data.size && name === 'match'), 'Duplicate');
    if (peek() === '<') {
      expect(!scalarModules, 'UnsupportedGenerics');
      expect(!hasWards, 'WardProfile');
      expect(!hasWeaves, 'WeaveProfile');
      genericDefinition(name,visible);
      continue;
    }
    const params = new Map();
    const types = list(() => {
      const declarationIndex = p;
      const key = id();
      expect(!params.has(key) && !constants.has(key) && !data.has(key) && !(data.size && key === 'match'), 'Duplicate');
      take(':');
      const t = type();
      params.set(key, { index: params.size, type: t });
      declarations?.set(params.get(key), declarationIndex);
      return t;
    });
    take('->'); const result = type();
    if (visible) expect([...types,result].every(t => t === 'Int' || t === 'Bool'), 'ExportType');
    const requires = [], ensures = [];
    if (weaving) {
      expect(types.length === 1, 'Type');
      take('=');
      // The chain is exactly the nested scalar call expression. The leftmost
      // input parameter is read once, all stages use the ordinary call node
      // and fuel/height rules, and there is no separate runtime opcode.
      let body = { kind: 'param', ...params.values().next().value, height: 1 };
      let stageCount = 0;
      for (;;) {
        expect(++stageCount <= 31, 'Limit'); // nested calls + parameter depth <= 32
        const at = tokens[p]?.line ?? line;
        const key = id();
        const fn = functions.get(key);
        if (!fn) throw new Fault('Unknown',at);
        if (woven.has(key) || fn.generic || fn.requires.length || fn.ensures.length)
          throw new Fault('WeaveStage',at);
        if (fn.types.length !== 1 || fn.types[0] !== body.type)
          throw new Fault('Type',at);
        body = node('call',fn.body.type,[body],fn);
        if (peek() !== '->') break;
        p++;
      }
      expect(stageCount >= 2, 'WeaveStage');
      expect(body.type === result, 'Type');
      take(';');
      functions.set(name, { index: functions.size, types, body, requires, ensures });
      woven.add(name);
      continue;
    }
    // Geis is contextual at this ordinary function's contract position. Store
    // it in the existing precondition AST; evaluation and proof are unchanged.
    const precondition = themed ? 'geis' : 'requires';
    if (peek() === precondition || peek() === 'ensures') {
      expect(!scalarModules, 'UnsupportedContracts');
      expect(!params.has('result'), 'Reserved');
      const post = new Map(params);
      post.set('result', { index: params.size, type: result });
      for (const [clauseKeyword, clauses, scope] of [[precondition, requires, params], ['ensures', ensures, post]]) {
        while (peek() === clauseKeyword) {
          p++;
          inContract = true;
          const clause = expr(scope);
          inContract = false;
          expect(clause.type === 'Bool', 'Type');
          clauses.push(clause);
        }
      }
    }
    take('{'); take('return');
    const body = expr(params);
    expect(body.type === result, 'Type');
    take('}');
    functions.set(name, { index: functions.size, types, body, requires, ensures });
    if (visible) exposed.set(name,functions.get(name));
  }
  if (library) {
    expect(!peek());
    return { functions, exposed };
  }
  take('return');
  const root = expr(new Map());
  expect(!peek());
  if (!aggregate) expect(['Int','Bool'].includes(root.type) || (hasStrings && root.type === 'String'), 'ScalarRoot');
  return { functions, root, data, hasInput, hasStrings, ...(hasWards ? { hasWards } : {}), hasTraits: traits.size > 0,
    hasGenerics: genericCount > 0, hasConstants: constants.size > 0 };
}

// Reject entire programs, including unused declarations and dead branches,
// before entering the scalar prover, evidence checker or code generator.
function scalarProgram(source, allowConstants) {
  const unit = strings.tokenizePure(source);
  if (unit.tokens[0]?.word === 'system' && unit.tokens[1]?.word === 'wards')
    throw new Fault('UnsupportedWard',unit.tokens[1].line);
  if (['module','domain'].includes(unit.tokens[0]?.word)) throw new Fault('UnsupportedModules');
  const program = parseUnit(unit, null, () => { throw new Fault('UnsupportedModules'); });
  if (program.hasTraits) throw new Fault('UnsupportedTraits');
  if (program.hasGenerics) throw new Fault('UnsupportedGenerics');
  if (program.hasStrings) throw new Fault('UnsupportedStrings');
  if (program.hasConstants && !allowConstants) throw new Fault('UnsupportedConstants');
  if ([...program.data.values()].some(def => def.kind === 'collection'))
    throw new Fault('UnsupportedCollection');
  if (program.hasInput) throw new Fault('UnsupportedBytes');
  if (program.data.size) throw new Fault('UnsupportedData');
  return program;
}

function parseScalar(source) { return scalarProgram(source, false); }
// Explicit experimental compiler profile. Verification and replay keep parseScalar.
function parseScalarConstants(source) { return scalarProgram(source, true); }
// The closed module profile does not alter the ordinary interpreter's linker.
function parseScalarModules(source, sources) {
  return require('./scalar-modules').linkScalar(source,sources,
    (unit,library,resolve) => parseUnit(unit,library,resolve,false,true));
}

function parseScalarModulesWithConstants(source, sources) {
  return require('./scalar-modules').linkScalar(source,sources,
    (unit,library,resolve) => parseUnit(unit,library,resolve,false,MODULE_CONSTANTS));
}

// A distinct opt-in entry for the Rust-only Bytes V1 experiment.
// Keep parseScalar and every existing codegen/proof gate unchanged.
function parseScalarBytesV1(source) {
  const unit = strings.tokenizePure(source);
  if (unit.tokens[0]?.word === 'system' && unit.tokens[1]?.word === 'wards')
    throw new Fault('UnsupportedWard',unit.tokens[1].line);
  if (['module','domain'].includes(unit.tokens[0]?.word)) throw new Fault('UnsupportedModules');
  const program = parseUnit(unit, null, () => { throw new Fault('UnsupportedModules'); });
  if (program.hasTraits) throw new Fault('UnsupportedTraits');
  if (program.hasGenerics) throw new Fault('UnsupportedGenerics');
  if (program.hasStrings) throw new Fault('UnsupportedStrings');
  if (program.hasConstants) throw new Fault('UnsupportedConstants');
  if ([...program.data.values()].some(def => def.kind === 'collection'))
    throw new Fault('UnsupportedCollection');
  if (!program.hasInput) throw new Fault('UnsupportedBytes');
  if (program.data.size) throw new Fault('UnsupportedData');
  return program;
}

// A separate bounded aggregate Bytes development entry. The compiler owns
// its narrower structural schema validation; no existing backend widens.
function parseAggregateBytesV1(source) {
  const unit = strings.tokenizePure(source);
  if (unit.tokens[0]?.word === 'system' && unit.tokens[1]?.word === 'wards')
    throw new Fault('UnsupportedWard',unit.tokens[1].line);
  if (['module','domain'].includes(unit.tokens[0]?.word)) throw new Fault('UnsupportedModules');
  const program = parseUnit(unit, null, () => { throw new Fault('UnsupportedModules'); }, true);
  if (program.hasTraits) throw new Fault('UnsupportedTraits');
  if (program.hasGenerics) throw new Fault('UnsupportedGenerics');
  if (program.hasStrings) throw new Fault('UnsupportedStrings');
  if (program.hasConstants) throw new Fault('UnsupportedConstants');
  if ([...program.data.values()].some(def => def.kind === 'collection'))
    throw new Fault('UnsupportedCollection');
  if (!program.hasInput) throw new Fault('UnsupportedBytes');
  return program;
}

function evaluate(root, inputs, snapshot) {
  let fuel = 10000;
  let slots = COLLECTION_SLOTS;
  let remainingText = strings.MAX_TEXT;
  function visit(n, env) {
    if (!fuel--) throw new Fault('Limit');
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
      if (!subject || typeof subject !== 'object' || !Number.isInteger(subject.tag) ||
          subject.tag < 0 || subject.tag >= n.args.length - 1 ||
          !Array.isArray(subject.fields) ||
          (n.arities && subject.fields.length !== n.arities[subject.tag]))
        throw new Fault('InvalidEnumTag');
      return visit(n.args[1 + subject.tag], env.concat(subject.fields));
    }
    const args = n.args.map((_,i) => at(i));
    const [a,b] = args;
    let value;
    switch (n.kind) {
      case 'string': {
        let size = n.bytes;
        for (let i = 0; i < args.length; i++) size += strings.width(n.args[i].type,args[i]);
        if (size > remainingText) throw new Fault('StringLimit',n.line);
        if (size > fuel) throw new Fault('Limit',n.line);
        remainingText -= size;
        fuel -= size;
        return strings.render(n,args);
      }
      case 'empty': return [];
      case 'size': return a.length;
      case 'push': {
        if (a.length >= n.capacity) throw new Fault('Capacity');
        // Charge all copied references, even if a previous version is dead.
        const cost = a.length + 1;
        if (cost > slots) throw new Fault('Storage');
        slots -= cost;
        return [...a,b];
      }
      case 'at':
        if (b < 0 || b >= a.length) throw new Fault('Bounds');
        return a[b];
      case 'map':
      case 'filter': {
        // Only this invocation sees the builder. Its length cannot exceed
        // the receiver's capacity. Charge each retained reference once.
        const kept = [];
        for (let i = 0; i < a.length; i++) {
          const item = visit(n.fn.body, [a[i],i]);
          if (n.kind === 'filter' && !item) continue;
          if (!slots) throw new Fault('Storage');
          slots--;
          kept.push(n.kind === 'map' ? item : a[i]);
        }
        return kept;
      }
      case 'any':
      case 'all': {
        // Bool values are 0 or 1. Visit only the required prefix using the
        // same evaluator (and budgets) as the receiver and enclosing calls.
        const decisive = n.kind === 'any' ? 1 : 0;
        for (let i = 0; i < a.length; i++)
          if (visit(n.fn.body, [a[i],i]) === decisive) return decisive;
        return 1 - decisive;
      }
      case 'fold':
        value = b;
        for (let i = 0; i < a.length; i++) value = visit(n.fn.body, [value,a[i],i]);
        return value;
      case 'input': return snapshot;
      case 'length': return a.length;
      case 'byte':
        if (b < 0 || b >= a.length) throw new Fault('Bounds');
        return a[b];
      case 'construct': return { tag: n.tag, fields: args };
      case 'field': return a.fields[n.index];
      case 'call': return visit(n.fn.body, args);
      case 'repeat':
        if (a < 0 || a > 10000) throw new Fault('Limit');
        value = b;
        for (let i = 0; i < a; i++) value = visit(n.fn.body, [value,i]);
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
  }
  return visit(root, inputs);
}

function snapshotInput(hasInput, input) {
  if (hasInput && input === undefined) throw new Fault('MissingInput');
  if (!hasInput && input !== undefined) throw new Fault('UnexpectedInput');
  let snapshot;
  if (hasInput) {
    if (!require('node:util').types.isUint8Array(input)) throw new Fault('InputType');
    // Copy internal typed-array storage into a fixed buffer. Neither an
    // overridden length getter nor a custom iterator controls allocation.
    const storage = new Uint8Array(MAX_BYTES);
    const proto = Object.getPrototypeOf(Uint8Array.prototype);
    const buffer = Object.getOwnPropertyDescriptor(proto,'buffer').get.call(input);
    if (require('node:util').types.isSharedArrayBuffer(buffer)) throw new Fault('InputType');
    const size = Object.getOwnPropertyDescriptor(proto,'length').get.call(input);
    if (size > MAX_BYTES) throw new Fault('InputLimit');
    try { storage.set(input); } catch { throw new Fault('InputType'); }
    snapshot = storage.subarray(0,size);
  }
  return snapshot;
}

function run(source, input, sources = []) {
  const { root, hasInput } = parse(source, sources);
  const value = evaluate(root, [], snapshotInput(hasInput,input));
  return root.type === 'Bool' ? Boolean(value) : value;
}

function runResult(source, input, expectedType, options) {
  const { root, hasInput, data } = require('./modules').link(source, [],
    (unit, library, resolve) => parseUnit(unit, library, resolve, true));
  if (typeof expectedType !== 'string' || root.type !== expectedType || !data.has(root.type))
    throw new Fault('ResultType');
  const produce = () => evaluate(root, [], snapshotInput(hasInput,input));
  const { detach } = require('./result');
  return options === undefined ?
    detach(data,root.type,produce) :
    detach(data,root.type,produce,options);
}

function runEnumResult(source, input, expectedType) {
  return runResult(source, input, expectedType, { allowEnums: true });
}

module.exports = { parse, parseForEditor, parseScalar, parseScalarConstants, parseScalarModules, parseScalarModulesWithConstants, parseScalarBytesV1, parseAggregateBytesV1, snapshotInput, run, runResult, runEnumResult, evaluate, MAX_BYTES };
