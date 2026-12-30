'use strict';

const { Fault, tokenize } = require('../../runelle/check');
const { positionedTokens } = require('../token-positions');

// Scalar nodes do not retain spans. Walk the already checked tree and
// consume its exact spelling in lockstep. Never guess by searching a line.
function locations(program, source) {
  const tokens = [...positionedTokens(source, tokenize(source).tokens)];
  const themed = tokens[0]?.word === 'system';
  const sites = new Map();
  const names = new Map();
  let cursor = 0;
  const peek = () => tokens[cursor]?.word;
  function take(expected) {
    if (peek() !== expected) throw new Fault('TraceLocation');
    cursor++;
  }
  function expression(node, frame) {
    // Mirror the checked contextual call marker. An identifier named
    // invoke followed directly by '(' is the ordinary callee.
    if (themed && peek() === 'invoke' && /^[A-Za-z_]\w*$/.test(tokens[cursor+1]?.word ?? '') &&
        tokens[cursor+2]?.word === '(') take('invoke');
    if (!frame.contract) sites.set(node, { frame, start: tokens[cursor].start });
    if (node.kind === 'param') return take(frame.params[node.index] ?? 'result');
    if (node.kind === 'const') {
      if (node.type === 'Bool') return take(node.value ? 'true' : 'false');
      const negative = peek() === '-';
      if (negative) take('-');
      if (Number(peek()) * (negative ? -1 : 1) !== node.value) throw new Fault('TraceLocation');
      cursor++;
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
    take(node.kind === 'call' ? names.get(node.fn) : node.kind);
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

  take(peek() === 'system' ? 'system' : 'program');
  for (const [name, fn] of program.functions) {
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
        expression(node, { ...frame, contract: true });
      }
    }
    take('{'); take('return'); expression(fn.body, frame); take('}');
  }
  take('return');
  expression(program.root, { name: null, params: [], types: [] });
  if (cursor !== tokens.length) throw new Fault('TraceLocation');
  return sites;
}

module.exports = { locations };
