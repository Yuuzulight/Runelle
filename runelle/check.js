'use strict';

const operations = new Map([
  ['Host.Read<Snapshot>', 'snapshot'],
  ['Host.Read<Text>', 'read'],
  ['Host.Transform<Compare>', 'compare'],
  ['Host.Notify<Completion>', 'cue'],
  // Legacy spellings only. No adapters are loaded.
  ['Arcana.Read<Folio,Fixture>', 'snapshot'],
  ['Elysia.Read<OneSummary>', 'read'],
  ['Aether.Local<Compare>', 'compare'],
  ['Sylphira.Cue<Completion>', 'cue'],
]);

// This contextual spelling is deliberately limited to the four reviewed
// modern host types. Extending the operation table does not extend it.
const authorityTypes = new Set([
  'Host.Read<Snapshot>', 'Host.Read<Text>',
  'Host.Transform<Compare>', 'Host.Notify<Completion>',
]);

class Fault extends Error {
  constructor(code, line, droppedAt) {
    super(code);
    this.detail = { code, line, droppedAt };
  }
}

// Parse and type-check together. Only the resulting closed instruction list runs.
function tokenize(source) {
  if (typeof source !== 'string' || source.length > 8192) throw new Fault('Source');
  const tokens = [];
  let line = 1;
  for (const [word] of source.matchAll(/\n|[ \t\r]+|[A-Za-z_]\w*|[0-9]+[A-Za-z]*|->|./gs)) {
    if (word === '\n') line++;
    else if (!/^[ \t\r]/.test(word)) tokens.push({ word, line });
  }
  return { tokens, line };
}

function rejectPermissions(tokens) {
  for (const { word, line } of tokens)
    if (word === 'authority' || word === 'requires') throw new Fault('Reserved', line);
}

function check(source) {
  return checkJob(source);
}

// Optional token indexes belong to the editor request, never the job plan.
// Grants and local names are unique within a job, even after a move.
function checkJob(source, uses) {
  const declarations = uses && new Map();
  const { tokens, line } = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos]?.word;
  const here = () => tokens[pos]?.line ?? line;
  function requireRule(ok, code = 'Syntax') {
    if (!ok) throw new Fault(code, here());
  }
  function take(expected) {
    requireRule(peek() === expected);
    pos++;
  }
  function name() {
    requireRule(peek() && /^[a-zA-Z_]\w*$/.test(peek()));
    return tokens[pos++].word;
  }
  function amount(label, units) {
    take(label);
    take('=');
    const match = /^([0-9]+)([A-Za-z]*)$/.exec(peek());
    requireRule(match && Object.hasOwn(units, match[2]), 'Unit');
    const n = Number(match[1]) * units[match[2]];
    requireRule(Number.isSafeInteger(n) && (n > 0 || label === 'tokens'), 'Limit');
    pos++;
    return n;
  }
  const bytes = { B: 1, KiB: 1024, MiB: 1048576 };
  let legacyPage = false;
  const grants = new Map();
  const values = new Map();
  // Pure functions are checked once and erased to ownership transfers.
  const functions = new Set();
  function ownedText() {
    for (const t of ['Owned', '<', 'PrivateText', '>']) take(t);
  }
  let themed = false;
  while (peek() === 'fn' || peek() === 'art') {
    if (peek() === 'art') themed = true;
    pos++;
    const fn = name();
    requireRule(!functions.has(fn) && fn !== 'await', 'Duplicate');
    take('(');
    const parameterIndex = pos;
    const parameter = name();
    take(':');
    ownedText();
    take(')');
    take('->');
    ownedText();
    take('{');
    take('return');
    take('move');
    requireRule(name() === parameter, 'Type');
    uses?.set(pos - 1, parameterIndex);
    take('}');
    functions.add(fn);
  }
  take('job');
  name();
  take('(');
  const authorityMarkers = new Set();
  do {
    // Only this exact parameter shape can introduce a contextual marker.
    // In particular, authority: remains an ordinary classic parameter name.
    const marked = peek() === 'authority' && /^[a-zA-Z_]\w*$/.test(tokens[pos + 1]?.word ?? '') &&
      tokens[pos + 2]?.word === ':';
    if (marked) authorityMarkers.add(tokens[pos++]);
    const id = name();
    declarations?.set(id, pos - 1);
    take(':');
    const engine = name();
    take('.');
    const action = name();
    take('<');
    let target = name();
    if (peek() === ',') {
      take(',');
      target += ',' + name();
    }
    take('>');
    const type = engine + '.' + action + '<' + target + '>';
    const op = operations.get(type);
    requireRule(op && (!marked || authorityTypes.has(type)) && !functions.has(id) && !grants.has(id) &&
      ![...grants.values()].includes(op), 'Grant');
    if (engine === 'Arcana') legacyPage = true;
    grants.set(id, op);
    if (peek() === ')') break;
    take(',');
  } while (true);
  for (const t of [')','->','Result','<','Owned','<','PrivateText','>',',','Fault','>','limit','{']) take(t);
  const elapsed = amount('elapsed', { ms: 1, s: 1000 });
  take(',');
  const live = amount('live', bytes);
  take(',');
  const calls = amount('calls', { '': 1 });
  take(',');
  const tokensMax = amount('tokens', { '': 1 });
  take('}');
  take('{');
  const steps = [];
  let count = 0, total = 0;
  function use(kind) {
    const at = here();
    const id = name();
    const value = values.get(id);
    if (value?.drop) throw new Fault('OWN02', at, value.drop);
    requireRule(value && (!kind || value.op === kind), 'Type');
    uses?.set(pos - 1, declarations.get(id));
    return value.slot ?? id;
  }
  function statement(parallel = false) {
    const at = here();
    // Only a parsed art or bind opts the job into themed spellings. At
    // statement position release follows the exact existing ownership path.
    // In identifier positions (including the binding itself) it stays a name.
    if (peek() === 'drop' || (themed && peek() === 'release')) {
      pos++;
      const binding = peek();
      const id = use();
      values.get(binding).drop = at;
      return { op: 'drop', id, at };
    }
    let id;
    if (peek() === 'let' || peek() === 'bind') {
      if (peek() === 'bind') themed = true;
      pos++;
      id = name();
      requireRule(!functions.has(id) && !values.has(id) && !grants.has(id), 'Duplicate');
      declarations?.set(id, pos - 1);
      take('=');
    }
    if (id && functions.has(peek())) {
      requireRule(!parallel, 'Conflict');
      name();
      take('(');
      take('move');
      const binding = peek();
      const slot = use();
      take(')');
      const previous = values.get(binding);
      previous.drop = at;
      values.set(id, { op: previous.op, slot });
      return;
    }
    take('await');
    const grant = name();
    const op = grants.get(grant);
    requireRule(op && (!!id === (op !== 'cue')), 'Grant');
    uses?.set(pos - 1, declarations.get(grant));
    take('.');
    take(op);
    take('(');
    const args = [];
    let max = 0;
    if (op === 'cue') take('Completion');
    else {
      if (op === 'compare') {
        for (const kind of ['snapshot', 'read']) {
          take('&');
          args.push(use(kind));
          take(',');
        }
        max = amount('max', { tok: 1 });
        total += max;
      } else max = amount('max', bytes);
      values.set(id, { op });
    }
    take(')');
    take('?');
    requireRule(++count <= calls && total <= tokensMax, 'Limit');
    return { op, id, args, max, at };
  }
  while (peek() !== 'return') {
    if (peek() !== 'parallel') {
      const step = statement();
      if (step) steps.push(step);
      continue;
    }
    const at = here();
    take('parallel');
    take('{');
    const children = [statement(true), statement(true)];
    take('}');
    const kinds = new Set(children.map(child => child.op));
    requireRule(kinds.has('snapshot') && kinds.has('read'), 'Conflict');
    const max = children[0].max + children[1].max;
    requireRule(max <= live, 'Limit');
    steps.push({ op: 'parallel', children, max, at });
  }
  take('return');
  take('Ok');
  take('(');
  take('move');
  const result = use();
  take(')');
  take('}');
  requireRule(pos === tokens.length);
  // A marker never opts in by itself, and only the exact parsed and
  // validated marker tokens are exempt from themed permission-word checks.
  if (authorityMarkers.size && !themed) throw new Fault('Syntax', authorityMarkers.values().next().value.line);
  if (themed) rejectPermissions(authorityMarkers.size
    ? tokens.filter(token => !authorityMarkers.has(token)) : tokens);
  return { legacyPage, steps, result, elapsed, live, count, total, required: [...grants.values()] };
}

module.exports = { check, checkForEditor: checkJob, Fault, tokenize, rejectPermissions };
