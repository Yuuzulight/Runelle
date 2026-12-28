'use strict';

const { tokenize, Fault } = require('./check');
const ops = new Map(['add','sub','mul','div','lt','eq','not'].map(k => [k, k === 'not' ? ['Bool'] : ['Int','Int']]));

function parse(source) {
  const { tokens, line } = tokenize(source);
  const functions = new Map();
  const data = new Map();
  let p = 0;
  const peek = () => tokens[p]?.word;
  function expect(ok, code = 'Syntax') {
    if (!ok) throw new Fault(code, tokens[p]?.line ?? line);
  }
  function take(word) { expect(peek() === word); p++; }
  function id() {
    expect(/^[A-Za-z_]\w*$/.test(peek() ?? ''));
    expect(!['true','false','if','else','repeat'].includes(peek()) && !ops.has(peek()), 'Reserved');
    return tokens[p++].word;
  }
  function type() {
    expect(['Int','Bool'].includes(peek()) || data.has(peek()), 'Type');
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
    const kind = tokens[p++].word;
    const name = id();
    expect(!['Int','Bool','match','result'].includes(name), 'Reserved');
    expect(!data.has(name), 'Duplicate');
    const members = new Map();
    list(() => {
      const key = id();
      expect(!members.has(key), 'Duplicate');
      let payload;
      if (kind === 'struct' || peek() === ':') {
        take(':');
        payload = type();
      }
      members.set(key, { index: members.size, type: payload });
    });
    expect(members.size, 'EmptyType');
    data.set(name, { kind, members });
  }

  function expr(params, depth = 1) {
    let base = primary(params, depth);
    while (peek() === '.') {
      p++;
      const def = data.get(base.type);
      expect(def?.kind === 'struct', 'Type');
      const field = def.members.get(id());
      expect(field, 'UnknownField');
      expect(base.height < 64, 'Limit');
      base = { kind: 'field', type: field.type, index: field.index,
        args: [base], height: base.height + 1 };
    }
    return base;
  }

  function primary(params, depth) {
    expect(depth <= 32, 'Limit');
    const next = () => expr(params, depth + 1);
    const word = peek();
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
    function node(kind, type, args, fn) {
      const height = 1 + Math.max(fn?.body.height ?? 0, ...args.map(a => a.height));
      expect(height <= 64, 'Limit');
      return { kind, type, args, fn, height };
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
          expect(!scope.has(key) && !data.has(key) && key !== 'match', 'Duplicate');
          scope.set(key, { index: scope.size, type: variant.type });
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
      return node('match', result, [subject,...ordered]);
    }
    if (data.has(word)) {
      p++;
      const def = data.get(word);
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
      take(')');
      expect(count.type === 'Int' && fn.types.length === 2 && fn.types[0] === seed.type &&
        fn.types[1] === 'Int' && fn.body.type === seed.type, 'Type');
      return node('repeat', seed.type, [count, seed], fn);
    }
    if (ops.has(word)) p++;
    else id();
    if (params.has(word) && peek() !== '(')
      return { kind: 'param', ...params.get(word), height: 1 };
    const fn = functions.get(word);
    const types = fn?.types ?? ops.get(word);
    expect(types, 'Unknown');
    const args = list(next);
    expect(args.length === types.length && args.every((a,i) => a.type === types[i]), 'Type');
    return node(fn ? 'call' : word, fn?.body.type ?? (['lt','eq','not'].includes(word) ? 'Bool' : 'Int'), args, fn);
  }

  take('program');
  while (peek() === 'struct' || peek() === 'enum') declaration();
  while (peek() === 'fn') {
    p++;
    const name = id();
    expect(!functions.has(name) && !data.has(name) && !(data.size && name === 'match'), 'Duplicate');
    const params = new Map();
    const types = list(() => {
      const key = id();
      expect(!params.has(key) && !data.has(key) && !(data.size && key === 'match'), 'Duplicate');
      take(':');
      const t = type();
      params.set(key, { index: params.size, type: t });
      return t;
    });
    take('->'); const result = type();
    const requires = [], ensures = [];
    if (peek() === 'requires' || peek() === 'ensures') {
      expect(!params.has('result'), 'Reserved');
      const post = new Map(params);
      post.set('result', { index: params.size, type: result });
      for (const [keyword, clauses, scope] of [['requires', requires, params], ['ensures', ensures, post]]) {
        while (peek() === keyword) {
          p++;
          const clause = expr(scope);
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
  }
  take('return');
  const root = expr(new Map());
  expect(!peek());
  expect(!data.has(root.type), 'ScalarRoot');
  return { functions, root, data };
}

// Reject entire programs, including unused declarations and dead branches,
// before entering the scalar prover, evidence checker or code generator.
function parseScalar(source) {
  const program = parse(source);
  if (program.data.size) throw new Fault('UnsupportedData');
  return program;
}

function evaluate(root, inputs) {
  let fuel = 10000;
  function visit(n, env) {
    if (!fuel--) throw new Fault('Limit');
    if (n.kind === 'const') return n.value;
    if (n.kind === 'param') return env[n.index];
    const at = i => visit(n.args[i], env);
    if (n.kind === 'if') return at(0) ? at(1) : at(2);
    if (n.kind === 'match') {
      const subject = at(0);
      return visit(n.args[1 + subject.tag], env.concat(subject.fields));
    }
    const args = n.args.map((_,i) => at(i));
    const [a,b] = args;
    let value;
    switch (n.kind) {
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

function run(source) {
  const { root } = parse(source);
  const value = evaluate(root, []);
  return root.type === 'Bool' ? Boolean(value) : value;
}

module.exports = { parse, parseScalar, run, evaluate };
