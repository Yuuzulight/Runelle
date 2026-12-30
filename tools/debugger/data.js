'use strict';

const pure = require('../../runelle/pure');
const { Fault } = require('../../runelle/check');

// No module sources, host adapters or input snapshots. The location walk
// checks the supported expression subset, including uncalled bodies.
function checkedData(source) {
  const program = pure.parse(source);
  if (program.hasInput) throw new Fault('UnsupportedBytes');
  if (program.hasStrings) throw new Fault('UnsupportedStrings');
  if (program.hasConstants) throw new Fault('UnsupportedConstants');
  if (program.hasTraits) throw new Fault('UnsupportedTraits');
  if (program.hasGenerics) throw new Fault('UnsupportedGenerics');
  return program;
}

// A shared value can occur exponentially often in a nested form. Bound
// expansion across the whole reply, without traversing the omitted suffix.
// Field names are data, never keys on a JavaScript object.
function snapshot(data, frame, env) {
  let remaining = 128;
  function preview(type, value) {
    remaining--;
    if (type === 'Int') return value;
    if (type === 'Bool') return Boolean(value);
    const def = data.get(type);
    const items = [];
    const collection = def.kind === 'collection';
    const raw = collection ? value : value.fields;
    const result = { type, items };
    if (collection) {
      for (const item of raw) {
        if (!remaining) break;
        items.push(preview(def.element, item));
      }
    } else if (def.kind === 'enum') {
      const [name, member] = [...def.members][value.tag];
      result.variant = name;
      if (remaining && member.type) items.push(preview(member.type, raw[0]));
    } else {
      for (const [name, field] of def.members) {
        if (!remaining) break;
        items.push(Object.freeze({ name, value: preview(field.type, raw[field.index]) }));
      }
    }
    if (items.length < raw.length) result.omitted = raw.length - items.length;
    Object.freeze(items);
    return Object.freeze(result);
  }
  return Object.freeze(frame.params.map((name, i) => {
    const type = frame.types[i];
    return Object.freeze(remaining ? { name, type, value: preview(type, env[i]) } :
      { name, type, omitted: true });
  }));
}

module.exports = { checkedData, snapshot };
