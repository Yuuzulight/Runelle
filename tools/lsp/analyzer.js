'use strict';

const IDENT_RE = /^[A-Za-z_]\w*$/;

const BUILTIN_OPS = new Set(['add', 'sub', 'mul', 'div', 'rem', 'mod', 'lt', 'eq', 'not', 'band', 'bor', 'bxor', 'shl', 'shr']);
const BUILTIN_TYPES = new Set([
  'Int', 'Bool', 'Bytes', 'String', 'Self',
  'i32', 'i64', 'u32', 'u64', 'f32', 'f64', 'v2f64', 'v4f32',
  'Handle', 'str', 'Fn', 'Option', 'Result', 'LaneI32', 'LaneF32',
]);
const STAGE6_TYPES = new Set([
  'i32', 'i64', 'u64', 'f32', 'f64', 'v2f64', 'v4f32',
  'Bool', 'Handle', 'str', 'String', 'Fn',
]);
const STAGE6_KEYWORDS = new Set([
  'spell', 'service', 'foundation', 'provide', 'channel',
  'tether', 'anchor', 'as', 'pub', 'manifest',
]);
const STAGE6_INTRINSICS = new Set([
  'ptr_get8', 'ptr_set8', 'ptr_get64', 'ptr_set64', 'ptr_getf64', 'ptr_setf64',
  'v2f64_splat', 'v2f64_make', 'v2f64_lo', 'v2f64_hi', 'v2f64_sqrt', 'v2f64_hsum',
  'v4f32_splat', 'v4f32_make', 'v4f32_sqrt', 'v4f32_hsum',
  'sqrt', 'write_byte',
  'f64_from_i64', 'f64_from_u64', 'f64_from_i32', 'f32_from_f64', 'f64_from_f32', 'i64_from_f64',
]);
const BYTE_BUILTINS = new Set(['input', 'length', 'byte']);
const COLLECTION_METHODS = new Set(['size', 'push', 'at', 'fold', 'map', 'filter', 'any', 'all']);

const STAGE4_KEYWORDS = new Set([
  'while', 'break', 'continue', 'mut', 'set', 'extern', 'aspect', 'kernel', 'incantation',
]);

const STANDARD_KEYWORDS = new Set([
  'program', 'module', 'fn', 'struct', 'enum', 'collection', 'const', 'let',
  'import', 'export', 'pub', 'trait', 'impl', 'for', 'self', 'requires', 'ensures', 'result',
  'service', 'provide', 'tether', 'as',
  'if', 'else', 'match', 'return', 'repeat', 'true', 'false', 'input', 'strings',
  'job', 'limit', 'await', 'move', 'drop', 'parallel', 'Ok', 'Err',
  'while', 'break', 'continue', 'mut', 'set', 'extern', 'kernel',
]);

const SPELL_KEYWORDS = new Set([
  'system', 'spell', 'domain', 'art', 'form', 'element', 'aspect', 'collection', 'rune', 'bind',
  'access', 'export', 'manifest', 'trait', 'grant', 'for', 'self', 'geis', 'ensures', 'result',
  'foundation', 'channel', 'anchor', 'as',
  'generate', 'invoke', 'wards', 'ward', 'weaves', 'weave', 'authority', 'release',
  'if', 'else', 'match', 'return', 'repeat', 'true', 'false', 'input', 'strings',
  'job', 'limit', 'await', 'move', 'parallel', 'Ok', 'Err',
  'while', 'break', 'continue', 'mut', 'set', 'extern', 'incantation',
]);

const ALL_RESERVED_FOR_RENAME = new Set([
  ...STANDARD_KEYWORDS,
  ...SPELL_KEYWORDS,
  ...BUILTIN_OPS,
  ...BUILTIN_TYPES,
  ...STAGE6_INTRINSICS,
  ...BYTE_BUILTINS,
  ...COLLECTION_METHODS,
  'Host', 'Result', 'Option', 'Some', 'None', 'Fn', 'Owned', 'PrivateText', 'Fault',
  'elapsed', 'live', 'calls', 'tokens', 'max', 'Completion',
]);

function makeRange(startLine, startChar, endLine, endChar) {
  return {
    start: { line: startLine, character: startChar },
    end: { line: endLine, character: endChar },
  };
}

function tokenRange(tok) {
  return makeRange(tok.line, tok.character, tok.endLine ?? tok.line, tok.endCharacter);
}

function spanRange(firstTok, lastTok) {
  const end = lastTok || firstTok;
  return makeRange(firstTok.line, firstTok.character, end.endLine ?? end.line, end.endCharacter);
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function positionAt(lineStarts, offset, textLen) {
  const clamped = Math.max(0, Math.min(offset, textLen));
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= clamped) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: clamped - lineStarts[lo] };
}

function offsetAt(lineStarts, text, position) {
  if (!position || !Number.isInteger(position.line) || !Number.isInteger(position.character)) return -1;
  if (position.line < 0 || position.line >= lineStarts.length) return -1;
  const lineStart = lineStarts[position.line];
  const nextLineStart = position.line + 1 < lineStarts.length ? lineStarts[position.line + 1] : text.length;
  let lineEnd = nextLineStart;
  if (lineEnd > lineStart && text[lineEnd - 1] === '\n') lineEnd--;
  if (lineEnd > lineStart && text[lineEnd - 1] === '\r') lineEnd--;
  if (position.character < 0 || lineStart + position.character > lineEnd) {
    return Math.min(text.length, lineStart + Math.max(0, position.character));
  }
  return lineStart + position.character;
}

/**
 * Resilient lexer for Runelle supporting standard & spell syntax, strings with
 * ${interpolation}, job unit literals (64B, 2s), and `//` line comments.
 * Produces zero-based UTF-16 positions and never throws on partial input.
 */
function scanDocument(text) {
  const src = typeof text === 'string' ? text : '';
  const tokens = [];
  const codeTokens = [];
  const comments = [];
  const pragmas = [];
  const lineStarts = buildLineStarts(src);
  let i = 0;
  let line = 0;
  let lineStart = 0;

  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') {
      i++;
      line++;
      lineStart = i;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }

    const startOffset = i;
    const startChar = i - lineStart;

    // Block comment: /* ... */
    if (ch === '/' && src[i + 1] === '*') {
      const startLine = line;
      i += 2;
      let closed = false;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') {
          i++;
          line++;
          lineStart = i;
          continue;
        }
        i++;
      }
      if (i + 1 < src.length && src[i] === '*' && src[i + 1] === '/') {
        i += 2;
        closed = true;
      }
      const tok = {
        kind: 'comment',
        isBlock: true,
        closed,
        word: src.slice(startOffset, i),
        line: startLine,
        character: startChar,
        endLine: line,
        endCharacter: i - lineStart,
        offset: startOffset,
        endOffset: i,
      };
      tokens.push(tok);
      comments.push(tok);
      continue;
    }

    // Line comment or effect pragma: // ... or //@needs ...
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      const word = src.slice(startOffset, i);
      const pm = /^\/\/@(needs|pure|fails|still|invokes|faults)\b(.*)$/.exec(word);
      const pragma = pm
        ? {
            name: pm[1],
            raw: word,
            args: pm[2]
              .split(/[,\s]+/)
              .map(s => s.trim())
              .filter(Boolean),
            line,
            character: startChar,
            endCharacter: i - lineStart,
          }
        : null;
      const tok = {
        kind: 'comment',
        word,
        pragma,
        line,
        character: startChar,
        endLine: line,
        endCharacter: i - lineStart,
        offset: startOffset,
        endOffset: i,
      };
      tokens.push(tok);
      comments.push(tok);
      if (pragma) pragmas.push(pragma);
      continue;
    }

    // Char literal: 'a' or '\n'
    if (ch === "'") {
      i++;
      let closed = false;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') {
        if (src[i] === '\\' && i + 1 < src.length) {
          i += 2;
          continue;
        }
        if (src[i] === "'") {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      const tok = {
        kind: 'number',
        isChar: true,
        closed,
        word: src.slice(startOffset, i),
        line,
        character: startChar,
        endLine: line,
        endCharacter: i - lineStart,
        offset: startOffset,
        endOffset: i,
        codeIndex: codeTokens.length,
      };
      tokens.push(tok);
      codeTokens.push(tok);
      continue;
    }

    // String literal: "..." (single-line in Runelle; tolerates unterminated while typing)
    if (ch === '"') {
      i++;
      const interpolations = [];
      let closed = false;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') {
        if (src[i] === '\\' && i + 1 < src.length) {
          i += 2;
          continue;
        }
        if (src[i] === '$' && src[i + 1] === '{') {
          const idStart = i + 2;
          let idEnd = idStart;
          while (idEnd < src.length && src[idEnd] !== '}' && src[idEnd] !== '"' && src[idEnd] !== '\n') idEnd++;
          if (idEnd < src.length && src[idEnd] === '}') {
            const name = src.slice(idStart, idEnd);
            if (IDENT_RE.test(name)) {
              interpolations.push({
                name,
                line,
                character: idStart - lineStart,
                endCharacter: idEnd - lineStart,
                offset: idStart,
                endOffset: idEnd,
              });
            }
            i = idEnd + 1;
            continue;
          }
        }
        if (src[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      const tok = {
        kind: 'string',
        word: src.slice(startOffset, i),
        closed,
        interpolations,
        line,
        character: startChar,
        endLine: line,
        endCharacter: i - lineStart,
        offset: startOffset,
        endOffset: i,
        codeIndex: codeTokens.length,
      };
      tokens.push(tok);
      codeTokens.push(tok);
      continue;
    }

    // Two-character operators: ->, =>, ==, !=, <=, >=, &&, ||, <<, >>, ::
    const two = src.slice(i, i + 2);
    if (two === '->' || two === '=>' || two === '==' || two === '!=' || two === '<=' || two === '>=' ||
        two === '&&' || two === '||' || two === '<<' || two === '>>' || two === '::') {
      i += 2;
      const tok = {
        kind: two === '::' ? 'punct' : 'operator',
        word: two,
        line,
        character: startChar,
        endLine: line,
        endCharacter: i - lineStart,
        offset: startOffset,
        endOffset: i,
        codeIndex: codeTokens.length,
      };
      tokens.push(tok);
      codeTokens.push(tok);
      continue;
    }

    // Identifier
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      i++;
      while (i < src.length && /\w/.test(src[i])) i++;
      const tok = {
        kind: 'ident',
        word: src.slice(startOffset, i),
        line,
        character: startChar,
        endLine: line,
        endCharacter: i - lineStart,
        offset: startOffset,
        endOffset: i,
        codeIndex: codeTokens.length,
      };
      tokens.push(tok);
      codeTokens.push(tok);
      continue;
    }

    // Hex / integer / float / typed / unit literal (e.g. 0xffu64, 42i64, 3.25, 1.0f32, 64B, 2s, 100ms)
    if (ch >= '0' && ch <= '9') {
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        i += 2;
        while (i < src.length && /[0-9a-fA-F]/.test(src[i])) i++;
        const hexSuffix = /^(?:u64|i64|u32|i32)(?![A-Za-z0-9_])/.exec(src.slice(i));
        if (hexSuffix) i += hexSuffix[0].length;
      } else {
        i++;
        while (i < src.length && /[0-9]/.test(src[i])) i++;
        if (src[i] === '.' && /[0-9]/.test(src[i + 1] || '')) {
          i++;
          while (i < src.length && /[0-9]/.test(src[i])) i++;
        }
        if ((src[i] === 'e' || src[i] === 'E') && /[0-9+-]/.test(src[i + 1] || '')) {
          let eIdx = i + 1;
          if (src[eIdx] === '+' || src[eIdx] === '-') eIdx++;
          if (/[0-9]/.test(src[eIdx] || '')) {
            i = eIdx;
            while (i < src.length && /[0-9]/.test(src[i])) i++;
          }
        }
        if (/[A-Za-z]/.test(src[i] || '')) {
          while (i < src.length && /[A-Za-z0-9]/.test(src[i])) i++;
        }
      }
      const tok = {
        kind: 'number',
        word: src.slice(startOffset, i),
        line,
        character: startChar,
        endLine: line,
        endCharacter: i - lineStart,
        offset: startOffset,
        endOffset: i,
        codeIndex: codeTokens.length,
      };
      tokens.push(tok);
      codeTokens.push(tok);
      continue;
    }

    // Single-character punctuation / operator
    i++;
    const kind = (ch === '=' || ch === '-' || ch === '+' || ch === '*' || ch === '/' || ch === '%' ||
      ch === '!' || ch === '~' || ch === '&' || ch === '|' || ch === '^' || ch === '?') ? 'operator' : 'punct';
    const tok = {
      kind,
      word: ch,
      line,
      character: startChar,
      endLine: line,
      endCharacter: i - lineStart,
      offset: startOffset,
      endOffset: i,
      codeIndex: codeTokens.length,
    };
    tokens.push(tok);
    codeTokens.push(tok);
  }

  return { text: src, tokens, codeTokens, comments, pragmas, lineStarts };
}

function findTokenAtPosition(tokens, position) {
  if (!position || !Number.isInteger(position.line) || !Number.isInteger(position.character)) return null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.line !== position.line) continue;
    if (t.character <= position.character && position.character < t.endCharacter) {
      return { token: t, index: i };
    }
  }
  return null;
}

function findCodeTokenAtPosition(codeTokens, position) {
  if (!position || !Number.isInteger(position.line) || !Number.isInteger(position.character)) return null;
  for (let i = 0; i < codeTokens.length; i++) {
    const t = codeTokens[i];
    if (t.line !== position.line) continue;
    if (t.character <= position.character && position.character < t.endCharacter) {
      return { token: t, index: i };
    }
  }
  return null;
}

function skipBalanced(codeTokens, idx, openWord, closeWord) {
  if (codeTokens[idx]?.word !== openWord) return idx;
  let depth = 0;
  let i = idx;
  while (i < codeTokens.length) {
    const w = codeTokens[i].word;
    if (w === openWord) depth++;
    else if (w === closeWord) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return codeTokens.length - 1;
}

function readTypeText(codeTokens, idx) {
  let i = idx;
  if (!codeTokens[i] || codeTokens[i].kind !== 'ident') return { text: '', nextIdx: idx, tokens: [] };
  const firstWord = codeTokens[i].word;
  const collected = [codeTokens[i]];
  i++;
  // Function pointer or closure type: `fn(A, B) -> R` or `Fn(A, B) -> R`
  if ((firstWord === 'fn' || firstWord === 'Fn') && codeTokens[i]?.word === '(') {
    const closeParen = skipBalanced(codeTokens, i, '(', ')');
    const paramParts = [];
    let k = i + 1;
    while (k < closeParen) {
      const sub = readTypeText(codeTokens, k);
      if (sub.text) {
        paramParts.push(sub.text);
        for (const st of sub.tokens) collected.push(st);
        k = sub.nextIdx;
        if (codeTokens[k]?.word === ',') k++;
      } else {
        k++;
      }
    }
    collected.push(codeTokens[closeParen]);
    i = closeParen + 1;
    let retText = '';
    if (codeTokens[i]?.word === '->') {
      collected.push(codeTokens[i]);
      const retRes = readTypeText(codeTokens, i + 1);
      retText = retRes.text;
      for (const rt of retRes.tokens) collected.push(rt);
      i = retRes.nextIdx;
    }
    const text = `${firstWord}(${paramParts.join(', ')})${retText ? ` -> ${retText}` : ''}`;
    return { text, nextIdx: i, tokens: collected };
  }
  while (i < codeTokens.length) {
    if (codeTokens[i].word === '.' && codeTokens[i + 1]?.kind === 'ident') {
      collected.push(codeTokens[i], codeTokens[i + 1]);
      i += 2;
    } else if (codeTokens[i].word === '<') {
      const closeIdx = skipBalanced(codeTokens, i, '<', '>');
      for (let k = i; k <= closeIdx; k++) collected.push(codeTokens[k]);
      i = closeIdx + 1;
    } else {
      break;
    }
  }
  return {
    text: collected.map(t => t.word).join(''),
    nextIdx: i,
    tokens: collected,
  };
}

function sliceSourceBetween(text, firstTok, lastTok) {
  if (!firstTok || !lastTok) return '';
  return text.slice(firstTok.offset, lastTok.endOffset).trim();
}

function stripGenericArgs(typeName) {
  if (typeof typeName !== 'string') return typeName;
  const idx = typeName.indexOf('<');
  return idx >= 0 ? typeName.slice(0, idx) : typeName;
}

function attachLeadingPragmas(pragmas, declLine) {
  if (!pragmas || !pragmas.length) return [];
  const attached = [];
  let expectedLine = declLine - 1;
  for (let p = pragmas.length - 1; p >= 0; p--) {
    const pr = pragmas[p];
    if (pr.line > declLine - 1) continue;
    if (pr.line === expectedLine) {
      attached.unshift(pr);
      expectedLine--;
    } else if (pr.line < expectedLine) {
      break;
    }
  }
  return attached;
}

function extractFunctionBindings(codeTokens, bodyStartIdx, bodyEndIdx, text) {
  const bindings = [];
  const bindingsByName = new Map();
  for (let k = bodyStartIdx + 1; k < bodyEndIdx; k++) {
    const kw = codeTokens[k]?.word;
    if (kw !== 'let' && kw !== 'bind') continue;
    let nameIdx = k + 1;
    let isMut = false;
    let mutToken = null;
    if (codeTokens[nameIdx]?.word === 'mut') {
      isMut = true;
      mutToken = codeTokens[nameIdx];
      nameIdx++;
    }
    const nameTok = codeTokens[nameIdx];
    if (!nameTok || nameTok.kind !== 'ident') continue;
    let typeText = 'Int';
    let typeToken = null;
    let afterIdx = nameIdx + 1;
    if (codeTokens[afterIdx]?.word === ':') {
      typeToken = codeTokens[afterIdx + 1] || null;
      const tRes = readTypeText(codeTokens, afterIdx + 1);
      if (tRes.text) typeText = tRes.text;
      afterIdx = tRes.nextIdx;
    }
    if (codeTokens[afterIdx]?.word !== '=') continue;
    let endK = afterIdx + 1;
    while (endK < bodyEndIdx && codeTokens[endK].line === nameTok.line && codeTokens[endK].word !== ';') endK++;
    const lastTok = codeTokens[Math.max(afterIdx, endK - 1)];
    const valueText = afterIdx + 1 < endK ? sliceSourceBetween(text, codeTokens[afterIdx + 1], lastTok) : '';
    const decl = {
      kind: 'variable',
      keyword: kw,
      mutable: isMut,
      mutToken,
      name: nameTok.word,
      type: typeText,
      typeToken,
      valueText,
      keywordToken: codeTokens[k],
      token: nameTok,
      range: spanRange(codeTokens[k], lastTok),
      selectionRange: tokenRange(nameTok),
    };
    bindings.push(decl);
    if (!bindingsByName.has(decl.name)) bindingsByName.set(decl.name, decl);
  }
  return { bindings, bindingsByName };
}

function extractTetherBindings(codeTokens, bodyStartIdx, bodyEndIdx) {
  const bindings = [];
  for (let k = bodyStartIdx + 1; k < bodyEndIdx; k++) {
    const kw = codeTokens[k]?.word;
    if (kw !== 'tether' && kw !== 'anchor') continue;
    // Pattern: `tether <expr> as <p>, <n> { ... }`
    let asIdx = k + 1;
    while (asIdx < bodyEndIdx && codeTokens[asIdx].word !== 'as' && codeTokens[asIdx].word !== '{') asIdx++;
    if (codeTokens[asIdx]?.word !== 'as') continue;
    const ptrTok = codeTokens[asIdx + 1];
    if (!ptrTok || ptrTok.kind !== 'ident') continue;
    let lenTok = null;
    let braceIdx = asIdx + 2;
    if (codeTokens[braceIdx]?.word === ',' && codeTokens[braceIdx + 1]?.kind === 'ident') {
      lenTok = codeTokens[braceIdx + 1];
      braceIdx += 2;
    }
    if (codeTokens[braceIdx]?.word !== '{') continue;
    const closeBrace = skipBalanced(codeTokens, braceIdx, '{', '}');
    bindings.push({
      kind: 'tetherBinding',
      keyword: kw,
      role: 'ptr',
      name: ptrTok.word,
      type: 'u64',
      keywordToken: codeTokens[k],
      asToken: codeTokens[asIdx],
      token: ptrTok,
      scopeStartIdx: asIdx + 1,
      scopeEndIdx: closeBrace,
      range: tokenRange(ptrTok),
      selectionRange: tokenRange(ptrTok),
    });
    if (lenTok) {
      bindings.push({
        kind: 'tetherBinding',
        keyword: kw,
        role: 'len',
        name: lenTok.word,
        type: 'u64',
        keywordToken: codeTokens[k],
        asToken: codeTokens[asIdx],
        token: lenTok,
        scopeStartIdx: asIdx + 1,
        scopeEndIdx: closeBrace,
        range: tokenRange(lenTok),
        selectionRange: tokenRange(lenTok),
      });
    }
  }
  return bindings;
}

function analyzeDocument(uri, text) {
  const scan = scanDocument(text);
  const { codeTokens, tokens, comments, pragmas, lineStarts } = scan;
  const at = i => codeTokens[i]?.word;

  let unitKind = 'unknown';
  let unitName = null;
  let unitNameToken = null;
  let headerToken = codeTokens[0] || null;
  let dialect = 'standard';
  let hasInput = false;
  let hasStrings = false;
  let hasWards = false;
  let hasWeaves = false;
  let isStage4 = false;
  let isStage6 = false;
  let i = 0;

  if (at(0) === 'program' || at(0) === 'system' || at(0) === 'spell') {
    unitKind = at(0);
    dialect = (at(0) === 'system' || at(0) === 'spell') ? 'spell' : 'standard';
    if (at(0) === 'spell') isStage6 = true;
    i = 1;
    if (dialect === 'spell' && (at(i) === 'wards' || at(i) === 'weaves')) {
      if (at(i) === 'wards') hasWards = true;
      else hasWeaves = true;
      i++;
    }
    if (at(i) === 'input' && at(i + 1) === 'Bytes') {
      hasInput = true;
      i += 2;
    }
    if (at(i) === 'strings') {
      hasStrings = true;
      i++;
    }
  } else if (at(0) === 'module' || at(0) === 'domain') {
    unitKind = at(0);
    dialect = at(0) === 'domain' ? 'spell' : 'standard';
    if (codeTokens[1]?.kind === 'ident') {
      unitName = codeTokens[1].word;
      unitNameToken = codeTokens[1];
      i = 2;
    } else {
      i = 1;
    }
    if (at(i) === 'strings') {
      hasStrings = true;
      i++;
    }
  } else if (codeTokens.some(t => t.word === 'job')) {
    unitKind = 'job';
    dialect = codeTokens.some(t => t.word === 'art' || t.word === 'bind' || t.word === 'release' || t.word === 'authority')
      ? 'spell'
      : 'standard';
    i = 0;
  }

  if (pragmas.length > 0) isStage4 = true;

  const imports = [];
  const constants = [];
  const structs = [];
  const enums = [];
  const services = [];
  const collections = [];
  const traits = [];
  const impls = [];
  const externs = [];
  const functions = [];
  const weaves = [];
  const jobs = [];

  const constantsByName = new Map();
  const structsByName = new Map();
  const enumsByName = new Map();
  const servicesByName = new Map();
  const collectionsByName = new Map();
  const traitsByName = new Map();
  const externsByName = new Map();
  const functionsByName = new Map();
  const importsByName = new Map();

  // Detect Stage-4 and Stage-6 token cues up front
  for (let t = 0; t < codeTokens.length; t++) {
    const tok = codeTokens[t];
    const w = tok.word;
    if (w === 'spell' || w === 'service' || w === 'foundation' || w === 'provide' ||
        w === 'channel' || w === 'tether' || w === 'anchor' || w === 'pub' || w === 'manifest') {
      isStage6 = true;
      if (w === 'spell' || w === 'foundation' || w === 'channel' || w === 'anchor' || w === 'manifest') {
        dialect = 'spell';
      }
    }
    if (tok.kind === 'ident' && (
      w === 'i64' || w === 'u64' || w === 'f64' || w === 'v2f64' || w === 'v4f32' ||
      w === 'Handle' || w === 'str' || w.startsWith('r6_') || STAGE6_INTRINSICS.has(w)
    )) {
      isStage6 = true;
    }
    if (tok.kind === 'number' && /(?:i64|u64|f64|f32|i32)$/.test(w)) {
      isStage6 = true;
    }
    if (w === 'while' || w === 'break' || w === 'continue' || w === 'aspect' ||
        w === 'extern' || w === 'kernel' || w === 'incantation') {
      isStage4 = true;
    }
    if ((w === 'let' || w === 'bind') && codeTokens[t + 1]?.word === 'mut') {
      isStage4 = true;
    }
    if (w === 'set' && codeTokens[t + 1]?.kind === 'ident' && codeTokens[t + 2]?.word === '=') {
      isStage4 = true;
    }
    if (unitKind !== 'job' && w === '?') {
      isStage4 = true;
    }
    if (tok.kind === 'ident' && w.startsWith('r4_')) {
      isStage4 = true;
    }
    if ((w === 'fn' || w === 'art') && codeTokens[t + 1]?.word === 'main' && codeTokens[t + 2]?.word === '(') {
      isStage4 = true;
    }
  }

  // Track top-level body vs declarations
  while (i < codeTokens.length) {
    const w = at(i);

    // Import / access
    if ((w === 'import' || w === 'access') && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === '.' && codeTokens[i + 3]?.kind === 'ident') {
      const kwTok = codeTokens[i];
      const modTok = codeTokens[i + 1];
      const symTok = codeTokens[i + 3];
      const imp = {
        kind: 'import',
        keyword: w,
        moduleName: modTok.word,
        symbolName: symTok.word,
        keywordToken: kwTok,
        moduleToken: modTok,
        symbolToken: symTok,
        range: spanRange(kwTok, symTok),
        selectionRange: tokenRange(symTok),
      };
      imports.push(imp);
      importsByName.set(symTok.word, imp);
      i += 4;
      continue;
    }

    // Const / rune (Stage-3 uses `;`; Stage-4 allows optional `;` at newline)
    if ((w === 'const' || w === 'rune') && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === ':') {
      const kwTok = codeTokens[i];
      const nameTok = codeTokens[i + 1];
      const typeTok = codeTokens[i + 3];
      let j = i + 4;
      if (at(j) === '=') j++;
      const valStart = j;
      while (j < codeTokens.length && at(j) !== ';') {
        if (j > valStart && codeTokens[j].line > kwTok.line) {
          j--;
          break;
        }
        j++;
      }
      const hasSemi = at(j) === ';';
      const valEndIdx = hasSemi ? j - 1 : j;
      const endTok = hasSemi ? codeTokens[j] : codeTokens[Math.min(valEndIdx, codeTokens.length - 1)];
      const valueText = valStart <= valEndIdx && codeTokens[valStart]
        ? sliceSourceBetween(text, codeTokens[valStart], codeTokens[valEndIdx])
        : '';
      const decl = {
        kind: 'constant',
        keyword: w,
        name: nameTok.word,
        type: typeTok?.word || 'Int',
        typeToken: typeTok || null,
        valueText,
        keywordToken: kwTok,
        token: nameTok,
        range: spanRange(kwTok, endTok),
        selectionRange: tokenRange(nameTok),
        signature: `${w} ${nameTok.word}: ${typeTok?.word || 'Int'} = ${valueText}${hasSemi ? ';' : ''}`,
      };
      constants.push(decl);
      constantsByName.set(decl.name, decl);
      i = j + 1;
      continue;
    }

    // Struct / form (supports optional `<T, ...>` and both `(...)` and braced `{...}`)
    if ((w === 'struct' || w === 'form') && codeTokens[i + 1]?.kind === 'ident') {
      const prevVis = codeTokens[i - 1]?.word;
      const isStructExported = prevVis === 'export' || prevVis === 'pub' || prevVis === 'grant' || prevVis === 'manifest';
      const structStartTok = isStructExported ? codeTokens[i - 1] : codeTokens[i];
      let openIdx = i + 2;
      let genericParams = [];
      let genericParamTokens = [];
      if (at(openIdx) === '<') {
        const closeAngle = skipBalanced(codeTokens, openIdx, '<', '>');
        for (let g = openIdx + 1; g < closeAngle; g++) {
          if (codeTokens[g]?.kind === 'ident' && at(g - 1) !== ':') {
            genericParams.push(codeTokens[g].word);
            genericParamTokens.push(codeTokens[g]);
          }
        }
        if (genericParams.length > 1) isStage4 = true;
        openIdx = closeAngle + 1;
      }
      if (at(openIdx) === '(' || at(openIdx) === '{') {
        const isBraced = at(openIdx) === '{';
        if (isBraced) isStage4 = true;
        const kwTok = codeTokens[i];
        const nameTok = codeTokens[i + 1];
        const closeIdx = skipBalanced(codeTokens, openIdx, isBraced ? '{' : '(', isBraced ? '}' : ')');
        const fields = [];
        let j = openIdx + 1;
        while (j < closeIdx) {
          if (codeTokens[j]?.kind === 'ident' && at(j + 1) === ':' && codeTokens[j + 2]?.kind === 'ident') {
            const fTok = codeTokens[j];
            const tRes = readTypeText(codeTokens, j + 2);
            const fEndTok = tRes.tokens[tRes.tokens.length - 1] || codeTokens[j + 2];
            fields.push({
              kind: 'field',
              parentName: nameTok.word,
              name: fTok.word,
              type: tRes.text,
              typeToken: codeTokens[j + 2],
              token: fTok,
              range: spanRange(fTok, fEndTok),
              selectionRange: tokenRange(fTok),
            });
            j = tRes.nextIdx;
            if (at(j) === ',' || at(j) === ';') j++;
          } else {
            j++;
          }
        }
        const endTok = codeTokens[closeIdx] || nameTok;
        const genText = genericParams.length ? `<${genericParams.join(', ')}>` : '';
        const visPrefix = isStructExported ? `${prevVis} ` : '';
        const sig = isBraced
          ? `${visPrefix}${w} ${nameTok.word}${genText} { ${fields.map(f => `${f.name}: ${f.type}`).join(', ')} }`
          : `${visPrefix}${w} ${nameTok.word}${genText}(${fields.map(f => `${f.name}: ${f.type}`).join(', ')})`;
        const decl = {
          kind: 'struct',
          keyword: w,
          exported: isStructExported,
          braced: isBraced,
          name: nameTok.word,
          genericParams,
          genericParamTokens,
          fields,
          fieldsByName: new Map(fields.map(f => [f.name, f])),
          keywordToken: kwTok,
          token: nameTok,
          range: spanRange(structStartTok, endTok),
          selectionRange: tokenRange(nameTok),
          signature: sig,
        };
        structs.push(decl);
        structsByName.set(decl.name, decl);
        i = closeIdx + 1;
        continue;
      }
    }

    // Enum / element / aspect (supports optional `<T, E>` and both `(...)` and braced `{...}`)
    if ((w === 'enum' || w === 'element' || w === 'aspect') && codeTokens[i + 1]?.kind === 'ident') {
      const prevVis = codeTokens[i - 1]?.word;
      const isEnumExported = prevVis === 'export' || prevVis === 'pub' || prevVis === 'grant' || prevVis === 'manifest';
      const enumStartTok = isEnumExported ? codeTokens[i - 1] : codeTokens[i];
      if (w === 'aspect') {
        isStage4 = true;
        dialect = 'spell';
      }
      let openIdx = i + 2;
      let genericParams = [];
      let genericParamTokens = [];
      if (at(openIdx) === '<') {
        const closeAngle = skipBalanced(codeTokens, openIdx, '<', '>');
        for (let g = openIdx + 1; g < closeAngle; g++) {
          if (codeTokens[g]?.kind === 'ident' && at(g - 1) !== ':') {
            genericParams.push(codeTokens[g].word);
            genericParamTokens.push(codeTokens[g]);
          }
        }
        if (genericParams.length > 0) isStage4 = true;
        openIdx = closeAngle + 1;
      }
      if (at(openIdx) === '(' || at(openIdx) === '{') {
        const isBraced = at(openIdx) === '{';
        if (isBraced) isStage4 = true;
        const kwTok = codeTokens[i];
        const nameTok = codeTokens[i + 1];
        const closeIdx = skipBalanced(codeTokens, openIdx, isBraced ? '{' : '(', isBraced ? '}' : ')');
        const variants = [];
        let j = openIdx + 1;
        while (j < closeIdx) {
          if (codeTokens[j]?.kind === 'ident') {
            const vTok = codeTokens[j];
            let payloadType = null;
            let typeToken = null;
            let endVTok = vTok;
            if (at(j + 1) === ':' && codeTokens[j + 2]?.kind === 'ident') {
              typeToken = codeTokens[j + 2];
              const tRes = readTypeText(codeTokens, j + 2);
              payloadType = tRes.text;
              endVTok = tRes.tokens[tRes.tokens.length - 1] || typeToken;
              j = tRes.nextIdx;
            } else if (isBraced && at(j + 1) === '(') {
              const closeP = skipBalanced(codeTokens, j + 1, '(', ')');
              if (j + 2 < closeP) {
                const pStart = codeTokens[j + 2];
                const pEnd = codeTokens[closeP - 1];
                payloadType = sliceSourceBetween(text, pStart, pEnd);
                typeToken = codeTokens[j + 4]?.word && at(j + 3) === ':' ? codeTokens[j + 4] : pStart;
              }
              endVTok = codeTokens[closeP] || vTok;
              j = closeP + 1;
            } else {
              j++;
            }
            variants.push({
              kind: 'enumMember',
              parentName: nameTok.word,
              name: vTok.word,
              payloadType,
              typeToken,
              token: vTok,
              range: spanRange(vTok, endVTok),
              selectionRange: tokenRange(vTok),
            });
            if (at(j) === ',') j++;
          } else {
            j++;
          }
        }
        const endTok = codeTokens[closeIdx] || nameTok;
        const genText = genericParams.length ? `<${genericParams.join(', ')}>` : '';
        const visPrefix = isEnumExported ? `${prevVis} ` : '';
        const bodyText = variants.map(v => v.payloadType ? (isBraced ? `${v.name}(${v.payloadType})` : `${v.name}: ${v.payloadType}`) : v.name).join(', ');
        const decl = {
          kind: 'enum',
          keyword: w,
          exported: isEnumExported,
          braced: isBraced,
          name: nameTok.word,
          genericParams,
          genericParamTokens,
          variants,
          variantsByName: new Map(variants.map(v => [v.name, v])),
          keywordToken: kwTok,
          token: nameTok,
          range: spanRange(enumStartTok, endTok),
          selectionRange: tokenRange(nameTok),
          signature: isBraced ? `${visPrefix}${w} ${nameTok.word}${genText} { ${bodyText} }` : `${visPrefix}${w} ${nameTok.word}${genText}(${bodyText})`,
        };
        enums.push(decl);
        enumsByName.set(decl.name, decl);
        i = closeIdx + 1;
        continue;
      }
    }

    // Collection
    if (w === 'collection' && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === '(') {
      const kwTok = codeTokens[i];
      const nameTok = codeTokens[i + 1];
      const closeIdx = skipBalanced(codeTokens, i + 2, '(', ')');
      const elemTok = codeTokens[i + 3];
      const capTok = codeTokens[i + 5];
      const endTok = codeTokens[closeIdx] || nameTok;
      const decl = {
        kind: 'collection',
        keyword: 'collection',
        name: nameTok.word,
        elementType: elemTok?.word || 'Int',
        elementTypeToken: elemTok || null,
        capacity: capTok ? Number(capTok.word) : 0,
        keywordToken: kwTok,
        token: nameTok,
        range: spanRange(kwTok, endTok),
        selectionRange: tokenRange(nameTok),
        signature: `collection ${nameTok.word}(${elemTok?.word || '?'}, ${capTok?.word || '?'})`,
      };
      collections.push(decl);
      collectionsByName.set(decl.name, decl);
      i = closeIdx + 1;
      continue;
    }

    // Service / foundation (Stage-6 lexical handler interface)
    if ((w === 'service' || w === 'foundation') && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === '{') {
      isStage6 = true;
      if (w === 'foundation') dialect = 'spell';
      const prevVis = codeTokens[i - 1]?.word;
      const isSvcExported = prevVis === 'export' || prevVis === 'pub' || prevVis === 'grant' || prevVis === 'manifest';
      const startTok = isSvcExported ? codeTokens[i - 1] : codeTokens[i];
      const kwTok = codeTokens[i];
      const nameTok = codeTokens[i + 1];
      const closeIdx = skipBalanced(codeTokens, i + 2, '{', '}');
      const methods = [];
      let m = i + 3;
      while (m < closeIdx) {
        if ((at(m) === 'fn' || at(m) === 'art') && codeTokens[m + 1]?.kind === 'ident' && at(m + 2) === '(') {
          const mKwTok = codeTokens[m];
          const mNameTok = codeTokens[m + 1];
          const mCloseP = skipBalanced(codeTokens, m + 2, '(', ')');
          const mParams = parseParamList(codeTokens, m + 3, mCloseP);
          let mj = mCloseP + 1;
          let mRet = 'i64';
          let mRetTok = null;
          if (at(mj) === '->') {
            mRetTok = codeTokens[mj + 1] || null;
            const tRes = readTypeText(codeTokens, mj + 1);
            mRet = tRes.text || 'i64';
            mj = tRes.nextIdx;
          }
          if (at(mj) === ';' || at(mj) === ',') mj++;
          const mEndTok = codeTokens[Math.max(m, mj - 1)] || mNameTok;
          methods.push({
            kind: 'method',
            parentName: nameTok.word,
            keyword: mKwTok.word,
            name: mNameTok.word,
            params: mParams,
            paramsByName: new Map(mParams.map(p => [p.name, p])),
            returnType: mRet,
            returnTypeToken: mRetTok,
            keywordToken: mKwTok,
            token: mNameTok,
            range: spanRange(mKwTok, mEndTok),
            selectionRange: tokenRange(mNameTok),
            signature: `${mKwTok.word} ${mNameTok.word}(${mParams.map(p => `${p.name}: ${p.type}`).join(', ')}) -> ${mRet}`,
          });
          m = mj;
        } else {
          m++;
        }
      }
      const endTok = codeTokens[closeIdx] || nameTok;
      const decl = {
        kind: 'service',
        keyword: w,
        exported: isSvcExported,
        name: nameTok.word,
        methods,
        methodsByName: new Map(methods.map(md => [md.name, md])),
        keywordToken: kwTok,
        token: nameTok,
        range: spanRange(startTok, endTok),
        selectionRange: tokenRange(nameTok),
        signature: `${isSvcExported ? `${prevVis} ` : ''}${w} ${nameTok.word} { ${methods.map(md => md.signature).join('; ')} }`,
      };
      services.push(decl);
      servicesByName.set(decl.name, decl);
      i = closeIdx + 1;
      continue;
    }

    // Trait
    if (w === 'trait' && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === '{') {
      const kwTok = codeTokens[i];
      const nameTok = codeTokens[i + 1];
      const closeIdx = skipBalanced(codeTokens, i + 2, '{', '}');
      let methodName = null;
      let methodTok = null;
      const methods = [];
      let m = i + 3;
      while (m < closeIdx) {
        if ((at(m) === 'fn' || at(m) === 'art') && codeTokens[m + 1]?.kind === 'ident' && at(m + 2) === '(') {
          const mKwTok = codeTokens[m];
          const mNameTok = codeTokens[m + 1];
          const mCloseP = skipBalanced(codeTokens, m + 2, '(', ')');
          const mParams = parseParamList(codeTokens, m + 3, mCloseP);
          let mj = mCloseP + 1;
          let mRet = 'Bool';
          let mRetTok = null;
          if (at(mj) === '->') {
            mRetTok = codeTokens[mj + 1] || null;
            const tRes = readTypeText(codeTokens, mj + 1);
            mRet = tRes.text || 'Bool';
            mj = tRes.nextIdx;
          }
          if (at(mj) === ';') mj++;
          if (!methodTok) {
            methodTok = mNameTok;
            methodName = mNameTok.word;
          }
          methods.push({
            kind: 'method',
            parentName: nameTok.word,
            keyword: mKwTok.word,
            name: mNameTok.word,
            params: mParams,
            returnType: mRet,
            returnTypeToken: mRetTok,
            keywordToken: mKwTok,
            token: mNameTok,
            range: spanRange(mKwTok, codeTokens[Math.max(m, mj - 1)] || mNameTok),
            selectionRange: tokenRange(mNameTok),
            signature: `${mKwTok.word} ${mNameTok.word}(${mParams.map(p => p.name === 'self' && p.type === 'Self' ? 'self' : `${p.name}: ${p.type}`).join(', ')}) -> ${mRet}`,
          });
          m = mj;
        } else {
          m++;
        }
      }
      const endTok = codeTokens[closeIdx] || nameTok;
      const decl = {
        kind: 'trait',
        keyword: 'trait',
        name: nameTok.word,
        methodName,
        methodToken: methodTok,
        methods,
        methodsByName: new Map(methods.map(md => [md.name, md])),
        keywordToken: kwTok,
        token: nameTok,
        range: spanRange(kwTok, endTok),
        selectionRange: tokenRange(nameTok),
        signature: sliceSourceBetween(text, kwTok, endTok),
      };
      traits.push(decl);
      traitsByName.set(decl.name, decl);
      i = closeIdx + 1;
      continue;
    }

    // Impl / grant (Stage-3 `impl|grant Trait for Type = fn;`, Stage-6 `impl|grant Trait for Type { ... }`, and inherent `impl Type { ... }`)
    const isTraitImpl = (w === 'impl' || w === 'grant') && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === 'for';
    const isInherentImpl = w === 'impl' && codeTokens[i + 1]?.kind === 'ident' && (at(i + 2) === '{' || at(i + 2) === '<');
    if (isTraitImpl || isInherentImpl) {
      const kwTok = codeTokens[i];
      let traitTok = null;
      let typeTok = null;
      let j;
      if (isTraitImpl) {
        traitTok = codeTokens[i + 1];
        typeTok = codeTokens[i + 3] || null;
        j = i + 4;
      } else {
        typeTok = codeTokens[i + 1];
        j = i + 2;
      }
      if (at(j) === '<') {
        j = skipBalanced(codeTokens, j, '<', '>') + 1;
      }
      if (at(j) === '{') {
        // Stage-6 block-bodied impl / grant
        isStage6 = true;
        if (w === 'grant') dialect = 'spell';
        const closeBrace = skipBalanced(codeTokens, j, '{', '}');
        const methods = [];
        let m = j + 1;
        while (m < closeBrace) {
          const mw = at(m);
          const mExp = (mw === 'export' || mw === 'pub' || mw === 'grant' || mw === 'manifest') && (at(m + 1) === 'fn' || at(m + 1) === 'art');
          const mIsFn = mw === 'fn' || mw === 'art';
          if (mExp || mIsFn) {
            const mStartTok = codeTokens[m];
            const mKwIdx = mExp ? m + 1 : m;
            const mKwTok = codeTokens[mKwIdx];
            const mNameTok = codeTokens[mKwIdx + 1];
            if (mNameTok?.kind === 'ident' && (at(mKwIdx + 2) === '(' || at(mKwIdx + 2) === '<')) {
              let mj = mKwIdx + 2;
              if (at(mj) === '<') mj = skipBalanced(codeTokens, mj, '<', '>') + 1;
              let mParams = [];
              if (at(mj) === '(') {
                const mCloseP = skipBalanced(codeTokens, mj, '(', ')');
                mParams = parseParamList(codeTokens, mj + 1, mCloseP, typeTok?.word || 'Self');
                mj = mCloseP + 1;
              }
              let mRet = '';
              let mRetTok = null;
              if (at(mj) === '->') {
                mRetTok = codeTokens[mj + 1] || null;
                const tRes = readTypeText(codeTokens, mj + 1);
                mRet = tRes.text;
                mj = tRes.nextIdx;
              }
              let mBodyStart = mj;
              let mBodyEnd = mj;
              if (at(mj) === '{') {
                mBodyStart = mj;
                mBodyEnd = skipBalanced(codeTokens, mj, '{', '}');
                mj = mBodyEnd + 1;
              }
              const mEndTok = codeTokens[Math.min(mBodyEnd, codeTokens.length - 1)] || mNameTok;
              const mMatchBindings = extractMatchBindings(codeTokens, mBodyStart, mBodyEnd, enumsByName);
              const { bindings: mBindings, bindingsByName: mBindingsByName } = extractFunctionBindings(codeTokens, mBodyStart, mBodyEnd, text);
              const mTetherBindings = extractTetherBindings(codeTokens, mBodyStart, mBodyEnd);
              const mSig = `${mExp ? `${mw} ` : ''}${mKwTok.word} ${mNameTok.word}(${mParams.map(p => p.name === 'self' ? 'self' : `${p.name}: ${p.type}`).join(', ')}) -> ${mRet || '?'}`;
              methods.push({
                kind: 'method',
                parentType: typeTok?.word || '',
                traitName: traitTok?.word || null,
                keyword: mKwTok.word,
                exported: mExp,
                name: mNameTok.word,
                params: mParams,
                paramsByName: new Map(mParams.map(p => [p.name, p])),
                bindings: mBindings,
                bindingsByName: mBindingsByName,
                tetherBindings: mTetherBindings,
                matchBindings: mMatchBindings,
                contracts: [],
                returnType: mRet,
                returnTypeToken: mRetTok,
                bodyStartIdx: mBodyStart,
                bodyEndIdx: mBodyEnd,
                keywordToken: mKwTok,
                token: mNameTok,
                range: spanRange(mStartTok, mEndTok),
                selectionRange: tokenRange(mNameTok),
                signature: mSig,
              });
              m = mj;
              continue;
            }
          }
          m++;
        }
        const endTok = codeTokens[closeBrace] || typeTok || kwTok;
        const labelTok = traitTok || typeTok;
        impls.push({
          kind: 'impl',
          keyword: w,
          braced: true,
          traitName: traitTok?.word || null,
          traitToken: traitTok,
          targetType: typeTok?.word || '',
          targetTypeToken: typeTok || null,
          fnName: methods[0]?.name || '',
          fnToken: methods[0]?.token || null,
          methods,
          methodsByName: new Map(methods.map(md => [md.name, md])),
          keywordToken: kwTok,
          token: labelTok,
          range: spanRange(kwTok, endTok),
          selectionRange: tokenRange(labelTok),
          signature: traitTok ? `${w} ${traitTok.word} for ${typeTok?.word || ''}` : `${w} ${typeTok?.word || ''}`,
        });
        i = closeBrace + 1;
        continue;
      }
      // Stage-3 semicolon impl/grant
      if (at(j) === '=') j++;
      const fnTok = codeTokens[j];
      while (j < codeTokens.length && at(j) !== ';') j++;
      const endTok = codeTokens[Math.min(j, codeTokens.length - 1)];
      impls.push({
        kind: 'impl',
        keyword: w,
        braced: false,
        traitName: traitTok?.word || '',
        traitToken: traitTok,
        targetType: typeTok?.word || '',
        targetTypeToken: typeTok || null,
        fnName: fnTok?.word || '',
        fnToken: fnTok || null,
        methods: [],
        methodsByName: new Map(),
        keywordToken: kwTok,
        token: traitTok || typeTok,
        range: spanRange(kwTok, endTok),
        selectionRange: tokenRange(traitTok || typeTok),
        signature: sliceSourceBetween(text, kwTok, endTok),
      });
      i = j + 1;
      continue;
    }

    // Weave
    if (w === 'weave' && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === '(') {
      const kwTok = codeTokens[i];
      const nameTok = codeTokens[i + 1];
      const closeParen = skipBalanced(codeTokens, i + 2, '(', ')');
      const params = parseParamList(codeTokens, i + 3, closeParen);
      let j = closeParen + 1;
      let returnType = 'Int';
      if (at(j) === '->') {
        const tRes = readTypeText(codeTokens, j + 1);
        returnType = tRes.text;
        j = tRes.nextIdx;
      }
      if (at(j) === '=') j++;
      const stageStart = j;
      const stages = [];
      while (j < codeTokens.length && at(j) !== ';') {
        if (codeTokens[j].kind === 'ident') stages.push(codeTokens[j]);
        j++;
      }
      const endTok = codeTokens[Math.min(j, codeTokens.length - 1)];
      const decl = {
        kind: 'weave',
        keyword: 'weave',
        exported: false,
        name: nameTok.word,
        params,
        paramsByName: new Map(params.map(p => [p.name, p])),
        returnType,
        stages: stages.map(s => s.word),
        stageTokens: stages,
        contracts: [],
        keywordToken: kwTok,
        token: nameTok,
        bodyStartIdx: stageStart,
        bodyEndIdx: j,
        range: spanRange(kwTok, endTok),
        selectionRange: tokenRange(nameTok),
        signature: `weave ${nameTok.word}(${params.map(p => `${p.name}: ${p.type}`).join(', ')}) -> ${returnType} = ${stages.map(s => s.word).join(' -> ')};`,
      };
      weaves.push(decl);
      functionsByName.set(decl.name, decl);
      i = j + 1;
      continue;
    }

    // extern fn / extern art
    if (w === 'extern' && (at(i + 1) === 'fn' || at(i + 1) === 'art') && codeTokens[i + 2]?.kind === 'ident' && at(i + 3) === '(') {
      isStage4 = true;
      const startTok = codeTokens[i];
      const kwTok = codeTokens[i + 1];
      const nameTok = codeTokens[i + 2];
      const closeParen = skipBalanced(codeTokens, i + 3, '(', ')');
      const params = parseParamList(codeTokens, i + 4, closeParen);
      let j = closeParen + 1;
      let returnType = 'Int';
      let returnTypeToken = null;
      if (at(j) === '->') {
        returnTypeToken = codeTokens[j + 1] || null;
        const tRes = readTypeText(codeTokens, j + 1);
        returnType = tRes.text || 'Int';
        j = tRes.nextIdx;
      }
      if (at(j) === ';') j++;
      const endTok = codeTokens[Math.max(i, j - 1)] || nameTok;
      const decl = {
        kind: 'extern',
        keyword: kwTok.word,
        externKeywordToken: startTok,
        keywordToken: kwTok,
        token: nameTok,
        name: nameTok.word,
        params,
        paramsByName: new Map(params.map(p => [p.name, p])),
        returnType,
        returnTypeToken,
        pragmas: attachLeadingPragmas(pragmas, startTok.line),
        range: spanRange(startTok, endTok),
        selectionRange: tokenRange(nameTok),
        signature: `extern ${kwTok.word} ${nameTok.word}(${params.map(p => `${p.name}: ${p.type}`).join(', ')}) -> ${returnType}`,
      };
      externs.push(decl);
      externsByName.set(decl.name, decl);
      i = j;
      continue;
    }

    // kernel fn / incantation art / export|pub|grant|manifest fn|art / fn / art
    const isKernel = (w === 'kernel' || w === 'incantation') && (at(i + 1) === 'fn' || at(i + 1) === 'art');
    const isExported = (w === 'export' || w === 'pub' || w === 'grant' || w === 'manifest') && (at(i + 1) === 'fn' || at(i + 1) === 'art');
    const isFn = w === 'fn' || w === 'art';
    if (isKernel || isExported || isFn) {
      if (isKernel) isStage4 = true;
      const startTok = codeTokens[i];
      const kwIdx = (isExported || isKernel) ? i + 1 : i;
      const kwTok = codeTokens[kwIdx];
      const nameTok = codeTokens[kwIdx + 1];
      if (nameTok?.kind === 'ident' && (at(kwIdx + 2) === '(' || at(kwIdx + 2) === '<')) {
        let j = kwIdx + 2;
        let genericParam = null;
        let genericParams = [];
        let genericBound = null;
        let genericParamToken = null;
        let genericParamTokens = [];
        if (at(j) === '<') {
          const closeAngle = skipBalanced(codeTokens, j, '<', '>');
          for (let g = j + 1; g < closeAngle; g++) {
            const prevW = at(g - 1);
            if (codeTokens[g]?.kind === 'ident' && prevW !== ':') {
              genericParams.push(codeTokens[g].word);
              genericParamTokens.push(codeTokens[g]);
            }
          }
          if (genericParams.length > 0) {
            genericParam = genericParams[0];
            genericParamToken = genericParamTokens[0];
          }
          if (genericParams.length > 1) isStage4 = true;
          if (at(j + 2) === ':' && codeTokens[j + 3]?.kind === 'ident') {
            genericBound = codeTokens[j + 3].word;
          }
          j = closeAngle + 1;
        }
        let params = [];
        if (at(j) === '(') {
          const closeParen = skipBalanced(codeTokens, j, '(', ')');
          params = parseParamList(codeTokens, j + 1, closeParen);
          j = closeParen + 1;
        }
        let returnType = '';
        let returnTypeToken = null;
        if (at(j) === '->') {
          returnTypeToken = codeTokens[j + 1] || null;
          const tRes = readTypeText(codeTokens, j + 1);
          returnType = tRes.text;
          j = tRes.nextIdx;
        }
        // Contract clauses: geis / requires / ensures
        const contracts = [];
        while (j < codeTokens.length && (at(j) === 'geis' || at(j) === 'requires' || at(j) === 'ensures')) {
          const cTok = codeTokens[j];
          const exprStart = j + 1;
          let k = exprStart;
          let depth = 0;
          while (k < codeTokens.length) {
            const cw = at(k);
            if (cw === '(' || cw === '[' || cw === '{') {
              if (cw === '{' && depth === 0) break;
              depth++;
            } else if (cw === ')' || cw === ']' || cw === '}') {
              depth = Math.max(0, depth - 1);
            } else if (depth === 0 && (cw === 'geis' || cw === 'requires' || cw === 'ensures')) {
              break;
            }
            k++;
          }
          const cEndTok = codeTokens[Math.max(exprStart, k - 1)] || cTok;
          contracts.push({
            kind: cTok.word,
            keywordToken: cTok,
            exprStartIdx: exprStart,
            exprEndIdx: k - 1,
            exprText: exprStart < k ? sliceSourceBetween(text, codeTokens[exprStart], codeTokens[k - 1]) : '',
            range: spanRange(cTok, cEndTok),
            selectionRange: tokenRange(cTok),
          });
          j = k;
        }
        let bodyStartIdx = j;
        let bodyEndIdx = j;
        if (at(j) === '{') {
          bodyStartIdx = j;
          bodyEndIdx = skipBalanced(codeTokens, j, '{', '}');
          j = bodyEndIdx + 1;
        }
        const endTok = codeTokens[Math.min(bodyEndIdx, codeTokens.length - 1)] || nameTok;
        const matchBindings = extractMatchBindings(codeTokens, bodyStartIdx, bodyEndIdx, enumsByName);
        const { bindings, bindingsByName } = extractFunctionBindings(codeTokens, bodyStartIdx, bodyEndIdx, text);
        const tetherBindings = extractTetherBindings(codeTokens, bodyStartIdx, bodyEndIdx);
        const genText = genericParams.length
          ? `<${genericParams.join(', ')}${genericParams.length === 1 && genericBound ? `: ${genericBound}` : ''}>`
          : '';
        const prefix = isKernel ? `${w} ${kwTok.word}` : isExported ? `${w} ${kwTok.word}` : kwTok.word;
        const sig = `${prefix} ${nameTok.word}${genText}(${params.map(p => `${p.name}: ${p.type}`).join(', ')}) -> ${returnType || '?'}`;
        const decl = {
          kind: 'function',
          keyword: kwTok.word,
          isKernel,
          kernelKeywordToken: isKernel ? startTok : null,
          exported: isExported,
          name: nameTok.word,
          genericParam,
          genericParams,
          genericParamToken,
          genericParamTokens,
          genericBound,
          params,
          paramsByName: new Map(params.map(p => [p.name, p])),
          bindings,
          bindingsByName,
          tetherBindings,
          returnType,
          returnTypeToken,
          contracts,
          pragmas: attachLeadingPragmas(pragmas, startTok.line),
          matchBindings,
          bodyStartIdx,
          bodyEndIdx,
          keywordToken: kwTok,
          token: nameTok,
          range: spanRange(startTok, endTok),
          selectionRange: tokenRange(nameTok),
          signature: sig,
        };
        functions.push(decl);
        functionsByName.set(decl.name, decl);
        i = j;
        continue;
      }
    }

    // Host job
    if (w === 'job' && codeTokens[i + 1]?.kind === 'ident' && at(i + 2) === '(') {
      const kwTok = codeTokens[i];
      const nameTok = codeTokens[i + 1];
      const closeParen = skipBalanced(codeTokens, i + 2, '(', ')');
      const params = parseParamList(codeTokens, i + 3, closeParen);
      let j = closeParen + 1;
      let returnType = '';
      if (at(j) === '->') {
        const tRes = readTypeText(codeTokens, j + 1);
        returnType = tRes.text;
        j = tRes.nextIdx;
      }
      let limitsText = '';
      if (at(j) === 'limit' && at(j + 1) === '{') {
        const closeLimit = skipBalanced(codeTokens, j + 1, '{', '}');
        limitsText = sliceSourceBetween(text, codeTokens[j], codeTokens[closeLimit]);
        j = closeLimit + 1;
      }
      let bodyStartIdx = j;
      let bodyEndIdx = j;
      const bindings = [];
      if (at(j) === '{') {
        bodyStartIdx = j;
        bodyEndIdx = skipBalanced(codeTokens, j, '{', '}');
        for (let k = bodyStartIdx + 1; k < bodyEndIdx; k++) {
          if ((at(k) === 'let' || at(k) === 'bind') && codeTokens[k + 1]?.kind === 'ident' && at(k + 2) === '=') {
            const bKw = codeTokens[k];
            const bName = codeTokens[k + 1];
            let endLineK = k + 3;
            while (endLineK < bodyEndIdx && codeTokens[endLineK].line === bKw.line) endLineK++;
            const lastInLine = codeTokens[Math.max(k + 1, endLineK - 1)];
            bindings.push({
              kind: 'variable',
              keyword: bKw.word,
              name: bName.word,
              type: 'Owned<PrivateText>',
              valueText: sliceSourceBetween(text, codeTokens[k + 3] || bName, lastInLine),
              keywordToken: bKw,
              token: bName,
              range: spanRange(bKw, lastInLine),
              selectionRange: tokenRange(bName),
            });
          }
        }
        j = bodyEndIdx + 1;
      }
      const endTok = codeTokens[Math.min(bodyEndIdx, codeTokens.length - 1)] || nameTok;
      const decl = {
        kind: 'job',
        keyword: 'job',
        name: nameTok.word,
        params,
        paramsByName: new Map(params.map(p => [p.name, p])),
        returnType,
        limitsText,
        bindings,
        bindingsByName: new Map(bindings.map(b => [b.name, b])),
        bodyStartIdx,
        bodyEndIdx,
        keywordToken: kwTok,
        token: nameTok,
        range: spanRange(kwTok, endTok),
        selectionRange: tokenRange(nameTok),
        signature: `job ${nameTok.word}(${params.map(p => `${p.authority ? 'authority ' : ''}${p.name}: ${p.type}`).join(', ')}) -> ${returnType}`,
      };
      jobs.push(decl);
      unitName = unitName || decl.name;
      unitNameToken = unitNameToken || nameTok;
      i = j;
      continue;
    }

    i++;
  }

  return {
    uri,
    text,
    scan,
    tokens,
    codeTokens,
    comments,
    pragmas,
    lineStarts,
    unitKind,
    unitName,
    unitNameToken,
    headerToken,
    dialect,
    mode: isStage6 ? 'stage6' : isStage4 ? 'stage4' : unitKind === 'job' ? 'job' : 'stage3',
    isStage4,
    isStage6,
    hasInput,
    hasStrings,
    hasWards,
    hasWeaves,
    imports,
    importsByName,
    constants,
    constantsByName,
    structs,
    structsByName,
    enums,
    enumsByName,
    services,
    servicesByName,
    collections,
    collectionsByName,
    traits,
    traitsByName,
    impls,
    externs,
    externsByName,
    functions,
    functionsByName,
    weaves,
    jobs,
    effectInfo: null,
  };
}

function parseParamList(codeTokens, startIdx, closeIdx, selfType = 'Self') {
  const params = [];
  let j = startIdx;
  while (j < closeIdx) {
    let authority = false;
    let authorityToken = null;
    if (codeTokens[j]?.word === 'authority' && codeTokens[j + 1]?.kind === 'ident' && codeTokens[j + 2]?.word === ':') {
      authority = true;
      authorityToken = codeTokens[j];
      j++;
    }
    if (codeTokens[j]?.word === 'self' && codeTokens[j + 1]?.word !== ':') {
      const pTok = codeTokens[j];
      params.push({
        kind: 'parameter',
        name: 'self',
        type: selfType,
        typeToken: null,
        authority: false,
        authorityToken: null,
        token: pTok,
        range: tokenRange(pTok),
        selectionRange: tokenRange(pTok),
      });
      j++;
      if (codeTokens[j]?.word === ',') j++;
      continue;
    }
    if (codeTokens[j]?.kind === 'ident' && codeTokens[j + 1]?.word === ':') {
      const pTok = codeTokens[j];
      const typeStart = codeTokens[j + 2];
      const tRes = readTypeText(codeTokens, j + 2);
      const endTok = tRes.tokens[tRes.tokens.length - 1] || pTok;
      params.push({
        kind: 'parameter',
        name: pTok.word,
        type: tRes.text || 'Int',
        typeToken: typeStart || null,
        authority,
        authorityToken,
        token: pTok,
        range: spanRange(authorityToken || pTok, endTok),
        selectionRange: tokenRange(pTok),
      });
      j = tRes.nextIdx;
      if (codeTokens[j]?.word === ',') j++;
    } else {
      j++;
    }
  }
  return params;
}

function extractMatchBindings(codeTokens, startIdx, endIdx, enumsByName) {
  const bindings = [];
  for (let i = startIdx; i < endIdx; i++) {
    if (codeTokens[i]?.word !== 'match') continue;
    let braceIdx = -1;
    if (codeTokens[i + 1]?.word === '(') {
      const closeSubj = skipBalanced(codeTokens, i + 1, '(', ')');
      if (codeTokens[closeSubj + 1]?.word === '{') braceIdx = closeSubj + 1;
    } else {
      // Stage-6c `match expr { ... }`
      let k = i + 1;
      let pDepth = 0;
      while (k < endIdx) {
        const kw = codeTokens[k].word;
        if (kw === '(' || kw === '[') pDepth++;
        else if (kw === ')' || kw === ']') pDepth = Math.max(0, pDepth - 1);
        else if (pDepth === 0 && kw === '{') {
          braceIdx = k;
          break;
        }
        k++;
      }
    }
    if (braceIdx < 0) continue;
    const closeMatch = skipBalanced(codeTokens, braceIdx, '{', '}');
    let j = braceIdx + 1;
    while (j < closeMatch) {
      // Optional `Enum::Variant(b)` or bare `Variant(b)`
      let enumHint = null;
      let varIdx = j;
      if (codeTokens[j]?.kind === 'ident' && codeTokens[j + 1]?.word === '::' && codeTokens[j + 2]?.kind === 'ident') {
        enumHint = codeTokens[j].word;
        varIdx = j + 2;
      }
      if (codeTokens[varIdx]?.kind === 'ident' && codeTokens[varIdx + 1]?.word === '(') {
        const variantName = codeTokens[varIdx].word;
        const closePat = skipBalanced(codeTokens, varIdx + 1, '(', ')');
        const arrowWord = codeTokens[closePat + 1]?.word;
        if (arrowWord === '->' || arrowWord === '=>') {
          let armEnd = closePat + 2;
          let depth = 0;
          while (armEnd < closeMatch) {
            const w = codeTokens[armEnd].word;
            if (w === '(' || w === '{' || w === '[') depth++;
            else if (w === ')' || w === '}' || w === ']') depth--;
            else if (depth === 0 && w === ',') break;
            armEnd++;
          }
          if (closePat === varIdx + 3 && codeTokens[varIdx + 2]?.kind === 'ident') {
            const bTok = codeTokens[varIdx + 2];
            let inferredType = 'Int';
            if (enumHint && enumsByName.has(enumHint)) {
              const v = enumsByName.get(enumHint).variantsByName.get(variantName);
              if (v?.payloadType) inferredType = v.payloadType;
            } else {
              for (const en of enumsByName.values()) {
                const v = en.variantsByName.get(variantName);
                if (v?.payloadType) {
                  inferredType = v.payloadType;
                  break;
                }
              }
            }
            bindings.push({
              kind: 'variable',
              name: bTok.word,
              type: inferredType,
              variantName: enumHint ? `${enumHint}::${variantName}` : variantName,
              token: bTok,
              scopeStartIdx: varIdx + 2,
              scopeEndIdx: armEnd - 1,
              range: tokenRange(bTok),
              selectionRange: tokenRange(bTok),
            });
          }
          j = armEnd + 1;
          continue;
        }
      }
      j++;
    }
  }
  return bindings;
}

/**
 * Find the enclosing function, impl method, weave, or job for a given position.
 */
function findEnclosingScope(analysis, position) {
  for (const fn of analysis.functions) {
    if (posInRange(position, fn.range)) return fn;
  }
  for (const imp of analysis.impls || []) {
    for (const md of imp.methods || []) {
      if (posInRange(position, md.range)) return md;
    }
  }
  for (const wv of analysis.weaves) {
    if (posInRange(position, wv.range)) return wv;
  }
  for (const job of analysis.jobs) {
    if (posInRange(position, job.range)) return job;
  }
  return null;
}

function posCompare(a, b) {
  if (a.line !== b.line) return a.line - b.line;
  return a.character - b.character;
}

function posInRange(pos, range) {
  return posCompare(pos, range.start) >= 0 && posCompare(pos, range.end) <= 0;
}

/**
 * Infer the Runelle type of a simple receiver expression ending right before a `.` token.
 * Handles identifiers (params/locals/match bindings/tether bindings), chained projections (`w.core`),
 * struct constructors (`Hero(...)`, `generate Hero(...)`), and function/method calls (`makeHero(...)`, `Alpha::make(5).`).
 */
function inferReceiverType(analysis, codeTokens, dotIdx, enclosingScope) {
  if (dotIdx <= 0) return null;
  const prev = codeTokens[dotIdx - 1];
  if (!prev) return null;

  // Chained field access: expr.field.
  if (prev.kind === 'ident' && codeTokens[dotIdx - 2]?.word === '.') {
    const parentType = inferReceiverType(analysis, codeTokens, dotIdx - 2, enclosingScope);
    if (!parentType) return null;
    const st = analysis.structsByName.get(stripGenericArgs(parentType));
    return st?.fieldsByName.get(prev.word)?.type || null;
  }

  // Call or constructor ending with ')'
  if (prev.word === ')') {
    let depth = 0;
    let openIdx = dotIdx - 1;
    while (openIdx >= 0) {
      if (codeTokens[openIdx].word === ')') depth++;
      else if (codeTokens[openIdx].word === '(') {
        depth--;
        if (depth === 0) break;
      }
      openIdx--;
    }
    if (openIdx <= 0) return null;
    let nameIdx = openIdx - 1;
    let genericArg = null;
    if (codeTokens[nameIdx]?.word === '>') {
      let ad = 0;
      let aOpen = nameIdx;
      while (aOpen >= 0) {
        if (codeTokens[aOpen].word === '>') ad++;
        else if (codeTokens[aOpen].word === '<') {
          ad--;
          if (ad === 0) break;
        }
        aOpen--;
      }
      if (aOpen >= 0 && codeTokens[aOpen + 1]?.kind === 'ident') {
        genericArg = codeTokens[aOpen + 1].word;
      }
      nameIdx = aOpen - 1;
    }
    const callee = codeTokens[nameIdx];
    if (!callee || callee.kind !== 'ident') return null;

    // Associated method call: `Alpha::make(...)`
    if (codeTokens[nameIdx - 1]?.word === '::' && codeTokens[nameIdx - 2]?.kind === 'ident') {
      const qual = codeTokens[nameIdx - 2].word;
      for (const imp of analysis.impls || []) {
        if (imp.targetType === qual && imp.methodsByName?.has(callee.word)) {
          return imp.methodsByName.get(callee.word).returnType || null;
        }
      }
      const svc = analysis.servicesByName?.get(qual);
      if (svc?.methodsByName?.has(callee.word)) {
        return svc.methodsByName.get(callee.word).returnType || null;
      }
      return null;
    }

    // Method call like items.push(...) or a.scale(...)
    if (codeTokens[nameIdx - 1]?.word === '.') {
      const parentType = inferReceiverType(analysis, codeTokens, nameIdx - 1, enclosingScope);
      const baseType = stripGenericArgs(parentType);
      const col = analysis.collectionsByName.get(baseType);
      if (col) {
        if (callee.word === 'push' || callee.word === 'filter') return col.name;
        if (callee.word === 'at') return col.elementType;
        if (callee.word === 'size') return 'Int';
        if (callee.word === 'any' || callee.word === 'all') return 'Bool';
      }
      if (baseType) {
        for (const imp of analysis.impls || []) {
          if (imp.targetType === baseType && imp.methodsByName?.has(callee.word)) {
            return imp.methodsByName.get(callee.word).returnType || null;
          }
        }
      }
      return null;
    }

    // repeat(count, seed, step) -> type of seed or return type of step
    if (callee.word === 'repeat') {
      const cbTok = codeTokens[dotIdx - 2];
      if (cbTok?.kind === 'ident') {
        const cbFn = analysis.functionsByName.get(cbTok.word);
        if (cbFn?.returnType) return cbFn.returnType;
      }
      return null;
    }

    if (analysis.structsByName.has(callee.word)) return callee.word;
    if (analysis.collectionsByName.has(callee.word)) return callee.word;
    const fn = analysis.functionsByName.get(callee.word);
    if (fn) {
      if (fn.genericParam && fn.returnType === fn.genericParam && genericArg) return genericArg;
      return fn.returnType || null;
    }
    return null;
  }

  // Plain identifier receiver
  if (prev.kind === 'ident') {
    const name = prev.word;
    if (analysis.enumsByName.has(name)) return `enum:${name}`;
    if (analysis.traitsByName.has(name)) return `trait:${name}`;
    if (analysis.servicesByName?.has(name)) return `service:${name}`;

    if (enclosingScope) {
      if (enclosingScope.tetherBindings) {
        for (const tb of enclosingScope.tetherBindings) {
          if (tb.name === name && prev.codeIndex >= tb.scopeStartIdx && prev.codeIndex <= tb.scopeEndIdx) {
            return tb.type;
          }
        }
      }
      if (enclosingScope.matchBindings) {
        for (const mb of enclosingScope.matchBindings) {
          if (mb.name === name && prev.codeIndex >= mb.scopeStartIdx && prev.codeIndex <= mb.scopeEndIdx) {
            return mb.type;
          }
        }
      }
      const param = enclosingScope.paramsByName?.get(name);
      if (param) return param.type;
      const binding = enclosingScope.bindingsByName?.get(name);
      if (binding) return binding.type;
    }
    const constant = analysis.constantsByName.get(name);
    if (constant) return constant.type;
    return null;
  }

  return null;
}

module.exports = {
  IDENT_RE,
  BUILTIN_OPS,
  BUILTIN_TYPES,
  STAGE6_TYPES,
  STAGE6_KEYWORDS,
  STAGE6_INTRINSICS,
  BYTE_BUILTINS,
  COLLECTION_METHODS,
  STAGE4_KEYWORDS,
  STANDARD_KEYWORDS,
  SPELL_KEYWORDS,
  ALL_RESERVED_FOR_RENAME,
  makeRange,
  tokenRange,
  spanRange,
  positionAt,
  offsetAt,
  scanDocument,
  findTokenAtPosition,
  findCodeTokenAtPosition,
  skipBalanced,
  stripGenericArgs,
  analyzeDocument,
  findEnclosingScope,
  posCompare,
  posInRange,
  inferReceiverType,
};
