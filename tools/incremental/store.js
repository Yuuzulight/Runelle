'use strict';

// Definition-Addressed Incremental Content Store (.runelle/store/)
// Supports Standard & Spell syntax across Mode A, Mode B, and Stage-4 Runelle.
// Zero external dependencies.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const STORE_SCHEMA_VERSION = 1;

const IGNORED_DIRS = new Set([
  '.git',
  '.runelle',
  'node_modules',
  'target',
  '.cache',
]);

const BUILTIN_TYPES = new Set([
  'Int', 'Bool', 'Bytes', 'String', 'Self', 'Void', 'Fn',
  'Host', 'Result', 'Owned', 'PrivateText', 'Fault', 'Completion',
  'Snapshot', 'Text', 'Compare',
]);

const KEYWORDS = new Set([
  // Standard keywords
  'program', 'module', 'fn', 'struct', 'enum', 'collection', 'const', 'let',
  'mut', 'set', 'import', 'export', 'extern', 'trait', 'impl', 'for',
  'requires', 'ensures', 'result', 'if', 'else', 'while', 'break', 'continue',
  'match', 'return', 'repeat', 'true', 'false', 'input', 'strings',
  'job', 'limit', 'await', 'move', 'drop', 'parallel', 'Ok', 'Err',
  // Spell dialect keywords
  'system', 'domain', 'art', 'form', 'aspect', 'element', 'rune', 'bind',
  'access', 'grant', 'geis', 'generate', 'invoke', 'wards', 'ward',
  'weaves', 'weave', 'authority', 'release',
  // Wildcard
  '_',
]);

// Limit clause labels used only inside Mode A `job` blocks (valid user identifiers elsewhere, e.g. `math::max`)
const JOB_ONLY_KEYWORDS = new Set([
  'elapsed', 'live', 'calls', 'tokens', 'max',
]);

// Core reserved scalar ops that cannot be shadowed by user functions in Mode B
const BUILTIN_OPS = new Set([
  'add', 'sub', 'mul', 'div', 'eq', 'lt', 'not',
]);

// Builtins that may also appear as user-defined functions (e.g. `math::rem`, `signed::at`):
// resolve against workspace definitions FIRST, and fall back to builtin only if undefined.
const SOFT_BUILTIN_OPS = new Set([
  'rem', 'mod', 'band', 'bor', 'bxor', 'shl', 'shr',
  'input', 'length', 'byte',
  'read', 'write', 'get', 'put', 'abort',
]);

const DECL_START_KEYWORDS = new Set([
  'fn', 'art', 'struct', 'form', 'enum', 'aspect', 'element',
  'const', 'rune', 'extern', 'collection', 'trait', 'impl',
  'export', 'grant', 'weave', 'job',
]);

const TOP_LEVEL_BOUNDARY_KEYWORDS = new Set([
  'program', 'system', 'module', 'domain', 'import', 'access',
  'export', 'grant', 'extern', 'fn', 'art', 'struct', 'form',
  'enum', 'aspect', 'element', 'const', 'rune', 'collection',
  'trait', 'impl', 'weave', 'job', 'return',
]);

const STAGE4_ONLY_KEYWORDS = new Set([
  'extern', 'aspect', 'while', 'break', 'continue', 'mut', 'set',
]);

const STAGE4_INFIX_OPS = new Set([
  '+', '*', '/', '%', '==', '!=', '<=', '>=', '&&', '||',
  '<<', '>>', '|', '^', '~', '!', '=>', '::',
]);

const TWO_CHAR_OPS = new Set([
  '->', '=>', '::', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>',
]);

const CONST_EXPR_CONTINUATORS = new Set([
  '+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>',
  '==', '!=', '<', '<=', '>', '>=', '&&', '||', '.', '::', '(',
]);

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function isIdentStart(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function isIdentCont(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95;
}

function isDigit(ch) {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function isHexDigit(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

/**
 * Unified lexer for Runelle (Standard + Spell, Mode A + Mode B + Stage-4).
 * Strips comments (`//` and `/* ... *\/`) and whitespace from code tokens so
 * comment-only and whitespace-only edits yield identical token streams.
 */
function lexRunelle(source) {
  const src = typeof source === 'string' ? source : '';
  const tokens = [];
  const comments = [];
  const errors = [];

  let i = 0;
  let line = 1;
  let lineStart = 0;

  while (i < src.length) {
    const ch = src[i];

    // Whitespace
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
    const startLine = line;
    const startCol = i - lineStart + 1;

    // Line comment: // ...
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      comments.push({
        kind: 'line_comment',
        text: src.slice(startOffset, i),
        line: startLine,
        col: startCol,
      });
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i < src.length) {
        if (src[i] === '\n') {
          i++;
          line++;
          lineStart = i;
          continue;
        }
        if (src[i] === '*' && src[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        errors.push({
          code: 'UnterminatedComment',
          line: startLine,
          col: startCol,
          message: 'Unterminated block comment',
        });
      } else {
        comments.push({
          kind: 'block_comment',
          text: src.slice(startOffset, i),
          line: startLine,
          col: startCol,
        });
      }
      continue;
    }

    // String literal: "..." (supports escapes and ${ident} interpolations)
    if (ch === '"') {
      i++;
      const interpolations = [];
      let closed = false;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') {
        if (src[i] === '\\') {
          if (i + 1 >= src.length) break;
          i += 2;
          continue;
        }
        if (src[i] === '$' && src[i + 1] === '{') {
          const idStart = i + 2;
          let idEnd = idStart;
          while (idEnd < src.length && src[idEnd] !== '}' && src[idEnd] !== '"' && src[idEnd] !== '\n') {
            idEnd++;
          }
          if (idEnd < src.length && src[idEnd] === '}') {
            const name = src.slice(idStart, idEnd);
            if (/^[A-Za-z_]\w*$/.test(name)) {
              interpolations.push(name);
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
      if (!closed) {
        errors.push({
          code: 'StringEnd',
          line: startLine,
          col: startCol,
          message: 'Unterminated string literal',
        });
      }
      tokens.push({
        kind: 'string',
        word: src.slice(startOffset, i),
        interpolations,
        line: startLine,
        col: startCol,
        offset: startOffset,
        endOffset: i,
      });
      continue;
    }

    // Character literal: 'a', '\n', '\x41'
    if (ch === '\'') {
      i++;
      let closed = false;
      if (i < src.length && src[i] !== '\n' && src[i] !== '\r') {
        if (src[i] === '\\') {
          i += 2;
        } else {
          i += 1;
        }
        if (i < src.length && src[i] === '\'') {
          i++;
          closed = true;
        }
      }
      if (!closed) {
        errors.push({
          code: 'CharLiteral',
          line: startLine,
          col: startCol,
          message: 'Unterminated or invalid character literal',
        });
      }
      tokens.push({
        kind: 'char',
        word: src.slice(startOffset, i),
        line: startLine,
        col: startCol,
        offset: startOffset,
        endOffset: i,
      });
      continue;
    }

    // Number literal: hex 0x... or decimal / unit literal (64B, 2s, 100ms)
    if (isDigit(ch)) {
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        i += 2;
        const hexStart = i;
        while (i < src.length && isHexDigit(src[i])) i++;
        if (i === hexStart) {
          errors.push({
            code: 'NumberLiteral',
            line: startLine,
            col: startCol,
            message: 'Invalid hexadecimal literal',
          });
        }
      } else {
        i++;
        while (i < src.length && isDigit(src[i])) i++;
        while (i < src.length && ((src[i] >= 'A' && src[i] <= 'Z') || (src[i] >= 'a' && src[i] <= 'z'))) i++;
      }
      tokens.push({
        kind: 'number',
        word: src.slice(startOffset, i),
        line: startLine,
        col: startCol,
        offset: startOffset,
        endOffset: i,
      });
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      i++;
      while (i < src.length && isIdentCont(src[i])) i++;
      tokens.push({
        kind: 'ident',
        word: src.slice(startOffset, i),
        line: startLine,
        col: startCol,
        offset: startOffset,
        endOffset: i,
      });
      continue;
    }

    // Two-character operators
    if (i + 1 < src.length) {
      const pair = src.slice(i, i + 2);
      if (TWO_CHAR_OPS.has(pair)) {
        i += 2;
        tokens.push({
          kind: 'op',
          word: pair,
          line: startLine,
          col: startCol,
          offset: startOffset,
          endOffset: i,
        });
        continue;
      }
    }

    // Single-character punctuation / operators
    const code = ch.charCodeAt(0);
    if (code > 32 && code < 127) {
      i++;
      const isOp = '=+-*/%&|^!~<>?'.includes(ch);
      tokens.push({
        kind: isOp ? 'op' : 'punct',
        word: ch,
        line: startLine,
        col: startCol,
        offset: startOffset,
        endOffset: i,
      });
      continue;
    }

    // Unexpected non-ASCII or control character
    i++;
    errors.push({
      code: 'UnexpectedChar',
      line: startLine,
      col: startCol,
      message: `Unexpected character code ${code}`,
    });
  }

  return { tokens, comments, errors };
}

function skipBalanced(tokens, idx, openWord, closeWord) {
  if (tokens[idx]?.word !== openWord) return -1;
  let depth = 0;
  for (let i = idx; i < tokens.length; i++) {
    const w = tokens[i].word;
    if (w === openWord) depth++;
    else if (w === closeWord) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function detectFileMode(tokens, unitKind) {
  if (unitKind === 'job') return 'job';

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const w = t.word;
    if (t.kind === 'char') return 'stage4';
    if (t.kind === 'number' && (w.startsWith('0x') || w.startsWith('0X'))) return 'stage4';
    if (t.kind === 'ident' && STAGE4_ONLY_KEYWORDS.has(w)) return 'stage4';
    if (t.kind === 'op' && STAGE4_INFIX_OPS.has(w)) return 'stage4';
    if (t.kind === 'ident' && (w === 'let' || w === 'bind') && unitKind !== 'job') {
      return 'stage4';
    }
    if (t.kind === 'ident' && (w === 'struct' || w === 'form' || w === 'enum' || w === 'aspect')) {
      if (tokens[i + 1]?.kind === 'ident' && (tokens[i + 2]?.word === '{' || tokens[i + 2]?.word === '<')) {
        return 'stage4';
      }
    }
    if (t.kind === 'ident' && w === 'grant') {
      const next = tokens[i + 1]?.word;
      if (next && DECL_START_KEYWORDS.has(next)) return 'stage4';
    }
  }

  // Also check if any fn/art body is multi-statement or starts with something other than `return`
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i].word;
    if ((w === 'fn' || w === 'art') && tokens[i + 1]?.kind === 'ident') {
      let j = i + 2;
      if (tokens[j]?.word === '<') {
        const close = skipBalanced(tokens, j, '<', '>');
        if (close > j) j = close + 1;
      }
      if (tokens[j]?.word === '(') {
        const close = skipBalanced(tokens, j, '(', ')');
        if (close > j) {
          j = close + 1;
          while (j < tokens.length && tokens[j].word !== '{' && !TOP_LEVEL_BOUNDARY_KEYWORDS.has(tokens[j].word)) {
            j++;
          }
          if (tokens[j]?.word === '{') {
            const firstInBody = tokens[j + 1]?.word;
            if (firstInBody && firstInBody !== 'return') {
              return 'stage4';
            }
          }
        }
      }
    }
  }

  return 'mode_b';
}

function normalizeDefTokens(tokens) {
  const out = new Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    out[i] = tokens[i].kind + ':' + tokens[i].word;
  }
  return out;
}

function hashBody(defMeta, normalizedTokens) {
  const payload = [
    'body:v1',
    defMeta.moduleName || '',
    defMeta.kind,
    defMeta.name,
    defMeta.dialect,
    defMeta.mode,
    defMeta.headerFlags || '',
    defMeta.exported ? '1' : '0',
    normalizedTokens.join('\x1f'),
  ].join('|');
  return sha256Hex(payload);
}

function isTestFilePath(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (/(?:^|\/)tests\//.test(norm)) return true;
  const base = path.posix.basename(norm);
  return /^test_.*\.runelle$/i.test(base) ||
    /_test\.runelle$/i.test(base) ||
    /\.test\.runelle$/i.test(base);
}

function isTestFunctionName(name) {
  return name === 'test' || /^test_/.test(name) || /^test[A-Z]/.test(name);
}

/**
 * Extract all potential symbol/type/const/variant references from a definition's token slice.
 * Tracks local parameters, `let`/`bind` variables, and `match` arm pattern bindings so
 * shadowed locals do not create spurious edges while guaranteeing zero missed semantic refs.
 */
function extractDefRawRefs(defTokens, defKind, ownName, paramNames, typeParamNames, dialect) {
  const locals = new Set();
  for (const p of paramNames) locals.add(p);
  for (const tp of typeParamNames) locals.add(tp);

  const unqualified = new Set();
  const qualified = []; // { mod, sym }
  const qualifiedSeen = new Set();

  function addQual(mod, sym) {
    const k = mod + '::' + sym;
    if (!qualifiedSeen.has(k)) {
      qualifiedSeen.add(k);
      qualified.push({ mod, sym });
    }
  }

  function addUnqual(name) {
    if (!name || locals.has(name) || KEYWORDS.has(name) || BUILTIN_TYPES.has(name) || BUILTIN_OPS.has(name)) {
      return;
    }
    if (defKind === 'job' && JOB_ONLY_KEYWORDS.has(name)) {
      return;
    }
    unqualified.add(name);
  }

  // First pass: collect `let`/`bind` local variable names & match pattern bindings inside fn/job bodies
  if (defKind === 'fn' || defKind === 'entry' || defKind === 'job') {
    for (let i = 0; i < defTokens.length; i++) {
      const w = defTokens[i].word;
      if (w === 'let' || w === 'bind') {
        let j = i + 1;
        if (defTokens[j]?.word === 'mut') j++;
        if (defTokens[j]?.kind === 'ident') {
          locals.add(defTokens[j].word);
        }
      }
      // Match arm payload bindings: Stage-4 `Variant(a, b) =>` or Mode B `Variant(a) ->`
      if (defTokens[i].kind === 'ident' && defTokens[i + 1]?.word === '(') {
        const close = skipBalanced(defTokens, i + 1, '(', ')');
        if (close > i + 1) {
          const after = defTokens[close + 1]?.word;
          if (after === '=>' || ((after === '->' || after === '{') && isInsideMatchHead(defTokens, i))) {
            for (let k = i + 2; k < close; k++) {
              if (defTokens[k].kind === 'ident' && defTokens[k].word !== '_' && defTokens[k + 1]?.word !== ':') {
                locals.add(defTokens[k].word);
              }
            }
          }
        }
      }
    }
  }

  // Determine where to start scanning references depending on definition kind
  let scanStart = 0;
  if (defKind === 'fn' || defKind === 'extern_fn' || defKind === 'weave' || defKind === 'job') {
    // Skip `[export|grant] [extern] (fn|art|weave|job) <ownName>`
    while (scanStart < defTokens.length && defTokens[scanStart].word !== ownName) scanStart++;
    if (scanStart < defTokens.length) scanStart++;
  } else if (defKind === 'const') {
    while (scanStart < defTokens.length && defTokens[scanStart].word !== ownName) scanStart++;
    if (scanStart < defTokens.length) scanStart++;
  } else if (defKind === 'struct' || defKind === 'enum') {
    while (scanStart < defTokens.length && defTokens[scanStart].word !== ownName) scanStart++;
    if (scanStart < defTokens.length) scanStart++;
  } else if (defKind === 'collection') {
    while (scanStart < defTokens.length && defTokens[scanStart].word !== ownName) scanStart++;
    if (scanStart < defTokens.length) scanStart++;
  } else if (defKind === 'trait') {
    // Trait methods only reference types in their signatures, never external fns
    return { unqualified: [], qualified: [] };
  }

  // For struct/enum declarations, ONLY types (tokens after `:`) are external refs!
  if (defKind === 'struct' || defKind === 'enum') {
    for (let i = scanStart; i < defTokens.length; i++) {
      if (defTokens[i].word === ':' && defTokens[i + 1]?.kind === 'ident') {
        addUnqual(defTokens[i + 1].word);
      }
    }
    return {
      unqualified: [...unqualified].sort(),
      qualified: qualified.sort((a, b) => (a.mod + '::' + a.sym).localeCompare(b.mod + '::' + b.sym)),
    };
  }

  // For impl / grant: `impl Trait for Concrete = fnName;`
  if (defKind === 'impl') {
    for (let i = 1; i < defTokens.length; i++) {
      if (defTokens[i].kind === 'ident') addUnqual(defTokens[i].word);
    }
    return {
      unqualified: [...unqualified].sort(),
      qualified: [],
    };
  }

  // For fn / extern_fn / const / entry / collection / weave / job
  let inParams = false;
  let paramsEnd = -1;
  if (defKind === 'fn' || defKind === 'extern_fn' || defKind === 'weave' || defKind === 'job') {
    let pStart = scanStart;
    if (defTokens[pStart]?.word === '<') {
      const gt = skipBalanced(defTokens, pStart, '<', '>');
      if (gt > pStart) {
        // Extract trait bounds like `<T: Eq>`
        for (let k = pStart + 1; k < gt; k++) {
          if (defTokens[k].word === ':' && defTokens[k + 1]?.kind === 'ident') {
            addUnqual(defTokens[k + 1].word);
          }
        }
        pStart = gt + 1;
      }
    }
    if (defTokens[pStart]?.word === '(') {
      paramsEnd = skipBalanced(defTokens, pStart, '(', ')');
      inParams = paramsEnd > pStart;
    }
  }

  for (let i = scanStart; i < defTokens.length; i++) {
    const tok = defTokens[i];

    // String template interpolations `${ident}`
    if (tok.kind === 'string' && Array.isArray(tok.interpolations)) {
      for (const name of tok.interpolations) {
        addUnqual(name);
      }
      continue;
    }

    if (tok.kind !== 'ident') continue;
    const w = tok.word;

    // Inside parameter list: only type names after `:` are refs, skip param names
    if (inParams && i <= paramsEnd) {
      if (defTokens[i - 1]?.word === ':') {
        addUnqual(w);
      }
      continue;
    }

    // Skip local binding target name in `let [mut] x =` or `bind [mut] x =`
    const prev = defTokens[i - 1]?.word;
    const prev2 = defTokens[i - 2]?.word;
    if (prev === 'let' || prev === 'bind' || (prev === 'mut' && (prev2 === 'let' || prev2 === 'bind'))) {
      continue;
    }

    // Skip named struct-field label `field:` when followed by `:` inside `{ field: expr }`
    if (defTokens[i + 1]?.word === ':' && (prev === '{' || prev === ',')) {
      continue;
    }

    // Skip rhs of any dot access (including chained `foo().items.filter(...)`)
    if (prev === '.') {
      continue;
    }

    // Qualified access: `mod::sym`, `Enum::Variant`, or generic `Enum<T, E>::Variant`
    if (defTokens[i + 1]?.word === '::' && defTokens[i + 2]?.kind === 'ident') {
      addQual(w, defTokens[i + 2].word);
      addUnqual(w);
      i += 2;
      continue;
    }
    if (defTokens[i + 1]?.word === '<') {
      const gt = skipBalanced(defTokens, i + 1, '<', '>');
      if (gt > i + 1 && defTokens[gt + 1]?.word === '::' && defTokens[gt + 2]?.kind === 'ident') {
        addQual(w, defTokens[gt + 2].word);
        addUnqual(w);
        i = gt + 2;
        continue;
      }
    }

    // Dot access: `lhs.rhs`
    if (defTokens[i + 1]?.word === '.' && defTokens[i + 2]?.kind === 'ident') {
      const rhs = defTokens[i + 2].word;
      // Could be `mod.fn`, `Enum.Variant`, or `structVar.field`
      if (!locals.has(w) && !KEYWORDS.has(w) && !BUILTIN_OPS.has(w) && !BUILTIN_TYPES.has(w)) {
        addQual(w, rhs);
        addUnqual(w);
      }
      // If `lhs` IS a local variable or builtin host type, `rhs` is a field/method -> skip `rhs`
      i += 2;
      continue;
    }

    // In `system`/`domain` spell dialect, `invoke` and `geis` can also be ordinary user identifiers
    if ((w === 'invoke' || w === 'geis') && defTokens[i + 1]?.word === '(') {
      if (!locals.has(w)) unqualified.add(w);
      continue;
    }

    addUnqual(w);
  }

  return {
    unqualified: [...unqualified].sort(),
    qualified: qualified.sort((a, b) => (a.mod + '::' + a.sym).localeCompare(b.mod + '::' + b.sym)),
  };
}

function isInsideMatchHead(tokens, idx) {
  // Heuristic: look back up to 4 tokens for `{` or `,` after `match`
  for (let k = idx - 1; k >= Math.max(0, idx - 64); k--) {
    if (tokens[k].word === 'match') return true;
    if (tokens[k].word === ';') return false;
  }
  return false;
}

function parseGenericTypeParams(tokens, startIdx) {
  if (tokens[startIdx]?.word !== '<') {
    return { nextIdx: startIdx, typeParams: [], error: null };
  }
  const gt = skipBalanced(tokens, startIdx, '<', '>');
  if (gt < 0) {
    return { nextIdx: -1, typeParams: [], error: 'Unclosed generic parameter list' };
  }
  const typeParams = [];
  let k = startIdx + 1;
  while (k < gt) {
    if (tokens[k].kind === 'ident') {
      typeParams.push(tokens[k].word);
      k++;
      // Skip optional trait bound `: Trait`
      if (tokens[k]?.word === ':') {
        k++;
        while (k < gt && tokens[k].word !== ',') k++;
      }
      if (tokens[k]?.word === ',') k++;
    } else {
      k++;
    }
  }
  return { nextIdx: gt + 1, typeParams, error: null };
}

function parseParamList(tokens, openParenIdx) {
  const closeIdx = skipBalanced(tokens, openParenIdx, '(', ')');
  if (closeIdx < 0) return { closeIdx: -1, params: [], error: 'Unclosed parameter list' };
  const params = [];
  let i = openParenIdx + 1;
  while (i < closeIdx) {
    if (tokens[i].kind !== 'ident') {
      return { closeIdx, params, error: `Expected parameter name, got '${tokens[i].word}'` };
    }
    const name = tokens[i].word;
    i++;
    let type = 'Int';
    if (tokens[i]?.word === ':') {
      i++;
      const tParts = [];
      let angleDepth = 0;
      let parenDepth = 0;
      while (i < closeIdx) {
        const w = tokens[i].word;
        if (w === ',' && angleDepth === 0 && parenDepth === 0) break;
        if (w === '<') angleDepth++;
        else if (w === '>' && angleDepth > 0) angleDepth--;
        else if (w === '(') parenDepth++;
        else if (w === ')' && parenDepth > 0) parenDepth--;
        tParts.push(w);
        i++;
      }
      type = tParts.join('') || 'Int';
    }
    params.push({ name, type });
    if (tokens[i]?.word === ',') i++;
  }
  return { closeIdx, params, error: null };
}

function parseTypeExprEnd(tokens, startIdx) {
  let i = startIdx;
  if (!tokens[i] || tokens[i].kind !== 'ident') return startIdx;
  i++;
  while (i < tokens.length) {
    if (tokens[i].word === '.' && tokens[i + 1]?.kind === 'ident') {
      i += 2;
    } else if (tokens[i].word === '<') {
      const close = skipBalanced(tokens, i, '<', '>');
      if (close < 0) return tokens.length;
      i = close + 1;
    } else if (tokens[i].word === '(') {
      const close = skipBalanced(tokens, i, '(', ')');
      if (close < 0) return tokens.length;
      i = close + 1;
      if (tokens[i]?.word === '->') {
        i = parseTypeExprEnd(tokens, i + 1);
      }
    } else {
      break;
    }
  }
  return i;
}

/**
 * Parse a single `.runelle` file into its header, imports, parse errors, and
 * canonical per-definition units.
 */
function parseFileDefinitions(relPath, source) {
  const normRel = relPath.replace(/\\/g, '/');
  const { tokens, errors: lexErrors } = lexRunelle(source);
  const parseErrors = [...lexErrors];
  const imports = [];
  const definitions = [];
  const seenNamesInModule = new Map(); // moduleKey -> Set<name>

  let unitKind = 'anonymous';
  let moduleName = null;
  let dialect = 'standard';
  let hasInput = false;
  let hasStrings = false;
  let hasWards = false;
  let hasWeaves = false;
  let i = 0;

  if (tokens.length > 0) {
    const first = tokens[0].word;
    if (first === 'program' || first === 'system') {
      unitKind = first;
      dialect = first === 'system' ? 'spell' : 'standard';
      i = 1;
      if (dialect === 'spell' && (tokens[i]?.word === 'wards' || tokens[i]?.word === 'weaves')) {
        if (tokens[i].word === 'wards') hasWards = true;
        else hasWeaves = true;
        i++;
      }
      if (tokens[i]?.word === 'input' && tokens[i + 1]?.word === 'Bytes') {
        hasInput = true;
        i += 2;
      }
      if (tokens[i]?.word === 'strings') {
        hasStrings = true;
        i++;
      }
      if (tokens[i]?.word === ';') i++;
    } else if (first === 'module' || first === 'domain') {
      unitKind = first;
      dialect = first === 'domain' ? 'spell' : 'standard';
      if (tokens[1]?.kind === 'ident') {
        moduleName = tokens[1].word;
        i = 2;
      } else {
        parseErrors.push({
          code: 'ModuleHeader',
          line: tokens[1]?.line ?? 1,
          col: tokens[1]?.col ?? 1,
          message: `Expected module name after '${first}'`,
        });
        i = 1;
      }
      if (tokens[i]?.word === 'strings') {
        hasStrings = true;
        i++;
      }
      if (tokens[i]?.word === ';') i++;
    } else if (tokens.some(t => t.word === 'job')) {
      unitKind = 'job';
      dialect = tokens.some(t => t.word === 'art' || t.word === 'bind' || t.word === 'release' || t.word === 'authority')
        ? 'spell'
        : 'standard';
      i = 0;
    }
  }

  const mode = detectFileMode(tokens, unitKind);
  const headerFlags = [
    unitKind,
    hasInput ? 'input' : '',
    hasStrings ? 'strings' : '',
    hasWards ? 'wards' : '',
    hasWeaves ? 'weaves' : '',
  ].filter(Boolean).join('+');

  let activeModule = moduleName; // updated if a concatenated Stage-4 file switches module/domain
  const isTestFile = isTestFilePath(normRel);

  function defNamespace() {
    return activeModule || normRel;
  }

  function registerDef(def) {
    const ns = defNamespace();
    let seen = seenNamesInModule.get(ns);
    if (!seen) {
      seen = new Set();
      seenNamesInModule.set(ns, seen);
    }
    if (seen.has(def.name)) {
      parseErrors.push({
        code: 'Duplicate',
        line: def.line,
        col: 1,
        message: `Duplicate definition '${def.name}' in '${ns}'`,
      });
      // Still keep a distinct synthetic key so the error surfaces cleanly
      def.id = `${ns}::${def.name}#dup${definitions.length}`;
    } else {
      seen.add(def.name);
      def.id = `${ns}::${def.name}`;
    }
    definitions.push(def);
  }

  let declOrder = 0;

  while (i < tokens.length) {
    const tok = tokens[i];
    const w = tok.word;

    if (w === ';') {
      i++;
      continue;
    }

    // Secondary module / domain / program / system header (Stage-4 concatenated sources)
    if (w === 'module' || w === 'domain') {
      if (tokens[i + 1]?.kind === 'ident') {
        activeModule = tokens[i + 1].word;
        if (w === 'domain') dialect = 'spell';
        i += 2;
        if (tokens[i]?.word === 'strings') i++;
        if (tokens[i]?.word === ';') i++;
        continue;
      }
      parseErrors.push({
        code: 'ModuleHeader',
        line: tok.line,
        col: tok.col,
        message: `Expected module name after '${w}'`,
      });
      i++;
      continue;
    }
    if (w === 'program' || w === 'system') {
      activeModule = null;
      if (w === 'system') dialect = 'spell';
      i++;
      if (tokens[i]?.word === ';') i++;
      continue;
    }

    // Import / access
    if (w === 'import' || w === 'access') {
      const startLine = tok.line;
      if (tokens[i + 1]?.kind !== 'ident') {
        parseErrors.push({
          code: 'Syntax',
          line: startLine,
          col: tok.col,
          message: `Expected module name after '${w}'`,
        });
        i++;
        continue;
      }
      const modName = tokens[i + 1].word;
      let symName = null;
      let j = i + 2;
      if (tokens[j]?.word === '.' || tokens[j]?.word === '::') {
        if (tokens[j + 1]?.kind !== 'ident') {
          parseErrors.push({
            code: 'Syntax',
            line: tokens[j].line,
            col: tokens[j].col,
            message: `Expected symbol name after '${modName}${tokens[j].word}'`,
          });
          i = j + 1;
          continue;
        }
        symName = tokens[j + 1].word;
        j += 2;
      }
      if (tokens[j]?.word === ';') j++;
      imports.push({
        keyword: w,
        moduleName: modName,
        symbolName: symName,
        line: startLine,
      });
      i = j;
      continue;
    }

    // Check visibility modifier (`export` or Stage-4 `grant`)
    const declStart = i;
    let exported = false;
    while (tokens[i]?.word === 'export' ||
      (tokens[i]?.word === 'grant' && DECL_START_KEYWORDS.has(tokens[i + 1]?.word))) {
      exported = true;
      if (tokens[i].word === 'grant') dialect = 'spell';
      i++;
    }

    const kwTok = tokens[i];
    if (!kwTok) {
      parseErrors.push({
        code: 'Syntax',
        line: tok.line,
        col: tok.col,
        message: 'Dangling export/grant modifier at end of file',
      });
      break;
    }
    const kw = kwTok.word;

    // 1. extern fn / extern art
    if (kw === 'extern') {
      const fnKw = tokens[i + 1]?.word;
      if (fnKw !== 'fn' && fnKw !== 'art') {
        parseErrors.push({
          code: 'Syntax',
          line: kwTok.line,
          col: kwTok.col,
          message: `Expected 'fn' or 'art' after 'extern', got '${fnKw ?? 'EOF'}'`,
        });
        i++;
        continue;
      }
      const nameTok = tokens[i + 2];
      if (!nameTok || nameTok.kind !== 'ident') {
        parseErrors.push({
          code: 'Syntax',
          line: kwTok.line,
          col: kwTok.col,
          message: 'Expected extern function name',
        });
        i += 2;
        continue;
      }
      let j = i + 3;
      let params = [];
      if (tokens[j]?.word === '(') {
        const pr = parseParamList(tokens, j);
        if (pr.error || pr.closeIdx < 0) {
          parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: pr.error || 'Unclosed extern params' });
          i = pr.closeIdx >= 0 ? pr.closeIdx + 1 : tokens.length;
          continue;
        }
        params = pr.params;
        j = pr.closeIdx + 1;
      } else {
        parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: 'Expected ( in extern declaration' });
        i = j;
        continue;
      }
      let returnType = 'Int';
      if (tokens[j]?.word === '->') {
        const tEnd = parseTypeExprEnd(tokens, j + 1);
        returnType = tokens.slice(j + 1, tEnd).map(t => t.word).join('') || 'Int';
        j = tEnd;
      }
      if (tokens[j]?.word === ';') j++;

      const slice = tokens.slice(declStart, j);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'extern_fn', nameTok.word, params.map(p => p.name), [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'extern_fn',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'extern_fn',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[j - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[j - 1].endOffset,
        params,
        returnType,
        hasGeis: false,
        isTest: false,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = j;
      continue;
    }

    // 2. fn / art
    if (kw === 'fn' || kw === 'art') {
      if (kw === 'art') dialect = 'spell';
      const nameTok = tokens[i + 1];
      if (!nameTok || nameTok.kind !== 'ident') {
        parseErrors.push({
          code: 'Syntax',
          line: kwTok.line,
          col: kwTok.col,
          message: `Expected function name after '${kw}'`,
        });
        i++;
        continue;
      }
      const gp = parseGenericTypeParams(tokens, i + 2);
      if (gp.error) {
        parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: gp.error });
        break;
      }
      const typeParams = gp.typeParams;
      let j = gp.nextIdx;
      if (tokens[j]?.word !== '(') {
        parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: `Expected '(' after '${nameTok.word}'` });
        i = j;
        continue;
      }
      const pr = parseParamList(tokens, j);
      if (pr.error || pr.closeIdx < 0) {
        parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: pr.error || 'Unclosed function params' });
        if (pr.closeIdx < 0) break;
        i = pr.closeIdx + 1;
        continue;
      }
      j = pr.closeIdx + 1;
      let returnType = 'Int';
      if (tokens[j]?.word === '->') {
        const tEnd = parseTypeExprEnd(tokens, j + 1);
        returnType = tokens.slice(j + 1, tEnd).map(t => t.word).join('') || 'Int';
        j = tEnd;
      }
      // Header contract clauses (`requires` / `geis` / `ensures`) before `{`
      let hasGeis = false;
      while (j < tokens.length && tokens[j].word !== '{') {
        const cw = tokens[j].word;
        if (cw === 'geis' || cw === 'requires' || cw === 'ensures') {
          hasGeis = true;
          j++;
          continue;
        }
        if (TOP_LEVEL_BOUNDARY_KEYWORDS.has(cw) && cw !== 'return') {
          break;
        }
        if (cw === '(') {
          const close = skipBalanced(tokens, j, '(', ')');
          if (close < 0) break;
          j = close + 1;
          continue;
        }
        j++;
      }
      if (tokens[j]?.word !== '{') {
        parseErrors.push({
          code: 'Syntax',
          line: nameTok.line,
          col: nameTok.col,
          message: `Expected '{' for body of '${nameTok.word}'`,
        });
        i = j;
        continue;
      }
      const bodyEnd = skipBalanced(tokens, j, '{', '}');
      if (bodyEnd < 0) {
        parseErrors.push({
          code: 'Syntax',
          line: tokens[j].line,
          col: tokens[j].col,
          message: `Unclosed '{' in function '${nameTok.word}'`,
        });
        break;
      }
      const endIdx = bodyEnd + 1;
      const slice = tokens.slice(declStart, endIdx);
      if (!hasGeis) {
        for (let k = j + 1; k < bodyEnd; k++) {
          if (tokens[k].word === 'geis' || tokens[k].word === 'requires') {
            hasGeis = true;
            break;
          }
        }
      }
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'fn', nameTok.word, pr.params.map(p => p.name), typeParams, dialect);
      const isTest = pr.params.length === 0 && (
        isTestFunctionName(nameTok.word) ||
        (isTestFile && nameTok.word === 'main')
      );
      const meta = {
        moduleName: activeModule,
        kind: 'fn',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'fn',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: pr.params,
        typeParams,
        returnType,
        hasGeis,
        isTest,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 3. struct / form
    if (kw === 'struct' || kw === 'form') {
      if (kw === 'form') dialect = 'spell';
      const nameTok = tokens[i + 1];
      const gp = nameTok && nameTok.kind === 'ident'
        ? parseGenericTypeParams(tokens, i + 2)
        : { nextIdx: i + 2, typeParams: [], error: null };
      if (gp.error) {
        parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: gp.error });
        break;
      }
      const openIdx = gp.nextIdx;
      const openTok = tokens[openIdx];
      if (!nameTok || nameTok.kind !== 'ident' || (openTok?.word !== '(' && openTok?.word !== '{')) {
        parseErrors.push({
          code: 'Syntax',
          line: kwTok.line,
          col: kwTok.col,
          message: `Malformed '${kw}' declaration`,
        });
        i++;
        continue;
      }
      const closeWord = openTok.word === '(' ? ')' : '}';
      const closeIdx = skipBalanced(tokens, openIdx, openTok.word, closeWord);
      if (closeIdx < 0) {
        parseErrors.push({
          code: 'Syntax',
          line: openTok.line,
          col: openTok.col,
          message: `Unclosed '${kw} ${nameTok.word}'`,
        });
        break;
      }
      const fields = [];
      let f = openIdx + 1;
      while (f < closeIdx) {
        if (tokens[f].kind === 'ident') {
          const fname = tokens[f].word;
          let ftype = 'Int';
          f++;
          if (tokens[f]?.word === ':') {
            const tEnd = parseTypeExprEnd(tokens, f + 1);
            ftype = tokens.slice(f + 1, tEnd).map(t => t.word).join('') || 'Int';
            f = tEnd;
          }
          fields.push({ name: fname, type: ftype });
          if (tokens[f]?.word === ',' || tokens[f]?.word === ';') f++;
        } else {
          parseErrors.push({
            code: 'Syntax',
            line: tokens[f].line,
            col: tokens[f].col,
            message: `Unexpected token '${tokens[f].word}' in ${kw} ${nameTok.word}`,
          });
          f++;
        }
      }
      let endIdx = closeIdx + 1;
      if (tokens[endIdx]?.word === ';') endIdx++;
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'struct', nameTok.word, [], gp.typeParams, dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'struct',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'struct',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: [],
        typeParams: gp.typeParams,
        returnType: nameTok.word,
        hasGeis: false,
        isTest: false,
        variants: [],
        fields,
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 4. enum / aspect / element
    if (kw === 'enum' || kw === 'aspect' || kw === 'element') {
      if (kw === 'aspect' || kw === 'element') dialect = 'spell';
      const nameTok = tokens[i + 1];
      const gp = nameTok && nameTok.kind === 'ident'
        ? parseGenericTypeParams(tokens, i + 2)
        : { nextIdx: i + 2, typeParams: [], error: null };
      if (gp.error) {
        parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: gp.error });
        break;
      }
      const openIdx = gp.nextIdx;
      const openTok = tokens[openIdx];
      if (!nameTok || nameTok.kind !== 'ident' || (openTok?.word !== '(' && openTok?.word !== '{')) {
        parseErrors.push({
          code: 'Syntax',
          line: kwTok.line,
          col: kwTok.col,
          message: `Malformed '${kw}' declaration`,
        });
        i++;
        continue;
      }
      const closeWord = openTok.word === '(' ? ')' : '}';
      const closeIdx = skipBalanced(tokens, openIdx, openTok.word, closeWord);
      if (closeIdx < 0) {
        parseErrors.push({
          code: 'Syntax',
          line: openTok.line,
          col: openTok.col,
          message: `Unclosed '${kw} ${nameTok.word}'`,
        });
        break;
      }
      const variants = [];
      let v = openIdx + 1;
      while (v < closeIdx) {
        if (tokens[v].kind === 'ident') {
          const vname = tokens[v].word;
          v++;
          let payloadCount = 0;
          const payloadTypes = [];
          if (tokens[v]?.word === ':') {
            // Mode B variant payload: `Some: Int`
            const tEnd = parseTypeExprEnd(tokens, v + 1);
            payloadTypes.push(tokens.slice(v + 1, tEnd).map(t => t.word).join(''));
            payloadCount = 1;
            v = tEnd;
          } else if (tokens[v]?.word === '(') {
            // Stage-4 variant payload: `Some(x: Int, y: Int)` or `Some(Int)`
            const pEnd = skipBalanced(tokens, v, '(', ')');
            if (pEnd < 0 || pEnd > closeIdx) {
              parseErrors.push({ code: 'Syntax', line: tokens[v].line, col: tokens[v].col, message: `Unclosed variant payload in ${nameTok.word}.${vname}` });
              break;
            }
            let p = v + 1;
            while (p < pEnd) {
              if (tokens[p].kind === 'ident') {
                if (tokens[p + 1]?.word === ':') {
                  const tEnd = parseTypeExprEnd(tokens, p + 2);
                  payloadTypes.push(tokens.slice(p + 2, tEnd).map(t => t.word).join(''));
                  p = tEnd;
                } else {
                  payloadTypes.push(tokens[p].word);
                  p++;
                }
                payloadCount++;
                if (tokens[p]?.word === ',') p++;
              } else {
                p++;
              }
            }
            v = pEnd + 1;
          }
          variants.push({ name: vname, payloadCount, payloadTypes });
          if (tokens[v]?.word === ',' || tokens[v]?.word === ';') v++;
        } else {
          parseErrors.push({
            code: 'Syntax',
            line: tokens[v].line,
            col: tokens[v].col,
            message: `Unexpected token '${tokens[v].word}' in ${kw} ${nameTok.word}`,
          });
          v++;
        }
      }
      let endIdx = closeIdx + 1;
      if (tokens[endIdx]?.word === ';') endIdx++;
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'enum', nameTok.word, [], gp.typeParams, dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'enum',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'enum',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: [],
        returnType: nameTok.word,
        hasGeis: false,
        isTest: false,
        variants,
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 5. const / rune
    if (kw === 'const' || kw === 'rune') {
      if (kw === 'rune') dialect = 'spell';
      const nameTok = tokens[i + 1];
      if (!nameTok || nameTok.kind !== 'ident') {
        parseErrors.push({ code: 'Syntax', line: kwTok.line, col: kwTok.col, message: `Expected constant name after '${kw}'` });
        i++;
        continue;
      }
      let j = i + 2;
      let constType = 'Int';
      if (tokens[j]?.word === ':') {
        const tEnd = parseTypeExprEnd(tokens, j + 1);
        constType = tokens.slice(j + 1, tEnd).map(t => t.word).join('') || 'Int';
        j = tEnd;
      }
      if (tokens[j]?.word !== '=') {
        parseErrors.push({ code: 'Syntax', line: nameTok.line, col: nameTok.col, message: `Expected '=' in ${kw} ${nameTok.word}` });
        i = j;
        continue;
      }
      j++; // consume '='
      const exprStart = j;
      let depth = 0;
      while (j < tokens.length) {
        const tw = tokens[j].word;
        if (tw === '(' || tw === '{' || tw === '[') {
          depth++;
          j++;
          continue;
        }
        if (tw === ')' || tw === '}' || tw === ']') {
          if (depth === 0) break;
          depth--;
          j++;
          continue;
        }
        if (depth === 0) {
          if (tw === ';') {
            j++;
            break;
          }
          if (j > exprStart) {
            const prevW = tokens[j - 1].word;
            const prevContinues = CONST_EXPR_CONTINUATORS.has(prevW) || prevW === 'invoke' || prevW === '!' || prevW === '~';
            if (!prevContinues && TOP_LEVEL_BOUNDARY_KEYWORDS.has(tw)) {
              break;
            }
          }
        }
        j++;
      }
      const slice = tokens.slice(declStart, j);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'const', nameTok.word, [], [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'const',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'const',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[j - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[j - 1].endOffset,
        params: [],
        returnType: constType,
        hasGeis: false,
        isTest: false,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = j;
      continue;
    }

    // 6. collection (Mode B)
    if (kw === 'collection') {
      const nameTok = tokens[i + 1];
      if (!nameTok || nameTok.kind !== 'ident' || tokens[i + 2]?.word !== '(') {
        parseErrors.push({ code: 'Syntax', line: kwTok.line, col: kwTok.col, message: 'Malformed collection declaration' });
        i++;
        continue;
      }
      const closeIdx = skipBalanced(tokens, i + 2, '(', ')');
      if (closeIdx < 0) {
        parseErrors.push({ code: 'Syntax', line: kwTok.line, col: kwTok.col, message: `Unclosed collection ${nameTok.word}` });
        break;
      }
      const endIdx = closeIdx + 1;
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'collection', nameTok.word, [], [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'collection',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'collection',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: [],
        returnType: nameTok.word,
        hasGeis: false,
        isTest: false,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 7. trait (Mode B)
    if (kw === 'trait') {
      const nameTok = tokens[i + 1];
      if (!nameTok || nameTok.kind !== 'ident' || tokens[i + 2]?.word !== '{') {
        parseErrors.push({ code: 'Syntax', line: kwTok.line, col: kwTok.col, message: 'Malformed trait declaration' });
        i++;
        continue;
      }
      const closeIdx = skipBalanced(tokens, i + 2, '{', '}');
      if (closeIdx < 0) {
        parseErrors.push({ code: 'Syntax', line: kwTok.line, col: kwTok.col, message: `Unclosed trait ${nameTok.word}` });
        break;
      }
      const endIdx = closeIdx + 1;
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'trait', nameTok.word, [], [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'trait',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'trait',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: [],
        returnType: nameTok.word,
        hasGeis: false,
        isTest: false,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 8. impl / grant Trait for Type = fn; (Mode B)
    if (kw === 'impl' || kw === 'grant') {
      if (kw === 'grant') dialect = 'spell';
      const traitTok = tokens[i + 1];
      let j = i + 2;
      let concreteName = 'Unknown';
      if (tokens[j]?.word === 'for' && tokens[j + 1]?.kind === 'ident') {
        concreteName = tokens[j + 1].word;
        j += 2;
      }
      while (j < tokens.length && tokens[j].word !== ';') j++;
      const endIdx = j < tokens.length ? j + 1 : j;
      const defName = `impl_${traitTok?.word || 'unknown'}_for_${concreteName}`;
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'impl', defName, [], [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'impl',
        name: defName,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: defName,
        moduleName: activeModule,
        file: normRel,
        kind: 'impl',
        traitName: traitTok?.word || null,
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: [],
        returnType: 'Bool',
        hasGeis: false,
        isTest: false,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 9. weave (Mode B weaves: `weave name(x:Int)->Int = a -> b;`)
    if (kw === 'weave') {
      dialect = 'spell';
      const nameTok = tokens[i + 1];
      let j = i + 2;
      let params = [];
      if (tokens[j]?.word === '(') {
        const pr = parseParamList(tokens, j);
        if (pr.closeIdx >= 0) {
          params = pr.params;
          j = pr.closeIdx + 1;
        }
      }
      let endIdx = -1;
      while (j < tokens.length) {
        if (tokens[j].word === ';') {
          endIdx = j + 1;
          break;
        }
        if (tokens[j].word === '{') {
          const close = skipBalanced(tokens, j, '{', '}');
          endIdx = close >= 0 ? close + 1 : -1;
          break;
        }
        j++;
      }
      if (!nameTok || endIdx < 0) {
        parseErrors.push({ code: 'Syntax', line: kwTok.line, col: kwTok.col, message: 'Malformed weave declaration' });
        break;
      }
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'weave', nameTok.word, params.map(p => p.name), [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'weave',
        name: nameTok.word,
        dialect,
        mode,
        headerFlags,
        exported,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'weave',
        exported,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params,
        returnType: 'Int',
        hasGeis: false,
        isTest: false,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 10. job (Mode A)
    if (kw === 'job') {
      const nameTok = tokens[i + 1];
      let j = i + 2;
      const jobParams = [];
      if (tokens[j]?.word === '(') {
        const pClose = skipBalanced(tokens, j, '(', ')');
        if (pClose > j) {
          for (let k = j + 1; k < pClose; k++) {
            if (tokens[k].kind === 'ident' && tokens[k + 1]?.word === ':') {
              jobParams.push(tokens[k].word);
            }
          }
          j = pClose + 1;
        }
      }
      let bracesSeen = 0;
      let lastEnd = -1;
      while (j < tokens.length) {
        if (tokens[j].word === '{') {
          const close = skipBalanced(tokens, j, '{', '}');
          if (close < 0) {
            parseErrors.push({ code: 'Syntax', line: tokens[j].line, col: tokens[j].col, message: 'Unclosed job block' });
            lastEnd = -1;
            break;
          }
          bracesSeen++;
          lastEnd = close;
          j = close + 1;
          if (bracesSeen === 2) break; // limit { ... } { body }
        } else {
          j++;
        }
      }
      if (!nameTok || lastEnd < 0) {
        parseErrors.push({ code: 'Syntax', line: kwTok.line, col: kwTok.col, message: 'Malformed job declaration' });
        break;
      }
      const endIdx = lastEnd + 1;
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'job', nameTok.word, jobParams, [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'job',
        name: nameTok.word,
        dialect,
        mode: 'job',
        headerFlags,
        exported: false,
      };
      registerDef({
        name: nameTok.word,
        moduleName: activeModule,
        file: normRel,
        kind: 'job',
        exported: false,
        dialect,
        mode: 'job',
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: jobParams.map(n => ({ name: n, type: 'Grant' })),
        returnType: 'Result',
        hasGeis: false,
        isTest: false,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // 11. Top-level Mode B program/system entry `return <expr>`
    if (kw === 'return') {
      const endIdx = tokens.length;
      const slice = tokens.slice(declStart, endIdx);
      const norm = normalizeDefTokens(slice);
      const rawRefs = extractDefRawRefs(slice, 'entry', '__entry__', [], [], dialect);
      const meta = {
        moduleName: activeModule,
        kind: 'entry',
        name: '__entry__',
        dialect,
        mode,
        headerFlags,
        exported: false,
      };
      registerDef({
        name: '__entry__',
        moduleName: activeModule,
        file: normRel,
        kind: 'entry',
        exported: false,
        dialect,
        mode,
        headerFlags,
        order: declOrder++,
        line: tokens[declStart].line,
        endLine: tokens[endIdx - 1].line,
        startOffset: tokens[declStart].offset,
        endOffset: tokens[endIdx - 1].endOffset,
        params: [],
        returnType: 'Auto',
        hasGeis: false,
        isTest: isTestFile,
        variants: [],
        fields: [],
        bodyHash: hashBody(meta, norm),
        rawRefs,
      });
      i = endIdx;
      continue;
    }

    // Unrecognized top-level token -> record syntax error and advance cleanly
    parseErrors.push({
      code: 'Syntax',
      line: kwTok.line,
      col: kwTok.col,
      message: `Unexpected top-level token '${kw}'`,
    });
    i++;
  }

  return {
    file: normRel,
    unitKind,
    moduleName,
    dialect,
    mode,
    headerFlags,
    imports,
    parseErrors,
    definitions,
  };
}

/**
 * Tarjan's Strongly Connected Components algorithm.
 * Returns SCCs in reverse topological order (callees before callers).
 * Iterates nodes in deterministic sorted order.
 */
function tarjanSCC(nodeIds, adjacency) {
  const sortedNodes = [...nodeIds].sort();
  let nextIndex = 0;
  const index = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongconnect(startNode) {
    // Iterative Tarjan avoids runtime call-stack overflow on deep graphs
    const callStack = [{ v: startNode, neighbors: adjacency.get(startNode) || [], edgeIdx: 0 }];
    index.set(startNode, nextIndex);
    lowlink.set(startNode, nextIndex);
    nextIndex++;
    stack.push(startNode);
    onStack.add(startNode);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const v = frame.v;
      if (frame.edgeIdx < frame.neighbors.length) {
        const w = frame.neighbors[frame.edgeIdx++];
        if (!adjacency.has(w)) continue;
        if (!index.has(w)) {
          index.set(w, nextIndex);
          lowlink.set(w, nextIndex);
          nextIndex++;
          stack.push(w);
          onStack.add(w);
          callStack.push({ v: w, neighbors: adjacency.get(w) || [], edgeIdx: 0 });
        } else if (onStack.has(w)) {
          if (index.get(w) < lowlink.get(v)) {
            lowlink.set(v, index.get(w));
          }
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1].v;
          if (lowlink.get(v) < lowlink.get(parent)) {
            lowlink.set(parent, lowlink.get(v));
          }
        }
        if (lowlink.get(v) === index.get(v)) {
          const comp = [];
          while (true) {
            const w = stack.pop();
            onStack.delete(w);
            comp.push(w);
            if (w === v) break;
          }
          comp.sort();
          sccs.push(comp);
        }
      }
    }
  }

  for (const v of sortedNodes) {
    if (!index.has(v)) {
      strongconnect(v);
    }
  }

  return sccs;
}

/**
 * Build a complete Definition-Addressed Workspace Index from a list of file entries.
 * Reuses cached parsed definitions from `prevIndex` for any file whose raw SHA-256
 * content hash is unchanged, then resolves dependencies and runs Tarjan SCC
 * fixed-point transitive hashing across the full workspace graph.
 */
function buildWorkspaceIndex(fileEntries, prevIndex = null) {
  const files = {};
  const parsedFiles = [];
  let filesReparsed = 0;

  const sortedEntries = [...fileEntries].sort((a, b) => a.relPath.localeCompare(b.relPath));
  const hasPrev = Boolean(prevIndex && prevIndex.schemaVersion === STORE_SCHEMA_VERSION && prevIndex.files && prevIndex.defs);

  for (const entry of sortedEntries) {
    const rel = entry.relPath.replace(/\\/g, '/');
    const contentHash = sha256Hex(entry.content);
    const prevFile = hasPrev ? prevIndex.files[rel] : null;

    let parsed = null;
    if (prevFile && prevFile.contentHash === contentHash && Array.isArray(prevFile.defIds)) {
      const cachedDefs = [];
      let allPresent = true;
      for (const id of prevFile.defIds) {
        const d = prevIndex.defs[id];
        if (!d || !d.rawRefs) { allPresent = false; break; }
        cachedDefs.push(d);
      }
      if (allPresent) {
        parsed = {
          file: rel,
          unitKind: prevFile.unitKind,
          moduleName: prevFile.moduleName,
          dialect: prevFile.dialect,
          mode: prevFile.mode,
          headerFlags: prevFile.headerFlags,
          imports: prevFile.imports,
          parseErrors: prevFile.parseErrors,
          definitions: cachedDefs,
        };
      }
    }

    if (!parsed) {
      parsed = parseFileDefinitions(rel, entry.content);
      filesReparsed++;
    }

    parsedFiles.push(parsed);
    files[rel] = {
      file: rel,
      contentHash,
      size: entry.size ?? Buffer.byteLength(entry.content, 'utf8'),
      mtimeMs: entry.mtimeMs ?? 0,
      unitKind: parsed.unitKind,
      moduleName: parsed.moduleName,
      dialect: parsed.dialect,
      mode: parsed.mode,
      headerFlags: parsed.headerFlags,
      imports: parsed.imports,
      parseErrors: parsed.parseErrors,
      defIds: parsed.definitions.map(d => d.id),
    };
  }

  // Fast path: if every file's raw SHA-256 contentHash matched and no files were added/removed,
  // the entire resolved dependency graph and all transitive hashes are guaranteed identical.
  if (hasPrev && filesReparsed === 0 && Object.keys(files).length === Object.keys(prevIndex.files).length) {
    return {
      ...prevIndex,
      stats: {
        ...prevIndex.stats,
        filesReparsed: 0,
      },
    };
  }

  // Build workspace symbol resolution tables
  const allDefs = new Map();            // defId -> def
  const defsByFile = new Map();         // relPath -> Map<name, defId>
  const defsByModule = new Map();       // modName -> Map<name, defId>
  const exportedByName = new Map();     // name -> [defId] (non-extern preferred)
  const nonExternByName = new Map();    // name -> [defId]
  const externByName = new Map();       // name -> [defId]
  const variantsByFile = new Map();     // relPath -> Map<variantName, enumDefId>
  const variantsByModule = new Map();   // modName -> Map<variantName, enumDefId>
  const variantsGlobal = new Map();     // variantName -> [enumDefId]
  const implsByTraitKey = new Map();    // `${ns}::${traitName}` -> [implDefId]
  const fileByRel = new Map();          // relPath -> parsedFile
  const moduleNames = new Set();

  for (const pf of parsedFiles) {
    fileByRel.set(pf.file, pf);
    if (pf.moduleName) moduleNames.add(pf.moduleName);
    const fMap = new Map();
    defsByFile.set(pf.file, fMap);
    const fvMap = new Map();
    variantsByFile.set(pf.file, fvMap);

    for (const def of pf.definitions) {
      allDefs.set(def.id, def);
      if (!fMap.has(def.name)) fMap.set(def.name, def.id);
      if (def.moduleName) {
        moduleNames.add(def.moduleName);
        let mMap = defsByModule.get(def.moduleName);
        if (!mMap) {
          mMap = new Map();
          defsByModule.set(def.moduleName, mMap);
        }
        if (!mMap.has(def.name)) mMap.set(def.name, def.id);
      }

      if (def.kind === 'extern_fn') {
        if (!externByName.has(def.name)) externByName.set(def.name, []);
        externByName.get(def.name).push(def.id);
      } else if (def.kind !== 'entry' && def.kind !== 'impl') {
        if (!nonExternByName.has(def.name)) nonExternByName.set(def.name, []);
        nonExternByName.get(def.name).push(def.id);
        if (def.exported) {
          if (!exportedByName.has(def.name)) exportedByName.set(def.name, []);
          exportedByName.get(def.name).push(def.id);
        }
      }

      if (def.kind === 'enum' && Array.isArray(def.variants)) {
        for (const v of def.variants) {
          if (!fvMap.has(v.name)) fvMap.set(v.name, def.id);
          if (def.moduleName) {
            let mvMap = variantsByModule.get(def.moduleName);
            if (!mvMap) {
              mvMap = new Map();
              variantsByModule.set(def.moduleName, mvMap);
            }
            if (!mvMap.has(v.name)) mvMap.set(v.name, def.id);
          }
          if (!variantsGlobal.has(v.name)) variantsGlobal.set(v.name, []);
          variantsGlobal.get(v.name).push(def.id);
        }
      }

      if (def.kind === 'impl' && def.traitName) {
        const key = `${def.moduleName || def.file}::${def.traitName}`;
        if (!implsByTraitKey.has(key)) implsByTraitKey.set(key, []);
        implsByTraitKey.get(key).push(def.id);
      }
    }
  }

  // Check whether the global symbol table (ids, kinds, exports, modules, variants, traits)
  // is identical to prevIndex; when true, unchanged files keep exact identical resolved deps.
  let symbolTableUnchanged = false;
  if (hasPrev && Object.keys(prevIndex.files).length === parsedFiles.length) {
    const prevDefKeys = Object.keys(prevIndex.defs);
    if (prevDefKeys.length === allDefs.size) {
      symbolTableUnchanged = true;
      for (const pf of parsedFiles) {
        const pfn = prevIndex.files[pf.file];
        if (!pfn || pfn.moduleName !== pf.moduleName) {
          symbolTableUnchanged = false;
          break;
        }
      }
      if (symbolTableUnchanged) {
        for (const id of prevDefKeys) {
          const pd = prevIndex.defs[id];
          const cd = allDefs.get(id);
          if (!cd ||
              pd.name !== cd.name ||
              pd.kind !== cd.kind ||
              pd.exported !== cd.exported ||
              pd.moduleName !== cd.moduleName ||
              pd.traitName !== cd.traitName ||
              pd.file !== cd.file ||
              pd.mode !== cd.mode) {
            symbolTableUnchanged = false;
            break;
          }
          const pv = pd.variants || [];
          const cv = cd.variants || [];
          if (pv.length !== cv.length) { symbolTableUnchanged = false; break; }
          for (let vi = 0; vi < pv.length; vi++) {
            if (pv[vi].name !== cv[vi].name) { symbolTableUnchanged = false; break; }
          }
          if (!symbolTableUnchanged) break;
        }
      }
    }
  }

  // Resolve dependencies for each definition
  const resolvedDeps = new Map(); // defId -> sorted [targetId | 'unresolved::...']
  const adjacency = new Map();    // defId -> sorted [targetDefId] (workspace nodes only)

  for (const pf of parsedFiles) {
    const prevFile = symbolTableUnchanged ? prevIndex.files[pf.file] : null;
    if (prevFile && prevFile.contentHash === files[pf.file].contentHash) {
      let reusedAll = true;
      for (const def of pf.definitions) {
        const pd = prevIndex.defs[def.id];
        if (!pd || !Array.isArray(pd.deps)) { reusedAll = false; break; }
      }
      if (reusedAll) {
        for (const def of pf.definitions) {
          const deps = prevIndex.defs[def.id].deps;
          resolvedDeps.set(def.id, deps);
          const adj = [];
          for (let di = 0; di < deps.length; di++) {
            if (allDefs.has(deps[di])) adj.push(deps[di]);
          }
          adjacency.set(def.id, adj);
        }
        continue;
      }
    }
    const fMap = defsByFile.get(pf.file);
    const fvMap = variantsByFile.get(pf.file);

    // Build explicit import lookup for this file
    const explicitImports = new Map(); // sym -> moduleName
    const wholeModuleImports = [];
    for (const imp of pf.imports) {
      if (imp.symbolName) {
        explicitImports.set(imp.symbolName, imp.moduleName);
      } else {
        wholeModuleImports.push(imp.moduleName);
      }
    }

    for (const def of pf.definitions) {
      const depSet = new Set();
      const wsAdjSet = new Set();

      const addTarget = targetId => {
        depSet.add(targetId);
        if (allDefs.has(targetId)) wsAdjSet.add(targetId);
      };

      const mMap = def.moduleName ? defsByModule.get(def.moduleName) : null;
      const mvMap = def.moduleName ? variantsByModule.get(def.moduleName) : null;

      // 1. Qualified refs: `mod.sym` / `mod::sym` / `Enum::Variant`
      for (const q of def.rawRefs.qualified) {
        // Check if `q.mod` is a module name
        if (moduleNames.has(q.mod)) {
          const targetMod = defsByModule.get(q.mod);
          const target = targetMod?.get(q.sym);
          if (target) {
            addTarget(target);
          } else {
            const enumTarget = variantsByModule.get(q.mod)?.get(q.sym);
            if (enumTarget) addTarget(enumTarget);
            else depSet.add(`unresolved::${q.mod}::${q.sym}`);
          }
          continue;
        }
        // Check if `q.mod` is an enum/aspect or struct/form or trait in scope
        const localEnum = fMap.get(q.mod) || mMap?.get(q.mod);
        if (localEnum) {
          addTarget(localEnum);
          continue;
        }
        const impMod = explicitImports.get(q.mod);
        if (impMod && defsByModule.get(impMod)?.has(q.mod)) {
          addTarget(defsByModule.get(impMod).get(q.mod));
          continue;
        }
        if (def.mode === 'stage4') {
          const globalTypes = exportedByName.get(q.mod) || nonExternByName.get(q.mod);
          if (globalTypes && globalTypes.length > 0) {
            for (const tid of globalTypes) addTarget(tid);
            continue;
          }
        }
      }

      // 2. Unqualified refs
      for (const sym of def.rawRefs.unqualified) {
        // If `sym` is a module name used only as a qualifier (e.g. `bounds` in `bounds.inRange`), skip bare module name
        if (moduleNames.has(sym) && def.rawRefs.qualified.some(q => q.mod === sym)) {
          continue;
        }

        // Priority 1: Same file definition
        if (fMap.has(sym)) {
          addTarget(fMap.get(sym));
          continue;
        }
        // Priority 1b: Same file enum variant
        if (fvMap.has(sym)) {
          addTarget(fvMap.get(sym));
          continue;
        }
        // Priority 2: Same module across files
        if (mMap?.has(sym)) {
          addTarget(mMap.get(sym));
          continue;
        }
        if (mvMap?.has(sym)) {
          addTarget(mvMap.get(sym));
          continue;
        }
        // Priority 3: Explicit `import Mod.sym` / `access Mod.sym`
        if (explicitImports.has(sym)) {
          const targetModName = explicitImports.get(sym);
          const target = defsByModule.get(targetModName)?.get(sym);
          if (target) {
            addTarget(target);
          } else {
            const varTarget = variantsByModule.get(targetModName)?.get(sym);
            if (varTarget) addTarget(varTarget);
            else depSet.add(`unresolved::${targetModName}::${sym}`);
          }
          continue;
        }
        // Priority 4: Whole-module `import Mod` / `access Mod`
        let foundInWhole = false;
        for (const wm of wholeModuleImports) {
          const t = defsByModule.get(wm)?.get(sym);
          if (t) {
            addTarget(t);
            foundInWhole = true;
            break;
          }
          const vt = variantsByModule.get(wm)?.get(sym);
          if (vt) {
            addTarget(vt);
            foundInWhole = true;
            break;
          }
        }
        if (foundInWhole) continue;

        // Priority 5 (Stage-4 flat cross-module linkage): exported defs -> non-extern defs -> global variants -> externs
        if (def.mode === 'stage4') {
          const exp = exportedByName.get(sym);
          if (exp && exp.length > 0) {
            for (const tid of exp) addTarget(tid);
            continue;
          }
          const nonExt = nonExternByName.get(sym);
          if (nonExt && nonExt.length === 1) {
            addTarget(nonExt[0]);
            continue;
          }
          const gVar = variantsGlobal.get(sym);
          if (gVar && gVar.length > 0) {
            for (const tid of gVar) addTarget(tid);
            continue;
          }
          const ext = externByName.get(sym);
          if (ext && ext.length > 0) {
            addTarget(ext[0]);
            continue;
          }
        }

        // Fall back to soft builtin only when no workspace definition matched
        if (SOFT_BUILTIN_OPS.has(sym)) continue;

        // Unresolved symbol: record explicit sentinel so adding/removing it ALWAYS flips transitiveHash!
        depSet.add(`unresolved::${sym}`);
      }

      // If this definition references a trait in the same namespace, link all impls of that trait
      for (const tid of [...wsAdjSet]) {
        const targetDef = allDefs.get(tid);
        if (targetDef && targetDef.kind === 'trait') {
          const key = `${targetDef.moduleName || targetDef.file}::${targetDef.name}`;
          const implIds = implsByTraitKey.get(key) || [];
          for (const iid of implIds) addTarget(iid);
        }
      }

      // Link Mode B entry/module definitions to any invalid/missing file-level imports so import edits invalidate cleanly
      if (def.kind === 'entry') {
        for (const imp of pf.imports) {
          if (imp.symbolName) {
            const target = defsByModule.get(imp.moduleName)?.get(imp.symbolName);
            if (!target) depSet.add(`unresolved::${imp.moduleName}::${imp.symbolName}`);
          }
        }
      }

      const sortedDeps = [...depSet].sort();
      const sortedAdj = [...wsAdjSet].sort();
      resolvedDeps.set(def.id, sortedDeps);
      adjacency.set(def.id, sortedAdj);
    }
  }

  // Run Tarjan SCC in reverse topological order (callees before callers)
  const sccs = tarjanSCC([...allDefs.keys()], adjacency);
  const transitiveHashes = new Map();
  const sccRecords = [];
  const defSccIndex = new Map();

  for (let sccIdx = 0; sccIdx < sccs.length; sccIdx++) {
    const comp = sccs[sccIdx];
    const compSet = new Set(comp);
    const isCyclic = comp.length > 1 ||
      (comp.length === 1 && (adjacency.get(comp[0]) || []).includes(comp[0]));

    for (const u of comp) defSccIndex.set(u, sccIdx);

    if (!isCyclic) {
      const u = comp[0];
      const def = allDefs.get(u);
      const deps = resolvedDeps.get(u) || [];
      const prevDef = hasPrev ? prevIndex.defs[u] : null;
      const prevScc = prevDef && prevIndex.sccs ? prevIndex.sccs[prevDef.sccId] : null;
      let canReuse = Boolean(
        prevDef &&
        prevDef.transitiveHash &&
        prevScc && !prevScc.cyclic &&
        prevDef.bodyHash === def.bodyHash &&
        Array.isArray(prevDef.deps) &&
        prevDef.deps.length === deps.length,
      );
      if (canReuse) {
        for (let di = 0; di < deps.length; di++) {
          const v = deps[di];
          if (prevDef.deps[di] !== v) { canReuse = false; break; }
          const curH = transitiveHashes.get(v);
          const oldH = prevIndex.defs[v]?.transitiveHash;
          if (curH !== oldH) { canReuse = false; break; }
        }
      }
      if (canReuse) {
        transitiveHashes.set(u, prevDef.transitiveHash);
      } else {
        const depEntries = deps.map(v => `${v}=${transitiveHashes.get(v) || 'MISSING:' + v}`);
        const txHash = sha256Hex(`tx:v1|${def.bodyHash}|${depEntries.join(',')}`);
        transitiveHashes.set(u, txHash);
      }
    } else {
      // Deterministic SCC fixed-point hashing:
      // 1. Canonical SCC digest over all sorted members + internal edges + external transitive hashes
      const memberSpecs = comp.map(u => {
        const def = allDefs.get(u);
        const deps = resolvedDeps.get(u) || [];
        const internal = [];
        const external = [];
        for (const v of deps) {
          if (compSet.has(v)) internal.push(v);
          else external.push(`${v}=${transitiveHashes.get(v) || 'MISSING:' + v}`);
        }
        return `${u}=${def.bodyHash}[in:${internal.join(',')};ext:${external.join(',')}]`;
      });
      const sccDigest = sha256Hex(`scc:v1|${memberSpecs.join(';')}`);

      // 2. Round 0 seed per member
      const round0 = new Map();
      for (const u of comp) {
        const def = allDefs.get(u);
        round0.set(u, sha256Hex(`scc0:v1|${sccDigest}|${u}|${def.bodyHash}`));
      }

      // 3. Fixed-point step integrating all neighbors' round-0 hashes + external transitive hashes
      for (const u of comp) {
        const def = allDefs.get(u);
        const deps = resolvedDeps.get(u) || [];
        const depEntries = deps.map(v => {
          if (compSet.has(v)) return `${v}=${round0.get(v)}`;
          return `${v}=${transitiveHashes.get(v) || 'MISSING:' + v}`;
        });
        const txHash = sha256Hex(`scc1:v1|${sccDigest}|${def.bodyHash}|${depEntries.join(',')}`);
        transitiveHashes.set(u, txHash);
      }
    }

    sccRecords.push({
      id: sccIdx,
      cyclic: isCyclic,
      members: comp,
    });
  }

  // Finalize compact def index records
  const defs = {};
  for (const id of [...allDefs.keys()].sort()) {
    const def = allDefs.get(id);
    defs[id] = {
      id: def.id,
      name: def.name,
      moduleName: def.moduleName,
      file: def.file,
      kind: def.kind,
      exported: def.exported,
      dialect: def.dialect,
      mode: def.mode,
      headerFlags: def.headerFlags,
      order: def.order,
      line: def.line,
      endLine: def.endLine,
      startOffset: def.startOffset,
      endOffset: def.endOffset,
      params: def.params,
      typeParams: def.typeParams || [],
      returnType: def.returnType,
      hasGeis: def.hasGeis,
      isTest: def.isTest,
      variants: def.variants || [],
      fields: def.fields || [],
      bodyHash: def.bodyHash,
      transitiveHash: transitiveHashes.get(id),
      deps: resolvedDeps.get(id) || [],
      rawRefs: def.rawRefs,
      ...(def.traitName ? { traitName: def.traitName } : {}),
      sccId: defSccIndex.get(id),
    };
  }

  const cyclicSccs = sccRecords.filter(s => s.cyclic);

  return {
    schemaVersion: STORE_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    stats: {
      totalFiles: Object.keys(files).length,
      filesReparsed,
      totalDefs: Object.keys(defs).length,
      totalTests: Object.values(defs).filter(d => d.isTest).length,
      sccCount: sccRecords.length,
      cyclicSccs: cyclicSccs.length,
      maxSccSize: sccRecords.reduce((m, s) => Math.max(m, s.members.length), 0),
    },
    files,
    defs,
    sccs: sccRecords,
  };
}

/**
 * Compute the exact minimal set of invalidated definitions and affected tests
 * between `prevIndex` and `nextIndex`.
 */
function computeAffected(prevIndex, nextIndex) {
  const prevDefs = (prevIndex && prevIndex.defs) || {};
  const nextDefs = (nextIndex && nextIndex.defs) || {};

  const changedDefs = [];
  const removedDefs = [];
  const transitivelyAffectedDefs = [];
  const unchangedDefs = [];
  const affectedTests = [];
  const skippedTests = [];
  const affectedFilesSet = new Set();

  for (const id of Object.keys(prevDefs).sort()) {
    if (!Object.hasOwn(nextDefs, id)) {
      removedDefs.push(id);
    }
  }

  for (const id of Object.keys(nextDefs).sort()) {
    const nextDef = nextDefs[id];
    const prevDef = prevDefs[id];

    const bodyChanged = !prevDef || prevDef.bodyHash !== nextDef.bodyHash;
    const txChanged = !prevDef || prevDef.transitiveHash !== nextDef.transitiveHash;

    if (bodyChanged) {
      changedDefs.push(id);
    }
    if (txChanged) {
      transitivelyAffectedDefs.push(id);
      affectedFilesSet.add(nextDef.file);
      if (nextDef.isTest) affectedTests.push(id);
    } else {
      unchangedDefs.push(id);
      if (nextDef.isTest) skippedTests.push(id);
    }
  }

  // Also include any file with parseErrors
  for (const [rel, fRec] of Object.entries((nextIndex && nextIndex.files) || {})) {
    if (fRec.parseErrors && fRec.parseErrors.length > 0) {
      affectedFilesSet.add(rel);
    }
  }

  return {
    changedDefs,
    removedDefs,
    transitivelyAffectedDefs,
    unchangedDefs,
    affectedTests,
    skippedTests,
    affectedFiles: [...affectedFilesSet].sort(),
  };
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isTransientFsLockError(err) {
  return Boolean(err && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY'));
}

function readFileSyncWithRetry(filePath, encoding = 'utf8', maxRetries = 10) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.readFileSync(filePath, encoding);
    } catch (err) {
      if (!isTransientFsLockError(err) || attempt >= maxRetries) throw err;
      sleepSync(2);
    }
  }
}

/**
 * Atomic JSON write using temporary file + rename so concurrent readers
 * never observe torn JSON. Pass `{ fsync: true }` to force disk barrier.
 */
function writeJsonAtomic(filePath, data, options = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(filePath);
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${rand}.tmp`);
  const payload = JSON.stringify(data);
  let fd;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o644);
    fs.writeFileSync(fd, payload, 'utf8');
    if (options.fsync) fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        break;
      } catch (err) {
        if (!isTransientFsLockError(err) || attempt >= 40) throw err;
        sleepSync(2);
      }
    }
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function emptyVerdicts() {
  return {
    schemaVersion: STORE_SCHEMA_VERSION,
    checkVerdicts: {},
    testVerdicts: {},
  };
}

function loadStore(storeDir) {
  const indexPath = path.join(storeDir, 'index.json');
  const verdictsPath = path.join(storeDir, 'verdicts.json');
  let index = null;
  let verdicts = emptyVerdicts();

  if (fs.existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(readFileSyncWithRetry(indexPath, 'utf8'));
      if (parsed && parsed.schemaVersion === STORE_SCHEMA_VERSION && parsed.defs && parsed.files) {
        index = parsed;
      }
    } catch {
      index = null;
    }
  }

  if (fs.existsSync(verdictsPath)) {
    try {
      const parsed = JSON.parse(readFileSyncWithRetry(verdictsPath, 'utf8'));
      if (parsed && parsed.schemaVersion === STORE_SCHEMA_VERSION && parsed.checkVerdicts && parsed.testVerdicts) {
        verdicts = parsed;
      }
    } catch {
      verdicts = emptyVerdicts();
    }
  }

  return { index, verdicts, indexPath, verdictsPath };
}

function saveStore(storeDir, index, verdicts, options = {}) {
  const { writeIndex = true, writeVerdicts = true, fsync = false } = options;
  fs.mkdirSync(storeDir, { recursive: true });
  const indexPath = path.join(storeDir, 'index.json');
  const verdictsPath = path.join(storeDir, 'verdicts.json');
  if (writeIndex) writeJsonAtomic(indexPath, index, { fsync });
  if (writeVerdicts) writeJsonAtomic(verdictsPath, verdicts, { fsync });
  return { indexPath, verdictsPath };
}

function verdictKey(defId, transitiveHash) {
  return `${defId}@${transitiveHash}`;
}

/**
 * Recursively discover `.runelle` files from a list of file or directory targets.
 * Returns `{ rootDir, files: [{ absPath, relPath, content, size, mtimeMs }] }`.
 */
function discoverRunelleFiles(targets) {
  const absTargets = targets.map(t => path.resolve(t));
  let rootDir;
  if (absTargets.length === 1 && fs.existsSync(absTargets[0]) && fs.statSync(absTargets[0]).isDirectory()) {
    rootDir = absTargets[0];
  } else {
    rootDir = commonAncestorDir(absTargets.map(t => {
      try {
        return fs.statSync(t).isDirectory() ? t : path.dirname(t);
      } catch {
        return path.dirname(t);
      }
    }));
  }

  const found = new Map();

  function walkDir(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (IGNORED_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walkDir(full);
      } else if (ent.isFile() && ent.name.endsWith('.runelle')) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        found.set(rel, full);
      }
    }
  }

  for (const target of absTargets) {
    if (!fs.existsSync(target)) {
      throw new Error(`Target not found: ${target}`);
    }
    const st = fs.statSync(target);
    if (st.isDirectory()) {
      walkDir(target);
    } else if (st.isFile()) {
      const rel = path.relative(rootDir, target).replace(/\\/g, '/');
      found.set(rel, target);
    }
  }

  const files = [];
  for (const rel of [...found.keys()].sort()) {
    const absPath = found.get(rel);
    const st = fs.statSync(absPath);
    const content = fs.readFileSync(absPath, 'utf8');
    files.push({
      absPath,
      relPath: rel,
      content,
      size: st.size,
      mtimeMs: st.mtimeMs,
    });
  }

  return { rootDir, files };
}

function commonAncestorDir(dirs) {
  if (!dirs.length) return process.cwd();
  const split = dirs.map(d => path.resolve(d).split(path.sep));
  const minLen = Math.min(...split.map(s => s.length));
  const common = [];
  for (let i = 0; i < minLen; i++) {
    const part = split[0][i];
    if (split.every(s => s[i] === part)) common.push(part);
    else break;
  }
  if (common.length === 0) return path.sep;
  if (common.length === 1 && common[0] === '') return path.sep;
  return common.join(path.sep);
}

/**
 * Strip `//` and `/* ... *\/` comments while preserving string literals and newlines
 * (so line numbers remain aligned when feeding Mode B slices to runelle/pure.js).
 */
function stripCommentsPreserveLines(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"') {
      out += ch;
      i++;
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
        if (source[i] === '\\' && i + 1 < source.length) {
          out += source[i] + source[i + 1];
          i += 2;
          continue;
        }
        out += source[i];
        if (source[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          break;
        }
        if (source[i] === '\n') out += '\n';
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

module.exports = {
  STORE_SCHEMA_VERSION,
  BUILTIN_TYPES,
  KEYWORDS,
  BUILTIN_OPS,
  sha256Hex,
  lexRunelle,
  parseFileDefinitions,
  normalizeDefTokens,
  hashBody,
  tarjanSCC,
  buildWorkspaceIndex,
  computeAffected,
  writeJsonAtomic,
  emptyVerdicts,
  loadStore,
  saveStore,
  verdictKey,
  discoverRunelleFiles,
  stripCommentsPreserveLines,
};
