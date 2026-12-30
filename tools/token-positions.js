'use strict';

// Yield original UTF-16 locations for tokens from tokenizePure(source).
function* positionedTokens(source, tokens) {
  let offset = 0, currentLine = 1, lineStart = 0;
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
    }
    yield { word, start };
  }
}

module.exports = { positionedTokens };
