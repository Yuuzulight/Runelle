'use strict';

const pure = require('../../runelle/pure');
const { Fault } = require('../../runelle/check');

const { checkedData } = require('./data');
const dataOps = new Set(['construct', 'field', 'empty', 'size', 'push', 'at']);
const primitives = new Set(['add', 'sub', 'mul', 'div', 'lt', 'eq', 'not']);

// The generator stack holds pending operands and return points. No history
// or trace is needed. Only checked source can supply executable nodes.
function liveSession(source, data = false) {
  const program = data ? checkedData(source) : pure.parseScalar(source);
  let slots = 4096; // Shared across calls, as in pure.evaluate.
  const budget = 10000;
  let step = 0;
  let active;
  // Expression children share their caller. Only a checked function or
  // iteration callback adds a frame, pointing back to its exact call site.
  function* visit(node, env, caller) {
    const frame = { node, env, caller, depth: caller ? caller.depth + 1 : 0 };
    active = frame;
    if (step === budget) throw new Fault('Limit');
    yield frame;
    step++;
    if (node.kind === 'const') return node.value;
    if (node.kind === 'param') return env[node.index];
    if (node.kind === 'if') {
      const condition = yield* visit(node.args[0], env, caller);
      return yield* visit(node.args[condition ? 1 : 2], env, caller);
    }

    if (data && node.kind === 'match') {
      const subject = yield* visit(node.args[0], env, caller);
      active = frame;
      if (!subject || !Number.isInteger(subject.tag) || subject.tag < 0 ||
          subject.tag >= node.arities.length || !Array.isArray(subject.fields) ||
          subject.fields.length !== node.arities[subject.tag]) throw new Fault('InvalidEnumTag');
      // The checker orders arms by tag. Only the selected expression
      // inherits the payload, without creating a new call frame.
      return yield* visit(node.args[1 + subject.tag], env.concat(subject.fields), caller);
    }

    const args = [];
    for (const child of node.args) args.push(yield* visit(child, env, caller));
    active = frame;
    if (node.kind === 'call') return yield* visit(node.fn.body, args, frame);
    if (node.kind === 'repeat') {
      // As in the interpreter, evaluate the seed before checking the count.
      const [count, seed] = args;
      if (count < 0 || count > 10000) throw new Fault('Limit');
      let value = seed;
      for (let i = 0; i < count; i++) {
        value = yield* visit(node.fn.body, [value, i], frame);
      }
      return value;
    }
    if (data && (node.kind === 'map' || node.kind === 'filter')) {
      const [items] = args;
      // The checker proves destination capacity for the entire receiver.
      // Keep the partial result private, even across nested suspensions.
      const output = [];
      for (let i = 0; i < items.length; i++) {
        const result = yield* visit(node.fn.body, [items[i], i], frame);
        if (node.kind === 'filter' && !result) continue;
        // A callback fault precedes a storage fault. A failed append
        // belongs to the collection method in the caller's frame.
        active = frame;
        if (!slots) throw new Fault('Storage');
        slots--;
        output.push(node.kind === 'map' ? result : items[i]);
      }
      return Object.freeze(output);
    }
    if (data && (node.kind === 'any' || node.kind === 'all')) {
      // Only the checker-selected body runs. Keep Runelle's numeric Bool
      // representation until the root result or an inspector snapshot.
      const decisive = node.kind === 'any' ? 1 : 0;
      const [items] = args;
      for (let i = 0; i < items.length; i++) {
        const answer = yield* visit(node.fn.body, [items[i], i], frame);
        if (answer === decisive) return decisive;
      }
      return 1 - decisive;
    }
    if (data && node.kind === 'fold') {
      const [items, seed] = args;
      let value = seed;
      for (let i = 0; i < items.length; i++) {
        value = yield* visit(node.fn.body, [value, items[i], i], frame);
      }
      return value;
    }
    if (!primitives.has(node.kind) && !(data && dataOps.has(node.kind))) {
      throw new Fault('UnsupportedOperation');
    }
    // Reuse the checked operation with already computed operands. All
    // source visits are charged above.
    const value = pure.evaluate({ ...node, args: args.map(value => ({ kind: 'const', value })) }, []);
    if (node.kind === 'push') {
      // Charge the copied references after capacity validation and before
      // publishing the new version, across all calls and iterations.
      if (value.length > slots) throw new Fault('Storage');
      slots -= value.length;
    }
    return value;
  }

  const execution = visit(program.root, [], null);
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
