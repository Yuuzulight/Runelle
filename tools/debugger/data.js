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

// Only a checked local and literal selectors are allowed. The command
// reader caps the whole ASCII request at 64 bytes before parsing.
function parsePath(path) {
  if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*|\[(?:0|[1-9]\d?)\])*$/.test(path)) return null;
  return path.match(/[A-Za-z_]\w*|\d+/g);
}

function pathSnapshot(data, frame, env, [root, ...selectors]) {
  const index = frame.params.indexOf(root);
  if (index < 0) return null;
  let type = frame.types[index];
  let value = env[index];
  for (const selector of selectors) {
    const def = data.get(type);
    if (!def) return null;
    if (def.kind === 'collection') {
      if (!/^\d+$/.test(selector)) return null;
      const i = Number(selector);
      if (i >= value.length) return null;
      type = def.element;
      value = value[i];
    } else {
      // Resolve against the nominal declaration, never object properties.
      const member = def.members.get(selector);
      if (!member?.type) return null;
      if (def.kind === 'enum' && member.index !== value.tag) return null;
      type = member.type;
      value = value.fields[def.kind === 'enum' ? 0 : member.index];
    }
  }
  // Start the normal preview budget at this subtree. Never hand out
  // references into the paused environment, even for an omitted suffix.
  const [item] = snapshot(data, { params: [root], types: [type] }, [value]);
  return { type, value: item.value };
}

module.exports = { checkedData, snapshot, parsePath, pathSnapshot };
