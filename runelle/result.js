'use strict';
const { Fault } = require('./check');

// Internal bridge for checked interpreter values. Validate the entire schema,
// including the element types of empty collections, before evaluating.
function detach(data, type, produce) {
  const heights = new Map();
  function height(name, depth) {
    if (depth > 8) throw new Fault('ResultDepth');
    if (name === 'Int' || name === 'Bool') return 1;
    if (heights.has(name)) return heights.get(name);
    const def = data.get(name);
    if (!def || !['struct','collection'].includes(def.kind)) throw new Fault('UnsupportedResult');
    const children = def.kind === 'collection' ? [def.element] :
      [...def.members.values()].map(field => field.type);
    const h = 1 + Math.max(...children.map(child => height(child,depth+1)));
    if (h > 8) throw new Fault('ResultDepth');
    heights.set(name,h);
    return h;
  }
  height(type,1);

  // Count compact JSON bytes incrementally. Field names are ASCII identifiers.
  // Each appearance pays the full cost, even when source objects are shared.
  let bytes = 4096, nodes = 512;
  function charge(n) {
    bytes -= n;
    if (bytes < 0) throw new Fault('ResultSize');
  }
  function copy(name, value) {
    if (--nodes < 0) throw new Fault('ResultTraversal');
    if (name === 'Int') {
      charge(String(value).length);
      return value;
    }
    if (name === 'Bool') {
      charge(value ? 4 : 5);
      return Boolean(value);
    }
    const def = data.get(name);
    if (def.kind === 'collection') {
      charge(2 + Math.max(0,value.length-1));
      return Object.freeze(value.map(item => copy(def.element,item)));
    }
    charge(2 + def.members.size-1);
    const out = Object.create(null);
    for (const [key,field] of def.members) {
      charge(key.length+3);
      out[key] = copy(field.type,value.fields[field.index]);
    }
    return Object.freeze(out);
  }
  const raw = produce();
  return copy(type,raw);
}

module.exports = { detach };
