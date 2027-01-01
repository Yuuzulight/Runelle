#!/usr/bin/env node
'use strict';

// Runelle v1 -> v2 (Stage-4 -> Stage-6) Token-Aware Codemod
//
// Migrates Stage-4 Runelle sources to Stage-6 / Runelle 2.0:
//   - `Int` -> `i64` (outside strings, chars, comments, and `.field` projections)
//   - `r4_*` -> `r6_*` runtime bindings (exact 1:1 & renamed counterparts)
//   - `r4_get` / `r4_put` -> `r6_sget` / `r6_sput` with explicit manual review notes
//     (Stage-4 fixed `g_cells` removed in favor of `r6_root_set` or `Handle`/`tether`)
//   - `set x = expr` -> `x = expr` (Stage-4 assignment prefix removal)
//   - `aspect Name { ... }` -> `element Name { ... }` (Stage-6 Spell tagged union)
//   - Preserves all `//` line comments, `//@...` effect pragmas, `/* ... */` block
//     comments, string/char literals, and line endings byte-for-byte.
//
// Usage:
//   node tools/stage6/migrate-v2.js [--dry-run | --check | --write] [--json]
//     [--no-review-comments] <file-or-dir> [...]

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.runelle-cache', '.runelle', 'target']);

// Direct 1:1 and renamed Stage-4 -> Stage-6 runtime symbols
const R4_TO_R6_MAP = Object.freeze({
  // Virtual heap & buffers
  r4_alloc: 'r6_alloc',
  r4_realloc: 'r6_realloc',
  r4_free: 'r6_free',
  r4_len: 'r6_len',
  r4_copy: 'r6_copy',
  r4_get8: 'r6_get8',
  r4_set8: 'r6_set8',
  r4_get32: 'r6_get32',
  r4_set32: 'r6_set32',
  // Legacy fixed cell table -> dynamic generational state root (requires manual review)
  r4_get: 'r6_sget',
  r4_put: 'r6_sput',
  // Stdio & strings
  r4_print_h: 'r6_print_str',
  r4_eprint_h: 'r6_eprint_str',
  r4_read: 'r6_read_byte',
  r4_write: 'r6_write_byte',
  // OS, FS, CLI, Clock, Proc
  r4_argc: 'r6_argc',
  r4_argv: 'r6_argv',
  r4_env: 'r6_env',
  r4_file_read: 'r6_file_read',
  r4_file_write: 'r6_file_write',
  r4_file_exists: 'r6_file_exists',
  r4_mkdir: 'r6_mkdir',
  r4_clock_ms: 'r6_clock_ns',
  r4_sleep_ms: 'r6_sleep_ms',
  r4_proc_run: 'r6_spawn_wait',
  // Multithreading & synchronization
  r4_thread_spawn: 'r6_thread_spawn',
  r4_thread_join: 'r6_thread_join',
  r4_thread_cpu_count: 'r6_cpu_count',
  r4_thread_yield: 'r6_yield',
  r4_atomic_new: 'r6_atomic_new',
  r4_atomic_load: 'r6_atomic_load',
  r4_atomic_store: 'r6_atomic_store',
  r4_atomic_add: 'r6_atomic_add',
  r4_atomic_cas: 'r6_atomic_cas',
  r4_atomic_free: 'r6_atomic_free',
  r4_mutex_new: 'r6_mutex_new',
  r4_mutex_lock: 'r6_mutex_lock',
  r4_mutex_unlock: 'r6_mutex_unlock',
  r4_mutex_free: 'r6_mutex_free',
  r4_chan_new: 'r6_chan_new',
  r4_chan_send: 'r6_chan_send',
  r4_chan_recv: 'r6_chan_recv',
  r4_chan_close: 'r6_chan_close',
  r4_chan_free: 'r6_chan_free',
});

// Symbols requiring manual review notes during Stage-4 -> Stage-6 migration
const MANUAL_REVIEW_RULES = Object.freeze({
  r4_get: {
    replacement: 'r6_sget',
    note: 'r4_get -> r6_sget: Stage-4 fixed g_cells was removed; call r6_root_set(r6_alloc(...)) once at startup or migrate to Handle + r6_get64/tether.',
    shortComment: 'REVIEW(stage6): r4_get -> r6_sget; initialize state root with r6_root_set(r6_alloc(...)) or migrate to Handle/r6_get64/tether',
  },
  r4_put: {
    replacement: 'r6_sput',
    note: 'r4_put -> r6_sput: Stage-4 fixed g_cells was removed; call r6_root_set(r6_alloc(...)) once at startup or migrate to Handle + r6_set64/tether.',
    shortComment: 'REVIEW(stage6): r4_put -> r6_sput; initialize state root with r6_root_set(r6_alloc(...)) or migrate to Handle/r6_set64/tether',
  },
  r4_clock_ms: {
    replacement: 'r6_clock_ns',
    note: 'r4_clock_ms -> r6_clock_ns: returns monotonic nanoseconds (u64) instead of milliseconds; divide by 1000000u64 if ms is required.',
    shortComment: 'REVIEW(stage6): r4_clock_ms -> r6_clock_ns returns nanoseconds (u64); divide by 1000000u64 for ms',
  },
  r4_print_h: {
    replacement: 'r6_print_str',
    note: 'r4_print_h -> r6_print_str: appends a trailing newline; switch to r6_write_handle(h) if exact raw bytes without newline are expected.',
    shortComment: 'REVIEW(stage6): r4_print_h -> r6_print_str appends newline; use r6_write_handle for raw bytes',
  },
  r4_eprint_h: {
    replacement: 'r6_eprint_str',
    note: 'r4_eprint_h -> r6_eprint_str: appends a trailing newline to stderr.',
    shortComment: 'REVIEW(stage6): r4_eprint_h -> r6_eprint_str appends newline to stderr',
  },
  r4_proc_run: {
    replacement: 'r6_spawn_wait',
    note: 'r4_proc_run -> r6_spawn_wait: takes a single NUL-delimited argv buffer Handle instead of Stage-4 argv arguments.',
    shortComment: 'REVIEW(stage6): r4_proc_run -> r6_spawn_wait expects NUL-delimited argv Handle',
  },
  r4_str_lit: {
    replacement: null,
    note: 'r4_str_lit has no r6_* counterpart: Stage-6 string literals ("...") are first-class str/String values natively.',
    shortComment: 'REVIEW(stage6): replace r4_str_lit with first-class Stage-6 string literal ("...")',
  },
});

function classifyPrefixReviewNote(sym) {
  if (/^r4_(?:f64|f32|f16|bf16)_/.test(sym)) {
    return {
      note: `${sym}: Stage-6 has native unboxed f64/f32 scalars and v2f64/v4f32 SIMD; replace handle-boxed float calls with native arithmetic.`,
      shortComment: `REVIEW(stage6): replace handle-boxed ${sym} with native unboxed f64/f32 or v2f64/v4f32 SIMD`,
    };
  }
  if (/^r4_(?:i64|u64)_/.test(sym)) {
    return {
      note: `${sym}: Stage-6 has native 64-bit i64/u64 scalars; replace handle-boxed 64-bit integer calls with native arithmetic.`,
      shortComment: `REVIEW(stage6): replace handle-boxed ${sym} with native i64/u64 arithmetic`,
    };
  }
  return {
    note: `${sym}: no direct 1:1 r6_* runtime symbol; review manually against runtime-stage6-vheap.c or stdlib/stage6/.`,
    shortComment: `REVIEW(stage6): ${sym} has no direct r6_* equivalent; review manually`,
  };
}

function isIdentStart(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function isIdentCont(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95;
}

/**
 * Tokenize a Runelle source file losslessly so reconstructing all tokens produces
 * the exact original byte sequence. Comments, strings, chars, and whitespace are
 * kept verbatim as distinct segments.
 */
function tokenizeLossless(source) {
  const segs = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  let col = 1;

  const advanceText = text => {
    for (let k = 0; k < text.length; k++) {
      if (text[k] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
    }
  };

  while (i < n) {
    const start = i;
    const startLine = line;
    const startCol = col;
    const ch = source[i];

    // Whitespace (preserve exact spaces/tabs/CRLF/LF)
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      while (i < n && (source[i] === ' ' || source[i] === '\t' || source[i] === '\r' || source[i] === '\n')) i++;
      const text = source.slice(start, i);
      segs.push({ kind: 'ws', text, line: startLine, col: startCol });
      advanceText(text);
      continue;
    }

    // Line comment `// ...` (verbatim, including `//@...` pragmas)
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n' && source[i] !== '\r') i++;
      const text = source.slice(start, i);
      segs.push({ kind: 'comment', text, line: startLine, col: startCol });
      advanceText(text);
      continue;
    }

    // Block comment `/* ... */` (verbatim)
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      if (i + 1 < n && source[i] === '*' && source[i + 1] === '/') i += 2;
      const text = source.slice(start, i);
      segs.push({ kind: 'comment', text, line: startLine, col: startCol });
      advanceText(text);
      continue;
    }

    // String literal `"..."` (verbatim)
    if (ch === '"') {
      i++;
      while (i < n && source[i] !== '\n' && source[i] !== '\r') {
        if (source[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      const text = source.slice(start, i);
      segs.push({ kind: 'string', text, line: startLine, col: startCol });
      advanceText(text);
      continue;
    }

    // Char literal `'...'` (verbatim)
    if (ch === "'") {
      i++;
      while (i < n && source[i] !== '\n' && source[i] !== '\r') {
        if (source[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (source[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      const text = source.slice(start, i);
      segs.push({ kind: 'char', text, line: startLine, col: startCol });
      advanceText(text);
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      i++;
      while (i < n && isIdentCont(source[i])) i++;
      const text = source.slice(start, i);
      segs.push({ kind: 'ident', text, line: startLine, col: startCol });
      advanceText(text);
      continue;
    }

    // Number literal
    if (ch >= '0' && ch <= '9') {
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        i += 2;
        while (i < n && /[0-9a-fA-F]/.test(source[i])) i++;
        while (i < n && /[A-Za-z0-9]/.test(source[i])) i++;
      } else {
        i++;
        while (i < n && /[0-9]/.test(source[i])) i++;
        if (source[i] === '.' && /[0-9]/.test(source[i + 1] || '')) {
          i++;
          while (i < n && /[0-9]/.test(source[i])) i++;
        }
        while (i < n && /[A-Za-z0-9]/.test(source[i])) i++;
      }
      const text = source.slice(start, i);
      segs.push({ kind: 'number', text, line: startLine, col: startCol });
      advanceText(text);
      continue;
    }

    // Two-character operators
    const two = source.slice(i, i + 2);
    if (two === '->' || two === '=>' || two === '::' || two === '==' || two === '!=' ||
        two === '<=' || two === '>=' || two === '&&' || two === '||' || two === '<<' || two === '>>') {
      i += 2;
      segs.push({ kind: 'op', text: two, line: startLine, col: startCol });
      advanceText(two);
      continue;
    }

    // Single-character punctuation / operator
    i++;
    segs.push({ kind: 'punct', text: ch, line: startLine, col: startCol });
    advanceText(ch);
  }

  return segs;
}

function nextCodeIndex(segs, fromIdx) {
  for (let i = fromIdx + 1; i < segs.length; i++) {
    if (segs[i].kind !== 'ws' && segs[i].kind !== 'comment') return i;
  }
  return -1;
}

function prevCodeIndex(segs, fromIdx) {
  for (let i = fromIdx - 1; i >= 0; i--) {
    if (segs[i].kind !== 'ws' && segs[i].kind !== 'comment') return i;
  }
  return -1;
}

/**
 * Migrate a Runelle Stage-4 source string to Stage-6 / Runelle 2.0.
 * Pure, deterministic, token-aware, and idempotent.
 */
function migrateSourceV2(source, options = {}) {
  const { reviewComments = true, filePath = '<memory>' } = options;
  const segs = tokenizeLossless(source);
  const outSegs = segs.map(s => s.text);
  const changes = [];
  const reviewNotes = [];
  const lineCommentsToInsert = new Map(); // 1-based line -> array of unique review comment strings

  const addReviewNote = (seg, symbol, note, shortComment) => {
    reviewNotes.push({
      file: filePath,
      line: seg.line,
      col: seg.col,
      symbol,
      message: note,
    });
    if (reviewComments && shortComment) {
      if (!lineCommentsToInsert.has(seg.line)) lineCommentsToInsert.set(seg.line, []);
      const arr = lineCommentsToInsert.get(seg.line);
      if (!arr.includes(shortComment)) arr.push(shortComment);
    }
  };

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind !== 'ident') continue;

    const prevIdx = prevCodeIndex(segs, i);
    const prevTok = prevIdx >= 0 ? segs[prevIdx] : null;
    const nextIdx = nextCodeIndex(segs, i);
    const nextTok = nextIdx >= 0 ? segs[nextIdx] : null;

    // Never rewrite dot-accessed fields (e.g. `foo.Int`, `obj.set`)
    if (prevTok && prevTok.text === '.') continue;

    // 1. `Int` -> `i64`
    if (seg.text === 'Int') {
      outSegs[i] = 'i64';
      changes.push({ line: seg.line, col: seg.col, from: 'Int', to: 'i64', kind: 'type' });
      continue;
    }

    // 2. Stage-4 Spell `aspect Name { ... }` -> Stage-6 Spell `element Name { ... }`
    if (seg.text === 'aspect' && nextTok?.kind === 'ident') {
      const afterNameIdx = nextCodeIndex(segs, nextIdx);
      const afterName = afterNameIdx >= 0 ? segs[afterNameIdx]?.text : '';
      if (afterName === '{' || afterName === '<' || afterName === '(') {
        outSegs[i] = 'element';
        changes.push({ line: seg.line, col: seg.col, from: 'aspect', to: 'element', kind: 'keyword' });
        continue;
      }
    }

    // 3. Stage-4 `set x = expr` -> Stage-6 `x = expr`
    if (seg.text === 'set' && nextTok?.kind === 'ident') {
      const afterIdentIdx = nextCodeIndex(segs, nextIdx);
      const afterIdent = afterIdentIdx >= 0 ? segs[afterIdentIdx] : null;
      if (afterIdent && afterIdent.text === '=' && seg.line === nextTok.line) {
        outSegs[i] = '';
        // Collapse single horizontal whitespace immediately following `set`
        if (i + 1 < segs.length && segs[i + 1].kind === 'ws' && /^[ \t]+$/.test(segs[i + 1].text)) {
          outSegs[i + 1] = '';
        }
        changes.push({ line: seg.line, col: seg.col, from: `set ${nextTok.text} =`, to: `${nextTok.text} =`, kind: 'syntax' });
        continue;
      }
    }

    // 4. `r4_*` -> `r6_*` + manual review notes for `r4_get`, `r4_put`, and semantic differences
    if (seg.text.startsWith('r4_')) {
      const sym = seg.text;
      const reviewRule = MANUAL_REVIEW_RULES[sym];
      const mapped = Object.prototype.hasOwnProperty.call(R4_TO_R6_MAP, sym) ? R4_TO_R6_MAP[sym] : null;

      if (mapped) {
        outSegs[i] = mapped;
        changes.push({ line: seg.line, col: seg.col, from: sym, to: mapped, kind: 'runtime' });
        if (reviewRule) {
          addReviewNote(seg, sym, reviewRule.note, reviewRule.shortComment);
        }
      } else if (reviewRule) {
        addReviewNote(seg, sym, reviewRule.note, reviewRule.shortComment);
      } else {
        const prefixReview = classifyPrefixReviewNote(sym);
        addReviewNote(seg, sym, prefixReview.note, prefixReview.shortComment);
      }
    }
  }

  let output = outSegs.join('');

  // Insert idempotent `// REVIEW(stage6): ...` comment lines above flagged lines
  if (reviewComments && lineCommentsToInsert.size > 0) {
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const parts = output.split(/(\r?\n)/);
    const outLines = [];
    for (let p = 0; p < parts.length; p += 2) {
      const lineNum = p / 2 + 1;
      const lineText = parts[p];
      const lineEol = parts[p + 1] || '';
      const notes = lineCommentsToInsert.get(lineNum);
      if (notes && notes.length > 0) {
        const indent = (/^[ \t]*/.exec(lineText) || [''])[0];
        const prevEmitted = outLines.length > 0 ? outLines[outLines.length - 1] : '';
        for (const commentBody of notes) {
          const commentLine = `${indent}// ${commentBody}`;
          if (!prevEmitted.includes(commentBody)) {
            outLines.push(commentLine + (lineEol || eol));
          }
        }
      }
      outLines.push(lineText + lineEol);
    }
    output = outLines.join('');
  }

  return {
    file: filePath,
    output,
    changed: output !== source,
    changeCount: changes.length,
    changes,
    reviewNotes,
  };
}

function buildUnifiedDiff(filePath, before, after) {
  if (before === after) return '';
  const aLines = before.split(/\r?\n/);
  const bLines = after.split(/\r?\n/);
  const lines = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const maxLen = Math.max(aLines.length, bLines.length);
  for (let i = 0; i < maxLen; i++) {
    const a = aLines[i];
    const b = bLines[i];
    if (a === b) continue;
    lines.push(`@@ -${i + 1} +${i + 1} @@`);
    if (a !== undefined) lines.push(`-${a}`);
    if (b !== undefined) lines.push(`+${b}`);
  }
  return lines.join('\n') + '\n';
}

function collectRunelleFiles(targets) {
  const files = [];
  const seen = new Set();

  const walk = targetPath => {
    const resolved = path.resolve(targetPath);
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      if (!seen.has(resolved)) {
        seen.add(resolved);
        files.push(resolved);
      }
      return;
    }
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(resolved, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        const child = path.join(resolved, ent.name);
        if (ent.isDirectory()) {
          walk(child);
        } else if (ent.isFile() && ent.name.endsWith('.runelle')) {
          if (!seen.has(child)) {
            seen.add(child);
            files.push(child);
          }
        }
      }
    }
  };

  for (const t of targets) walk(t);
  return files;
}

function writeAtomic(filePath, content) {
  const stat = fs.statSync(filePath);
  const tmpPath = path.join(path.dirname(filePath), `.migrate-v2-${randomUUID()}.tmp`);
  fs.writeFileSync(tmpPath, content, { mode: stat.mode & 0o777 });
  fs.renameSync(tmpPath, filePath);
}

function migrateFileV2(filePath, options = {}) {
  const source = fs.readFileSync(filePath, 'utf8');
  const res = migrateSourceV2(source, { ...options, filePath });
  if (options.write && res.changed) {
    writeAtomic(filePath, res.output);
  }
  return { ...res, source };
}

function printUsage() {
  return [
    'Usage: node tools/stage6/migrate-v2.js [options] <file-or-dir> [...]',
    '',
    'Options:',
    '  --to-stage6           Target Runelle 2.0 / Stage-6 migration (default)',
    '  --dry-run             Show planned changes and manual review notes without writing (default)',
    '  --check               Exit 1 if any file needs Stage-6 migration, 0 if already migrated',
    '  --write, -w           Rewrite migrated files in place atomically',
    '  --json                Emit structured JSON report',
    '  --no-review-comments  Omit inline // REVIEW(stage6): comments (still reports notes)',
    '  -h, --help            Show this help message',
  ].join('\n') + '\n';
}

function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  const args = argv.slice();
  let mode = 'dry-run';
  let explicitMode = false;
  let json = false;
  let reviewComments = true;
  const targets = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') {
      io.stdout.write(printUsage());
      return 0;
    } else if (a === '--to-stage6') {
      continue;
    } else if (a === '--dry-run') {
      if (explicitMode && mode !== 'dry-run') {
        io.stderr.write('Error: cannot combine --dry-run with --check or --write\n');
        return 2;
      }
      mode = 'dry-run';
      explicitMode = true;
    } else if (a === '--check') {
      if (explicitMode && mode !== 'check') {
        io.stderr.write('Error: cannot combine --check with --dry-run or --write\n');
        return 2;
      }
      mode = 'check';
      explicitMode = true;
    } else if (a === '--write' || a === '-w') {
      if (explicitMode && mode !== 'write') {
        io.stderr.write('Error: cannot combine --write with --dry-run or --check\n');
        return 2;
      }
      mode = 'write';
      explicitMode = true;
    } else if (a === '--json') {
      json = true;
    } else if (a === '--no-review-comments') {
      reviewComments = false;
    } else if (a.startsWith('-')) {
      io.stderr.write(`Error: unknown option '${a}'\n`);
      return 2;
    } else {
      targets.push(a);
    }
  }

  if (targets.length === 0) {
    io.stderr.write(printUsage());
    return 2;
  }

  let files;
  try {
    files = collectRunelleFiles(targets);
  } catch (err) {
    io.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }

  const write = mode === 'write';
  const reports = [];
  let anyChanged = false;
  let totalChanges = 0;
  let totalReviewNotes = 0;

  for (const f of files) {
    const res = migrateFileV2(f, { write, reviewComments });
    if (res.changed) anyChanged = true;
    totalChanges += res.changeCount;
    totalReviewNotes += res.reviewNotes.length;
    const rel = path.relative(process.cwd(), f) || f;
    reports.push({
      file: rel,
      changed: res.changed,
      changeCount: res.changeCount,
      changes: res.changes,
      reviewNotes: res.reviewNotes.map(n => ({ ...n, file: rel })),
      ...(mode === 'dry-run' && !json ? { diff: buildUnifiedDiff(rel, res.source, res.output) } : {}),
    });
  }

  if (json) {
    io.stdout.write(JSON.stringify({
      ok: mode === 'check' ? !anyChanged : true,
      mode,
      changed: anyChanged,
      totalChanges,
      totalReviewNotes,
      files: reports,
    }, null, 2) + '\n');
  } else {
    for (const r of reports) {
      const tag = !r.changed ? 'OK' : write ? 'MIGRATED' : 'WOULD MIGRATE';
      io.stdout.write(`${tag} ${r.file} (${r.changeCount} changes, ${r.reviewNotes.length} review notes)\n`);
      if (mode === 'dry-run' && r.diff) {
        io.stdout.write(r.diff);
      }
      for (const note of r.reviewNotes) {
        io.stderr.write(`REVIEW ${note.file}:${note.line}:${note.col} [${note.symbol}] ${note.message}\n`);
      }
    }
  }

  if (mode === 'check' && anyChanged) return 1;
  return 0;
}

if (require.main === module) {
  process.exitCode = runCli(process.argv.slice(2));
}

module.exports = {
  R4_TO_R6_MAP,
  MANUAL_REVIEW_RULES,
  tokenizeLossless,
  migrateSourceV2,
  migrateFileV2,
  runCli,
};
