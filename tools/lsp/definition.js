'use strict';

const { checkModule, extractModuleName } = require('./check-module');
const { Fault, checkForEditor } = require('../../runelle/check');
const { parseForEditor } = require('../../runelle/pure');
const { tokenizePure } = require('../../runelle/strings');
const { positionedTokens } = require('../token-positions');

function location(uri, token) {
  const start = { line: token.start.line - 1, character: token.start.column - 1 };
  return { uri, range: { start, end: { ...start, character: start.character + token.word.length } } };
}

// Only walk the checked header. A dotted expression elsewhere may
// have the same spelling as an import, and several modules can export it.
function importedKey(at, name, library, themed) {
  let j = library ? 2 : 1;
  if (!library && at(j) === 'input') j += 2;
  if (at(j) === 'strings') j++;
  while (at(j) === 'import' || (themed && at(j) === 'access')) {
    if (at(j + 3) === name) return j + 3;
    j += 4;
  }
  return -1;
}

function exportedLocation(doc, name) {
  if (!doc?.uri) return null;
  const tokens = [...positionedTokens(doc.text, tokenizePure(doc.text).tokens)];
  const at = i => tokens[i]?.word;
  const themed = at(0) === 'domain';
  for (let j = 2; j < tokens.length; j++) {
    if (at(j) !== 'export' || at(j + 2) !== name || at(j + 3) !== '(') continue;
    if (at(j + 1) === 'fn' || (themed && at(j + 1) === 'art')) {
      return location(doc.uri, tokens[j + 2]);
    }
  }
  return null;
}

function localDefinition(uri, source, position, deps = []) {
  return definition(uri, source, position, deps.map(text => ({ text })));
}

// In checked source the final argument of repeat is a bare function
// name. Walk past nested seed/count calls to its enclosing argument list.
function repeatCallback(at, i) {
  if (at(i - 1) !== ',' || at(i + 1) !== ')') return false;
  let depth = 0;
  for (let j = i - 2; j > 0; j--) {
    if (at(j) === ')') depth++;
    if (at(j) === '(') {
      if (!depth) return at(j - 1) === 'repeat';
      depth--;
    }
  }
  return false;
}

// Check the entire unit before consulting the original token spellings.
function definition(uri, source, position, deps = [], repeatDefinitions = false) {
  const library = extractModuleName(source);
  const job = !library && !/^[ \t\r\n]*(system|program)\b/.test(source);
  if (!Number.isSafeInteger(position?.line) || !Number.isSafeInteger(position?.character) ||
      position.line < 0 || position.character < 0) return null;
  const uses = new Map();
  let program;
  try {
    if (job) checkForEditor(source, uses);
    else if (library) checkModule(library, source, deps, uses);
    else program = parseForEditor(source, deps.map(doc => doc.text), null, uses);
  } catch (error) {
    if (error instanceof Fault) return null;
    throw error;
  }

  const tokens = [...positionedTokens(source, tokenizePure(source).tokens)];
  const at = i => tokens[i]?.word;
  const i = tokens.findIndex(({ start, word }) =>
    start.line === position.line + 1 && start.column - 1 <= position.character &&
    position.character < start.column - 1 + word.length);
  if (i < 0) return null;
  if (uses.has(i)) return location(uri, tokens[uses.get(i)]);
  if (job) return null;
  const name = at(i);
  const themed = at(0) === 'system' || at(0) === 'domain';
  const fn = program?.functions.get(name);
  if (program && !fn && program.data.get(name)?.kind !== 'struct') return null;
  const key = importedKey(at, name, library, themed);
  const target = key < 0 ? null : deps.find(doc => doc.name === at(key - 2));
  if (at(i - 1) === '.') return i === key ? exportedLocation(target, name) : null;
  const generic = at(i + 1) === '<';
  const callback = repeatDefinitions && repeatCallback(at, i);
  if (!generic && !callback && at(i + 1) !== '(') return null;

  // A match arm or trait method can have the same name as a function.
  // Both end their parameter list with an arrow, unlike a call.
  if (!generic && !callback) {
    let depth = 0;
    for (let j = i + 1; j < tokens.length; j++) {
      if (at(j) === '(') depth++;
      if (at(j) === ')' && --depth === 0) {
        if (at(j + 1) === '->') return null;
        break;
      }
    }
  }

  if (key >= 0) return exportedLocation(target, name);

  // Module checking exposes no AST. In a valid module the parser
  // enforces a single namespace for these top-level declarations.
  let braces = 0;
  for (let j = library ? 2 : 1; j < i - 1; j++) {
    if (at(j) === '{') braces++;
    if (at(j) === '}') braces--;
    if (braces || at(j + 1) !== name || at(j - 1) === '.') continue;
    const isFunction = at(j) === 'fn' || (themed && at(j) === 'art');
    const isStruct = at(j) === 'struct' || (themed && at(j) === 'form');
    if (!isFunction && !isStruct) continue;
    if (callback && !isFunction) continue;
    if (at(j + 2) !== (generic ? '<' : '(')) continue;
    return location(uri, tokens[j + 1]);
  }
  return null;
}

module.exports = { definition, localDefinition };
