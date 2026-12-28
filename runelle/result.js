'use strict';
const { Fault } = require('./check');

const IDENT = /^[A-Za-z_]\w*$/;

// Internal bridge for checked interpreter values. Validate the entire schema,
// including the element types of empty collections and all enum variants,
// before evaluating.
function detach(data, type, produce, options) {
  let allowEnums = false;
  if (options !== undefined) {
    if (options === null || typeof options !== 'object' || Array.isArray(options))
      throw new Fault('ResultOptions');
    if (options.allowEnums !== undefined && typeof options.allowEnums !== 'boolean')
      throw new Fault('ResultOptions');
    allowEnums = options.allowEnums === true;
  }

  const heights = new Map();
  const enumTables = new Map();

  function buildEnumTable(def) {
    if (!(def.members instanceof Map) || def.members.size === 0)
      throw new Fault('UnsupportedResult');
    const table = new Array(def.members.size);
    for (const [variantName, variantDef] of def.members) {
      if (typeof variantName !== 'string' || !IDENT.test(variantName))
        throw new Fault('InvalidEnumTag');
      if (!variantDef || !Number.isInteger(variantDef.index) ||
          variantDef.index < 0 || variantDef.index >= def.members.size ||
          table[variantDef.index] !== undefined)
        throw new Fault('InvalidEnumTag');
      table[variantDef.index] = { name: variantName, type: variantDef.type };
    }
    return table;
  }

  function height(name, depth) {
    if (depth > 8) throw new Fault('ResultDepth');
    if (name === 'Int' || name === 'Bool') return 1;
    if (heights.has(name)) {
      const cached = heights.get(name);
      if (depth - 1 + cached > 8) throw new Fault('ResultDepth');
      return cached;
    }
    const def = data.get(name);
    if (!def) throw new Fault('UnsupportedResult');
    if (def.kind === 'enum') {
      if (!allowEnums) throw new Fault('UnsupportedResult');
      const table = buildEnumTable(def);
      enumTables.set(name, table);
      const children = table.filter(v => v.type !== undefined).map(v => v.type);
      const h = children.length === 0 ? 1 :
        1 + Math.max(...children.map(child => height(child, depth + 1)));
      if (h > 8) throw new Fault('ResultDepth');
      heights.set(name, h);
      return h;
    }
    if (!['struct', 'collection'].includes(def.kind)) throw new Fault('UnsupportedResult');
    if (def.kind === 'struct' && (!(def.members instanceof Map) || def.members.size === 0))
      throw new Fault('UnsupportedResult');
    const children = def.kind === 'collection' ? [def.element] :
      [...def.members.values()].map(field => field.type);
    const h = 1 + Math.max(...children.map(child => height(child, depth + 1)));
    if (h > 8) throw new Fault('ResultDepth');
    heights.set(name, h);
    return h;
  }
  height(type, 1);

  // Count compact JSON bytes incrementally. Field and variant names are ASCII
  // identifiers. Each appearance pays the full cost, even when source objects
  // are shared.
  let bytes = 4096, nodes = 512;
  function charge(n) {
    bytes -= n;
    if (bytes < 0) throw new Fault('ResultSize');
  }
  function copy(name, value) {
    if (--nodes < 0) throw new Fault('ResultTraversal');
    if (name === 'Int') {
      if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
        throw new Fault('ResultValue');
      charge(String(value).length);
      return value;
    }
    if (name === 'Bool') {
      if (value !== 0 && value !== 1 && typeof value !== 'boolean')
        throw new Fault('ResultValue');
      charge(value ? 4 : 5);
      return Boolean(value);
    }
    const def = data.get(name);
    if (def.kind === 'collection') {
      if (!Array.isArray(value)) throw new Fault('ResultValue');
      charge(2 + Math.max(0, value.length - 1));
      const out = [];
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) throw new Fault('ResultValue');
        out.push(copy(def.element, value[i]));
      }
      return Object.freeze(out);
    }
    if (def.kind === 'enum') {
      if (!value || typeof value !== 'object' || !Number.isInteger(value.tag) ||
          !Array.isArray(value.fields))
        throw new Fault('InvalidEnumTag');
      const table = enumTables.get(name);
      const variant = value.tag >= 0 && value.tag < table.length ? table[value.tag] : undefined;
      if (!variant) throw new Fault('InvalidEnumTag');
      if (variant.type === undefined) {
        if (value.fields.length !== 0) throw new Fault('InvalidEnumTag');
        // Compact JSON: {"tag":"<name>"} -> 10 + name.length bytes.
        charge(10 + variant.name.length);
        const out = Object.create(null);
        out.tag = variant.name;
        return Object.freeze(out);
      }
      if (value.fields.length !== 1 || !Object.hasOwn(value.fields, 0))
        throw new Fault('InvalidEnumTag');
      // Compact JSON: {"tag":"<name>","value":<payload>} -> 19 + name.length + payload bytes.
      charge(19 + variant.name.length);
      const out = Object.create(null);
      out.tag = variant.name;
      out.value = copy(variant.type, value.fields[0]);
      return Object.freeze(out);
    }
    if (!value || typeof value !== 'object' || !Array.isArray(value.fields) ||
        value.fields.length !== def.members.size)
      throw new Fault('ResultValue');
    charge(2 + def.members.size - 1);
    const out = Object.create(null);
    for (const [key, field] of def.members) {
      if (!Object.hasOwn(value.fields, field.index)) throw new Fault('ResultValue');
      charge(key.length + 3);
      out[key] = copy(field.type, value.fields[field.index]);
    }
    return Object.freeze(out);
  }
  const raw = produce();
  return copy(type, raw);
}

module.exports = { detach };
