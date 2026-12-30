'use strict';

const { Fault } = require('../../runelle/check');
const { parse } = require('../../runelle/pure');
const { tokenizePure } = require('../../runelle/strings');
const { positionedTokens } = require('../token-positions');

// Checked entry programs have unique function and data names. The AST
// supplies the namespace, while source tokens retain the original spelling.
function localDefinition(uri, source, position, deps) {
  if (!Number.isSafeInteger(position?.line) || !Number.isSafeInteger(position?.character) ||
      position.line < 0 || position.character < 0 || !/^[ \t\r\n]*(system|program)\b/.test(source)) return null;
  let program;
  try {
    program = parse(source, deps);
  } catch (error) {
    if (error instanceof Fault) return null;
    throw error;
  }

  const tokens = [...positionedTokens(source, tokenizePure(source).tokens)];
  const at = i => tokens[i]?.word;
  const i = tokens.findIndex(({ start, word }) =>
    start.line === position.line + 1 && start.column - 1 <= position.character &&
    position.character < start.column - 1 + word.length);
  if (i < 0 || at(i - 1) === '.') return null;
  const name = at(i);
  const fn = program.functions.get(name);
  if (!fn && program.data.get(name)?.kind !== 'struct') return null;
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

  const classic = fn ? 'fn' : 'struct';
  const themed = fn ? 'art' : 'form';
  let braces = 0;
  for (let j = 0; j < i - 1; j++) {
    if (at(j) === '{') braces++;
    if (at(j) === '}') braces--;
    if (braces || at(j + 1) !== name || at(j - 1) === '.') continue;
    if (at(j) !== classic && !(at(0) === 'system' && at(j) === themed)) continue;
    if (at(j + 2) !== (fn?.generic ? '<' : '(')) continue;
    const { line, column } = tokens[j + 1].start;
    const start = { line: line - 1, character: column - 1 };
    return { uri, range: { start, end: { ...start, character: start.character + name.length } } };
  }
  return null;
}

module.exports = { localDefinition };
