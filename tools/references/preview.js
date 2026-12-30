'use strict';

const {isDeepStrictEqual} = require('node:util');
const {serialize} = require('node:v8');
const {parse} = require('../../runelle/pure');
const {tokenizePure} = require('../../runelle/strings');
const {positionedTokens} = require('../token-positions');

// Deliberately narrower than the parser. Contextual words may still be
// legal identifiers in programs, but are poor targets for this preview.
const reserved = new Set(`
  system program module domain import access export art fn form struct element enum
  rune const bind let grant impl trait Self for geis requires ensures result authority
  generate invoke repeat if else match return true false Int Bool Bytes String
  input strings length byte collection push at fold map filter any all size
  add sub mul div eq lt not wards ward weaves weave job limit move await release
  drop parallel elapsed live calls tokens Host Result Fault Ok Err Owned PrivateText
`.trim().split(/\s+/));

function refuse(reason) { return {reason,edits:[]}; }

function preview(params, buffers, lookup) {
  const doc = params?.textDocument;
  const buffer = buffers.get(doc?.uri);
  if (!buffer) return refuse('NotOpen');
  const {text,version,current} = buffer;
  if (!current || doc.version !== version || params.expectedText !== text) return refuse('Stale');
  if (text.length > 8192 || doc.uri.length > 1024 || /\r(?!\n)/.test(text)) return refuse('UnsupportedSource');
  const {newName,position} = params;
  if (typeof newName !== 'string' || newName.length > 8192 || !/^[A-Za-z_]\w*$/.test(newName))
    return refuse('InvalidIdentifier');
  if (reserved.has(newName)) return refuse('ReservedName');
  if (!Number.isInteger(position?.line) || !Number.isInteger(position.character) ||
      position.line < 0 || position.character < 0) return refuse('InvalidPosition');

  const raw = tokenizePure(text).tokens;
  if (raw[0]?.word !== 'system') return refuse('LocalArtOnly');
  // Never resolve external dependencies, including other open documents.
  const before = parse(text);
  const tokens = [...positionedTokens(text,raw)];
  const selected = tokens.find(({start,word})=>start.line === position.line+1 &&
    start.column-1 <= position.character && position.character < start.column-1+word.length);
  const oldName = selected?.word;
  if (!before.functions.has(oldName) || reserved.has(oldName)) return refuse('LocalArtOnly');
  if (raw.some(t=>t.word === newName || t.template?.names.includes(newName))) return refuse('Collision');
  if (raw.some(t=>t.template?.names.includes(oldName))) return refuse('Ambiguous');
  const matches = tokens.filter(t=>t.word === oldName);
  if (matches.length > 64 || text.length + matches.length*(newName.length-oldName.length) > 8192)
    return refuse('PreviewLimit');

  const links = lookup();
  if (!links?.length) return refuse('NoCheckedUses');
  const declaration = tokens.findIndex(t=>t.start.line === links[0].range.start.line+1 &&
    t.start.column === links[0].range.start.character+1);
  if (tokens[declaration-1]?.word !== 'art' || tokens[declaration+1]?.word !== '(')
    return refuse('LocalArtOnly');

  // Require a one-to-one match with the definition-backed references.
  // Extra bindings, fields, callback forms without links, etc. fail closed.
  const ranges = matches.map(({start})=>{
    const line = start.line-1, character = start.column-1;
    return {start:{line,character},end:{line,character:character+oldName.length}};
  });
  if (!isDeepStrictEqual(links,ranges.map(range=>({uri:doc.uri,range})))) return refuse('Ambiguous');

  let candidate = text;
  for (const {start} of matches.slice().reverse()) {
    candidate = candidate.slice(0,start.offset)+newName+candidate.slice(start.offset+oldName.length);
  }
  const after = parse(candidate);
  const functions = new Map([...before.functions].map(([name,fn])=>[name === oldName ? newName : name,fn]));
  // The checked call graph shares nodes. Serialize once per graph so
  // repeated calls cannot turn a recursive equality check exponential.
  if (!serialize({...before,functions}).equals(serialize(after))) return refuse('ChangedMeaning');
  return {uri:doc.uri,version,oldName,newName,edits:ranges.map(range=>({range,newText:newName}))};
}

module.exports = {preview};
