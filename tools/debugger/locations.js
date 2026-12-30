'use strict';

const { Fault, tokenize } = require('../../runelle/check');
const { positionedTokens } = require('../token-positions');

// Checked nodes do not retain spans. Walk the already checked tree and
// consume its exact spelling in lockstep. Never guess by searching a line.
function locations(program, source, sources) {
  const sites = new Map();
  if (!sources) {
    walk(program, source, sites);
    return sites;
  }

  // parseScalarModules has already validated all units. Replay the same
  // resolver order as linkScalar: dependencies first, each definition once.
  // The linked IDs cover private and unused declarations too. Never resolve
  // a call by spelling alone or search another unit for a matching name.
  const texts = new Map(sources.map(text => [tokenize(text).tokens[1].word, text]));
  let index = 0;
  function next() {
    const fn = program.functions.get(index++);
    if (!fn) throw new Fault('TraceLocation');
    return fn;
  }
  require('../../runelle/modules').link(source, sources, (_, owner, resolve) =>
    walk(program, owner === null ? source : texts.get(owner), sites, { owner, resolve, next }));
  if (index !== program.functions.size) throw new Fault('TraceLocation');
  return sites;
}

function walk(program, source, sites, linked) {
  const tokens = [...positionedTokens(source, tokenize(source).tokens)];
  const names = new Map();
  let cursor = 0;
  const peek = () => tokens[cursor]?.word;
  function take(expected) {
    if (peek() !== expected) throw new Fault('TraceLocation');
    cursor++;
  }
  function expression(node, frame) {
    function mark() {
      if (!frame.contract) sites.set(node, { frame, start: tokens[cursor].start, owner: linked?.owner });
    }
    if (['field', 'size', 'push', 'at', 'fold', 'any', 'all', 'map', 'filter'].includes(node.kind)) {
      const [receiver, arg] = node.args;
      expression(receiver, frame);
      take('.');
      mark();
      if (node.kind === 'field') {
        const def = program.data.get(receiver.type);
        return take([...def.members.keys()][node.index]);
      }
      take(node.kind); take('(');
      if (arg) expression(arg, frame);
      if (node.kind === 'fold') take(',');
      // map may name the destination even when it equals the receiver type.
      if (node.kind === 'map' && tokens[cursor + 1]?.word === ',') {
        take(node.type); take(',');
      }
      if (node.fn) take(names.get(node.fn));
      take(')');
      return;
    }
    // A postfix chain visits its receiver above. Consume the contextual
    // marker only at the primary, before recording the callee's position.
    // invoke(...) itself is an ordinary identifier. Generics are excluded.
    if (themed && peek() === 'invoke' && /^[A-Za-z_]\w*$/.test(tokens[cursor + 1]?.word ?? '') &&
        tokens[cursor + 2]?.word === '(') take('invoke');
    mark();
    if (node.kind === 'param') return take(frame.params[node.index] ?? 'result');
    if (node.kind === 'const') {
      if (node.type === 'Bool') return take(node.value ? 'true' : 'false');
      const negative = peek() === '-';
      if (negative) take('-');
      if (Number(peek()) * (negative ? -1 : 1) !== node.value) throw new Fault('TraceLocation');
      cursor++;
      return;
    }
    if (node.kind === 'match') {
      take('match'); take('(');
      const subject = node.args[0];
      expression(subject, frame);
      take(')'); take('{');
      // Source order may differ from the checker's variant order.
      const variants = program.data.get(subject.type).members;
      for (let i = 0; i < variants.size; i++) {
        if (i) take(',');
        const variant = variants.get(peek());
        if (!variant) throw new Fault('TraceLocation');
        cursor++;
        take('(');
        let scope = frame;
        if (variant.type) {
          const binding = peek();
          take(binding);
          scope = { ...frame, params: [...frame.params, binding], types: [...frame.types, variant.type] };
        }
        take(')'); take('->');
        expression(node.args[1 + variant.index], scope);
      }
      take('}');
      return;
    }
    if (node.kind === 'if') {
      take('if');
      expression(node.args[0], frame);
      take('{'); expression(node.args[1], frame); take('}');
      take('else');
      take('{'); expression(node.args[2], frame); take('}');
      return;
    }
    if (node.kind === 'construct' || node.kind === 'empty') {
      if (themed && peek() === 'generate') take('generate');
      take(node.type);
      if (node.tag !== undefined) {
        take('.');
        take([...program.data.get(node.type).members.keys()][node.tag]);
      }
    } else take(node.kind === 'call' ? names.get(node.fn) : node.kind);
    take('(');
    node.args.forEach((child, index) => {
      if (index) take(',');
      expression(child, frame);
    });
    if (node.kind === 'repeat') {
      take(',');
      take(names.get(node.fn));
    }
    take(')');
  }

  const library = linked?.owner != null;
  const themed = peek() === (library ? 'domain' : 'system');
  if (library) {
    take(themed ? 'domain' : 'module');
    take(linked.owner);
  } else take(themed ? 'system' : 'program');
  if (linked) {
    while (peek() === 'import' || (themed && peek() === 'access')) {
      const line = tokens[cursor++].start.line;
      const from = tokens[cursor++].word;
      take('.');
      const key = tokens[cursor++].word;
      names.set(linked.resolve(from, key, line), key);
    }
  }
  for (const [name, def] of program.data ?? []) {
    const alias = { struct: 'form', enum: 'element' }[def.kind];
    take(themed && peek() === alias ? alias : def.kind);
    take(name); take('(');
    if (def.kind === 'collection') {
      take(def.element); take(',');
      if (Number(peek()) !== def.capacity) throw new Fault('TraceLocation');
      cursor++;
    } else {
      for (const [member, field] of def.members) {
        if (field.index) take(',');
        take(member);
        if (field.type) { take(':'); take(field.type); }
      }
    }
    take(')');
  }
  function declaration(name, fn) {
    names.set(fn, name);
    take(peek() === 'art' ? 'art' : 'fn');
    take(name);
    take('(');
    const params = fn.types.map((type, index) => {
      if (index) take(',');
      const param = peek();
      take(param); take(':'); take(type);
      return param;
    });
    const frame = { name, params, types: fn.types };
    take(')'); take('->'); take(fn.body.type);
    for (const clause of ['requires', 'ensures']) {
      for (const node of fn[clause]) {
        take(themed && clause === 'requires' ? 'geis' : clause);
        const params = clause === 'ensures' ? [...frame.params, 'result'] : frame.params;
        expression(node, { ...frame, params, contract: true });
      }
    }
    take('{'); take('return'); expression(fn.body, frame); take('}');
  }
  const functions = new Map(), exposed = new Map();
  if (linked) {
    while (peek() === 'fn' || peek() === 'art' || peek() === 'export') {
      const visible = peek() === 'export';
      if (visible) take('export');
      const name = tokens[cursor + 1].word;
      const fn = linked.next();
      declaration(name, fn);
      functions.set(name, fn);
      if (visible) exposed.set(name, fn);
    }
  } else {
    for (const [name, fn] of program.functions) declaration(name, fn);
  }
  if (!library) {
    take('return');
    expression(program.root, { name: null, params: [], types: [] });
  }
  if (cursor !== tokens.length) throw new Fault('TraceLocation');
  return { functions, exposed };
}

module.exports = { locations };
