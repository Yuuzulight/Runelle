'use strict';

const { Fault } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { createDiagnostic, fromRunelleFault } = require('../diagnostics');

const pairs = new Map([['(', ')'], ['{', '}'], ['[', ']']]);

function diagnoseDelimiters(source) {
  return scan(source, false);
}

function recoverDelimiters(source) {
  return scan(source, true);
}

function scan(source, recover) {
  let tokens;
  try {
    ({ tokens } = tokenizePure(source));
  } catch (error) {
    if (!(error instanceof Fault)) throw error;
    // Do not split an over-limit buffer to build its diagnostic.
    return [fromRunelleFault(error, { source: error.detail.code === 'Source' ? '' : source })];
  }

  const stack = [];
  const findings = [];
  const limit = recover ? 16 : 1;
  let offset = 0, currentLine = 1, lineStart = 0;
  function report(code, start, message, fix_hint = null) {
    const end = { ...start, column: start.column + 1, offset: start.offset + 1 };
    findings.push(createDiagnostic({ code, span: { file: '<memory>', start, end }, message, fix_hint }));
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
      const open = stack.at(-1);
      if (!open) {
        report('UnexpectedCloser', start, `Unexpected '${word}' with no opening delimiter.`);
      } else if (word === pairs.get(open.word)) {
        stack.pop();
      } else {
        const expected = pairs.get(open.word);
        // An outer closer can synchronize the scan. Keep it intact and
        // suggest closing the intervening forms together, innermost first.
        const match = recover ? stack.findLastIndex(item => pairs.get(item.word) === word) : -1;
        let hint = null;
        if (match >= 0) {
          const missing = stack.splice(match + 1).reverse().map(item => pairs.get(item.word)).join('');
          if (missing.length <= 512) {
            hint = {
              summary: `Close nested forms before '${word}'`,
              replacement: missing,
              span: { file: '<memory>', start, end: { ...start } },
            };
          }
        }
        // With no matching ancestor, treat the closer as a substitution.
        stack.pop();
        report('MismatchedCloser', start,
          `Expected '${expected}' for '${open.word}' at ${open.start.line}:${open.start.column}, found '${word}'.`, hint);
      }
      if (findings.length === limit) return findings;
    }
  }
  while (stack.length && findings.length < limit) {
    const open = stack.pop();
    report('UnclosedDelimiter', open.start,
      `Missing '${pairs.get(open.word)}' for this '${open.word}' before end of input.`);
  }
  return findings;
}

module.exports = { diagnoseDelimiters, recoverDelimiters };
