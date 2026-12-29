'use strict';

const { Fault } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { createDiagnostic, fromRunelleFault } = require('../diagnostics');

const pairs = new Map([['(', ')'], ['{', '}'], ['[', ']']]);

// Return at most one finding. A missing closer can make later errors misleading.
function diagnoseDelimiters(source) {
  let tokens;
  try {
    ({ tokens } = tokenizePure(source));
  } catch (error) {
    if (!(error instanceof Fault)) throw error;
    // Do not split an over-limit buffer to build its diagnostic.
    return [fromRunelleFault(error, { source: error.detail.code === 'Source' ? '' : source })];
  }

  const stack = [];
  let offset = 0, currentLine = 1, lineStart = 0;
  function report(code, start, message) {
    const end = { ...start, column: start.column + 1, offset: start.offset + 1 };
    return [createDiagnostic({ code, span: { file: '<memory>', start, end }, message })];
  }

  for (const { word, line, template } of tokens) {
    // Tokens omit whitespace. Only a validated template covers more than
    // its word (the opening quote). Skip its raw spelling without decoding.
    offset = source.indexOf(word, offset);
    if (currentLine !== line) {
      lineStart = source.lastIndexOf("\n", offset) + 1;
      currentLine = line;
    }
    const start = { line, column: offset - lineStart + 1, offset };
    offset += word.length;
    if (template) {
      while (offset < source.length && source[offset] !== '"') {
        offset += source[offset] === '\\' ? 2 : 1;
      }
      offset++;
    } else if (pairs.has(word)) {
      stack.push({ word, start });
    } else if (word === ')' || word === '}' || word === ']') {
      const open = stack.pop();
      if (!open) return report('UnexpectedCloser', start, `Unexpected '${word}' with no opening delimiter.`);
      const expected = pairs.get(open.word);
      if (word !== expected) {
        return report('MismatchedCloser', start,
          `Expected '${expected}' for '${open.word}' at ${open.start.line}:${open.start.column}, found '${word}'.`);
      }
    }
  }
  const open = stack.pop();
  if (!open) return [];
  return report('UnclosedDelimiter', open.start,
    `Missing '${pairs.get(open.word)}' for this '${open.word}' before end of input.`);
}

module.exports = { diagnoseDelimiters };
