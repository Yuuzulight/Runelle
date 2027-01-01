'use strict';

const { format, formatStage6, isStage6Source } = require('../format/index');
const { extractModuleName } = require('./check-module');
const { analyzeDocument } = require('./analyzer');

/**
 * Extract `//` line comments outside of `"..."` string literals while preserving
 * exact line breaks and line indices.
 */
function stripLineComments(text) {
  const parts = text.split(/(\r?\n)/);
  const comments = new Map();
  let foundAny = false;

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    let inString = false;
    let commentPos = -1;
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (inString) {
        if (ch === '\\') { j++; continue; }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '/' && line[j + 1] === '/') {
        commentPos = j;
        break;
      }
    }
    if (commentPos >= 0) {
      foundAny = true;
      const before = line.slice(0, commentPos);
      const commentText = line.slice(commentPos).trimEnd();
      const fullLine = /^[ \t]*$/.test(before);
      comments.set(i / 2, { fullLine, text: commentText });
      parts[i] = fullLine ? '' : before.trimEnd();
    }
  }

  return { stripped: parts.join(''), comments, foundAny };
}

function restoreLineComments(formattedCode, comments) {
  if (!comments.size) return formattedCode;
  const parts = formattedCode.split(/(\r?\n)/);
  const lineCount = Math.ceil(parts.length / 2);

  function indentOfLine(idx) {
    const s = parts[idx * 2] || '';
    const m = /^([ ]*)/.exec(s);
    return m ? m[1] : '';
  }

  function inferIndent(lineIdx) {
    for (let next = lineIdx + 1; next < lineCount; next++) {
      if ((parts[next * 2] || '').trim().length > 0) return indentOfLine(next);
    }
    for (let prev = lineIdx - 1; prev >= 0; prev--) {
      if ((parts[prev * 2] || '').trim().length > 0) return indentOfLine(prev);
    }
    return '';
  }

  for (const [lineIdx, info] of comments.entries()) {
    const arrIdx = lineIdx * 2;
    if (arrIdx >= parts.length) continue;
    if (info.fullLine) {
      parts[arrIdx] = inferIndent(lineIdx) + info.text;
    } else {
      const code = parts[arrIdx].trimEnd();
      parts[arrIdx] = code ? `${code} ${info.text}` : info.text;
    }
  }

  return parts.join('');
}

function formatCodeCore(uri, code, getDependencies, documents) {
  if (typeof code !== 'string' || !code.length || code.length > 8192 || !code.isWellFormed()) {
    return null;
  }
  const modName = extractModuleName(code);
  if (!modName) {
    const deps = getDependencies(uri, code);
    return format(code, deps.map(d => d.text), false);
  }

  // Library module or domain:
  // 1. Prefer an open consuming program/system if available
  if (documents) {
    for (const [entryUri, entryText] of documents.entries()) {
      if (!/^[ \t\r\n]*(?:program|system)\b/.test(entryText)) continue;
      const deps = getDependencies(entryUri, entryText);
      if (!deps.some(d => d.uri === uri)) continue;
      const rest = deps.filter(d => d.uri !== uri).map(d => d.text);
      try {
        return format(entryText, [code, ...rest], true);
      } catch {
        // Try another consumer or synthetic entry
      }
    }
  }

  // 2. Standalone module/domain (e.g. stdlib/math.runelle opened directly):
  // synthesize a minimal checked entry importing an exported function
  const analysis = analyzeDocument(uri, code);
  const firstExport = analysis.functions.find(f => f.exported);
  if (!firstExport) return null;
  const syntheticEntry = `program import ${modName}.${firstExport.name} return 0`;
  const modDeps = getDependencies(uri, code, { excludeModule: modName });
  return format(syntheticEntry, [code, ...modDeps.map(d => d.text)], true);
}

function formatText(uri, text, getDependencies, documents) {
  if (typeof text !== 'string' || !text.length) return null;
  const analysis = analyzeDocument(uri, text);
  if (analysis.isStage6 || analysis.isStage4 || isStage6Source(text)) {
    try {
      return formatStage6(text);
    } catch {
      return null;
    }
  }
  const { stripped, comments, foundAny } = stripLineComments(text);
  let formatted;
  try {
    formatted = formatCodeCore(uri, foundAny ? stripped : text, getDependencies, documents);
  } catch {
    return null;
  }
  if (formatted === null) return null;
  const output = foundAny ? restoreLineComments(formatted, comments) : formatted;

  // Verify idempotency before returning edits
  if (foundAny) {
    const second = stripLineComments(output);
    let reFormatted;
    try {
      reFormatted = formatCodeCore(uri, second.stripped, getDependencies, documents);
    } catch {
      return null;
    }
    if (reFormatted === null || restoreLineComments(reFormatted, second.comments) !== output) {
      return null;
    }
  }
  return output;
}

function provideFormatting(uri, text, getDependencies, documents) {
  const output = formatText(uri, text, getDependencies, documents);
  if (output === null || output === text) return [];
  const lines = text.split(/\r?\n/);
  const end = { line: lines.length - 1, character: lines[lines.length - 1].length };
  return [{ range: { start: { line: 0, character: 0 }, end }, newText: output }];
}

module.exports = {
  formatText,
  provideFormatting,
};
