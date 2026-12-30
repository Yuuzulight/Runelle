'use strict';

const { format } = require('./index');

function validVersion(value) {
  return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

// Only full, versioned snapshots can supply edits. Protocol requests and
// notifications are handled synchronously in wire order.
function createDocumentFormatter(documents, dependencies, moduleName) {
  const versions = new Map();

  function update(doc, changes) {
    const { uri, version } = doc;
    const previous = versions.get(uri);
    if (changes !== undefined && !previous) return false;
    if (previous && validVersion(version) && version <= previous.version) return false;
    const full = changes === undefined ? typeof doc.text === 'string' :
      Array.isArray(changes) && changes.length > 0 &&
      changes.every(c=>typeof c?.text === 'string' && !('range' in c) && !('rangeLength' in c));
    const known = validVersion(version);
    versions.set(uri,{
      version:known ? version : previous?.version ?? -Infinity,
      current:known && full,
    });
    return full;
  }

  function current(uri) {
    const text = documents.get(uri);
    return versions.get(uri)?.current && text?.length <= 8192 && text.isWellFormed();
  }

  function formatted(uri, text) {
    if (!moduleName(text)) {
      const deps = dependencies(uri,text,documents);
      if (deps.every(d=>current(d.uri))) return format(text,deps.map(d=>d.text));
      return null;
    }
    // A library needs a real consuming entry. Only the exact selected
    // dependency URI is eligible, even when module names collide.
    for (const [entryUri,entry] of documents) {
      if (!current(entryUri) || !/^[ \t\r\n]*(program|system)\b/.test(entry)) continue;
      const deps = dependencies(entryUri,entry,documents);
      if (!deps.some(d=>d.uri === uri) || !deps.every(d=>current(d.uri))) continue;
      const rest = deps.filter(d=>d.uri !== uri).map(d=>d.text);
      try { return format(entry,[text,...rest],true); }
      catch { /* Another open consumer may have a valid graph. */ }
    }
    return null;
  }

  function edits(params) {
    const doc = params?.textDocument;
    const uri = doc?.uri;
    if (!current(uri) || ('version' in doc && doc.version !== versions.get(uri).version)) return [];
    const text = documents.get(uri);
    let output;
    try { output = formatted(uri,text); }
    catch { return []; } // Diagnostics belong to sync notifications.
    if (output === null || output === text) return [];
    // JS lengths are UTF-16 code units, the server's position encoding.
    const lines = text.split(/\r?\n/);
    const end = {line:lines.length-1,character:lines.at(-1).length};
    return [{range:{start:{line:0,character:0},end},newText:output}];
  }

  return { update, edits, forget:uri=>versions.delete(uri) };
}

module.exports = { createDocumentFormatter };
