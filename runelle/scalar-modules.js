'use strict';

const { Fault } = require('./check');
const { link } = require('./modules');

// Closed source array, with names from the existing checked module headers.
// Function object identity, not a unit's local index or spelling, determines
// the linked identity. Complete dependencies precede each importing unit.
function linkScalar(source, sources, parseUnit) {
  const ordered = new Set();
  const entry = link(source, sources, (unit, library, resolve) => {
    const program = parseUnit(unit, library, resolve);
    for (const fn of program.functions.values()) ordered.add(fn);
    return program;
  });
  const functions = new Map();
  const remapped = new Map();
  const ops = new Set(['const','param','call','repeat','if','lt','eq','not','add','sub','mul','div']);
  const scalar = t => t === 'Int' || t === 'Bool';
  let budget = 32768;
  function invariant(ok) { if (!ok) throw new Fault('ModuleProfile'); }
  function clone(n) {
    if (--budget < 0) throw new Fault('Limit');
    invariant(n && ops.has(n.kind) && scalar(n.type));
    const copy = { ...n };
    if (n.args) copy.args = n.args.map(clone);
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
    const fn = { index: functions.size, types: [...original.types],
      body: clone(original.body), requires: [], ensures: [] };
    remapped.set(original,fn);
    functions.set(fn.index,fn);
  }
  return { functions, root: clone(entry.root) };
}

module.exports = { linkScalar };
