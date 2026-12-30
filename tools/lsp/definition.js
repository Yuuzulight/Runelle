'use strict';

const { Fault } = require('../../runelle/check');
const { parse } = require('../../runelle/pure');
const { tokenizePure } = require('../../runelle/strings');
const { positionedTokens } = require('../token-positions');

function location(uri, token) {
  const start = { line: token.start.line - 1, character: token.start.column - 1 };
  return { uri, range: { start, end: { ...start, character: start.character + token.word.length } } };
}

// Only walk the checked entry header. A dotted expression elsewhere may
// have the same spelling as an import, and several modules can export it.
function importedKey(at, name) {
  let j = 1;
  if (at(j) === 'input') j += 2;
  if (at(j) === 'strings') j++;
  while (at(j) === 'import' || (at(0) === 'system' && at(j) === 'access')) {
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

// Checked entry programs have unique function and data names. The AST
// supplies the namespace, while source tokens retain the original spelling.
function definition(uri, source, position, deps = []) {
  if (!Number.isSafeInteger(position?.line) || !Number.isSafeInteger(position?.character) ||
      position.line < 0 || position.character < 0 || !/^[ \t\r\n]*(system|program)\b/.test(source)) return null;
  let program;
  try {
    program = parse(source, deps.map(doc => doc.text));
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
  const name = at(i);
  const fn = program.functions.get(name);
  if (!fn && program.data.get(name)?.kind !== 'struct') return null;
  const key = fn ? importedKey(at, name) : -1;
  const target = key < 0 ? null : deps.find(doc => doc.name === at(key - 2));
  if (at(i - 1) === '.') return i === key ? exportedLocation(target, name) : null;
  if (at(i + 1) !== (fn?.generic ? '<' : '(')) return null;

  // A match arm or trait method can have the same name as a function.
  // Both end their parameter list with an arrow, unlike a call.
  if (!fn?.generic) {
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

  const classic = fn ? 'fn' : 'struct';
  const themed = fn ? 'art' : 'form';
  let braces = 0;
  for (let j = 0; j < i - 1; j++) {
    if (at(j) === '{') braces++;
    if (at(j) === '}') braces--;
    if (braces || at(j + 1) !== name || at(j - 1) === '.') continue;
    if (at(j) !== classic && !(at(0) === 'system' && at(j) === themed)) continue;
    if (at(j + 2) !== (fn?.generic ? '<' : '(')) continue;
    return location(uri, tokens[j + 1]);
  }
  return null;
}

module.exports = { definition, localDefinition };
