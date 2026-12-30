'use strict';

const pure = require('../../runelle/pure');
const { Fault } = require('../../runelle/check');

const primitives = new Set(['add', 'sub', 'mul', 'div', 'lt', 'eq', 'not']);

// The generator stack holds pending operands and return points. No history
// or trace is needed, and only parseScalar can supply executable nodes.
function liveSession(source) {
  const program = pure.parseScalar(source);
  const budget = 10000;
  let step = 0;
  let active;
  function* visit(node, env, depth) {
    const frame = { node, env, depth };
    active = frame;
    if (step === budget) throw new Fault('Limit');
    yield frame;
    step++;
    if (node.kind === 'const') return node.value;
    if (node.kind === 'param') return env[node.index];
    if (node.kind === 'if') {
      const condition = yield* visit(node.args[0], env, depth);
      return yield* visit(node.args[condition ? 1 : 2], env, depth);
    }

    const args = [];
    for (const child of node.args) args.push(yield* visit(child, env, depth));
    active = frame;
    if (node.kind === 'call') return yield* visit(node.fn.body, args, depth + 1);
    if (node.kind === 'repeat') {
      // As in the interpreter, evaluate the seed before checking the count.
      const [count, seed] = args;
      if (count < 0 || count > 10000) throw new Fault('Limit');
      let value = seed;
      for (let i = 0; i < count; i++) {
        value = yield* visit(node.fn.body, [value, i], depth + 1);
      }
      return value;
    }
    if (!primitives.has(node.kind)) throw new Fault('UnsupportedOperation');
    // Reuse Runelle's exact Int32 and Bool operations. Only literal operands
    // enter this bounded reduction. All source visits are charged above.
    return pure.evaluate({ kind: node.kind, args: args.map(value => ({ kind: 'const', value })) }, []);
  }

  const execution = visit(program.root, [], 0);
  let state;
  function advance() {
    if (state && !state.visit) return state;
    try {
      const next = execution.next();
      if (next.done) {
        const value = program.root.type === 'Bool' ? Boolean(next.value) : next.value;
        state = { step, value };
      } else state = { step, visit: next.value };
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      state = { step, failure: active, code: error.detail.code };
    }
    return state;
  }
  function close() {
    if (state?.closed) return;
    execution.return();
    active = null;
    state = { closed: true, step };
  }
  return { program, budget, advance, close };
}

module.exports = { liveSession };
