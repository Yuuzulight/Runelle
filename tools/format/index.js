'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const { isDeepStrictEqual } = require('node:util');
const { tokenize, check } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { parse } = require('../../runelle/pure');
const { MAX_MODULES } = require('../../runelle/modules');

const limit = 8192;
const usage = 'Usage: node tools/format [--check | --write] [--library] ENTRY [LIBRARY ...]';
const opens = new Set(['{', '(', '[', '<']);
const closes = new Set(['}', ')', ']', '>']);
const tightLeft = new Set(['(', ')', '<', '>', ']', '.', ',', ':', ';', '?']);
const tightRight = new Set(['(', '<', '[', '.', '&', '-']);
const clauses = new Set(['geis', 'requires', 'ensures']);

function gap(previous, word) {
  if (word === '(' && previous === 'match') return ' ';
  return tightLeft.has(word) || tightRight.has(previous) ? '' : ' ';
}

// Recover spelling from the checked source. tokenizePure masks literals,
// so decoded template parts cannot be used to reconstruct their escapes.
function layout(source, tokens) {
  const lines = source.split(/(\r?\n)/);
  const indents = [];
  let index = 0, units = 0;
  const literal = /"(?:\\[^\r\n]|[^"\\\r\n])*"/y;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i];
    let offset = 0, output = '', previous;
    let indent = (indents.at(-1) ?? -1) + 1;
    while (index < tokens.length && tokens[index].line === i/2 + 1) {
      const { word, template } = tokens[index++];
      while (line[offset] === ' ' || line[offset] === '\t') offset++;
      let raw = word;
      if (template) {
        literal.lastIndex = offset;
        raw = literal.exec(line)?.[0];
      }
      if (!raw || !line.startsWith(raw,offset)) throw Error('UnsupportedSyntax');
      offset += raw.length;
      // Store each opener's indentation so a multiline call in a
      // contract closes at the clause's indentation, even at top level.
      if (closes.has(word)) {
        indent = indents.pop();
        if (indent === undefined) throw Error('UnsupportedSyntax');
      }
      if (!previous) {
        if (word === '.' || (!indents.length && clauses.has(word))) indent++;
        output = '  '.repeat(indent);
      } else output += gap(previous,word);
      output += raw;
      if (opens.has(word)) {
        if (word === '{' && !indents.length) indent = 0;
        indents.push(indent++);
      }
      previous = word;
    }
    if (!/^[ \t]*$/.test(line.slice(offset))) throw Error('UnsupportedSyntax');
    units += output.length + (lines[i+1]?.length || 0);
    if (units > limit) throw Error('FormattedSourceLimit');
    lines[i] = output;
  }
  if (index !== tokens.length || indents.length !== 0) throw Error('UnsupportedSyntax');
  return lines.join('');
}

const STAGE6_LIMIT = 2 * 1024 * 1024;
const STAGE6_ONLY_KEYWORDS = new Set([
  'spell', 'service', 'foundation', 'provide', 'channel', 'tether', 'anchor', 'pub', 'manifest',
]);
const STAGE6_ONLY_TYPES = new Set([
  'i64', 'u64', 'f32', 'f64', 'v2f64', 'v4f32', 'Handle', 'str',
]);
const STAGE6_INTRINSIC_NAMES = new Set([
  'ptr_get8', 'ptr_set8', 'ptr_get64', 'ptr_set64', 'ptr_getf64', 'ptr_setf64',
  'v2f64_splat', 'v2f64_make', 'v2f64_lo', 'v2f64_hi', 'v2f64_sqrt', 'v2f64_hsum',
  'v4f32_splat', 'v4f32_make', 'v4f32_sqrt', 'v4f32_hsum',
  'f64_from_i64', 'f64_from_u64', 'f64_from_i32', 'f32_from_f64', 'f64_from_f32', 'i64_from_f64',
]);
const SPACE_BEFORE_PAREN_KW = new Set([
  'if', 'else', 'while', 'return', 'match', 'let', 'bind', 'const', 'rune',
  'as', 'in', 'provide', 'channel', 'tether', 'anchor', 'requires', 'ensures',
]);
const UNARY_PREV_WORDS = new Set([
  '(', '[', '{', ',', ':', ';', '=', '->', '=>',
  '+', '-', '*', '/', '%', '==', '!=', '<', '<=', '>', '>=',
  '&&', '||', '&', '|', '^', '<<', '>>', '!', '~',
  'return', 'if', 'else', 'while', 'match', 'in', 'as',
]);
const GENERIC_DECL_PREV = new Set([
  'struct', 'form', 'enum', 'element', 'aspect', 'fn', 'art', 'impl', 'grant', 'trait',
]);
const CLOSURE_PREV_WORDS = new Set([
  '=', 'return', '(', '[', '{', ',', ':', ';', '->', '=>',
]);

function scanStage6Lines(source) {
  const rawParts = source.split(/(\r?\n)/);
  const lineEntries = [];
  const allCodeTokens = [];
  let inBlockComment = false;

  for (let p = 0; p < rawParts.length; p += 2) {
    const line = rawParts[p];
    const eol = rawParts[p + 1] || '';
    const lineTokens = [];
    let i = 0;
    const n = line.length;

    while (i < n) {
      if (inBlockComment) {
        const endPos = line.indexOf('*/', i);
        if (endPos < 0) {
          lineTokens.push({ kind: 'block_cont', word: line.slice(i).trimEnd() });
          i = n;
          break;
        }
        lineTokens.push({ kind: 'block_end', word: line.slice(i, endPos + 2) });
        i = endPos + 2;
        inBlockComment = false;
        continue;
      }

      const ch = line[i];
      if (ch === ' ' || ch === '\t') {
        i++;
        continue;
      }

      // Line comment (`// ...` or `//@...`)
      if (ch === '/' && line[i + 1] === '/') {
        lineTokens.push({ kind: 'comment', word: line.slice(i).trimEnd() });
        break;
      }

      // Block comment (`/* ... */`)
      if (ch === '/' && line[i + 1] === '*') {
        const endPos = line.indexOf('*/', i + 2);
        if (endPos >= 0) {
          lineTokens.push({ kind: 'block_comment', word: line.slice(i, endPos + 2) });
          i = endPos + 2;
        } else {
          lineTokens.push({ kind: 'block_start', word: line.slice(i).trimEnd() });
          inBlockComment = true;
          break;
        }
        continue;
      }

      // String literal
      if (ch === '"') {
        const start = i++;
        let closed = false;
        while (i < n) {
          if (line[i] === '\\') {
            if (i + 1 >= n) break;
            i += 2;
            continue;
          }
          if (line[i] === '"') {
            i++;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) throw Error('UnsupportedSyntax');
        const tok = { kind: 'string', word: line.slice(start, i), codeIndex: allCodeTokens.length };
        lineTokens.push(tok);
        allCodeTokens.push(tok);
        continue;
      }

      // Char literal
      if (ch === "'") {
        const start = i++;
        let closed = false;
        while (i < n) {
          if (line[i] === '\\') {
            if (i + 1 >= n) break;
            i += 2;
            continue;
          }
          if (line[i] === "'") {
            i++;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) throw Error('UnsupportedSyntax');
        const tok = { kind: 'char', word: line.slice(start, i), codeIndex: allCodeTokens.length };
        lineTokens.push(tok);
        allCodeTokens.push(tok);
        continue;
      }

      // Three-character operator `..=`
      if (line.slice(i, i + 3) === '..=') {
        const tok = { kind: 'op', word: '..=', codeIndex: allCodeTokens.length };
        lineTokens.push(tok);
        allCodeTokens.push(tok);
        i += 3;
        continue;
      }

      // Two-character operators
      const two = line.slice(i, i + 2);
      if (two === '->' || two === '=>' || two === '::' || two === '==' || two === '!=' ||
          two === '<=' || two === '>=' || two === '&&' || two === '||' || two === '<<' ||
          two === '>>' || two === '..') {
        const tok = { kind: 'op', word: two, codeIndex: allCodeTokens.length };
        lineTokens.push(tok);
        allCodeTokens.push(tok);
        i += 2;
        continue;
      }

      // Identifier / keyword
      if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
        const start = i++;
        while (i < n && /[A-Za-z0-9_]/.test(line[i])) i++;
        const tok = { kind: 'ident', word: line.slice(start, i), codeIndex: allCodeTokens.length };
        lineTokens.push(tok);
        allCodeTokens.push(tok);
        continue;
      }

      // Number literal (hex, float, typed i32/i64/u64/f32/f64, or unit)
      if (ch >= '0' && ch <= '9') {
        const start = i;
        if (ch === '0' && (line[i + 1] === 'x' || line[i + 1] === 'X')) {
          i += 2;
          while (i < n && /[0-9a-fA-F]/.test(line[i])) i++;
          const suf = /^(?:i32|u32|i64|u64)(?![A-Za-z0-9_])/.exec(line.slice(i));
          if (suf) i += suf[0].length;
        } else {
          i++;
          while (i < n && /[0-9]/.test(line[i])) i++;
          if (line[i] === '.' && /[0-9]/.test(line[i + 1] || '')) {
            i++;
            while (i < n && /[0-9]/.test(line[i])) i++;
          }
          if ((line[i] === 'e' || line[i] === 'E') && /[0-9+-]/.test(line[i + 1] || '')) {
            let eIdx = i + 1;
            if (line[eIdx] === '+' || line[eIdx] === '-') eIdx++;
            if (/[0-9]/.test(line[eIdx] || '')) {
              i = eIdx;
              while (i < n && /[0-9]/.test(line[i])) i++;
            }
          }
          if (/[A-Za-z]/.test(line[i] || '')) {
            while (i < n && /[A-Za-z0-9]/.test(line[i])) i++;
          }
        }
        const tok = { kind: 'number', word: line.slice(start, i), codeIndex: allCodeTokens.length };
        lineTokens.push(tok);
        allCodeTokens.push(tok);
        continue;
      }

      // Single-character punctuation / operator
      const code = ch.charCodeAt(0);
      if (code > 32 && code < 127) {
        const isPunct = '{}()[],:;'.includes(ch);
        const tok = { kind: isPunct ? 'punct' : 'op', word: ch, codeIndex: allCodeTokens.length };
        lineTokens.push(tok);
        allCodeTokens.push(tok);
        i++;
        continue;
      }

      throw Error('UnsupportedSyntax');
    }

    lineEntries.push({ tokens: lineTokens, eol });
  }

  if (inBlockComment) throw Error('UnsupportedSyntax');
  return { lineEntries, allCodeTokens };
}

function isStage6Source(source) {
  if (typeof source !== 'string' || !source.length) return false;
  let scanned;
  try {
    scanned = scanStage6Lines(source);
  } catch {
    return false;
  }
  const toks = scanned.allCodeTokens;
  if (!toks.length) return false;
  if (toks[0].word === 'spell') return true;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const w = t.word;
    if (t.kind === 'ident') {
      if (STAGE6_ONLY_KEYWORDS.has(w) || STAGE6_ONLY_TYPES.has(w) || STAGE6_INTRINSIC_NAMES.has(w) || w.startsWith('r6_')) {
        return true;
      }
      if (w === 'extern' && (toks[i + 1]?.word === 'fn' || toks[i + 1]?.word === 'art')) return true;
      if ((w === 'fn' || w === 'art') && toks[i + 1]?.word === 'main' && toks[i + 2]?.word === '(') return true;
      if ((w === 'struct' || w === 'form' || w === 'enum' || w === 'element' || w === 'aspect') &&
          toks[i + 1]?.kind === 'ident' && toks[i + 2]?.word === '{') return true;
      if ((w === 'impl' || w === 'grant') && toks[i + 1]?.kind === 'ident') {
        let j = i + 2;
        if (toks[j]?.word === 'for' && toks[j + 1]?.kind === 'ident') j += 2;
        if (toks[j]?.word === '<') {
          let ad = 0;
          while (j < toks.length) {
            if (toks[j].word === '<') ad++;
            else if (toks[j].word === '>') { ad--; if (ad === 0) { j++; break; } }
            j++;
          }
        }
        if (toks[j]?.word === '{') return true;
      }
    } else if (t.kind === 'op' && (w === '=>' || w === '::')) {
      return true;
    } else if (t.kind === 'number' && (/(?:i64|u64|f64|f32|i32)$/.test(w) || /\d\.\d/.test(w))) {
      return true;
    }
  }
  return false;
}

function classifyStage6Tokens(codeTokens) {
  const n = codeTokens.length;

  // 1. Identify generic `<...>` pairs vs comparison `<` / `>`
  for (let i = 0; i < n; i++) {
    const t = codeTokens[i];
    if (t.word !== '<' || t.isGenericOpen) continue;
    const prev = codeTokens[i - 1];
    if (!prev || prev.kind !== 'ident') continue;
    const prev2 = codeTokens[i - 2];
    const afterDecl = prev2 && GENERIC_DECL_PREV.has(prev2.word);
    const upperType = /^[A-Z]/.test(prev.word);
    let depth = 0;
    let closeIdx = -1;
    let validTypeList = true;
    for (let j = i; j < n; j++) {
      const w = codeTokens[j].word;
      if (w === '<') depth++;
      else if (w === '>') {
        depth--;
        if (depth === 0) { closeIdx = j; break; }
      } else if (w === '{' || w === '}' || w === ';' || w === '=' || w === '==' || w === '!=' ||
          w === '&&' || w === '||' || w === '+' || w === '*' || w === '/' || w === '%') {
        validTypeList = false;
        break;
      } else if (codeTokens[j].kind === 'string' || codeTokens[j].kind === 'number') {
        validTypeList = false;
        break;
      }
    }
    if (closeIdx > i + 1 && validTypeList) {
      const afterClose = codeTokens[closeIdx + 1]?.word;
      if (afterDecl || upperType || afterClose === '(' || afterClose === '{' || afterClose === '::') {
        codeTokens[i].isGenericOpen = true;
        codeTokens[closeIdx].isGenericClose = true;
      }
    }
  }

  // 2. Identify closure `|params|` and `||`
  for (let i = 0; i < n; i++) {
    const t = codeTokens[i];
    const prev = codeTokens[i - 1];
    const prevAllowsClosure = !prev || CLOSURE_PREV_WORDS.has(prev.word);
    if (t.word === '||' && prevAllowsClosure && (codeTokens[i + 1]?.word === '->' || codeTokens[i + 1]?.word === '{')) {
      t.isClosureEmpty = true;
    } else if (t.word === '|' && !t.isClosureClose && prevAllowsClosure) {
      let closeIdx = -1;
      for (let j = i + 1; j < Math.min(n, i + 40); j++) {
        const w = codeTokens[j].word;
        if (w === '|') { closeIdx = j; break; }
        if (w === '{' || w === '}' || w === ';' || w === '=') break;
      }
      if (closeIdx > i && (codeTokens[closeIdx + 1]?.word === '->' || codeTokens[closeIdx + 1]?.word === '{')) {
        t.isClosureOpen = true;
        codeTokens[closeIdx].isClosureClose = true;
      }
    }
  }

  // 3. Identify unary `-` and unary `&`
  for (let i = 0; i < n; i++) {
    const t = codeTokens[i];
    if (t.word === '-' || t.word === '&') {
      const prev = codeTokens[i - 1];
      if (!prev || UNARY_PREV_WORDS.has(prev.word) || prev.isClosureOpen) {
        t.isUnary = true;
      }
    }
  }
}

function stage6Gap(prev, curr) {
  if (!prev) return '';
  if (curr.kind === 'comment' || curr.kind === 'block_comment' || curr.kind === 'block_start') return ' ';
  if (prev.kind === 'block_comment' || prev.kind === 'block_end') return ' ';
  const pw = prev.word;
  const cw = curr.word;

  if (cw === ',' || cw === ';' || cw === ':' || cw === ')' || cw === ']' || cw === '?' || cw === '.' || cw === '::') {
    return '';
  }
  if (pw === '(' || pw === '[' || pw === '.' || pw === '::' || pw === '!' || pw === '~') {
    return '';
  }
  if (prev.isUnary) return '';
  if (curr.isGenericOpen || prev.isGenericOpen || curr.isGenericClose) return '';
  if (prev.isGenericClose && (cw === '(' || cw === ',' || cw === ')' || cw === ']' || cw === ';' || cw === '::' || curr.isGenericClose)) {
    return '';
  }
  if (prev.isClosureOpen || curr.isClosureClose) return '';
  if (cw === '(' && prev.kind === 'ident' && !SPACE_BEFORE_PAREN_KW.has(pw)) return '';
  if (cw === '[' && (prev.kind === 'ident' || pw === ')' || pw === ']')) return '';
  if (pw === '{' && cw === '}') return '';
  return ' ';
}

function layoutStage6(source) {
  const { lineEntries, allCodeTokens } = scanStage6Lines(source);
  classifyStage6Tokens(allCodeTokens);

  const delimStack = [];
  const openToClose = { '{': '}', '(': ')', '[': ']' };
  const closeToOpen = { '}': '{', ')': '(', ']': '[' };
  let indentDepth = 0;
  const out = [];

  for (const entry of lineEntries) {
    const toks = entry.tokens;
    if (toks.length === 0) {
      out.push(entry.eol);
      continue;
    }

    // Preserve continuation lines of multi-line block comments verbatim
    if (toks[0].kind === 'block_cont' || (toks.length === 1 && toks[0].kind === 'block_end')) {
      out.push('  '.repeat(indentDepth) + toks.map(t => t.word).join(' ') + entry.eol);
      continue;
    }

    // Count leading closing delimiters at the start of this line to dedent cleanly
    let leadingCloses = 0;
    for (const tok of toks) {
      if (tok.kind === 'punct' && closeToOpen[tok.word]) leadingCloses++;
      else break;
    }
    const lineIndent = Math.max(0, indentDepth - leadingCloses);
    let lineText = '  '.repeat(lineIndent);
    let prev = null;

    for (const tok of toks) {
      if (tok.kind === 'punct') {
        if (openToClose[tok.word]) {
          delimStack.push(tok.word);
          indentDepth++;
        } else if (closeToOpen[tok.word]) {
          const top = delimStack.pop();
          if (top !== closeToOpen[tok.word]) throw Error('UnsupportedSyntax');
          indentDepth--;
        }
      }
      lineText += stage6Gap(prev, tok) + tok.word;
      prev = tok;
    }

    out.push(lineText + entry.eol);
  }

  if (delimStack.length !== 0) throw Error('UnsupportedSyntax');
  return { output: out.join(''), codeWords: allCodeTokens.map(t => `${t.kind}:${t.word}`) };
}

function formatStage6(source) {
  if (typeof source !== 'string' || !source.length || source.length > STAGE6_LIMIT || !source.isWellFormed()) {
    throw Error('Source');
  }
  const first = layoutStage6(source);
  const second = layoutStage6(first.output);
  if (second.output !== first.output || !isDeepStrictEqual(first.codeWords, second.codeWords)) {
    throw Error('FormatMismatch');
  }
  return first.output;
}

function format(entry, libraries = [], library = false) {
  if (libraries.length > MAX_MODULES || (library && !libraries.length)) throw Error(usage);
  const selected = library ? libraries[0] : entry;
  if (isStage6Source(selected)) {
    return formatStage6(selected);
  }
  const pure = /^[ \t\r\n]*(?:program|system)\b/.test(entry);
  if (!pure && libraries.length) throw Error('UnsupportedSyntax');
  const inspect = (source,libs) => pure ? parse(source,libs) : check(source);
  const before = inspect(entry,libraries);
  const scan = pure ? tokenizePure : tokenize;
  const original = scan(selected);
  const output = layout(selected,original.tokens);
  const after = library ? inspect(entry,[output,...libraries.slice(1)]) : inspect(output,libraries);
  const next = scan(output);
  if (!isDeepStrictEqual(original,next) || !isDeepStrictEqual(before,after) ||
      layout(output,next.tokens) !== output) throw Error('FormatMismatch');
  return output;
}

const statOptions = { bigint:true };
const windows = process.platform === 'win32';

function writePath(file) {
  const parts = file.split(windows ? /[\\/]/ : '/');
  if (parts.includes('..') || ['', '.'].includes(parts.at(-1))) throw Error('File');
  if (windows) {
    // Local drive paths only. Reject namespaces, alternate streams and
    // components that Windows silently trims or treats as device names.
    if (/^[\\/]{2}|^[a-z]:(?![\\/])/i.test(file)) throw Error('File');
    if (/^[a-z]:$/i.test(parts[0])) parts.shift();
    if (parts.some(part=>part !== '.' && (/:|[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)))) throw Error('File');
  }
  const absolute = path.resolve(file);
  // Walk links without expanding ordinary Windows short names.
  if (path.relative(absolute,fs.realpathSync(absolute)) !== '') throw Error('File');
  return absolute;
}

function identity({dev,ino}) { return {dev,ino}; }

function version({dev,ino,uid,gid,mode,nlink,size,mtimeNs,ctimeNs}) {
  return {dev,ino,uid,gid,mode,nlink,size,mtimeNs,ctimeNs};
}

function requireSame(before,after) {
  if (!isDeepStrictEqual(before,after)) throw Error('SourceChanged');
}

function read(file,guard) {
  if (guard) file = writePath(file);
  const info = fs.lstatSync(file,statOptions);
  if (!info.isFile()) throw Error('File');
  const directory = guard && identity(fs.lstatSync(path.dirname(file),statOptions));
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NONBLOCK |
    (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd,statOptions);
    if (!opened.isFile()) throw Error('File');
    if (guard) requireSame(version(info),version(opened));
    const chunks = [];
    let size = 0;
    const buf = Buffer.alloc(65536);
    while (size <= STAGE6_LIMIT) {
      const n = fs.readSync(fd,buf,0,buf.length,null);
      if (!n) break;
      size += n;
      if (size > STAGE6_LIMIT) throw Error('Source');
      chunks.push(Buffer.from(buf.subarray(0,n)));
    }
    const bytes = Buffer.concat(chunks,size);
    if (!isUtf8(bytes)) throw Error('InvalidUtf8');
    const text = bytes.toString('utf8');
    if (text.length > limit && !isStage6Source(text)) throw Error('Source');
    if (guard) requireSame(version(info),version(fs.fstatSync(fd,statOptions)));
    return {file,text,directory,info:version(info)};
  } finally { fs.closeSync(fd); }
}

function recheck(source) {
  let current;
  try { current = read(source.file,true); }
  catch { throw Error('SourceChanged'); }
  requireSame(source,current);
  requireSame(source.info,version(fs.lstatSync(source.file,statOptions)));
}

function writable({mode,nlink}) {
  if (nlink !== 1n || !(mode & 0o222n) || (mode & 0o7000n)) throw Error('File');
}

// The final comparison and rename are separate operations. Use a trusted
// directory and a single writer. Never unlink a substituted temporary file.
function replaceSource(source, graph, output) {
  const {file,info,directory} = source;
  recheck(source);
  const temp = path.join(path.dirname(file), '.runelle-' + randomUUID() + '.tmp');
  const mode = Number(info.mode & 0o777n);
  const fd = fs.openSync(temp,'wx',mode);
  let created, staged;
  try {
    try {
      created = identity(fs.fstatSync(fd,statOptions));
      fs.writeFileSync(fd,output);
      if (!windows && (fs.fstatSync(fd).mode & 0o777) !== mode) {
        // Never chmod by pathname if the descriptor API is unavailable.
        try { fs.fchmodSync(fd,mode); }
        catch { throw Error('UnsupportedMetadata'); }
      }
      staged = version(fs.fstatSync(fd,statOptions));
      if (staged.uid !== info.uid || staged.gid !== info.gid ||
          staged.mode !== info.mode || staged.nlink !== 1n) throw Error('UnsupportedMetadata');
    } finally { fs.closeSync(fd); }
    // Windows may finalize write timestamps only when the handle closes.
    const closed = version(fs.lstatSync(temp,statOptions));
    if (windows) staged = {...staged,mtimeNs:closed.mtimeNs,ctimeNs:closed.ctimeNs};
    requireSame(staged,closed);
    for (const unit of graph) if (unit !== source) recheck(unit);
    recheck({file:temp,info:staged,directory,text:output});
    recheck(source);
    fs.renameSync(temp,file);
  } catch (error) {
    const current = fs.lstatSync(temp,{...statOptions,throwIfNoEntry:false});
    if (current && isDeepStrictEqual(created,identity(current))) fs.unlinkSync(temp);
    throw error;
  }
}

function formatFiles(argv, help = usage) {
  const args = argv.slice();
  const flags = new Set();
  while (args[0]?.startsWith('-')) {
    const flag = args.shift();
    if (!['--check','--write','--library'].includes(flag) || flags.has(flag)) throw Error(help);
    flags.add(flag);
  }
  const write = flags.has('--write');
  if (write && flags.has('--check')) throw Error(help);
  const library = flags.has('--library');
  if (args.length < (library ? 2 : 1) || args.length > MAX_MODULES+1 ||
      args.some(arg=>!arg || arg.startsWith('-'))) throw Error(help);
  const graph = args.map(file=>read(file,write));
  const selected = graph[library ? 1 : 0];
  if (write) writable(selected.info);
  const [entry,...libs] = graph.map(unit=>unit.text);
  const output = format(entry,libs,library);
  const changed = output !== selected.text;
  if (write && changed) replaceSource(selected,graph,output);
  return { output, check:flags.has('--check'), write, changed };
}

function main(args) {
  const { output, check, write, changed } = formatFiles(args);
  if (write) return;
  if (!check) return process.stdout.write(output);
  if (changed) {
    console.error('NeedsFormatting');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    const d = error.detail;
    console.error(d ? d.code + (d.line ? ' at line '+d.line : '') : error.code || error.message);
    process.exitCode = 2;
  }
}

module.exports = { format, formatFiles, formatStage6, isStage6Source };
